import assert from "node:assert/strict";
import test from "node:test";
import {
  collectViewportShieldFromTab,
  dispatchRuntimeMessage,
  syncContentScriptInTab,
} from "../src/background/background.js";
import { mountRecorder } from "../src/content/recorder-content.js";
import type { CapturedInteractionPayload, RuntimeMessage } from "../src/shared/types.js";
import {
  deleteProjectCascade,
  deleteStepCascade,
  getProject,
  listSteps,
  resetMemoryDbForTests,
} from "../src/storage/idb.js";
import { resetSessionToIdle } from "../src/storage/session-state.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createZeroKeylogMockInput(opts: {
  tag?: string;
  id?: string;
  attrs?: Record<string, string>;
  rect?: { left: number; top: number; width: number; height: number };
}) {
  const attrs: Record<string, string> = { ...(opts.attrs ?? {}) };
  if (opts.id) attrs.id = opts.id;
  const r = opts.rect ?? { left: 120, top: 200, width: 240, height: 36 };

  const el: Record<string, any> = {
    tagName: (opts.tag ?? "INPUT").toUpperCase(),
    id: opts.id ?? "",
    parentElement: null,
    previousElementSibling: null,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name]! : null;
    },
    getBoundingClientRect() {
      return {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        right: r.left + r.width,
        bottom: r.top + r.height,
      };
    },
    closest(selector: string) {
      if (selector.includes("[data-soptape-ignore]")) return null;
      return el;
    },
    querySelector() {
      return null;
    },
  };

  // STRICT ZERO-KEYLOGGING TRAP: Any read of `.value` throws immediately!
  Object.defineProperty(el, "value", {
    get() {
      throw new Error("ZERO-KEYLOGGING VIOLATION: element.value was accessed!");
    },
  });

  return el;
}

function createRecorderHarness(opts?: {
  debounceMs?: number;
  sensitiveElements?: any[];
}) {
  const listeners = new Map<string, Set<(ev: any) => void>>();
  const recordedPayloads: CapturedInteractionPayload[] = [];
  let runtimeMessageHandler:
    | ((msg: RuntimeMessage, sender: unknown, sendResponse: (res: any) => void) => void)
    | null = null;

  const mockWin: any = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { href: "https://erp.example.com/customers/new?token=secret123" },
    getComputedStyle() {
      return { display: "block", visibility: "visible", opacity: "1" };
    },
    addEventListener(type: string, fn: (ev: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: Record<string, any>) {
      const fns = Array.from(listeners.get(type) ?? []);
      for (const fn of fns) {
        fn({ type, ...ev });
      }
    },
  };

  const mockDoc: any = {
    title: "New Customer — ERP",
    defaultView: mockWin,
    documentElement: { clientWidth: 1440, clientHeight: 900 },
    body: null,
    activeElement: null,
    getElementById() {
      return null;
    },
    querySelectorAll() {
      return opts?.sensitiveElements ?? [];
    },
  };

  const mockRuntime: any = {
    onMessage: {
      addListener(fn: any) {
        runtimeMessageHandler = fn;
      },
      removeListener(fn: any) {
        if (runtimeMessageHandler === fn) runtimeMessageHandler = null;
      },
    },
    async sendMessage(msg: RuntimeMessage) {
      if (msg.type === "SOPTAPE_RECORDED_EVENT") {
        recordedPayloads.push(msg.payload);
      }
      return { ok: true };
    },
  };

  const dispose = mountRecorder({
    win: mockWin,
    doc: mockDoc,
    runtime: mockRuntime,
    inputDebounceMs: opts?.debounceMs ?? 25,
  });

  return {
    mockWin,
    mockDoc,
    recordedPayloads,
    dispose,
    sendToContent(msg: RuntimeMessage): Promise<any> {
      return new Promise((resolve) => {
        if (!runtimeMessageHandler) {
          resolve(undefined);
          return;
        }
        runtimeMessageHandler(msg, {}, resolve);
      });
    },
  };
}

test("CJK IME composition, mouse paste, and autofill record input steps with strict zero-keylogging", async () => {
  const harness = createRecorderHarness({ debounceMs: 30 });
  try {
    const zhInput = createZeroKeylogMockInput({
      id: "customer-name",
      attrs: { type: "text", "aria-label": "客户名称" },
    });

    const trapEventData = (evObj: Record<string, any>) => {
      Object.defineProperty(evObj, "data", {
        get() {
          throw new Error("ZERO-KEYLOGGING VIOLATION: event.data was accessed!");
        },
      });
      return evObj;
    };

    // 1. CJK IME typing: compositionstart -> phonetic Process keys -> Enter while isComposing -> compositionend
    harness.mockWin.dispatch("pointerdown", {
      button: 0,
      clientX: 180,
      clientY: 215,
      target: zhInput,
    });
    harness.mockWin.dispatch("compositionstart", trapEventData({ target: zhInput }));
    harness.mockWin.dispatch(
      "keydown",
      trapEventData({ key: "Process", keyCode: 229, isComposing: true, target: zhInput }),
    );
    harness.mockWin.dispatch(
      "input",
      trapEventData({ isComposing: true, target: zhInput }),
    );
    // Pressing Enter or Escape inside IME candidate popup while isComposing MUST NOT emit shortcut!
    harness.mockWin.dispatch("keydown", {
      key: "Enter",
      isComposing: true,
      target: zhInput,
    });
    harness.mockWin.dispatch("keydown", {
      key: "Escape",
      isComposing: true,
      target: zhInput,
    });
    assert.equal(
      harness.recordedPayloads.length,
      0,
      "Must not emit shortcut or premature input step while CJK IME composition is active",
    );

    // Wait longer than debounceMs while still composing -> timer must defer until compositionend
    await sleep(45);
    assert.equal(
      harness.recordedPayloads.length,
      0,
      "Must hold input step while user pauses to pick CJK IME candidate",
    );

    harness.mockWin.dispatch("compositionend", trapEventData({ target: zhInput }));
    await sleep(50);

    assert.equal(harness.recordedPayloads.length, 1);
    assert.equal(harness.recordedPayloads[0]!.actionKind, "input_text");
    assert.equal(harness.recordedPayloads[0]!.targetLabel, "客户名称");

    // 2. Context-menu mouse paste / browser autofill on password field (fires `input` with zero `keydown`)
    const pwdInput = createZeroKeylogMockInput({
      id: "api-secret",
      attrs: { type: "password", "aria-label": "API Password" },
    });
    harness.mockWin.dispatch("input", trapEventData({ isComposing: false, target: pwdInput }));
    await sleep(50);

    assert.equal(harness.recordedPayloads.length, 2);
    assert.equal(harness.recordedPayloads[1]!.actionKind, "input_sensitive");
    assert.equal(harness.recordedPayloads[1]!.targetLabel, "API Password");
    assert.equal(harness.recordedPayloads[1]!.isSensitiveTarget, true);
    assert.ok(
      harness.recordedPayloads[1]!.redactions.length >= 1,
      "Autofilled sensitive input must include capture-time redaction rect",
    );

    // 3. Ctrl+V keyboard paste inside text control must schedule input_text, NOT noisy Ctrl+V shortcut
    harness.mockWin.dispatch("keydown", {
      key: "v",
      ctrlKey: true,
      isComposing: false,
      target: zhInput,
    });
    harness.mockWin.dispatch("input", trapEventData({ isComposing: false, target: zhInput }));
    await sleep(50);

    assert.equal(harness.recordedPayloads.length, 3);
    assert.equal(harness.recordedPayloads[2]!.actionKind, "input_text");
  } finally {
    harness.dispose();
  }
});

test("Enter, form submit, and pagehide flush pending input cleanly without double-capturing", () => {
  const harness = createRecorderHarness({ debounceMs: 500 });
  try {
    const searchInput = createZeroKeylogMockInput({
      id: "order-query",
      attrs: { type: "search", "aria-label": "Search Orders" },
    });

    // User types (or pastes) in search input, then immediately presses Enter (which fires submit + pagehide)
    harness.mockWin.dispatch("input", { target: searchInput, isComposing: false });
    harness.mockWin.dispatch("keydown", {
      key: "Enter",
      isComposing: false,
      target: searchInput,
    });
    harness.mockWin.dispatch("submit", { target: searchInput });
    harness.mockWin.dispatch("pagehide", {});

    // Exactly ONE step (`input_text`) must be emitted — NOT two back-to-back input_text + Enter captures!
    assert.equal(harness.recordedPayloads.length, 1);
    assert.equal(harness.recordedPayloads[0]!.actionKind, "input_text");
    assert.equal(harness.recordedPayloads[0]!.targetLabel, "Search Orders");

    // If an input auto-submits via JS on 6-digit OTP input + pagehide (without Enter), pagehide flushes it synchronously
    const otpInput = createZeroKeylogMockInput({
      id: "otp-code",
      attrs: { type: "text", autocomplete: "one-time-code", "aria-label": "OTP Code" },
    });
    harness.mockWin.dispatch("input", { target: otpInput, isComposing: false });
    harness.mockWin.dispatch("pagehide", {});

    assert.equal(harness.recordedPayloads.length, 2);
    assert.equal(harness.recordedPayloads[1]!.actionKind, "input_sensitive");
  } finally {
    harness.dispose();
  }
});

test("SOPTAPE_COLLECT_VIEWPORT_SHIELD and Manual Capture apply sensitive DOM redactions instead of empty redactions", async () => {
  resetMemoryDbForTests();
  await resetSessionToIdle();

  const pwdEl = createZeroKeylogMockInput({
    id: "login-pwd",
    attrs: { type: "password", name: "password" },
    rect: { left: 288, top: 360, width: 360, height: 45 },
  });

  const harness = createRecorderHarness({ sensitiveElements: [pwdEl] });
  const g = globalThis as Record<string, any>;
  const prevChrome = g.chrome;
  const prevBrowser = g.browser;

  const badgeHistory: string[] = [];
  let injectedCount = 0;

  // Tiny valid 1x1 PNG data URL for captureVisibleTab mock
  const mockPngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";

  g.browser = undefined;
  g.chrome = {
    action: {
      async setBadgeText(details: { text: string }) {
        badgeHistory.push(details.text);
      },
      async setBadgeBackgroundColor() {},
    },
    scripting: {
      async executeScript() {
        injectedCount++;
      },
    },
    tabs: {
      async get(tabId: number) {
        return {
          id: tabId,
          windowId: 7,
          active: true,
          url: "https://erp.example.com/login?api_key=demo_fixture_key_999",
          title: "ERP Login",
        };
      },
      async query() {
        return [
          {
            id: 42,
            windowId: 7,
            active: true,
            url: "https://erp.example.com/login?api_key=demo_fixture_key_999",
            title: "ERP Login",
          },
        ];
      },
      async sendMessage(_tabId: number, msg: RuntimeMessage) {
        return harness.sendToContent(msg);
      },
      async captureVisibleTab() {
        return mockPngDataUrl;
      },
    },
    runtime: {
      async sendMessage() {
        return { ok: true };
      },
    },
  };

  try {
    const startRes = await dispatchRuntimeMessage({
      type: "SOPTAPE_START_RECORDING",
      windowId: 7,
      tabId: 42,
      language: "en",
    });
    assert.equal(startRes.ok, true);
    const projectId = (startRes.data as { projectId: string }).projectId;

    // Trigger Manual Capture (Alt+Shift+S / Sidebar Capture Step)
    const manualRes = await dispatchRuntimeMessage({
      type: "SOPTAPE_MANUAL_CAPTURE",
    });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.state?.stepCount, 1);

    const steps = await listSteps(projectId);
    assert.equal(steps.length, 1);
    const captured = steps[0]!;
    assert.equal(captured.viewportWidth, 1440);
    assert.equal(captured.viewportHeight, 900);
    assert.equal(captured.sanitizedUrl, "https://erp.example.com/customers/new?token=[REDACTED]");
    assert.equal(
      captured.redactions.length,
      1,
      "Manual capture MUST collect password redaction rect from content shield!",
    );
    assert.equal(captured.redactions[0]!.reason, "password");
    assert.ok(injectedCount >= 0);

    // Wait 540ms for capture pacer, then capture a second step, delete step 1,
    // and verify SOPTAPE_SYNC_PROJECT_COUNT syncs badge & session stepCount
    await sleep(540);
    await dispatchRuntimeMessage({
      type: "SOPTAPE_MANUAL_CAPTURE",
      noteTitle: "Checkpoint 2",
    });
    assert.equal((await listSteps(projectId)).length, 2);
    assert.equal(badgeHistory.at(-1), "2");

    await deleteStepCascade(captured.id);
    const syncRes = await dispatchRuntimeMessage({
      type: "SOPTAPE_SYNC_PROJECT_COUNT",
      projectId,
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.state?.stepCount, 1);
    assert.equal(badgeHistory.at(-1), "1");
    assert.equal((await getProject(projectId))?.stepCount, 1);

    // Deleting the active project itself while recording must cleanly stop & clear badge
    await deleteProjectCascade(projectId);
    const afterProjDel = await dispatchRuntimeMessage({
      type: "SOPTAPE_SYNC_PROJECT_COUNT",
      projectId,
    });
    assert.equal(afterProjDel.state?.status, "idle");
    assert.equal(badgeHistory.at(-1), "");
  } finally {
    harness.dispose();
    await resetSessionToIdle();
    g.chrome = prevChrome;
    g.browser = prevBrowser;
  }
});

test("Early-page syncContentScriptInTab passes injectImmediately and collectViewportShieldFromTab degrades safely on restricted URLs", async () => {
  const g = globalThis as Record<string, any>;
  const prevChrome = g.chrome;
  const prevBrowser = g.browser;
  const executeCalls: any[] = [];

  g.browser = undefined;
  g.chrome = {
    scripting: {
      async executeScript(opts: any) {
        executeCalls.push(opts);
      },
    },
    tabs: {
      async get(tabId: number) {
        if (tabId === 99) {
          return { id: 99, url: "chrome://settings", title: "Settings" };
        }
        return { id: tabId, pendingUrl: "https://erp.example.com/slow-dashboard", title: "ERP" };
      },
      async sendMessage(_tabId: number, msg: RuntimeMessage) {
        if (msg.type === "SOPTAPE_CONTENT_PING") {
          throw new Error("Receiving end does not exist");
        }
        return { ok: true };
      },
    },
  };

  try {
    const mockState: any = {
      status: "recording",
      projectId: "p-early",
      windowId: 1,
      tabId: 10,
      stepCount: 0,
      nextOrder: 1000,
      startedAt: 1,
      updatedAt: 1,
      autoRedact: true,
      piiScan: true,
      inPageHud: false,
      language: "en",
      redactionStyle: "pixelate",
      autoZoom: false,
    };

    // Tab in early "loading" state with pendingUrl (url not yet committed) gets injected immediately
    const injected = await syncContentScriptInTab(10, mockState);
    assert.equal(injected, true);
    assert.equal(executeCalls.length, 1);
    assert.equal(executeCalls[0]!.injectImmediately, true);

    // Restricted chrome:// tab returns false without throwing and falls back cleanly on manual capture shield
    const restrictedOk = await syncContentScriptInTab(99, mockState);
    assert.equal(restrictedOk, false);
    const fallbackShield = await collectViewportShieldFromTab(
      99,
      "chrome://settings",
      "Settings",
      mockState,
    );
    assert.equal(fallbackShield.viewportWidth, 1280);
    assert.equal(fallbackShield.viewportHeight, 800);
    assert.deepEqual(fallbackShield.redactions, []);
  } finally {
    g.chrome = prevChrome;
    g.browser = prevBrowser;
  }
});
