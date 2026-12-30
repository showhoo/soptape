/**
 * SOPTape Content Recorder (`recorder-content.ts`).
 * Compiled as a self-contained IIFE (`recorder-content.js`) and injected on-demand
 * via `scripting.executeScript` ONLY while recording is active (0-byte overhead when idle).
 */
import type {
  CapturedInteractionPayload,
  RecordingStatus,
  RuntimeMessage,
} from "../shared/types.js";
import type {
  ActionKind,
  NormalizedRect,
  RedactionStyle,
  SopLanguage,
} from "../storage/schema.js";
import { extractSemanticLabel } from "./semantic-label.js";
import {
  detectSensitiveRects,
  isSensitiveElement,
  normalizeViewportRect,
} from "./sensitive-detector.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;
const runtimeApi = g.browser?.runtime ?? g.chrome?.runtime;

const INTERACTIVE_ANCHOR_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="option"]',
  '[role="link"]',
  "[contenteditable='true']",
  "label",
].join(", ");

const TEXT_INPUT_TYPES = new Set([
  "text",
  "email",
  "password",
  "search",
  "tel",
  "url",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

interface RecorderConfig {
  status: RecordingStatus;
  stepCount: number;
  inPageHud: boolean;
  piiScan: boolean;
  autoRedact: boolean;
  language: SopLanguage;
  redactionStyle: RedactionStyle;
}

interface PendingTextInput {
  anchor: Element;
  timer: ReturnType<typeof setTimeout>;
  clickPoint?: { x: number; y: number };
}

function isTextEntryControl(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const t = (el.getAttribute("type") || "text").trim().toLowerCase();
    return TEXT_INPUT_TYPES.has(t);
  }
  const ce = el.getAttribute("contenteditable");
  return ce === "" || ce === "true";
}

function isCheckToggleControl(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === "INPUT") {
    const t = (el.getAttribute("type") || "").toLowerCase();
    return t === "checkbox" || t === "radio";
  }
  const role = (el.getAttribute("role") || "").toLowerCase();
  return role === "checkbox" || role === "switch" || role === "radio";
}

function buildTargetSignature(el: Element, actionKind: ActionKind): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const name = el.getAttribute("name") ? `[${el.getAttribute("name")}]` : "";
  const rect = el.getBoundingClientRect();
  const rx = Math.round(rect.left / 8);
  const ry = Math.round(rect.top / 8);
  return `${actionKind}:${tag}${id}${name}@${rx},${ry}`;
}

function mountRecorder(): () => void {
  const cfg: RecorderConfig = {
    status: "recording",
    stepCount: 0,
    inPageHud: false,
    piiScan: true,
    autoRedact: true,
    language: "en",
    redactionStyle: "pixelate",
  };

  let disposed = false;
  let pendingInput: PendingTextInput | null = null;
  const lastPointerByElement = new WeakMap<Element, { x: number; y: number }>();
  let lastToggleSig = "";
  let lastToggleTs = 0;

  // Optional Closed Shadow DOM Mini HUD Pill (<soptape-hud data-soptape-ignore="1">)
  let hudHost: HTMLElement | null = null;
  let hudStepBadge: HTMLElement | null = null;
  let hudPauseBtn: HTMLButtonElement | null = null;
  let hudStatusDot: HTMLElement | null = null;

  const HUD_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483646;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      transition: opacity 80ms linear;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.94);
      color: #F8FAFC;
      border: 1px solid rgba(148, 163, 184, 0.28);
      box-shadow: 0 8px 24px rgba(2, 6, 23, 0.42);
      font-size: 12px;
      line-height: 1;
      user-select: none;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #EF4444;
    }
    .dot.paused {
      background: #F59E0B;
    }
    .count {
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      padding-right: 2px;
    }
    button {
      appearance: none;
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: rgba(30, 41, 59, 0.9);
      color: #F8FAFC;
      border-radius: 999px;
      padding: 4px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      min-height: 24px;
    }
    button:hover {
      background: rgba(51, 65, 85, 1);
    }
    button.finish {
      background: #EF4444;
      border-color: #EF4444;
      color: #FFFFFF;
    }
  `;

  function updateHudView(): void {
    const shouldShow =
      !disposed &&
      cfg.inPageHud &&
      (cfg.status === "recording" || cfg.status === "paused");

    if (!shouldShow) {
      if (hudHost) {
        hudHost.remove();
        hudHost = null;
        hudStepBadge = null;
        hudPauseBtn = null;
        hudStatusDot = null;
      }
      return;
    }

    if (!hudHost && document.documentElement) {
      hudHost = document.createElement("soptape-hud");
      hudHost.setAttribute("data-soptape-ignore", "1");
      const shadow = hudHost.attachShadow({ mode: "closed" });

      if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet !== "undefined") {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(HUD_CSS);
          shadow.adoptedStyleSheets = [sheet];
        } catch {
          const styleEl = document.createElement("style");
          styleEl.textContent = HUD_CSS;
          shadow.appendChild(styleEl);
        }
      } else {
        const styleEl = document.createElement("style");
        styleEl.textContent = HUD_CSS;
        shadow.appendChild(styleEl);
      }

      const pill = document.createElement("div");
      pill.className = "pill";

      for (const evtName of ["pointerdown", "mousedown", "click", "keydown"]) {
        pill.addEventListener(evtName, (ev) => ev.stopPropagation());
      }

      hudStatusDot = document.createElement("span");
      hudStatusDot.className = "dot";

      hudStepBadge = document.createElement("span");
      hudStepBadge.className = "count";

      hudPauseBtn = document.createElement("button");
      hudPauseBtn.type = "button";
      hudPauseBtn.addEventListener("click", () => {
        const msgType =
          cfg.status === "paused" ? "SOPTAPE_RESUME_RECORDING" : "SOPTAPE_PAUSE_RECORDING";
        runtimeApi?.sendMessage?.({ type: msgType });
      });

      const finishBtn = document.createElement("button");
      finishBtn.type = "button";
      finishBtn.className = "finish";
      finishBtn.textContent = cfg.language === "zh-CN" ? "完成" : "Finish";
      finishBtn.addEventListener("click", () => {
        flushPendingInput();
        runtimeApi?.sendMessage?.({ type: "SOPTAPE_FINISH_RECORDING", openStudio: true });
      });

      pill.append(hudStatusDot, hudStepBadge, hudPauseBtn, finishBtn);
      shadow.appendChild(pill);
      (document.body ?? document.documentElement).appendChild(hudHost);
    }

    if (hudStatusDot) {
      hudStatusDot.className = cfg.status === "paused" ? "dot paused" : "dot";
    }
    if (hudStepBadge) {
      hudStepBadge.textContent =
        cfg.language === "zh-CN" ? `SOPTape · ${cfg.stepCount} 步` : `SOPTape · ${cfg.stepCount}`;
    }
    if (hudPauseBtn) {
      if (cfg.status === "paused") {
        hudPauseBtn.textContent = cfg.language === "zh-CN" ? "继续" : "Resume";
      } else {
        hudPauseBtn.textContent = cfg.language === "zh-CN" ? "暂停" : "Pause";
      }
    }
  }

  function isIgnoredEvent(ev: Event): boolean {
    if (typeof ev.composedPath === "function") {
      for (const node of ev.composedPath()) {
        if (node === hudHost) return true;
        if (
          node &&
          typeof (node as Element).getAttribute === "function" &&
          (node as Element).getAttribute("data-soptape-ignore") !== null
        ) {
          return true;
        }
      }
    }
    const target = ev.target as Element | null;
    if (target?.closest?.("[data-soptape-ignore]")) return true;
    return false;
  }

  function resolveAnchor(target: EventTarget | null): Element | null {
    if (!target || typeof (target as Element).tagName !== "string") return null;
    const el = target as Element;
    const matched = el.closest(INTERACTIVE_ANCHOR_SELECTOR);
    if (matched) {
      // If anchor is a <label> wrapping a single input/select/textarea, prefer the control
      if (matched.tagName.toUpperCase() === "LABEL") {
        const innerControl = matched.querySelector("input, select, textarea");
        if (innerControl) return innerControl;
      }
      return matched;
    }
    return el;
  }

  function buildAndSendPayload(params: {
    anchor: Element | null;
    actionKind: ActionKind;
    clickPoint?: { x: number; y: number };
    optionText?: string;
    shortcutCombo?: string;
  }): void {
    if (disposed || cfg.status !== "recording") return;

    const vw = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1280);
    const vh = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 800);

    const anchor = params.anchor;
    const sensCheck = isSensitiveElement(anchor);
    const targetLabel = anchor
      ? extractSemanticLabel(anchor, document)
      : params.shortcutCombo || "Page";

    let targetRect: NormalizedRect | undefined;
    if (anchor) {
      const norm = normalizeViewportRect(anchor.getBoundingClientRect(), vw, vh);
      if (norm) targetRect = norm;
    }

    const redactions = detectSensitiveRects(document, vw, vh, {
      autoRedact: cfg.autoRedact,
      piiScan: cfg.piiScan,
      defaultStyle: cfg.redactionStyle,
    });

    // Guarantee target itself is redacted if it is a sensitive input
    if (cfg.autoRedact && sensCheck.sensitive && targetRect) {
      const alreadyCovered = redactions.some(
        (r) =>
          Math.abs(r.rect.x - targetRect!.x) < 0.01 &&
          Math.abs(r.rect.y - targetRect!.y) < 0.01,
      );
      if (!alreadyCovered) {
        redactions.push({
          id: crypto.randomUUID(),
          rect: targetRect,
          style: cfg.redactionStyle,
          source: "auto-dom",
          reason: sensCheck.reason ?? "sensitive-target",
        });
      }
    }

    const payload: CapturedInteractionPayload = {
      actionKind: params.actionKind,
      targetLabel,
      optionText: sensCheck.sensitive ? undefined : params.optionText,
      shortcutCombo: params.shortcutCombo,
      isSensitiveTarget: sensCheck.sensitive,
      targetSignature: anchor
        ? buildTargetSignature(anchor, params.actionKind)
        : `${params.actionKind}:window:${params.shortcutCombo ?? ""}`,
      rawUrl: window.location.href,
      pageTitle: document.title || "",
      viewportWidth: vw,
      viewportHeight: vh,
      clickPoint: params.clickPoint,
      targetRect,
      redactions,
      clientTimestamp: Date.now(),
    };

    const dispatch = () => {
      try {
        runtimeApi?.sendMessage?.({ type: "SOPTAPE_RECORDED_EVENT", payload });
      } catch {
        // Extension reloaded or context invalidated
      }
    };

    // Zero-delay dispatch when HUD is hidden (default); 1-frame hide when optional HUD is visible
    if (hudHost) {
      hudHost.style.opacity = "0";
      requestAnimationFrame(() => {
        dispatch();
        setTimeout(() => {
          if (hudHost) hudHost.style.opacity = "1";
        }, 140);
      });
    } else {
      dispatch();
    }
  }

  function flushPendingInput(): void {
    if (!pendingInput) return;
    const current = pendingInput;
    pendingInput = null;
    clearTimeout(current.timer);

    const sens = isSensitiveElement(current.anchor).sensitive;
    buildAndSendPayload({
      anchor: current.anchor,
      actionKind: sens ? "input_sensitive" : "input_text",
      clickPoint: current.clickPoint,
    });
  }

  function scheduleTextInputStep(anchor: Element): void {
    const cachedClick = lastPointerByElement.get(anchor);
    if (pendingInput && pendingInput.anchor !== anchor) {
      flushPendingInput();
    }
    if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }
    const timer = setTimeout(() => {
      flushPendingInput();
    }, 800);
    pendingInput = {
      anchor,
      timer,
      clickPoint: cachedClick,
    };
  }

  const onPointerDown = (ev: PointerEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (ev.button !== 0 && ev.button !== 2) return;
    if (isIgnoredEvent(ev)) return;

    const anchor = resolveAnchor(ev.target);
    if (!anchor) return;

    const vw = Math.max(1, window.innerWidth || 1);
    const vh = Math.max(1, window.innerHeight || 1);
    const clickPoint = {
      x: Math.max(0, Math.min(1, ev.clientX / vw)),
      y: Math.max(0, Math.min(1, ev.clientY / vh)),
    };
    lastPointerByElement.set(anchor, clickPoint);

    // Flush any pending typing step on a previous input BEFORE capturing this click!
    if (pendingInput && pendingInput.anchor !== anchor) {
      flushPendingInput();
    }

    const tag = anchor.tagName.toUpperCase();
    // For <select> primary click, wait for `change` so we record the chosen option cleanly
    if (tag === "SELECT" && ev.button === 0) {
      return;
    }
    // For text inputs / textareas primary click, wait for typing so we emit a single clean input step
    if (isTextEntryControl(anchor) && ev.button === 0) {
      return;
    }

    if (isCheckToggleControl(anchor) && ev.button === 0) {
      const sig = buildTargetSignature(anchor, "toggle_check");
      lastToggleSig = sig;
      lastToggleTs = Date.now();
      buildAndSendPayload({
        anchor,
        actionKind: "toggle_check",
        clickPoint,
      });
      return;
    }

    buildAndSendPayload({
      anchor,
      actionKind: ev.button === 2 ? "right_click" : "click",
      clickPoint,
    });
  };

  const onChange = (ev: Event): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;
    const anchor = resolveAnchor(ev.target);
    if (!anchor) return;

    const tag = anchor.tagName.toUpperCase();
    if (tag === "SELECT") {
      const sel = anchor as HTMLSelectElement;
      const selectedOpt = sel.selectedOptions?.[0];
      const optionText = selectedOpt ? (selectedOpt.label || selectedOpt.text || "").trim() : "";
      const rect = sel.getBoundingClientRect();
      const vw = Math.max(1, window.innerWidth || 1);
      const vh = Math.max(1, window.innerHeight || 1);
      const clickPoint = lastPointerByElement.get(sel) ?? {
        x: Math.max(0, Math.min(1, (rect.left + rect.width / 2) / vw)),
        y: Math.max(0, Math.min(1, (rect.top + rect.height / 2) / vh)),
      };
      buildAndSendPayload({
        anchor: sel,
        actionKind: "select_option",
        optionText,
        clickPoint,
      });
      return;
    }

    if (isCheckToggleControl(anchor)) {
      const sig = buildTargetSignature(anchor, "toggle_check");
      if (sig === lastToggleSig && Date.now() - lastToggleTs < 450) {
        return; // Already captured on pointerdown
      }
      buildAndSendPayload({
        anchor,
        actionKind: "toggle_check",
      });
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;

    // Ignore pure modifier presses
    if (ev.key === "Shift" || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta") {
      return;
    }

    const anchor = resolveAnchor(ev.target);
    const hasCmdModifier = ev.ctrlKey || ev.metaKey || ev.altKey;

    // Functional shortcut (Ctrl/Cmd/Alt + Key, or Escape / Enter submit)
    if (hasCmdModifier) {
      flushPendingInput();
      const mods: string[] = [];
      if (ev.ctrlKey) mods.push("Ctrl");
      if (ev.altKey) mods.push("Alt");
      if (ev.shiftKey) mods.push("Shift");
      if (ev.metaKey) mods.push("Cmd");
      const keyLabel = ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
      buildAndSendPayload({
        anchor,
        actionKind: "shortcut",
        shortcutCombo: `${mods.join("+")}+${keyLabel}`,
      });
      return;
    }

    if (ev.key === "Escape") {
      flushPendingInput();
      buildAndSendPayload({
        anchor,
        actionKind: "shortcut",
        shortcutCombo: "Esc",
      });
      return;
    }

    if (anchor && isTextEntryControl(anchor)) {
      if (ev.key === "Enter" && anchor.tagName.toUpperCase() !== "TEXTAREA") {
        flushPendingInput();
        buildAndSendPayload({
          anchor,
          actionKind: "shortcut",
          shortcutCombo: "Enter",
        });
        return;
      }
      // STRICT ZERO-KEYLOGGING: never inspect or store typed character or element.value!
      if (ev.key.length === 1 || ev.key === "Backspace" || ev.key === "Delete") {
        scheduleTextInputStep(anchor);
      }
    }
  };

  const onFocusOut = (ev: FocusEvent): void => {
    if (pendingInput && ev.target === pendingInput.anchor) {
      flushPendingInput();
    }
  };

  const onRuntimeMessage = (
    msg: RuntimeMessage,
    _sender: unknown,
    sendResponse: (res: unknown) => void,
  ): boolean | undefined => {
    if (!msg || typeof msg.type !== "string") return undefined;

    if (msg.type === "SOPTAPE_CONTENT_PING") {
      sendResponse({ ok: true, active: !disposed });
      return false;
    }

    if (msg.type === "SOPTAPE_CONTENT_SYNC") {
      cfg.status = msg.status;
      cfg.stepCount = msg.stepCount;
      cfg.inPageHud = msg.inPageHud;
      cfg.piiScan = msg.piiScan;
      cfg.autoRedact = msg.autoRedact;
      cfg.language = msg.language;
      cfg.redactionStyle = msg.redactionStyle;
      updateHudView();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "SOPTAPE_DISPOSE") {
      dispose();
      sendResponse({ ok: true });
      return false;
    }

    return undefined;
  };

  function dispose(): void {
    if (disposed) return;
    flushPendingInput();
    disposed = true;
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("change", onChange, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("focusout", onFocusOut, true);
    runtimeApi?.onMessage?.removeListener?.(onRuntimeMessage);
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
    }
    if (g.__soptapeDispose === dispose) {
      delete g.__soptapeDispose;
    }
  }

  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("change", onChange, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("focusout", onFocusOut, true);
  runtimeApi?.onMessage?.addListener?.(onRuntimeMessage);

  // Pull initial session configuration immediately
  runtimeApi?.sendMessage?.({ type: "SOPTAPE_GET_STATE" })?.then?.((res: any) => {
    if (res?.state && !disposed) {
      cfg.status = res.state.status;
      cfg.stepCount = res.state.stepCount;
      cfg.inPageHud = res.state.inPageHud;
      cfg.piiScan = res.state.piiScan;
      cfg.autoRedact = res.state.autoRedact;
      cfg.language = res.state.language;
      cfg.redactionStyle = res.state.redactionStyle;
      updateHudView();
    }
  })?.catch?.(() => undefined);

  return dispose;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (typeof g.__soptapeDispose === "function") {
    try {
      g.__soptapeDispose();
    } catch {
      // ignore stale cleanup
    }
  }
  g.__soptapeDispose = mountRecorder();
}
