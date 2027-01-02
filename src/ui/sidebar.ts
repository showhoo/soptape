/**
 * SOPTape Live Sidebar Controller (`src/ui/sidebar.ts`).
 *
 * - Real-time step stream during recording showing pre-redacted `320px` thumbnails,
 *   inline title editing, step deletion, manual screenshot capture, pause/resume, and finish.
 * - Full local project switcher when idle with native `<dialog>` delete confirmation.
 */
import { clearChildren, el, ICONS, svgIcon } from "../shared/dom.js";
import {
  applyThemeToDocument,
  cycleThemePreference,
  ext,
  formatThemeButtonLabel,
  hasHostPermissions,
  loadThemePreference,
  openStudioTab,
  requestHostPermissionsSync,
  saveThemePreference,
  sendRuntimeMessage,
  subscribeThemePreference,
  syncBrandLinksInDocument,
  uiText,
  type ThemePreference,
} from "../shared/platform.js";
import { formatHostPath } from "../shared/sanitize.js";
import type { RuntimeMessage, SessionState } from "../shared/types.js";
import {
  createProject,
  deleteProjectCascade,
  deleteStepCascade,
  getStepBlobs,
  listProjects,
  listSteps,
  updateStep,
} from "../storage/idb.js";
import type { SopLanguage, SopStep } from "../storage/schema.js";
import { createDefaultSessionState } from "../storage/session-state.js";

let sessionState: SessionState = createDefaultSessionState();
let hostPermGranted = true;
let currentWindowId: number | undefined;
let activeTabView: "live" | "projects" = "live";
let browsedProjectId: string | null = null;
let pendingDeleteProjectId: string | null = null;
let activeTheme: ThemePreference = "auto";
const activeObjectUrls: string[] = [];
let liveStreamRenderGen = 0;
let projectsListRenderGen = 0;
let actionInFlight = false;

const themeBtn = document.getElementById("sb-theme-btn") as HTMLButtonElement | null;
const langBtn = document.getElementById("sb-lang-btn") as HTMLButtonElement | null;
const statusPill = document.getElementById("sb-status-pill") as HTMLElement | null;
const controlsBox = document.getElementById("sb-controls") as HTMLElement | null;
const tabLiveBtn = document.getElementById("tab-live") as HTMLButtonElement | null;
const tabProjectsBtn = document.getElementById("tab-projects") as HTMLButtonElement | null;
const panelLive = document.getElementById("panel-live") as HTMLElement | null;
const panelProjects = document.getElementById("panel-projects") as HTMLElement | null;
const stepListEl = document.getElementById("sb-step-list") as HTMLOListElement | null;
const projectListEl = document.getElementById("sb-project-list") as HTMLUListElement | null;
const newProjectBtn = document.getElementById("sb-new-project-btn") as HTMLButtonElement | null;
const openStudioBtn = document.getElementById("sb-open-studio-btn") as HTMLButtonElement | null;
const liveStatusEl = document.getElementById("sb-live-status") as HTMLElement | null;

const confirmDialog = document.getElementById("sb-confirm-dialog") as HTMLDialogElement | null;
const confirmTitle = document.getElementById("sb-confirm-title");
const confirmBody = document.getElementById("sb-confirm-body");
const confirmCancel = document.getElementById("sb-confirm-cancel");
const confirmDelete = document.getElementById("sb-confirm-delete");

function announce(text: string): void {
  if (liveStatusEl) liveStatusEl.textContent = text;
}

function revokeThumbUrls(): void {
  while (activeObjectUrls.length > 0) {
    const u = activeObjectUrls.pop();
    if (u) URL.revokeObjectURL(u);
  }
}

function switchTab(view: "live" | "projects", moveFocus = false): void {
  activeTabView = view;
  if (tabLiveBtn) {
    tabLiveBtn.setAttribute("aria-selected", String(view === "live"));
    tabLiveBtn.tabIndex = view === "live" ? 0 : -1;
    if (moveFocus && view === "live") tabLiveBtn.focus();
  }
  if (tabProjectsBtn) {
    tabProjectsBtn.setAttribute("aria-selected", String(view === "projects"));
    tabProjectsBtn.tabIndex = view === "projects" ? 0 : -1;
    if (moveFocus && view === "projects") tabProjectsBtn.focus();
  }
  if (panelLive) panelLive.hidden = view !== "live";
  if (panelProjects) panelProjects.hidden = view !== "projects";
  if (view === "live") {
    void renderLiveStepStream();
  } else {
    void renderProjectsList();
  }
}

function renderHeaderAndControls(): void {
  const lang: SopLanguage = sessionState.language;
  document.documentElement.lang = lang;
  syncBrandLinksInDocument(lang);
  if (themeBtn) {
    const info = formatThemeButtonLabel(lang, activeTheme, true);
    themeBtn.textContent = info.text;
    themeBtn.title = info.ariaLabel;
    themeBtn.setAttribute("aria-label", info.ariaLabel);
  }

  if (langBtn) langBtn.textContent = lang === "zh-CN" ? "中文" : "EN";
  if (tabLiveBtn) tabLiveBtn.textContent = uiText(lang, "tabLive");
  if (tabProjectsBtn) tabProjectsBtn.textContent = uiText(lang, "tabProjects");
  if (newProjectBtn) newProjectBtn.textContent = uiText(lang, "newProject");
  if (openStudioBtn) openStudioBtn.textContent = uiText(lang, "openStudio");
  if (confirmTitle) confirmTitle.textContent = uiText(lang, "confirmDeleteTitle");
  if (confirmBody) confirmBody.textContent = uiText(lang, "confirmDeleteBody");
  if (confirmCancel) confirmCancel.textContent = uiText(lang, "cancel");
  if (confirmDelete) confirmDelete.textContent = uiText(lang, "confirmDeleteBtn");

  if (statusPill) {
    clearChildren(statusPill);
    if (sessionState.status === "recording") {
      statusPill.className = "status-pill recording";
      statusPill.append(
        el("span", { className: "pulse-dot" }),
        `${uiText(lang, "statusRecording")} (${sessionState.stepCount})`,
      );
    } else if (sessionState.status === "paused") {
      statusPill.className = "status-pill paused";
      statusPill.append(
        el("span", { className: "pulse-dot" }),
        `${uiText(lang, "statusPaused")} (${sessionState.stepCount})`,
      );
    } else {
      statusPill.className = "status-pill";
      statusPill.textContent = uiText(lang, "statusIdle");
    }
  }

  if (!controlsBox) return;
  clearChildren(controlsBox);

  if (sessionState.status === "idle") {
    if (!hostPermGranted) {
      // SYNCHRONOUS USER GESTURE: requestHostPermissionsSync() MUST be line 1!
      const grantBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block",
          disabled: actionInFlight,
          on: {
            click: () => {
              if (actionInFlight) return;
              const permPromise = requestHostPermissionsSync();
              actionInFlight = true;
              grantBtn.disabled = true;
              void (async () => {
                try {
                  hostPermGranted = await permPromise;
                  if (!hostPermGranted) {
                    return;
                  }
                  const res = await sendRuntimeMessage({
                    type: "SOPTAPE_START_RECORDING",
                    windowId: currentWindowId,
                    language: sessionState.language,
                  });
                  if (res.state) {
                    sessionState = res.state;
                    browsedProjectId = sessionState.projectId;
                  }
                  switchTab("live");
                } finally {
                  actionInFlight = false;
                  renderHeaderAndControls();
                }
              })();
            },
          },
        },
        [svgIcon(ICONS.shield, 15), uiText(lang, "grantAndRecord")],
      );
      controlsBox.appendChild(grantBtn);
    } else {
      const startBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block",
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
                  });
                  if (res.state) {
                    sessionState = res.state;
                    browsedProjectId = sessionState.projectId;
                  }
                  switchTab("live");
                } finally {
                  actionInFlight = false;
                  renderHeaderAndControls();
                }
              })();
            },
          },
        },
        [svgIcon(ICONS.record, 15), uiText(lang, "startRecording")],
      );
      controlsBox.appendChild(startBtn);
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
                renderHeaderAndControls();
              }
            })();
          },
        },
      },
      [
        svgIcon(isPaused ? ICONS.play : ICONS.pause, 14),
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
                await renderLiveStepStream();
              } finally {
                actionInFlight = false;
                renderHeaderAndControls();
              }
            })();
          },
        },
      },
      [svgIcon(ICONS.camera, 14), uiText(lang, "captureStep")],
    );
    const finishBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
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
              } finally {
                actionInFlight = false;
                renderHeaderAndControls();
              }
            })();
          },
        },
      },
      [svgIcon(ICONS.stop, 14), uiText(lang, "finishEdit")],
    );
    const row = el("div", { style: "display: flex; gap: 6px; flex-wrap: wrap;" } as never, [
      pauseBtn,
      captureBtn,
      finishBtn,
    ]);
    row.style.display = "flex";
    row.style.gap = "6px";
    row.style.flexWrap = "wrap";
    controlsBox.appendChild(row);
  }
}

async function renderLiveStepStream(): Promise<void> {
  if (!stepListEl) return;
  const renderGen = ++liveStreamRenderGen;
  revokeThumbUrls();
  clearChildren(stepListEl);

  const lang = sessionState.language;
  const targetProjectId = sessionState.projectId ?? browsedProjectId;
  if (!targetProjectId) {
    const recent = await listProjects(1);
    if (renderGen !== liveStreamRenderGen) return;
    if (recent[0]) {
      browsedProjectId = recent[0].id;
    }
  }
  const pid = sessionState.projectId ?? browsedProjectId;
  if (!pid) {
    stepListEl.appendChild(
      el("li", { className: "muted-text", text: uiText(lang, "noGuides") }),
    );
    return;
  }

  const steps = await listSteps(pid);
  if (renderGen !== liveStreamRenderGen) return;
  if (steps.length === 0) {
    stepListEl.appendChild(
      el("li", {
        className: "muted-text",
        text:
          lang === "zh-CN"
            ? "点击网页元素即可在此实时看到已自动打码的步骤缩略图。"
            : "Click elements on the recorded tab to see live auto-redacted step cards here.",
      }),
    );
    return;
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const card = await buildStreamStepCard(step, i + 1, lang);
    if (renderGen !== liveStreamRenderGen) return;
    stepListEl.appendChild(card);
  }
}

async function buildStreamStepCard(
  step: SopStep,
  stepNum: number,
  lang: SopLanguage,
): Promise<HTMLLIElement> {
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const flushTitle = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      const nextTitle = titleInput.value.trim() || step.title;
      step.title = nextTitle;
      void (async () => {
        try {
          await updateStep(step.id, { title: nextTitle });
          announce(uiText(lang, "savedStatus"));
        } catch {
          // Step may have been deleted concurrently
        }
      })();
    }
  };

  const titleInput = el("input", {
    type: "text",
    value: step.title,
    attrs: { "aria-label": `Step ${stepNum} title` },
    on: {
      input: () => {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(flushTitle, 350);
      },
      blur: flushTitle,
    },
  });

  const delBtn = el(
    "button",
    {
      type: "button",
      className: "btn icon-btn btn-ghost",
      attrs: { "aria-label": `Delete step ${stepNum}` },
      on: {
        click: () => {
          if (delBtn.disabled) return;
          delBtn.disabled = true;
          if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
          }
          void (async () => {
            try {
              await deleteStepCascade(step.id);
              const syncRes = await sendRuntimeMessage({
                type: "SOPTAPE_SYNC_PROJECT_COUNT",
                projectId: step.projectId,
              });
              if (syncRes.state) {
                sessionState = syncRes.state;
                renderHeaderAndControls();
              }
              announce(lang === "zh-CN" ? `已删除第 ${stepNum} 步` : `Deleted step ${stepNum}`);
              await renderLiveStepStream();
            } finally {
              delBtn.disabled = false;
            }
          })();
        },
      },
    },
    [svgIcon(ICONS.trash, 14)],
  );

  const head = el("div", { className: "stream-head" }, [
    el("span", { className: "step-num-pill", text: String(stepNum) }),
    titleInput,
    delBtn,
  ]);

  const children: HTMLElement[] = [head];

  const blobs = await getStepBlobs(step.id);
  if (blobs?.thumbBlob) {
    const url = URL.createObjectURL(blobs.thumbBlob);
    activeObjectUrls.push(url);
    const img = el("img", {
      className: "thumb-preview",
      src: url,
      alt: step.title,
    });
    children.push(img);
  }

  if (step.sanitizedUrl) {
    children.push(
      el("div", {
        className: "muted-text",
        text: formatHostPath(step.sanitizedUrl),
      }),
    );
  }

  return el("li", { className: "stream-card" }, children);
}

async function renderProjectsList(): Promise<void> {
  if (!projectListEl) return;
  const renderGen = ++projectsListRenderGen;
  const lang = sessionState.language;
  const projects = await listProjects();
  if (renderGen !== projectsListRenderGen) return;
  clearChildren(projectListEl);

  if (projects.length === 0) {
    projectListEl.appendChild(
      el("li", { className: "muted-text", text: uiText(lang, "noGuides") }),
    );
    return;
  }

  for (const proj of projects) {
    const countSpan = el("span", {
      className: "recent-meta",
      text: `${proj.stepCount} ${uiText(lang, "stepsUnit")}`,
    });
    countSpan.style.whiteSpace = "nowrap";
    const rowTop = el("div", { className: "brand-row" }, [
      el("strong", { text: proj.title }),
      countSpan,
    ]);

    const actions = el("div", { className: "grid-2" }, [
      el(
        "button",
        {
          type: "button",
          className: "btn",
          on: {
            click: () => {
              browsedProjectId = proj.id;
              switchTab("live");
            },
          },
        },
        [uiText(lang, "tabLive")],
      ),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-primary",
          on: {
            click: () => {
              void openStudioTab(proj.id);
            },
          },
        },
        [uiText(lang, "openStudio")],
      ),
    ]);

    const delRow = el(
      "button",
      {
        type: "button",
        className: "btn btn-ghost",
        on: {
          click: () => {
            pendingDeleteProjectId = proj.id;
            if (confirmDialog) {
              confirmDialog.returnValue = "";
              confirmDialog.showModal();
            }
          },
        },
      },
      [svgIcon(ICONS.trash, 14), uiText(lang, "deleteProject")],
    );

    projectListEl.appendChild(
      el("li", { className: "stream-card" }, [rowTop, actions, delRow]),
    );
  }
}

function wireSidebarEvents(): void {
  window.addEventListener("pagehide", () => {
    revokeThumbUrls();
  });

  tabLiveBtn?.addEventListener("click", () => switchTab("live"));
  tabProjectsBtn?.addEventListener("click", () => switchTab("projects"));

  const onTabKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
      ev.preventDefault();
      switchTab(activeTabView === "live" ? "projects" : "live", true);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      switchTab("live", true);
    } else if (ev.key === "End") {
      ev.preventDefault();
      switchTab("projects", true);
    }
  };
  tabLiveBtn?.addEventListener("keydown", onTabKeyDown);
  tabProjectsBtn?.addEventListener("keydown", onTabKeyDown);

  themeBtn?.addEventListener("click", () => {
    activeTheme = cycleThemePreference(activeTheme);
    applyThemeToDocument(activeTheme);
    renderHeaderAndControls();
    void saveThemePreference(activeTheme);
  });

  subscribeThemePreference((nextTheme) => {
    activeTheme = nextTheme;
    applyThemeToDocument(activeTheme);
    renderHeaderAndControls();
  });

  langBtn?.addEventListener("click", () => {
    const nextLang: SopLanguage = sessionState.language === "en" ? "zh-CN" : "en";
    void (async () => {
      const res = await sendRuntimeMessage({
        type: "SOPTAPE_UPDATE_SETTINGS",
        patch: { language: nextLang },
      });
      if (res.state) sessionState = res.state;
      else sessionState.language = nextLang;
      renderHeaderAndControls();
      if (activeTabView === "live") await renderLiveStepStream();
      else await renderProjectsList();
    })();
  });

  newProjectBtn?.addEventListener("click", () => {
    if (newProjectBtn.disabled) return;
    newProjectBtn.disabled = true;
    void (async () => {
      try {
        const created = await createProject({ language: sessionState.language });
        browsedProjectId = created.id;
        await openStudioTab(created.id);
        await renderProjectsList();
      } finally {
        newProjectBtn.disabled = false;
      }
    })();
  });

  openStudioBtn?.addEventListener("click", () => {
    void openStudioTab(sessionState.projectId ?? browsedProjectId);
  });

  confirmDialog?.addEventListener("close", () => {
    const choice = confirmDialog.returnValue;
    confirmDialog.returnValue = "";
    if (choice === "delete" && pendingDeleteProjectId) {
      const targetId = pendingDeleteProjectId;
      pendingDeleteProjectId = null;
      void (async () => {
        await deleteProjectCascade(targetId);
        const syncRes = await sendRuntimeMessage({
          type: "SOPTAPE_SYNC_PROJECT_COUNT",
          projectId: targetId,
        });
        if (syncRes.state) {
          sessionState = syncRes.state;
          renderHeaderAndControls();
        }
        if (browsedProjectId === targetId) browsedProjectId = null;
        announce(
          sessionState.language === "zh-CN" ? "已从本地删除指南" : "Deleted local SOP guide",
        );
        await renderProjectsList();
        await renderLiveStepStream();
      })();
    }
  });

  ext?.runtime?.onMessage?.addListener?.((msg: RuntimeMessage) => {
    if (msg?.type === "SOPTAPE_STATE_BROADCAST") {
      sessionState = msg.state;
      if (sessionState.projectId) {
        browsedProjectId = sessionState.projectId;
      }
      renderHeaderAndControls();
      if (activeTabView === "live") {
        void renderLiveStepStream();
      } else {
        void renderProjectsList();
      }
    }
  });
}

async function initSidebar(): Promise<void> {
  wireSidebarEvents();
  activeTheme = await loadThemePreference();
  applyThemeToDocument(activeTheme);
  try {
    if (ext?.windows?.getCurrent) {
      const win = await ext.windows.getCurrent();
      if (typeof win?.id === "number") currentWindowId = win.id;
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
    browsedProjectId = sessionState.projectId;
  }

  renderHeaderAndControls();
  await renderLiveStepStream();
}

void initSidebar();
