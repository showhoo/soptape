/**
 * SOPTape MV3 Background Coordinator (`src/background/background.ts`).
 *
 * Shared ESM entrypoint for both:
 *  - Firefox 140.0+ MV3 Event Page (`background.scripts`)
 *  - Chromium 120+ MV3 Service Worker (`background.service_worker`)
 *
 * Stores zero ephemeral state in JS globals (persists recording lock in `storage.session`),
 * injects `recorder-content.js` dynamically only during active recording, re-injects early
 * across tab navigations (`loading` + `complete` + `onCreated`), collects live viewport
 * sensitive redaction shields on manual captures, paces `captureVisibleTab`, and keeps
 * toolbar badge + in-page HUD step counts strictly synchronized.
 */
import { openStudioTab } from "../shared/platform.js";
import { sanitizeUrl } from "../shared/sanitize.js";
import type {
  CapturedInteractionPayload,
  RuntimeMessage,
  RuntimeResponse,
  SessionState,
  ViewportShieldSnapshot,
} from "../shared/types.js";
import { createProject, getProject, listSteps, updateProject } from "../storage/idb.js";
import { ORDER_STEP } from "../storage/schema.js";
import {
  getSessionState,
  resetSessionToIdle,
  updateSessionStateAtomic,
} from "../storage/session-state.js";
import { CapturePacer, processCapturedStep } from "./capture-pacer.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;

function getApi(): any {
  return g.chrome ?? g.browser;
}

function getBApi(): any {
  return g.browser ?? g.chrome;
}

const pacer = new CapturePacer();

export function isInjectableUrl(url?: string): boolean {
  return typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"));
}

export async function updateBadgeForState(state: SessionState): Promise<void> {
  const actionApi = getBApi()?.action;
  if (!actionApi?.setBadgeText) return;
  try {
    if (state.status === "recording") {
      const label = state.stepCount > 0 ? String(state.stepCount) : "REC";
      await actionApi.setBadgeText({ text: label });
      await actionApi.setBadgeBackgroundColor?.({ color: "#EF4444" });
    } else if (state.status === "paused") {
      await actionApi.setBadgeText({ text: "II" });
      await actionApi.setBadgeBackgroundColor?.({ color: "#F59E0B" });
    } else {
      await actionApi.setBadgeText({ text: "" });
    }
  } catch {
    // Ignore badge errors during shutdown
  }
}

function broadcastState(state: SessionState, latestStepId?: string): void {
  const msg: RuntimeMessage = {
    type: "SOPTAPE_STATE_BROADCAST",
    state,
    latestStepId,
  };
  void (async () => {
    try {
      await getBApi()?.runtime?.sendMessage?.(msg);
    } catch {
      // No open extension UI pages listening
    }
  })();
}

export async function syncContentScriptInTab(
  tabId: number,
  state: SessionState,
): Promise<boolean> {
  const bApi = getBApi();
  const tabsApi = bApi?.tabs;
  const scriptingApi = bApi?.scripting;
  if (!tabsApi || !scriptingApi) return false;

  try {
    const tab = await tabsApi.get(tabId);
    const candidateUrl = tab?.url || tab?.pendingUrl;
    if (!isInjectableUrl(candidateUrl)) return false;

    let alive = false;
    try {
      const pingRes = await tabsApi.sendMessage(tabId, { type: "SOPTAPE_CONTENT_PING" });
      alive = Boolean(pingRes?.active);
    } catch {
      alive = false;
    }

    if (!alive && (state.status === "recording" || state.status === "paused")) {
      try {
        await scriptingApi.executeScript({
          target: { tabId },
          files: ["recorder-content.js"],
          injectImmediately: true,
        });
      } catch (err) {
        // Fallback if runtime doesn't accept injectImmediately option
        if (err instanceof TypeError) {
          await scriptingApi.executeScript({
            target: { tabId },
            files: ["recorder-content.js"],
          });
        } else {
          throw err;
        }
      }
    }

    if (state.status === "recording" || state.status === "paused") {
      await tabsApi.sendMessage(tabId, {
        type: "SOPTAPE_CONTENT_SYNC",
        status: state.status,
        stepCount: state.stepCount,
        inPageHud: state.inPageHud,
        piiScan: state.piiScan,
        autoRedact: state.autoRedact,
        language: state.language,
        redactionStyle: state.redactionStyle,
      } satisfies RuntimeMessage);
    }
    return true;
  } catch {
    // Ignore tabs where scripting is restricted or frame is still pre-commit
    return false;
  }
}

async function disposeAllTabsInWindow(_windowId: number | null): Promise<void> {
  const tabsApi = getBApi()?.tabs;
  if (!tabsApi?.query) return;
  try {
    // Query across all windows so any injected tab dragged to another window is also disposed cleanly
    const tabs = await tabsApi.query({});
    await Promise.all(
      (tabs as Array<{ id?: number; url?: string; pendingUrl?: string }>).map(async (t) => {
        if (typeof t.id === "number" && isInjectableUrl(t.url || t.pendingUrl)) {
          try {
            await tabsApi.sendMessage(t.id, { type: "SOPTAPE_DISPOSE" });
          } catch {
            // Content script was not injected in this tab
          }
        }
      }),
    );
  } catch {
    // ignore
  }
}

async function resolveActiveTargetTab(
  explicitWindowId?: number,
  explicitTabId?: number,
): Promise<{ windowId: number | null; tabId: number | null; url: string; title: string }> {
  const tabsApi = getBApi()?.tabs;
  if (!tabsApi) {
    return { windowId: explicitWindowId ?? null, tabId: explicitTabId ?? null, url: "", title: "" };
  }
  if (typeof explicitTabId === "number") {
    try {
      const tab = await tabsApi.get(explicitTabId);
      return {
        windowId: tab.windowId ?? explicitWindowId ?? null,
        tabId: tab.id ?? explicitTabId,
        url: tab.url ?? "",
        title: tab.title ?? "",
      };
    } catch {
      // Fall through
    }
  }

  if (typeof tabsApi.query === "function") {
    const queryOpts =
      typeof explicitWindowId === "number"
        ? { active: true, windowId: explicitWindowId }
        : { active: true, lastFocusedWindow: true };
    const activeTabs = await tabsApi.query(queryOpts);
    const picked =
      (activeTabs as Array<{ id?: number; windowId?: number; url?: string; title?: string }>).find(
        (t) => isInjectableUrl(t.url),
      ) ?? activeTabs?.[0];

    if (picked) {
      return {
        windowId: picked.windowId ?? explicitWindowId ?? null,
        tabId: picked.id ?? null,
        url: picked.url ?? "",
        title: picked.title ?? "",
      };
    }
  }

  return {
    windowId: explicitWindowId ?? null,
    tabId: explicitTabId ?? null,
    url: "",
    title: "",
  };
}

export async function collectViewportShieldFromTab(
  tabId: number | null,
  fallbackUrl: string,
  fallbackTitle: string,
  state: SessionState,
): Promise<ViewportShieldSnapshot> {
  const fallback: ViewportShieldSnapshot = {
    viewportWidth: 1280,
    viewportHeight: 800,
    rawUrl: fallbackUrl || "",
    pageTitle: fallbackTitle || "",
    redactions: [],
  };

  if (typeof tabId !== "number" || !isInjectableUrl(fallbackUrl)) {
    return fallback;
  }

  const tabsApi = getBApi()?.tabs;
  if (!tabsApi?.sendMessage) {
    return fallback;
  }

  try {
    await syncContentScriptInTab(tabId, state);
    const res = await tabsApi.sendMessage(tabId, {
      type: "SOPTAPE_COLLECT_VIEWPORT_SHIELD",
      autoRedact: state.autoRedact,
      piiScan: state.piiScan,
      redactionStyle: state.redactionStyle,
    } satisfies RuntimeMessage);

    const snap = res?.data as Partial<ViewportShieldSnapshot> | undefined;
    if (res?.ok && snap) {
      return {
        viewportWidth:
          typeof snap.viewportWidth === "number" && snap.viewportWidth > 0
            ? snap.viewportWidth
            : fallback.viewportWidth,
        viewportHeight:
          typeof snap.viewportHeight === "number" && snap.viewportHeight > 0
            ? snap.viewportHeight
            : fallback.viewportHeight,
        rawUrl: typeof snap.rawUrl === "string" && snap.rawUrl ? snap.rawUrl : fallback.rawUrl,
        pageTitle:
          typeof snap.pageTitle === "string" && snap.pageTitle
            ? snap.pageTitle
            : fallback.pageTitle,
        redactions: Array.isArray(snap.redactions) ? snap.redactions : [],
      };
    }
  } catch {
    // Restricted browser domain (e.g. Web Store / internal pages) -> fall back safely
  }

  return fallback;
}

async function handleStartRecording(
  msg: Extract<RuntimeMessage, { type: "SOPTAPE_START_RECORDING" }>,
): Promise<RuntimeResponse> {
  // Atomically check idle & claim `arming` inside the session mutex so rapid double-clicks
  // or concurrent shortcut + button presses never throw `Invalid recording state transition`.
  let acquired = false;
  const armed = await updateSessionStateAtomic((prev) => {
    if (prev.status !== "idle") {
      return prev;
    }
    acquired = true;
    return {
      ...prev,
      status: "arming",
      language: msg.language ?? prev.language,
      autoRedact: msg.autoRedact ?? prev.autoRedact,
      piiScan: msg.piiScan ?? prev.piiScan,
      inPageHud: msg.inPageHud ?? prev.inPageHud,
    };
  });

  if (!acquired) {
    return { ok: false, state: armed, error: `Already ${armed.status}` };
  }

  try {
    const target = await resolveActiveTargetTab(msg.windowId, msg.tabId);
    const startOrigin = target.url ? sanitizeUrl(target.url) : "";
    const lang = msg.language ?? armed.language;

    let defaultTitle = msg.title?.trim() || "";
    if (!defaultTitle) {
      const cleanTabTitle = target.title?.trim().slice(0, 56);
      defaultTitle = cleanTabTitle
        ? lang === "zh-CN"
          ? `${cleanTabTitle} 操作指南`
          : `${cleanTabTitle} — SOP Guide`
        : lang === "zh-CN"
          ? `SOP 操作指南 ${new Date().toLocaleDateString("zh-CN")}`
          : `SOP Guide ${new Date().toISOString().slice(0, 10)}`;
    }

    const project = await createProject({
      title: defaultTitle,
      language: lang,
      startOrigin,
      redactionDefaultStyle: armed.redactionStyle,
      autoZoomDefault: armed.autoZoom,
    });

    const recordingState = await updateSessionStateAtomic((prev) => ({
      ...prev,
      status: "recording",
      projectId: project.id,
      windowId: target.windowId,
      tabId: target.tabId,
      stepCount: 0,
      nextOrder: ORDER_STEP,
      startedAt: Date.now(),
    }));

    await updateBadgeForState(recordingState);
    if (typeof target.tabId === "number") {
      await syncContentScriptInTab(target.tabId, recordingState);
    }
    broadcastState(recordingState);
    return { ok: true, state: recordingState, data: { projectId: project.id } };
  } catch (err) {
    const reset = await resetSessionToIdle();
    await updateBadgeForState(reset);
    broadcastState(reset);
    return {
      ok: false,
      state: reset,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function handlePauseOrResume(pause: boolean): Promise<RuntimeResponse> {
  let transitioned = false;
  const next = await updateSessionStateAtomic((prev) => {
    if (pause && prev.status !== "recording") return prev;
    if (!pause && prev.status !== "paused") return prev;
    transitioned = true;
    return {
      ...prev,
      status: pause ? "paused" : "recording",
    };
  });

  if (!transitioned) {
    return {
      ok: false,
      state: next,
      error: pause ? "Not currently recording" : "Not currently paused",
    };
  }

  await updateBadgeForState(next);
  if (typeof next.tabId === "number") {
    await syncContentScriptInTab(next.tabId, next);
  }
  broadcastState(next);
  return { ok: true, state: next };
}

async function handleFinishRecording(openStudio = true): Promise<RuntimeResponse> {
  let acquired = false;
  let finishedProjectId: string | null = null;
  let targetWindowId: number | null = null;

  const finishing = await updateSessionStateAtomic((prev) => {
    if (prev.status !== "recording" && prev.status !== "paused") {
      return prev;
    }
    acquired = true;
    finishedProjectId = prev.projectId;
    targetWindowId = prev.windowId;
    return {
      ...prev,
      status: "finishing",
    };
  });

  if (!acquired) {
    return { ok: true, state: finishing };
  }

  try {
    // Wait for any in-flight screenshot capture to land in IndexedDB
    await pacer.flush();
    await disposeAllTabsInWindow(targetWindowId);
  } finally {
    const idleState = await resetSessionToIdle();
    await updateBadgeForState(idleState);
    broadcastState(idleState);
    if (openStudio && finishedProjectId) {
      await openStudioTab(finishedProjectId);
    }
  }

  const finalState = await getSessionState();
  return { ok: true, state: finalState, data: { projectId: finishedProjectId } };
}

async function handleRecordedInteraction(
  payload: CapturedInteractionPayload,
  senderTabId?: number,
  senderWindowId?: number,
): Promise<RuntimeResponse> {
  const stateSnapshot = await getSessionState();
  if (stateSnapshot.status !== "recording" || !stateSnapshot.projectId) {
    return { ok: false, state: stateSnapshot, error: "Recording inactive" };
  }

  const tabId = senderTabId ?? stateSnapshot.tabId ?? 0;
  if (pacer.isDuplicateBurst(tabId, payload.targetSignature)) {
    return { ok: true, state: stateSnapshot };
  }

  let createdStepId: string | undefined;
  await pacer.enqueueCapture(async () => {
    const live = await getSessionState();
    if (
      (live.status !== "recording" && live.status !== "finishing") ||
      !live.projectId
    ) {
      return;
    }

    const nextStepNumber = live.stepCount + 1;
    const stepOrder = live.nextOrder;
    const effectiveSession: SessionState =
      typeof senderWindowId === "number"
        ? { ...live, windowId: senderWindowId }
        : live;

    const step = await processCapturedStep({
      session: effectiveSession,
      payload,
      stepOrder,
      stepNumber: nextStepNumber,
    });
    if (!step) {
      await handleSyncProjectCount(live.projectId);
      return;
    }
    createdStepId = step.id;

    const updated = await updateSessionStateAtomic((prev) => {
      if (!prev.projectId || prev.projectId !== live.projectId) return prev;
      return {
        ...prev,
        stepCount: prev.stepCount + 1,
        nextOrder: prev.nextOrder + ORDER_STEP,
      };
    });

    await updateBadgeForState(updated);
    if (typeof tabId === "number" && tabId > 0 && updated.status === "recording") {
      await syncContentScriptInTab(tabId, updated);
    }
    broadcastState(updated, createdStepId);
  });

  const latest = await getSessionState();
  return { ok: true, state: latest, data: { stepId: createdStepId } };
}

export async function handleManualCapture(noteTitle?: string): Promise<RuntimeResponse> {
  const state = await getSessionState();
  if (state.status !== "recording" && state.status !== "paused") {
    return { ok: false, state, error: "Start recording first to capture a step" };
  }

  // Prefer the active visible tab in the recorded window (matching captureVisibleTab!)
  let target = await resolveActiveTargetTab(state.windowId ?? undefined);
  if (target.tabId === null && typeof state.tabId === "number") {
    target = await resolveActiveTargetTab(state.windowId ?? undefined, state.tabId);
  }

  const shield = await collectViewportShieldFromTab(
    target.tabId,
    target.url,
    target.title,
    state,
  );

  // Allow manual capture even while paused, with full sensitive DOM & PII redactions!
  const payload: CapturedInteractionPayload = {
    actionKind: noteTitle ? "manual_note" : "navigate",
    targetLabel: noteTitle || shield.pageTitle || target.title || "Current View",
    isSensitiveTarget: false,
    targetSignature: `manual:${Date.now()}`,
    rawUrl: shield.rawUrl || target.url || "",
    pageTitle: shield.pageTitle || target.title || "",
    viewportWidth: shield.viewportWidth,
    viewportHeight: shield.viewportHeight,
    redactions: shield.redactions,
    clientTimestamp: Date.now(),
  };

  let createdStepId: string | undefined;
  await pacer.enqueueCapture(async () => {
    const live = await getSessionState();
    if (!live.projectId) return;
    const step = await processCapturedStep({
      session: live,
      payload,
      stepOrder: live.nextOrder,
      stepNumber: live.stepCount + 1,
    });
    if (!step) {
      await handleSyncProjectCount(live.projectId);
      return;
    }
    createdStepId = step.id;
    const updated = await updateSessionStateAtomic((prev) => {
      if (!prev.projectId || prev.projectId !== live.projectId) return prev;
      return {
        ...prev,
        tabId: target.tabId ?? prev.tabId,
        stepCount: prev.stepCount + 1,
        nextOrder: prev.nextOrder + ORDER_STEP,
      };
    });
    await updateBadgeForState(updated);
    if (typeof target.tabId === "number") {
      await syncContentScriptInTab(target.tabId, updated);
    }
    broadcastState(updated, createdStepId);
  });

  return { ok: true, state: await getSessionState(), data: { stepId: createdStepId } };
}

export async function handleSyncProjectCount(projectId?: string): Promise<RuntimeResponse> {
  const current = await getSessionState();
  if (!current.projectId) {
    return { ok: true, state: current };
  }
  if (projectId && current.projectId !== projectId) {
    return { ok: true, state: current };
  }

  const proj = await getProject(current.projectId);
  if (!proj) {
    // Active recorded project was deleted in Sidebar or Studio -> stop recording cleanly
    await disposeAllTabsInWindow(current.windowId);
    const idleState = await resetSessionToIdle();
    await updateBadgeForState(idleState);
    broadcastState(idleState);
    return { ok: true, state: idleState, data: { stepCount: 0 } };
  }

  const steps = await listSteps(current.projectId);
  const actualCount = steps.length;
  const maxOrder = steps.reduce(
    (max, s) => Math.max(max, Number.isFinite(s.order) ? s.order : 0),
    0,
  );
  const nextOrder = Math.max(ORDER_STEP, maxOrder + ORDER_STEP);

  if (proj.stepCount !== actualCount) {
    await updateProject(proj.id, { stepCount: actualCount });
  }

  const updated = await updateSessionStateAtomic((prev) => {
    if (prev.projectId !== proj.id) return prev;
    return {
      ...prev,
      stepCount: actualCount,
      nextOrder,
    };
  });

  await updateBadgeForState(updated);
  if (
    typeof updated.tabId === "number" &&
    (updated.status === "recording" || updated.status === "paused")
  ) {
    await syncContentScriptInTab(updated.tabId, updated);
  }
  broadcastState(updated);

  return { ok: true, state: updated, data: { stepCount: actualCount } };
}

async function handleUpdateSettings(
  patch: Extract<RuntimeMessage, { type: "SOPTAPE_UPDATE_SETTINGS" }>["patch"],
): Promise<RuntimeResponse> {
  const next = await updateSessionStateAtomic((prev) => ({
    ...prev,
    ...patch,
  }));
  if (next.projectId && (patch.language || patch.redactionStyle || patch.autoZoom !== undefined)) {
    const proj = await getProject(next.projectId);
    if (proj) {
      await updateProject(proj.id, {
        language: patch.language ?? proj.language,
        redactionDefaultStyle: patch.redactionStyle ?? proj.redactionDefaultStyle,
        autoZoomDefault: patch.autoZoom ?? proj.autoZoomDefault,
      });
    }
  }
  if (
    typeof next.tabId === "number" &&
    (next.status === "recording" || next.status === "paused")
  ) {
    await syncContentScriptInTab(next.tabId, next);
  }
  broadcastState(next);
  return { ok: true, state: next };
}

export async function dispatchRuntimeMessage(
  msg: RuntimeMessage,
  sender: { tab?: { id?: number; windowId?: number } } = {},
): Promise<RuntimeResponse> {
  switch (msg?.type) {
    case "SOPTAPE_GET_STATE":
      return { ok: true, state: await getSessionState() };

    case "SOPTAPE_START_RECORDING":
      return handleStartRecording(msg);

    case "SOPTAPE_PAUSE_RECORDING":
      return handlePauseOrResume(true);

    case "SOPTAPE_RESUME_RECORDING":
      return handlePauseOrResume(false);

    case "SOPTAPE_FINISH_RECORDING":
      return handleFinishRecording(msg.openStudio !== false);

    case "SOPTAPE_UPDATE_SETTINGS":
      return handleUpdateSettings(msg.patch);

    case "SOPTAPE_MANUAL_CAPTURE":
      return handleManualCapture(msg.noteTitle);

    case "SOPTAPE_SYNC_PROJECT_COUNT":
      return handleSyncProjectCount(msg.projectId);

    case "SOPTAPE_RECORDED_EVENT":
      return handleRecordedInteraction(msg.payload, sender?.tab?.id, sender?.tab?.windowId);

    default:
      return { ok: true };
  }
}

// Register top-level MV3 listeners synchronously
const bootApi = getApi();

if (bootApi?.runtime?.onInstalled) {
  bootApi.runtime.onInstalled.addListener(() => {
    void (async () => {
      const state = await getSessionState();
      await updateBadgeForState(state);
    })();
  });
}

if (bootApi?.runtime?.onStartup) {
  bootApi.runtime.onStartup.addListener(() => {
    void (async () => {
      const idle = await resetSessionToIdle();
      await updateBadgeForState(idle);
    })();
  });
}

if (bootApi?.runtime?.onMessage) {
  bootApi.runtime.onMessage.addListener(
    (
      msg: RuntimeMessage,
      sender: { tab?: { id?: number } },
      sendResponse: (res: RuntimeResponse) => void,
    ) => {
      if (!msg || typeof msg.type !== "string" || msg.type === "SOPTAPE_STATE_BROADCAST") {
        return false;
      }
      const safeSendResponse = (res: RuntimeResponse): void => {
        try {
          sendResponse(res);
        } catch {
          // Message channel closed before async response completed
        }
      };
      void (async () => {
        try {
          const response = await dispatchRuntimeMessage(msg, sender);
          safeSendResponse(response);
        } catch (err) {
          safeSendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    },
  );
}

if (bootApi?.tabs?.onUpdated) {
  bootApi.tabs.onUpdated.addListener(
    (
      tabId: number,
      changeInfo: { status?: string; url?: string },
      tab: { windowId?: number; url?: string; pendingUrl?: string },
    ) => {
      if (
        changeInfo.status !== "loading" &&
        changeInfo.status !== "complete" &&
        !changeInfo.url
      ) {
        return;
      }
      void (async () => {
        const state = await getSessionState();
        if (state.status !== "recording" && state.status !== "paused") return;
        if (typeof state.windowId === "number" && tab.windowId !== state.windowId) return;
        const targetUrl = changeInfo.url || tab.url || tab.pendingUrl;
        if (!isInjectableUrl(targetUrl)) return;

        // Inject as early as "loading" so interactive ERP pages never miss fast clicks,
        // and re-verify on "complete" (plus a short retry if "loading" was pre-commit).
        const ok = await syncContentScriptInTab(tabId, state);
        if (!ok && changeInfo.status === "loading") {
          setTimeout(() => {
            void (async () => {
              const latest = await getSessionState();
              if (latest.status === "recording" || latest.status === "paused") {
                await syncContentScriptInTab(tabId, latest);
              }
            })();
          }, 180);
        }
      })();
    },
  );
}

if (bootApi?.tabs?.onCreated) {
  bootApi.tabs.onCreated.addListener(
    (tab: { id?: number; windowId?: number; active?: boolean; url?: string; pendingUrl?: string }) => {
      if (typeof tab.id !== "number") return;
      const newTabId = tab.id;
      void (async () => {
        let state = await getSessionState();
        if (state.status !== "recording" && state.status !== "paused") return;
        if (typeof state.windowId === "number" && tab.windowId !== state.windowId) return;

        if (tab.active) {
          state = await updateSessionStateAtomic((prev) => ({
            ...prev,
            tabId: newTabId,
          }));
        }
        if (isInjectableUrl(tab.url || tab.pendingUrl)) {
          await syncContentScriptInTab(newTabId, state);
        }
      })();
    },
  );
}

if (bootApi?.tabs?.onActivated) {
  bootApi.tabs.onActivated.addListener((activeInfo: { tabId: number; windowId: number }) => {
    void (async () => {
      const state = await getSessionState();
      if (state.status !== "recording" && state.status !== "paused") return;
      if (typeof state.windowId === "number" && activeInfo.windowId !== state.windowId) return;
      const updated = await updateSessionStateAtomic((prev) => ({
        ...prev,
        windowId: prev.windowId ?? activeInfo.windowId,
        tabId: activeInfo.tabId,
      }));
      await syncContentScriptInTab(activeInfo.tabId, updated);
    })();
  });
}

if (bootApi?.commands?.onCommand) {
  bootApi.commands.onCommand.addListener((command: string) => {
    void (async () => {
      if (command === "toggle-recording") {
        const state = await getSessionState();
        if (state.status === "idle") {
          await handleStartRecording({ type: "SOPTAPE_START_RECORDING" });
        } else if (state.status === "recording" || state.status === "paused") {
          await handleFinishRecording(true);
        }
      } else if (command === "capture-manual-step") {
        await handleManualCapture();
      }
    })();
  });
}
