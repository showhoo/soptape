/**
 * SOPTape MV3 Background Coordinator (`src/background/background.ts`).
 *
 * Shared ESM entrypoint for both:
 *  - Firefox 140.0+ MV3 Event Page (`background.scripts`)
 *  - Chromium 120+ MV3 Service Worker (`background.service_worker`)
 *
 * Stores zero ephemeral state in JS globals (persists recording lock in `storage.session`),
 * injects `recorder-content.js` dynamically only during active recording, re-injects across
 * tab navigations, paces `captureVisibleTab`, and updates the extension badge.
 */
import { openStudioTab } from "../shared/platform.js";
import { sanitizeUrl } from "../shared/sanitize.js";
import type {
  CapturedInteractionPayload,
  RuntimeMessage,
  RuntimeResponse,
  SessionState,
} from "../shared/types.js";
import { createProject, getProject, updateProject } from "../storage/idb.js";
import { ORDER_STEP } from "../storage/schema.js";
import {
  getSessionState,
  resetSessionToIdle,
  updateSessionStateAtomic,
} from "../storage/session-state.js";
import { CapturePacer, processCapturedStep } from "./capture-pacer.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;
const api: any = g.chrome ?? g.browser;
const bApi: any = g.browser ?? g.chrome;

const pacer = new CapturePacer();

function isInjectableUrl(url?: string): boolean {
  return typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"));
}

async function updateBadgeForState(state: SessionState): Promise<void> {
  const actionApi = bApi?.action;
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
  try {
    bApi?.runtime?.sendMessage?.(msg)?.catch?.(() => undefined);
  } catch {
    // No open extension UI pages listening
  }
}

async function syncContentScriptInTab(tabId: number, state: SessionState): Promise<void> {
  const tabsApi = bApi?.tabs;
  const scriptingApi = bApi?.scripting;
  if (!tabsApi || !scriptingApi) return;

  try {
    const tab = await tabsApi.get(tabId);
    if (!isInjectableUrl(tab?.url)) return;

    let alive = false;
    try {
      const pingRes = await tabsApi.sendMessage(tabId, { type: "SOPTAPE_CONTENT_PING" });
      alive = Boolean(pingRes?.active);
    } catch {
      alive = false;
    }

    if (!alive && (state.status === "recording" || state.status === "paused")) {
      await scriptingApi.executeScript({
        target: { tabId },
        files: ["recorder-content.js"],
      });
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
  } catch {
    // Ignore tabs where scripting is restricted (e.g. browser webstore domain)
  }
}

async function disposeAllTabsInWindow(windowId: number | null): Promise<void> {
  const tabsApi = bApi?.tabs;
  if (!tabsApi?.query) return;
  try {
    const query = typeof windowId === "number" ? { windowId } : {};
    const tabs = await tabsApi.query(query);
    await Promise.all(
      (tabs as Array<{ id?: number; url?: string }>).map(async (t) => {
        if (typeof t.id === "number" && isInjectableUrl(t.url)) {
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
  const tabsApi = bApi?.tabs;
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

  const queryOpts =
    typeof explicitWindowId === "number"
      ? { active: true, windowId: explicitWindowId }
      : { active: true, lastFocusedWindow: true };
  const activeTabs = await tabsApi.query(queryOpts);
  const picked =
    (activeTabs as Array<{ id?: number; windowId?: number; url?: string; title?: string }>).find(
      (t) => isInjectableUrl(t.url),
    ) ?? activeTabs?.[0];

  return {
    windowId: picked?.windowId ?? explicitWindowId ?? null,
    tabId: picked?.id ?? null,
    url: picked?.url ?? "",
    title: picked?.title ?? "",
  };
}

async function handleStartRecording(
  msg: Extract<RuntimeMessage, { type: "SOPTAPE_START_RECORDING" }>,
): Promise<RuntimeResponse> {
  const current = await getSessionState();
  if (current.status !== "idle") {
    return { ok: false, state: current, error: `Already ${current.status}` };
  }

  // Transition idle -> arming atomically to block double-clicks
  await updateSessionStateAtomic((prev) => ({
    ...prev,
    status: "arming",
    language: msg.language ?? prev.language,
    autoRedact: msg.autoRedact ?? prev.autoRedact,
    piiScan: msg.piiScan ?? prev.piiScan,
    inPageHud: msg.inPageHud ?? prev.inPageHud,
  }));

  try {
    const target = await resolveActiveTargetTab(msg.windowId, msg.tabId);
    const startOrigin = target.url ? sanitizeUrl(target.url) : "";
    const lang = msg.language ?? current.language;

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
      redactionDefaultStyle: current.redactionStyle,
      autoZoomDefault: current.autoZoom,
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
  const current = await getSessionState();
  if (pause && current.status !== "recording") {
    return { ok: false, state: current, error: "Not currently recording" };
  }
  if (!pause && current.status !== "paused") {
    return { ok: false, state: current, error: "Not currently paused" };
  }

  const next = await updateSessionStateAtomic((prev) => ({
    ...prev,
    status: pause ? "paused" : "recording",
  }));
  await updateBadgeForState(next);
  if (typeof next.tabId === "number") {
    await syncContentScriptInTab(next.tabId, next);
  }
  broadcastState(next);
  return { ok: true, state: next };
}

async function handleFinishRecording(openStudio = true): Promise<RuntimeResponse> {
  const current = await getSessionState();
  if (current.status !== "recording" && current.status !== "paused") {
    return { ok: true, state: current };
  }

  const finishedProjectId = current.projectId;
  const targetWindowId = current.windowId;

  await updateSessionStateAtomic((prev) => ({
    ...prev,
    status: "finishing",
  }));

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

    const step = await processCapturedStep({
      session: live,
      payload,
      stepOrder,
      stepNumber: nextStepNumber,
    });
    createdStepId = step.id;

    const updated = await updateSessionStateAtomic((prev) => {
      if (!prev.projectId) return prev;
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

async function handleManualCapture(noteTitle?: string): Promise<RuntimeResponse> {
  const state = await getSessionState();
  if (state.status !== "recording" && state.status !== "paused") {
    return { ok: false, state, error: "Start recording first to capture a step" };
  }

  const target = await resolveActiveTargetTab(
    state.windowId ?? undefined,
    state.tabId ?? undefined,
  );

  // Temporarily allow capture even if paused
  const payload: CapturedInteractionPayload = {
    actionKind: noteTitle ? "manual_note" : "navigate",
    targetLabel: noteTitle || target.title || "Current View",
    isSensitiveTarget: false,
    targetSignature: `manual:${Date.now()}`,
    rawUrl: target.url || "",
    pageTitle: target.title || "",
    viewportWidth: 1280,
    viewportHeight: 800,
    redactions: [],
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
    createdStepId = step.id;
    const updated = await updateSessionStateAtomic((prev) => ({
      ...prev,
      stepCount: prev.stepCount + 1,
      nextOrder: prev.nextOrder + ORDER_STEP,
    }));
    await updateBadgeForState(updated);
    broadcastState(updated, createdStepId);
  });

  return { ok: true, state: await getSessionState(), data: { stepId: createdStepId } };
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

async function dispatchRuntimeMessage(
  msg: RuntimeMessage,
  sender: { tab?: { id?: number } },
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

    case "SOPTAPE_RECORDED_EVENT":
      return handleRecordedInteraction(msg.payload, sender?.tab?.id);

    default:
      return { ok: true };
  }
}

// Register top-level MV3 listeners synchronously
if (api?.runtime?.onInstalled) {
  api.runtime.onInstalled.addListener(() => {
    void (async () => {
      const state = await getSessionState();
      await updateBadgeForState(state);
    })();
  });
}

if (api?.runtime?.onStartup) {
  api.runtime.onStartup.addListener(() => {
    void (async () => {
      const idle = await resetSessionToIdle();
      await updateBadgeForState(idle);
    })();
  });
}

if (api?.runtime?.onMessage) {
  api.runtime.onMessage.addListener(
    (
      msg: RuntimeMessage,
      sender: { tab?: { id?: number } },
      sendResponse: (res: RuntimeResponse) => void,
    ) => {
      if (!msg || typeof msg.type !== "string" || msg.type === "SOPTAPE_STATE_BROADCAST") {
        return false;
      }
      void (async () => {
        try {
          const response = await dispatchRuntimeMessage(msg, sender);
          sendResponse(response);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    },
  );
}

if (api?.tabs?.onUpdated) {
  api.tabs.onUpdated.addListener(
    (tabId: number, changeInfo: { status?: string }, tab: { windowId?: number; url?: string }) => {
      if (changeInfo.status !== "complete" && changeInfo.status !== "loading") return;
      void (async () => {
        const state = await getSessionState();
        if (state.status !== "recording" && state.status !== "paused") return;
        if (typeof state.windowId === "number" && tab.windowId !== state.windowId) return;
        if (!isInjectableUrl(tab.url)) return;
        if (changeInfo.status === "complete") {
          await syncContentScriptInTab(tabId, state);
        }
      })();
    },
  );
}

if (api?.tabs?.onActivated) {
  api.tabs.onActivated.addListener((activeInfo: { tabId: number; windowId: number }) => {
    void (async () => {
      const state = await getSessionState();
      if (state.status !== "recording" && state.status !== "paused") return;
      if (typeof state.windowId === "number" && activeInfo.windowId !== state.windowId) return;
      const updated = await updateSessionStateAtomic((prev) => ({
        ...prev,
        tabId: activeInfo.tabId,
      }));
      await syncContentScriptInTab(activeInfo.tabId, updated);
    })();
  });
}

if (api?.commands?.onCommand) {
  api.commands.onCommand.addListener((command: string) => {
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
