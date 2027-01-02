/**
 * SOPTape Content Recorder (`recorder-content.ts`).
 * Compiled as a self-contained IIFE (`recorder-content.js`) and injected on-demand
 * via `scripting.executeScript` ONLY while recording is active (0-byte overhead when idle).
 */
import type {
  CapturedInteractionPayload,
  RecordingStatus,
  RuntimeMessage,
  ViewportShieldSnapshot,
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

function getRuntimeApi(): any {
  return g.browser?.runtime ?? g.chrome?.runtime;
}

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
  "[contenteditable='']",
  "[contenteditable='plaintext-only']",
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

export function isTextEntryControl(el: Element): boolean {
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const t = (el.getAttribute("type") || "text").trim().toLowerCase();
    return TEXT_INPUT_TYPES.has(t);
  }
  const ce = el.getAttribute("contenteditable");
  if (ce === null) return false;
  const norm = ce.trim().toLowerCase();
  return norm === "" || norm === "true" || norm === "plaintext-only";
}

function isCheckToggleControl(el: Element): boolean {
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT") {
    const t = (el.getAttribute("type") || "").toLowerCase();
    return t === "checkbox" || t === "radio";
  }
  const role = (el.getAttribute("role") || "").toLowerCase();
  return role === "checkbox" || role === "switch" || role === "radio";
}

function buildTargetSignature(el: Element, actionKind: ActionKind): string {
  const tag = (el.tagName || "element").toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const name = el.getAttribute("name") ? `[${el.getAttribute("name")}]` : "";
  const rect = el.getBoundingClientRect();
  const rx = Math.round(rect.left / 8);
  const ry = Math.round(rect.top / 8);
  return `${actionKind}:${tag}${id}${name}@${rx},${ry}`;
}

export interface MountRecorderOptions {
  win?: Window & typeof globalThis;
  doc?: Document;
  runtime?: any;
  inputDebounceMs?: number;
}

function isNonHtmlDocument(doc: Document | undefined): boolean {
  if (!doc || !doc.documentElement) return true;
  const contentType =
    typeof doc.contentType === "string" ? doc.contentType.trim().toLowerCase() : "";
  if (contentType && contentType !== "text/html" && contentType !== "application/xhtml+xml") {
    return true;
  }
  const ns = (doc.documentElement as { namespaceURI?: string | null }).namespaceURI;
  if (typeof ns === "string" && ns.length > 0 && ns !== "http://www.w3.org/1999/xhtml") {
    return true;
  }
  if (typeof doc.createElement === "function") {
    try {
      const probe = doc.createElement("div");
      if (typeof HTMLElement !== "undefined" && !(probe instanceof HTMLElement)) {
        return true;
      }
      if (typeof (probe as { style?: unknown }).style === "undefined") {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function mountRecorder(options: MountRecorderOptions = {}): () => void {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const runtimeApi = options.runtime ?? getRuntimeApi();
  const inputDebounceMs = options.inputDebounceMs ?? 800;

  // Gracefully skip pure SVG (image/svg+xml), pure XML (application/xml), and other non-HTML
  // documents where DOM nodes lack HTMLElement APIs (`.style` / `attachShadow`): attach zero
  // HUD/DOM listeners while still responding safely to ping/sync/dispose/manual shield queries.
  if (isNonHtmlDocument(doc)) {
    let skippedDisposed = false;
    const onSkippedMessage = (
      msg: RuntimeMessage,
      _sender: unknown,
      sendResponse: (res: unknown) => void,
    ): boolean | undefined => {
      if (!msg || typeof msg.type !== "string") return undefined;
      if (msg.type === "SOPTAPE_CONTENT_PING") {
        sendResponse({ ok: true, active: !skippedDisposed });
        return false;
      }
      if (msg.type === "SOPTAPE_CONTENT_SYNC") {
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === "SOPTAPE_COLLECT_VIEWPORT_SHIELD") {
        const vw = Math.max(1, win.innerWidth || doc?.documentElement?.clientWidth || 1280);
        const vh = Math.max(1, win.innerHeight || doc?.documentElement?.clientHeight || 800);
        sendResponse({
          ok: true,
          data: {
            viewportWidth: vw,
            viewportHeight: vh,
            rawUrl: win.location?.href || "",
            pageTitle: doc?.title || "",
            redactions: [],
          } satisfies ViewportShieldSnapshot,
        });
        return false;
      }
      if (msg.type === "SOPTAPE_DISPOSE") {
        disposeSkipped();
        sendResponse({ ok: true });
        return false;
      }
      return undefined;
    };
    const disposeSkipped = (): void => {
      if (skippedDisposed) return;
      skippedDisposed = true;
      runtimeApi?.onMessage?.removeListener?.(onSkippedMessage);
      if (g.__soptapeDispose === disposeSkipped) {
        delete g.__soptapeDispose;
      }
    };
    runtimeApi?.onMessage?.addListener?.(onSkippedMessage);
    return disposeSkipped;
  }

  const safeSendRuntimeMessage = (msg: RuntimeMessage): Promise<unknown> => {
    try {
      const res = runtimeApi?.sendMessage?.(msg);
      return Promise.resolve(res).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  };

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
  let composingAnchor: Element | null = null;
  const lastPointerByElement = new WeakMap<Element, { x: number; y: number }>();
  let lastToggleSig = "";
  let lastToggleTs = 0;

  // Optional Closed Shadow DOM Mini HUD Pill (<soptape-hud data-soptape-ignore="1">)
  let hudHost: HTMLElement | null = null;
  let hudStepBadge: HTMLElement | null = null;
  let hudPauseBtn: HTMLButtonElement | null = null;
  let hudFinishBtn: HTMLButtonElement | null = null;
  let hudStatusDot: HTMLElement | null = null;
  let hudCaptureHideDepth = 0;
  let hudManualRestoreTimer: ReturnType<typeof setTimeout> | null = null;

  function beginHudHideForCapture(): void {
    hudCaptureHideDepth++;
    if (hudHost && hudHost.style) {
      hudHost.style.visibility = "hidden";
      hudHost.style.opacity = "0";
    }
  }

  function endHudHideForCapture(): void {
    hudCaptureHideDepth = Math.max(0, hudCaptureHideDepth - 1);
    if (hudCaptureHideDepth === 0 && hudHost && hudHost.style) {
      hudHost.style.visibility = "";
      hudHost.style.opacity = "1";
    }
  }

  function scheduleAfterTwoFrames(cb: () => void): void {
    if (typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(() => {
        win.requestAnimationFrame(() => {
          cb();
        });
      });
    } else {
      cb();
    }
  }

  const HUD_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483646;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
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
        hudFinishBtn = null;
        hudStatusDot = null;
      }
      return;
    }

    if (!hudHost && doc.documentElement) {
      let candidateHost: HTMLElement;
      let shadow: ShadowRoot;
      try {
        candidateHost = doc.createElement("soptape-hud");
        if (
          typeof candidateHost.attachShadow !== "function" ||
          typeof (candidateHost as { style?: unknown }).style === "undefined"
        ) {
          return;
        }
        candidateHost.setAttribute("data-soptape-ignore", "1");
        shadow = candidateHost.attachShadow({ mode: "closed" });
      } catch {
        return;
      }

      if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet !== "undefined") {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(HUD_CSS);
          shadow.adoptedStyleSheets = [sheet];
        } catch {
          const styleEl = doc.createElement("style");
          styleEl.textContent = HUD_CSS;
          shadow.appendChild(styleEl);
        }
      } else {
        const styleEl = doc.createElement("style");
        styleEl.textContent = HUD_CSS;
        shadow.appendChild(styleEl);
      }

      const pill = doc.createElement("div");
      pill.className = "pill";

      for (const evtName of ["pointerdown", "mousedown", "click", "keydown"]) {
        pill.addEventListener(evtName, (ev) => ev.stopPropagation());
      }

      hudStatusDot = doc.createElement("span");
      hudStatusDot.className = "dot";

      hudStepBadge = doc.createElement("span");
      hudStepBadge.className = "count";

      hudPauseBtn = doc.createElement("button");
      hudPauseBtn.type = "button";
      hudPauseBtn.addEventListener("click", () => {
        const msgType =
          cfg.status === "paused" ? "SOPTAPE_RESUME_RECORDING" : "SOPTAPE_PAUSE_RECORDING";
        void safeSendRuntimeMessage({ type: msgType });
      });

      hudFinishBtn = doc.createElement("button");
      hudFinishBtn.type = "button";
      hudFinishBtn.className = "finish";
      hudFinishBtn.textContent = cfg.language === "zh-CN" ? "完成" : "Finish";
      hudFinishBtn.addEventListener("click", () => {
        flushPendingInput(true);
        void safeSendRuntimeMessage({ type: "SOPTAPE_FINISH_RECORDING", openStudio: true });
      });

      pill.append(hudStatusDot, hudStepBadge, hudPauseBtn, hudFinishBtn);
      shadow.appendChild(pill);
      (doc.body ?? doc.documentElement).appendChild(candidateHost);
      hudHost = candidateHost;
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
    if (hudFinishBtn) {
      hudFinishBtn.textContent = cfg.language === "zh-CN" ? "完成" : "Finish";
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

  function getPrimaryEventTarget(ev: Event): EventTarget | null {
    if (typeof ev.composedPath === "function") {
      const path = ev.composedPath();
      if (path.length > 0 && path[0]) {
        return path[0];
      }
    }
    return ev.target;
  }

  function resolveAnchor(target: EventTarget | null): Element | null {
    if (!target || typeof (target as Element).tagName !== "string") return null;
    const el = target as Element;
    const matched = typeof el.closest === "function" ? el.closest(INTERACTIVE_ANCHOR_SELECTOR) : null;
    if (matched) {
      // If anchor is a <label> wrapping a single input/select/textarea, prefer the control
      if (matched.tagName.toUpperCase() === "LABEL" && typeof matched.querySelector === "function") {
        const innerControl = matched.querySelector("input, select, textarea");
        if (innerControl) return innerControl;
      }
      return matched;
    }
    return el;
  }

  function getViewportSize(): { vw: number; vh: number } {
    const vw = Math.max(1, win.innerWidth || doc.documentElement?.clientWidth || 1280);
    const vh = Math.max(1, win.innerHeight || doc.documentElement?.clientHeight || 800);
    return { vw, vh };
  }

  function collectViewportShield(overrides?: {
    autoRedact?: boolean;
    piiScan?: boolean;
    redactionStyle?: RedactionStyle;
  }): ViewportShieldSnapshot {
    const { vw, vh } = getViewportSize();
    const autoRedact = overrides?.autoRedact ?? cfg.autoRedact;
    const piiScan = overrides?.piiScan ?? cfg.piiScan;
    const redactionStyle = overrides?.redactionStyle ?? cfg.redactionStyle;

    const redactions = detectSensitiveRects(doc, vw, vh, {
      autoRedact,
      piiScan,
      defaultStyle: redactionStyle,
    });

    // Also ensure activeElement (if sensitive & visible) is covered
    const activeEl = doc.activeElement;
    if (autoRedact && activeEl && typeof activeEl.getBoundingClientRect === "function") {
      const sens = isSensitiveElement(activeEl);
      if (sens.sensitive) {
        const norm = normalizeViewportRect(activeEl.getBoundingClientRect(), vw, vh);
        if (norm) {
          const alreadyCovered = redactions.some(
            (r) =>
              Math.abs(r.rect.x - norm.x) < 0.01 &&
              Math.abs(r.rect.y - norm.y) < 0.01,
          );
          if (!alreadyCovered) {
            redactions.push({
              id: crypto.randomUUID(),
              rect: norm,
              style: redactionStyle,
              source: "auto-dom",
              reason: sens.reason ?? "sensitive-active",
            });
          }
        }
      }
    }

    return {
      viewportWidth: vw,
      viewportHeight: vh,
      rawUrl: win.location?.href || "",
      pageTitle: doc.title || "",
      redactions,
    };
  }

  function buildAndSendPayload(params: {
    anchor: Element | null;
    actionKind: ActionKind;
    clickPoint?: { x: number; y: number };
    optionText?: string;
    shortcutCombo?: string;
    immediate?: boolean;
  }): void {
    if (disposed || cfg.status !== "recording") return;

    const { vw, vh } = getViewportSize();
    const anchor = params.anchor;
    const sensCheck = isSensitiveElement(anchor);
    const targetLabel = anchor
      ? extractSemanticLabel(anchor, doc)
      : params.shortcutCombo || "Page";

    let targetRect: NormalizedRect | undefined;
    if (anchor && typeof anchor.getBoundingClientRect === "function") {
      const norm = normalizeViewportRect(anchor.getBoundingClientRect(), vw, vh);
      if (norm) targetRect = norm;
    }

    const redactions = detectSensitiveRects(doc, vw, vh, {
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
      rawUrl: win.location?.href || "",
      pageTitle: doc.title || "",
      viewportWidth: vw,
      viewportHeight: vh,
      clickPoint: params.clickPoint,
      targetRect,
      redactions,
      clientTimestamp: Date.now(),
    };

    const dispatch = (): Promise<unknown> =>
      safeSendRuntimeMessage({ type: "SOPTAPE_RECORDED_EVENT", payload });

    // Immediate synchronous dispatch on pagehide/dispose, or when HUD is hidden (default)
    if (hudHost && !params.immediate && typeof win.requestAnimationFrame === "function") {
      beginHudHideForCapture();
      let restored = false;
      const restoreOnce = () => {
        if (restored) return;
        restored = true;
        endHudHideForCapture();
      };
      const safetyTimer = setTimeout(restoreOnce, 1800);
      scheduleAfterTwoFrames(() => {
        void dispatch().finally(() => {
          clearTimeout(safetyTimer);
          restoreOnce();
        });
      });
    } else if (hudHost) {
      beginHudHideForCapture();
      let restored = false;
      const restoreOnce = () => {
        if (restored) return;
        restored = true;
        endHudHideForCapture();
      };
      const safetyTimer = setTimeout(restoreOnce, 1800);
      void dispatch().finally(() => {
        clearTimeout(safetyTimer);
        if (!params.immediate) {
          restoreOnce();
        }
      });
    } else {
      void dispatch();
    }
  }

  function flushPendingInput(immediate = false): boolean {
    if (!pendingInput) return false;
    const current = pendingInput;
    pendingInput = null;
    if (composingAnchor === current.anchor) {
      composingAnchor = null;
    }
    clearTimeout(current.timer);

    const sens = isSensitiveElement(current.anchor).sensitive;
    buildAndSendPayload({
      anchor: current.anchor,
      actionKind: sens ? "input_sensitive" : "input_text",
      clickPoint: current.clickPoint,
      immediate,
    });
    return true;
  }

  function scheduleTextInputStep(anchor: Element): void {
    const cachedClick = lastPointerByElement.get(anchor);
    if (pendingInput && pendingInput.anchor !== anchor) {
      flushPendingInput();
    }
    if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }
    const armTimer = (): ReturnType<typeof setTimeout> =>
      setTimeout(() => {
        // Do not flush prematurely while the user is still choosing a CJK IME candidate
        if (pendingInput && composingAnchor === anchor) {
          pendingInput.timer = armTimer();
          return;
        }
        flushPendingInput();
      }, inputDebounceMs);

    pendingInput = {
      anchor,
      timer: armTimer(),
      clickPoint: cachedClick,
    };
  }

  const onPointerDown = (ev: PointerEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (ev.button !== 0 && ev.button !== 2) return;
    if (isIgnoredEvent(ev)) return;

    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    if (!anchor) return;

    const { vw, vh } = getViewportSize();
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
    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    if (!anchor) return;

    const tag = anchor.tagName.toUpperCase();
    if (tag === "SELECT") {
      const sel = anchor as HTMLSelectElement;
      const selectedOpt = sel.selectedOptions?.[0];
      const optionText = selectedOpt ? (selectedOpt.label || selectedOpt.text || "").trim() : "";
      const rect = sel.getBoundingClientRect();
      const { vw, vh } = getViewportSize();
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

  //STRICT ZERO-KEYLOGGING on input & IME composition: NEVER read element.value or ev.data!
  const onCompositionStart = (ev: CompositionEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;
    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    if (anchor && isTextEntryControl(anchor)) {
      composingAnchor = anchor;
      scheduleTextInputStep(anchor);
    }
  };

  const onCompositionEnd = (ev: CompositionEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;
    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    if (composingAnchor && (!anchor || composingAnchor === anchor)) {
      composingAnchor = null;
    }
    if (anchor && isTextEntryControl(anchor)) {
      scheduleTextInputStep(anchor);
    }
  };

  const onInput = (ev: Event): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;
    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    if (!anchor || !isTextEntryControl(anchor)) return;
    // STRICT ZERO-KEYLOGGING: never inspect ev.data or anchor.value!
    scheduleTextInputStep(anchor);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;

    // Guard active CJK IME composition so Enter/Esc/digit candidate confirmation never misfires
    if (ev.isComposing || ev.key === "Process" || ev.keyCode === 229) {
      return;
    }

    // Ignore pure modifier presses
    if (ev.key === "Shift" || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta") {
      return;
    }

    const anchor = resolveAnchor(getPrimaryEventTarget(ev));
    const hasCmdModifier = ev.ctrlKey || ev.metaKey || ev.altKey;

    // Functional shortcut (Ctrl/Cmd/Alt + Key)
    if (hasCmdModifier) {
      // Note: Ctrl/Cmd+V paste into a text input will fire `input` right after keydown;
      // avoid recording Ctrl+V/C/X/A inside text entry controls as noisy separate shortcut steps
      const lowerKey = (ev.key || "").toLowerCase();
      if (
        anchor &&
        isTextEntryControl(anchor) &&
        !ev.altKey &&
        (lowerKey === "v" || lowerKey === "a" || lowerKey === "c" || lowerKey === "x")
      ) {
        if (lowerKey === "v" || lowerKey === "x") {
          scheduleTextInputStep(anchor);
        }
        return;
      }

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
      const isMultiline =
        anchor.tagName.toUpperCase() === "TEXTAREA" ||
        anchor.getAttribute("contenteditable") !== null;
      if (ev.key === "Enter" && !isMultiline) {
        // If pendingInput was active on this exact input, flush ONLY the input step so we
        // never trigger two back-to-back 520ms-spaced screenshots across form navigation!
        const hadPendingOnSameAnchor = Boolean(pendingInput && pendingInput.anchor === anchor);
        flushPendingInput(true);
        if (!hadPendingOnSameAnchor) {
          buildAndSendPayload({
            anchor,
            actionKind: "shortcut",
            shortcutCombo: "Enter",
            immediate: true,
          });
        }
        return;
      }
      // STRICT ZERO-KEYLOGGING: never inspect or store typed character or element.value!
      if (ev.key.length === 1 || ev.key === "Backspace" || ev.key === "Delete") {
        scheduleTextInputStep(anchor);
      }
    }
  };

  const onSubmit = (ev: Event): void => {
    if (disposed || cfg.status !== "recording") return;
    if (isIgnoredEvent(ev)) return;
    // Flush any remaining pending text input synchronously before form navigation begins
    flushPendingInput(true);
  };

  const onPageHide = (): void => {
    if (disposed || cfg.status !== "recording") return;
    flushPendingInput(true);
  };

  const onFocusOut = (ev: FocusEvent): void => {
    if (pendingInput && getPrimaryEventTarget(ev) === pendingInput.anchor) {
      composingAnchor = null;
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
      if (hudManualRestoreTimer !== null) {
        clearTimeout(hudManualRestoreTimer);
        hudManualRestoreTimer = null;
        endHudHideForCapture();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "SOPTAPE_COLLECT_VIEWPORT_SHIELD") {
      const snapshot = collectViewportShield({
        autoRedact: msg.autoRedact,
        piiScan: msg.piiScan,
        redactionStyle: msg.redactionStyle,
      });
      if (hudHost) {
        if (hudManualRestoreTimer !== null) {
          clearTimeout(hudManualRestoreTimer);
          hudManualRestoreTimer = null;
          endHudHideForCapture();
        }
        beginHudHideForCapture();
        hudManualRestoreTimer = setTimeout(() => {
          hudManualRestoreTimer = null;
          endHudHideForCapture();
        }, 1800);
        if (typeof win.requestAnimationFrame === "function") {
          scheduleAfterTwoFrames(() => {
            sendResponse({ ok: true, data: snapshot });
          });
          return true;
        }
      }
      sendResponse({ ok: true, data: snapshot });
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
    composingAnchor = null;
    flushPendingInput(true);
    disposed = true;
    win.removeEventListener("pointerdown", onPointerDown, true);
    win.removeEventListener("change", onChange, true);
    win.removeEventListener("compositionstart", onCompositionStart as EventListener, true);
    win.removeEventListener("compositionend", onCompositionEnd as EventListener, true);
    win.removeEventListener("input", onInput, true);
    win.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("submit", onSubmit, true);
    win.removeEventListener("pagehide", onPageHide, true);
    win.removeEventListener("focusout", onFocusOut, true);
    runtimeApi?.onMessage?.removeListener?.(onRuntimeMessage);
    if (hudManualRestoreTimer !== null) {
      clearTimeout(hudManualRestoreTimer);
      hudManualRestoreTimer = null;
    }
    hudCaptureHideDepth = 0;
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
    }
    if (g.__soptapeDispose === dispose) {
      delete g.__soptapeDispose;
    }
  }

  win.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("change", onChange, true);
  win.addEventListener("compositionstart", onCompositionStart as EventListener, true);
  win.addEventListener("compositionend", onCompositionEnd as EventListener, true);
  win.addEventListener("input", onInput, true);
  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("submit", onSubmit, true);
  win.addEventListener("pagehide", onPageHide, true);
  win.addEventListener("focusout", onFocusOut, true);
  runtimeApi?.onMessage?.addListener?.(onRuntimeMessage);

  // Pull initial session configuration immediately
  void (async () => {
    try {
      const res = await runtimeApi?.sendMessage?.({ type: "SOPTAPE_GET_STATE" });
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
    } catch {
      // ignore offline or unmounted runtime
    }
  })();

  return dispose;
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !g.__soptapeSkipAutoMount) {
  if (typeof g.__soptapeDispose === "function") {
    try {
      g.__soptapeDispose();
    } catch {
      // ignore stale cleanup
    }
  }
  g.__soptapeDispose = mountRecorder();
}
