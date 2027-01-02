/**
 * SOPTape Popup Controller (`src/ui/popup.ts`).
 *
 * Strictly preserves synchronous user gestures (`openSidebarSync(currentWindowId)`
 * and `requestHostPermissionsSync()` called on the very first synchronous line
 * of click handlers with ZERO `await` before them).
 */
import { clearChildren, el, ICONS, svgIcon } from "../shared/dom.js";
import {
  applyThemeToDocument,
  cycleThemePreference,
  ext,
  formatThemeButtonLabel,
  hasHostPermissions,
  loadThemePreference,
  openSidebarSync,
  openStudioTab,
  requiresWindowIdForSidebar,
  requestHostPermissionsSync,
  saveThemePreference,
  sendRuntimeMessage,
  subscribeThemePreference,
  supportsSidebarApi,
  syncBrandLinksInDocument,
  uiText,
  type ThemePreference,
} from "../shared/platform.js";
import type { RuntimeMessage, SessionState } from "../shared/types.js";
import { listProjects } from "../storage/idb.js";
import type { SopLanguage } from "../storage/schema.js";
import { createDefaultSessionState } from "../storage/session-state.js";

let currentWindowId: number | undefined;
let hostPermGranted = true;
let sessionState: SessionState = createDefaultSessionState();
let activeTheme: ThemePreference = "auto";
let actionInFlight = false;

const popupThemeBtn = document.getElementById("popup-theme-btn") as HTMLButtonElement | null;
const langToggleBtn = document.getElementById("lang-toggle-btn") as HTMLButtonElement | null;
const statusPill = document.getElementById("rec-status-pill") as HTMLElement | null;
const permBanner = document.getElementById("perm-banner") as HTMLElement | null;
const primaryControls = document.getElementById("primary-controls") as HTMLElement | null;
const chkAutoRedact = document.getElementById("chk-auto-redact") as HTMLInputElement | null;
const chkPiiScan = document.getElementById("chk-pii-scan") as HTMLInputElement | null;
const chkInPageHud = document.getElementById("chk-inpage-hud") as HTMLInputElement | null;
const lblAutoRedact = document.getElementById("lbl-auto-redact");
const lblPiiScan = document.getElementById("lbl-pii-scan");
const lblInPageHud = document.getElementById("lbl-inpage-hud");
const workspacesRow = document.getElementById("workspaces-row") as HTMLElement | null;
const openSidebarBtn = document.getElementById("open-sidebar-btn") as HTMLButtonElement | null;
const openStudioBtn = document.getElementById("open-studio-btn") as HTMLButtonElement | null;
const recentHeading = document.getElementById("recent-heading");
const recentList = document.getElementById("recent-projects-list") as HTMLUListElement | null;
const liveStatus = document.getElementById("popup-live-status");

function announce(msg: string): void {
  if (liveStatus) liveStatus.textContent = msg;
}

function syncThemeButtonView(): void {
  if (!popupThemeBtn) return;
  const info = formatThemeButtonLabel(sessionState.language, activeTheme, true);
  popupThemeBtn.textContent = info.text;
  popupThemeBtn.title = info.ariaLabel;
  popupThemeBtn.setAttribute("aria-label", info.ariaLabel);
}

function syncSidebarButtonAvailability(): void {
  const supported = supportsSidebarApi();
  if (openSidebarBtn) {
    openSidebarBtn.hidden = !supported;
    openSidebarBtn.disabled =
      !supported || (requiresWindowIdForSidebar() && currentWindowId === undefined);
  }
  if (workspacesRow) {
    workspacesRow.className = supported ? "grid-2" : "grid-1";
  }
}

function renderControls(): void {
  const lang: SopLanguage = sessionState.language;
  document.documentElement.lang = lang;
  syncBrandLinksInDocument(lang);
  syncThemeButtonView();
  syncSidebarButtonAvailability();

  if (langToggleBtn) {
    langToggleBtn.textContent = lang === "zh-CN" ? "中文" : "EN";
  }

  if (statusPill) {
    clearChildren(statusPill);
    if (sessionState.status === "recording") {
      statusPill.className = "status-pill recording";
      statusPill.append(
        el("span", { className: "pulse-dot" }),
        `${uiText(lang, "statusRecording")} · ${sessionState.stepCount}`,
      );
    } else if (sessionState.status === "paused") {
      statusPill.className = "status-pill paused";
      statusPill.append(
        el("span", { className: "pulse-dot" }),
        `${uiText(lang, "statusPaused")} · ${sessionState.stepCount}`,
      );
    } else {
      statusPill.className = "status-pill";
      statusPill.textContent = uiText(lang, "statusIdle");
    }
  }

  if (lblAutoRedact) lblAutoRedact.textContent = uiText(lang, "autoRedact");
  if (lblPiiScan) lblPiiScan.textContent = uiText(lang, "piiScan");
  if (lblInPageHud) lblInPageHud.textContent = uiText(lang, "inPageHud");
  if (openSidebarBtn) {
    clearChildren(openSidebarBtn);
    openSidebarBtn.append(svgIcon(ICONS.sidebar, 15), uiText(lang, "openSidebar"));
  }
  if (openStudioBtn) {
    clearChildren(openStudioBtn);
    openStudioBtn.append(svgIcon(ICONS.studio, 15), uiText(lang, "openStudio"));
  }
  if (recentHeading) recentHeading.textContent = uiText(lang, "recentGuides");

  if (chkAutoRedact) chkAutoRedact.checked = sessionState.autoRedact;
  if (chkPiiScan) chkPiiScan.checked = sessionState.piiScan;
  if (chkInPageHud) chkInPageHud.checked = sessionState.inPageHud;

  if (permBanner) {
    if (!hostPermGranted && sessionState.status === "idle") {
      permBanner.hidden = false;
      permBanner.textContent = uiText(lang, "hostPermNotice");
    } else {
      permBanner.hidden = true;
    }
  }

  if (!primaryControls) return;
  clearChildren(primaryControls);

  if (sessionState.status === "idle") {
    if (!hostPermGranted) {
      // SYNCHRONOUS USER GESTURE: requestHostPermissionsSync() MUST be line 1 of click handler!
      const grantBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block btn-lg",
          disabled: actionInFlight,
          on: {
            click: () => {
              if (actionInFlight) return;
              const permPromise = requestHostPermissionsSync();
              actionInFlight = true;
              grantBtn.disabled = true;
              void (async () => {
                try {
                  const granted = await permPromise;
                  hostPermGranted = granted;
                  if (!granted) {
                    return;
                  }
                  const res = await sendRuntimeMessage({
                    type: "SOPTAPE_START_RECORDING",
                    windowId: currentWindowId,
                    language: sessionState.language,
                    autoRedact: sessionState.autoRedact,
                    piiScan: sessionState.piiScan,
                    inPageHud: sessionState.inPageHud,
                  });
                  if (res.state) sessionState = res.state;
                } finally {
                  actionInFlight = false;
                  renderControls();
                }
              })();
            },
          },
        },
        [svgIcon(ICONS.shield, 16), uiText(lang, "grantAndRecord")],
      );
      primaryControls.appendChild(grantBtn);
    } else {
      const startBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block btn-lg",
          disabled: actionInFlight,
          on: {
            click: () => {
              if (actionInFlight) return;
              actionInFlight = true;
              startBtn.disabled = true;
              void (async () => {
                try {
                  const res = await sendRuntimeMessage({
                    type: "SOPTAPE_START_RECORDING",
                    windowId: currentWindowId,
                    language: sessionState.language,
                    autoRedact: sessionState.autoRedact,
                    piiScan: sessionState.piiScan,
                    inPageHud: sessionState.inPageHud,
                  });
                  if (res.state) sessionState = res.state;
                } finally {
                  actionInFlight = false;
                  renderControls();
                }
              })();
            },
          },
        },
        [svgIcon(ICONS.record, 16), uiText(lang, "startRecording")],
      );
      primaryControls.appendChild(startBtn);
    }
  } else {
    const isPaused = sessionState.status === "paused";
    const pauseBtn = el(
      "button",
      {
        type: "button",
        className: "btn",
        disabled: actionInFlight,
        on: {
          click: () => {
            if (actionInFlight) return;
            actionInFlight = true;
            pauseBtn.disabled = true;
            void (async () => {
              try {
                const res = await sendRuntimeMessage({
                  type: isPaused ? "SOPTAPE_RESUME_RECORDING" : "SOPTAPE_PAUSE_RECORDING",
                });
                if (res.state) sessionState = res.state;
              } finally {
                actionInFlight = false;
                renderControls();
              }
            })();
          },
        },
      },
      [
        svgIcon(isPaused ? ICONS.play : ICONS.pause, 15),
        uiText(lang, isPaused ? "resume" : "pause"),
      ],
    );
    const captureBtn = el(
      "button",
      {
        type: "button",
        className: "btn",
        disabled: actionInFlight,
        on: {
          click: () => {
            if (actionInFlight) return;
            actionInFlight = true;
            captureBtn.disabled = true;
            void (async () => {
              try {
                const res = await sendRuntimeMessage({ type: "SOPTAPE_MANUAL_CAPTURE" });
                if (res.state) sessionState = res.state;
              } finally {
                actionInFlight = false;
                renderControls();
              }
            })();
          },
        },
      },
      [svgIcon(ICONS.camera, 15), uiText(lang, "captureStep")],
    );
    const row1 = el("div", { className: "grid-2" }, [pauseBtn, captureBtn]);

    const finishBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-primary btn-block btn-lg",
        disabled: actionInFlight,
        on: {
          click: () => {
            if (actionInFlight) return;
            actionInFlight = true;
            finishBtn.disabled = true;
            void (async () => {
              try {
                const res = await sendRuntimeMessage({
                  type: "SOPTAPE_FINISH_RECORDING",
                  openStudio: true,
                });
                if (res.state) sessionState = res.state;
                window.close();
              } finally {
                actionInFlight = false;
                renderControls();
              }
            })();
          },
        },
      },
      [svgIcon(ICONS.stop, 15), uiText(lang, "finishEdit")],
    );
    finishBtn.style.marginTop = "8px";

    primaryControls.append(row1, finishBtn);
  }
}

async function renderRecentProjects(): Promise<void> {
  if (!recentList) return;
  const projects = await listProjects(5);
  clearChildren(recentList);

  const lang = sessionState.language;
  if (projects.length === 0) {
    recentList.appendChild(
      el("li", { className: "muted-text", text: uiText(lang, "noGuides") }),
    );
    return;
  }

  for (const proj of projects) {
    const itemBtn = el(
      "button",
      {
        type: "button",
        className: "recent-item-btn",
        on: {
          click: () => {
            void (async () => {
              await openStudioTab(proj.id);
              window.close();
            })();
          },
        },
      },
      [
        el("span", { className: "recent-title", text: proj.title }),
        el("span", {
          className: "recent-meta",
          text: `${proj.stepCount} ${uiText(lang, "stepsUnit")}`,
        }),
      ],
    );
    recentList.appendChild(el("li", null, [itemBtn]));
  }
}

function wireStaticListeners(): void {
  // SYNCHRONOUS USER GESTURE: openSidebarSync MUST be called on line 1 with NO await before it!
  openSidebarBtn?.addEventListener("click", () => {
    const { invoked, promise } = openSidebarSync(currentWindowId);
    if (!invoked || !promise) {
      announce(uiText(sessionState.language, "sidebarUnavailable"));
      return;
    }
    void (async () => {
      try {
        await promise;
        window.close();
      } catch (err) {
        announce(err instanceof Error ? err.message : String(err));
      }
    })();
  });

  popupThemeBtn?.addEventListener("click", () => {
    activeTheme = cycleThemePreference(activeTheme);
    applyThemeToDocument(activeTheme);
    syncThemeButtonView();
    void saveThemePreference(activeTheme);
  });

  subscribeThemePreference((nextTheme) => {
    activeTheme = nextTheme;
    applyThemeToDocument(activeTheme);
    syncThemeButtonView();
  });

  openStudioBtn?.addEventListener("click", () => {
    void (async () => {
      await openStudioTab(sessionState.projectId);
      window.close();
    })();
  });

  langToggleBtn?.addEventListener("click", () => {
    const nextLang: SopLanguage = sessionState.language === "en" ? "zh-CN" : "en";
    void (async () => {
      const res = await sendRuntimeMessage({
        type: "SOPTAPE_UPDATE_SETTINGS",
        patch: { language: nextLang },
      });
      if (res.state) sessionState = res.state;
      else sessionState.language = nextLang;
      renderControls();
      await renderRecentProjects();
    })();
  });

  const bindToggle = (
    input: HTMLInputElement | null,
    key: "autoRedact" | "piiScan" | "inPageHud",
  ) => {
    input?.addEventListener("change", () => {
      void (async () => {
        const res = await sendRuntimeMessage({
          type: "SOPTAPE_UPDATE_SETTINGS",
          patch: { [key]: Boolean(input.checked) },
        });
        if (res.state) sessionState = res.state;
      })();
    });
  };

  bindToggle(chkAutoRedact, "autoRedact");
  bindToggle(chkPiiScan, "piiScan");
  bindToggle(chkInPageHud, "inPageHud");

  ext?.runtime?.onMessage?.addListener?.((msg: RuntimeMessage) => {
    if (msg?.type === "SOPTAPE_STATE_BROADCAST") {
      sessionState = msg.state;
      renderControls();
      void renderRecentProjects();
    }
  });
}

async function initPopup(): Promise<void> {
  syncSidebarButtonAvailability();
  wireStaticListeners();

  activeTheme = await loadThemePreference();
  applyThemeToDocument(activeTheme);
  syncThemeButtonView();

  try {
    if (ext?.windows?.getCurrent) {
      const win = await ext.windows.getCurrent();
      if (typeof win?.id === "number") {
        currentWindowId = win.id;
      }
    }
  } catch {
    // ignore
  }

  const [permOk, stateRes] = await Promise.all([
    hasHostPermissions(),
    sendRuntimeMessage({ type: "SOPTAPE_GET_STATE" }),
  ]);
  hostPermGranted = permOk;
  if (stateRes.state) {
    sessionState = stateRes.state;
  }

  renderControls();
  await renderRecentProjects();
}

void initPopup();
