/**
 * SOPTape Studio 2-Pane SOP Workbench (`src/ui/studio.ts`).
 *
 * Left Pane:
 *  - Project metadata editor (title, description, EN/zh-CN language toggle,
 *    global redaction style with full multi-step thumbnail re-baking, global auto-zoom toggle)
 *  - Step cards with Move Up / Move Down / Drag reorder (updating float-gap `order`),
 *    Insert Manual Note Step, Insert Local Screenshot Step, Duplicate/Delete step,
 *    inline title & notes editor, and live step-count badge synchronization
 *
 * Right Pane:
 *  - Interactive non-destructive `<canvas>` editor with pointer hit-testing, 4-corner resize
 *    handles (`nw`, `ne`, `sw`, `se`), arrow `tail` / `tip` endpoint dragging, dynamic hover
 *    cursors, double-click callout editing & beacon placement, per-box redaction style editing,
 *    per-step `1x / 1.5x / 2x` Smart Zoom toggle, Undo, and 1-click `Copy Step PNG`
 *  - Top toolbar with 1-click offline export (`HTML / PDF`, `Print PDF`, `Word .docx`,
 *    `Markdown .zip`, `Copy Markdown`, `.soptape.zip` Export & Hardened Import).
 */
import { computeSmartCrop } from "../canvas/auto-crop.js";
import {
  ANNOTATION_PALETTE,
  DebouncedProjectSaver,
  extractClipboardImageForStudio,
  StepHistoryManager,
  type AnnotationPaletteColor,
} from "../canvas/layer-history.js";
import {
  canvasToBlob,
  createCanvas,
  createNotePlaceholderBlob,
  cursorForCorner,
  getActiveCropRect,
  hexToRgba,
  hitTestSelectedLayerHandle,
  hitTestStepLayerBody,
  moveArrowEndpoint,
  renderStepToCanvas,
  resizeNormalizedRectByCorner,
  translateArrowPoints,
  unprojectCanvasToNorm,
  type ActiveHandleHit,
} from "../canvas/renderer.js";
import { formatStepTitle } from "../content/semantic-label.js";
import {
  buildProjectArchiveZip,
  importProjectArchiveToDb,
  type ArchiveExportMode,
} from "../export/archive-exporter.js";
import { buildDocx, type DocxStepAsset } from "../export/docx-exporter.js";
import { buildStandaloneHtml, type HtmlStepAsset } from "../export/html-exporter.js";
import {
  buildClipboardMarkdown,
  buildMarkdownZip,
  type MarkdownStepAsset,
} from "../export/markdown-exporter.js";
import { clearChildren, el, ICONS, svgIcon } from "../shared/dom.js";
import {
  applyThemeToDocument,
  cycleThemePreference,
  downloadBlob,
  ext,
  formatThemeButtonLabel,
  loadThemePreference,
  saveThemePreference,
  sendRuntimeMessage,
  subscribeThemePreference,
  syncBrandLinksInDocument,
  uiText,
  type ThemePreference,
} from "../shared/platform.js";
import {
  blobToDataUrl,
  blobToUint8Array,
  formatHostPath,
  slugifyFilename,
} from "../shared/sanitize.js";
import type { RuntimeMessage } from "../shared/types.js";
import {
  addStepWithBlobs,
  createProject,
  deleteProjectCascade,
  deleteStepCascade,
  duplicateStep,
  getProject,
  getStepBlobs,
  listProjects,
  listSteps,
  rebalanceProjectStepOrders,
  reorderStep,
  updateProject,
  updateStep,
} from "../storage/idb.js";
import {
  computeOrderBetween,
  defaultCropViewport,
  type AnnotationItem,
  type NormalizedRect,
  type RedactionBox,
  type RedactionStyle,
  type SopLanguage,
  type SopProject,
  type SopStep,
} from "../storage/schema.js";

type CanvasTool = "select" | "redact" | "rect" | "arrow";

let uiLang: SopLanguage = "en";
let activeTheme: ThemePreference = "auto";
let projectsCache: SopProject[] = [];
let activeProject: SopProject | null = null;
let activeSteps: SopStep[] = [];
let activeStepId: string | null = null;
let activeBitmap: ImageBitmap | null = null;
let activeTool: CanvasTool = "select";
let activeAnnotationColor: AnnotationPaletteColor = "#EF4444";
let selectedLayerId: string | null = null;
let draggedStepId: string | null = null;
let lastAnnouncedMessage = "";
let exportInFlight = false;
let stepMutationInFlight = false;

const stepHistory = new StepHistoryManager(30);
const undoStacks = stepHistory.undoStacks;
const redoStacks = stepHistory.redoStacks;
const projectSaver = new DebouncedProjectSaver(updateProject, 300);
const activeThumbUrls: string[] = [];
const copyFeedbackTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
let stepCardsRenderGen = 0;
let bitmapLoadGeneration = 0;

// DOM References
const projectSelect = document.getElementById("project-select") as HTMLSelectElement;
const newProjectBtn = document.getElementById("new-project-btn") as HTMLButtonElement;
const deleteProjectBtn = document.getElementById("delete-project-btn") as HTMLButtonElement;
const studioLangBtn = document.getElementById("studio-lang-btn") as HTMLButtonElement;
const studioThemeBtn = document.getElementById("studio-theme-btn") as HTMLButtonElement | null;
const studioStatus = document.getElementById("studio-status") as HTMLElement;

const exportHtmlBtn = document.getElementById("export-html-btn") as HTMLButtonElement;
const exportPrintBtn = document.getElementById("export-print-btn") as HTMLButtonElement;
const exportDocxBtn = document.getElementById("export-docx-btn") as HTMLButtonElement;
const exportMdBtn = document.getElementById("export-md-btn") as HTMLButtonElement;
const copyMdBtn = document.getElementById("copy-md-btn") as HTMLButtonElement;
const exportArchiveBtn = document.getElementById("export-archive-btn") as HTMLButtonElement;
const importArchiveBtn = document.getElementById("import-archive-btn") as HTMLButtonElement;
const importArchiveInput = document.getElementById("import-archive-input") as HTMLInputElement;

const projTitleInput = document.getElementById("proj-title-input") as HTMLInputElement;
const projDescInput = document.getElementById("proj-desc-input") as HTMLTextAreaElement;
const projLangSelect = document.getElementById("proj-lang-select") as HTMLSelectElement;
const projRedactSelect = document.getElementById("proj-redact-select") as HTMLSelectElement;
const projAutoZoomChk = document.getElementById("proj-autozoom-chk") as HTMLInputElement;

const stepsCountLabel = document.getElementById("steps-count-label") as HTMLElement;
const insertNoteBtn = document.getElementById("insert-note-btn") as HTMLButtonElement;
const pasteStepImgBtn = document.getElementById("paste-step-img-btn") as HTMLButtonElement | null;
const uploadStepImgBtn = document.getElementById("upload-step-img-btn") as HTMLButtonElement;
const uploadStepImgInput = document.getElementById("upload-step-img-input") as HTMLInputElement;
const stepListEl = document.getElementById("studio-step-list") as HTMLOListElement;

const toolSelectBtn = document.getElementById("tool-select-btn") as HTMLButtonElement;
const toolRedactBtn = document.getElementById("tool-redact-btn") as HTMLButtonElement;
const activeRedactStyleSelect = document.getElementById("active-redact-style") as HTMLSelectElement;
const toolRectBtn = document.getElementById("tool-rect-btn") as HTMLButtonElement;
const toolArrowBtn = document.getElementById("tool-arrow-btn") as HTMLButtonElement;
const colorSwatchButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".color-swatch[data-ann-color]"),
);

const editCalloutBtn = document.getElementById("edit-callout-btn") as HTMLButtonElement;
const deleteLayerBtn = document.getElementById("delete-layer-btn") as HTMLButtonElement;
const undoLayerBtn = document.getElementById("undo-layer-btn") as HTMLButtonElement;
const redoLayerBtn = document.getElementById("redo-layer-btn") as HTMLButtonElement | null;
const zoom1xBtn = document.getElementById("zoom-1x-btn") as HTMLButtonElement;
const zoom15xBtn = document.getElementById("zoom-15x-btn") as HTMLButtonElement;
const zoom2xBtn = document.getElementById("zoom-2x-btn") as HTMLButtonElement;
const copyStepPngBtn = document.getElementById("copy-step-png-btn") as HTMLButtonElement;

const emptyCanvasHint = document.getElementById("empty-canvas-hint") as HTMLElement;
const studioCanvas = document.getElementById("studio-canvas") as HTMLCanvasElement;

const deleteProjectDialog = document.getElementById("delete-project-dialog") as HTMLDialogElement;
const calloutTextDialog = document.getElementById("callout-text-dialog") as HTMLDialogElement;
const calloutTextInput = document.getElementById("callout-text-input") as HTMLInputElement;
const calloutCancelBtn = document.getElementById("callout-cancel-btn") as HTMLButtonElement | null;
const archiveModeDialog = document.getElementById("archive-mode-dialog") as HTMLDialogElement;

function announce(msg: string): void {
  if (!studioStatus) return;
  let nextMsg = msg;
  if (nextMsg === lastAnnouncedMessage) {
    nextMsg += "\u00A0";
  }
  lastAnnouncedMessage = nextMsg;
  studioStatus.textContent = nextMsg;
}

function flashCopyButtonState(btn: HTMLButtonElement | null, ok: boolean): void {
  if (!btn) return;
  const prevTimer = copyFeedbackTimers.get(btn);
  if (prevTimer) clearTimeout(prevTimer);
  btn.removeAttribute("data-copied");
  btn.removeAttribute("data-failed");
  btn.setAttribute(ok ? "data-copied" : "data-failed", "");
  const timer = setTimeout(() => {
    btn.removeAttribute("data-copied");
    btn.removeAttribute("data-failed");
  }, 2000);
  copyFeedbackTimers.set(btn, timer);
}

function revokeSingleThumbUrl(url: string): void {
  if (!url || !url.startsWith("blob:")) return;
  URL.revokeObjectURL(url);
  const idx = activeThumbUrls.indexOf(url);
  if (idx !== -1) activeThumbUrls.splice(idx, 1);
}

function revokeStepThumbs(): void {
  while (activeThumbUrls.length > 0) {
    const u = activeThumbUrls.pop();
    if (u) URL.revokeObjectURL(u);
  }
}

function closeActiveBitmap(): void {
  if (activeBitmap) {
    try {
      activeBitmap.close();
    } catch {
      // ignore
    }
    activeBitmap = null;
  }
}

function getActiveStep(): { step: SopStep; index: number } | null {
  if (!activeStepId) return null;
  const index = activeSteps.findIndex((s) => s.id === activeStepId);
  if (index === -1) return null;
  return { step: activeSteps[index]!, index };
}

function syncProjectOptionLabel(): void {
  if (!activeProject) return;
  for (let i = 0; i < projectSelect.options.length; i++) {
    const opt = projectSelect.options[i];
    if (opt && opt.value === activeProject.id) {
      opt.textContent = `${activeProject.title} (${activeSteps.length})`;
      break;
    }
  }
}

function syncActiveRedactStyleDropdown(): void {
  const current = getActiveStep();
  if (current && selectedLayerId) {
    const selRed = current.step.redactions.find((r) => r.id === selectedLayerId);
    if (selRed) {
      activeRedactStyleSelect.value = selRed.style;
      return;
    }
  }
  if (activeProject) {
    activeRedactStyleSelect.value = activeProject.redactionDefaultStyle;
  }
}

function pushUndoSnapshot(step: SopStep, clearRedo = true): void {
  stepHistory.pushUndo(step, clearRedo);
  syncToolbarStates();
}

function syncStudioThemeButton(): void {
  if (!studioThemeBtn) return;
  const info = formatThemeButtonLabel(uiLang, activeTheme, false);
  studioThemeBtn.textContent = info.text;
  studioThemeBtn.title = info.ariaLabel;
  studioThemeBtn.setAttribute("aria-label", info.ariaLabel);
}

function syncColorSwatches(): void {
  const current = getActiveStep();
  let highlightedColor: string = activeAnnotationColor;
  if (current && selectedLayerId) {
    const selAnn = current.step.annotations.find((a) => a.id === selectedLayerId);
    if (selAnn?.color) {
      const matched = ANNOTATION_PALETTE.find(
        (c) => c.toUpperCase() === selAnn.color.toUpperCase(),
      );
      if (matched) highlightedColor = matched;
    }
  }

  const colorKeyByHex: Record<string, string> = {
    "#EF4444": "colorCrimson",
    "#0284C7": "colorSky",
    "#10B981": "colorEmerald",
    "#F59E0B": "colorAmber",
  };

  for (const btn of colorSwatchButtons) {
    const hex = (btn.dataset.annColor || "").toUpperCase();
    const isPressed = hex === highlightedColor.toUpperCase();
    btn.setAttribute("aria-pressed", String(isPressed));
    const key = colorKeyByHex[hex];
    if (key) {
      const label = uiText(uiLang, key);
      btn.title = label;
      btn.setAttribute("aria-label", `${label} (${hex})`);
    }
  }
}

function selectAnnotationColor(color: AnnotationPaletteColor): void {
  activeAnnotationColor = color;
  const current = getActiveStep();
  if (current && selectedLayerId) {
    const { step } = current;
    const selAnn = step.annotations.find((a) => a.id === selectedLayerId);
    if (selAnn) {
      const needsAnnUpdate = selAnn.color.toUpperCase() !== color.toUpperCase();
      const needsTargetRingUpdate =
        selAnn.type === "beacon" &&
        Boolean(step.targetRect) &&
        (step.targetHighlightColor || "").toUpperCase() !== color.toUpperCase();
      if (needsAnnUpdate || needsTargetRingUpdate) {
        pushUndoSnapshot(step);
        selAnn.color = color;
        if (selAnn.type === "beacon" && step.targetRect) {
          step.targetHighlightColor = color;
        }
        renderActiveCanvas();
        syncToolbarStates();
        void persistActiveStepAndThumb();
        return;
      }
    }
  }
  syncColorSwatches();
}

function applyLocalizedChrome(): void {
  document.documentElement.lang = uiLang;
  syncBrandLinksInDocument(uiLang);
  studioLangBtn.textContent = uiLang === "zh-CN" ? "中文" : "EN";

  if (!activeProject && projectSelect.options.length === 1 && projectSelect.options[0]?.value === "") {
    projectSelect.options[0].textContent = uiLang === "zh-CN" ? "（暂无指南）" : "(No guides yet)";
  }
  deleteProjectBtn.setAttribute(
    "aria-label",
    uiLang === "zh-CN" ? "删除当前 SOP 指南" : "Delete current SOP guide",
  );

  const setTextById = (id: string, text: string) => {
    const node = document.getElementById(id);
    if (node) node.textContent = text;
  };

  setTextById("meta-heading", uiText(uiLang, "projectMeta"));
  setTextById("lbl-proj-title", uiText(uiLang, "projectTitle"));
  setTextById("lbl-proj-desc", uiText(uiLang, "projectDesc"));
  setTextById("lbl-proj-lang", uiText(uiLang, "stepLang"));
  setTextById("lbl-proj-redact", uiText(uiLang, "redactStyle"));
  setTextById("lbl-proj-autozoom", uiText(uiLang, "autoZoom"));
  setTextById("lbl-zoom", uiText(uiLang, "zoomPrefix"));

  projTitleInput.placeholder = uiText(uiLang, "projTitlePlaceholder");
  projDescInput.placeholder = uiText(uiLang, "projDescPlaceholder");

  setTextById("opt-proj-redact-pixelate", uiText(uiLang, "stylePixelate"));
  setTextById("opt-proj-redact-blur", uiText(uiLang, "styleBlur"));
  setTextById("opt-proj-redact-solid", uiText(uiLang, "styleSolid"));
  setTextById("opt-active-redact-pixelate", uiText(uiLang, "stylePixelateShort"));
  setTextById("opt-active-redact-blur", uiText(uiLang, "styleBlurShort"));
  setTextById("opt-active-redact-solid", uiText(uiLang, "styleSolidShort"));

  newProjectBtn.textContent = uiText(uiLang, "newProjectShort");
  insertNoteBtn.textContent = uiText(uiLang, "insertNoteStep");
  if (pasteStepImgBtn) pasteStepImgBtn.textContent = uiText(uiLang, "pasteImage");
  clearChildren(uploadStepImgBtn);
  uploadStepImgBtn.append(svgIcon(ICONS.upload, 15));
  const uploadLabel =
    uiLang === "zh-CN" ? "从本地图片文件插入步骤" : "Insert step from local image file";
  uploadStepImgBtn.title = uploadLabel;
  uploadStepImgBtn.setAttribute("aria-label", uploadLabel);
  exportHtmlBtn.textContent = uiText(uiLang, "exportHtml");
  exportPrintBtn.textContent = uiText(uiLang, "exportPrintPdf");
  exportDocxBtn.textContent = uiText(uiLang, "exportDocx");
  exportMdBtn.textContent = uiText(uiLang, "exportMd");
  if (copyMdBtn) copyMdBtn.textContent = uiText(uiLang, "copyMd");
  exportArchiveBtn.textContent = uiText(uiLang, "exportArchive");
  importArchiveBtn.textContent = uiText(uiLang, "importArchive");

  toolSelectBtn.textContent = uiText(uiLang, "toolSelect");
  toolRedactBtn.textContent = uiText(uiLang, "toolRedact");
  toolRectBtn.textContent = uiText(uiLang, "toolHighlight");
  toolArrowBtn.textContent = uiText(uiLang, "toolArrow");
  editCalloutBtn.textContent = uiText(uiLang, "editCallout");
  deleteLayerBtn.textContent = uiText(uiLang, "deleteLayer");
  undoLayerBtn.textContent = uiText(uiLang, "undo");
  if (redoLayerBtn) redoLayerBtn.textContent = uiText(uiLang, "redo");
  if (copyStepPngBtn) copyStepPngBtn.textContent = uiText(uiLang, "copyStepPng");
  emptyCanvasHint.textContent = uiText(uiLang, "emptyStudio");

  // Localize native modal dialogs
  setTextById("del-proj-title", uiText(uiLang, "confirmDeleteTitle"));
  setTextById("del-proj-body", uiText(uiLang, "confirmDeleteBody"));
  setTextById("del-proj-cancel-btn", uiText(uiLang, "cancel"));
  setTextById("del-proj-confirm-btn", uiText(uiLang, "confirmDeleteBtn"));

  setTextById("callout-dlg-title", uiText(uiLang, "calloutDlgTitle"));
  setTextById("callout-dlg-desc", uiText(uiLang, "calloutDlgDesc"));
  calloutTextInput.placeholder = uiText(uiLang, "calloutInputPlaceholder");
  setTextById("callout-cancel-btn", uiText(uiLang, "cancel"));
  setTextById("callout-save-btn", uiText(uiLang, "applyLabel"));

  setTextById("archive-dlg-title", uiText(uiLang, "archiveDlgTitle"));
  setTextById("archive-dlg-desc", uiText(uiLang, "archiveDlgDesc"));
  setTextById("arch-redacted-title", uiText(uiLang, "archiveRedactedTitle"));
  setTextById("arch-redacted-desc", uiText(uiLang, "archiveRedactedDesc"));
  setTextById("arch-raw-title", uiText(uiLang, "archiveRawTitle"));
  setTextById("arch-raw-desc", uiText(uiLang, "archiveRawDesc"));
  setTextById("arch-cancel-btn", uiText(uiLang, "cancel"));
  setTextById("arch-export-btn", uiText(uiLang, "downloadArchiveBtn"));

  syncStudioThemeButton();
  syncColorSwatches();
}

function setTool(tool: CanvasTool): void {
  activeTool = tool;
  studioCanvas.dataset.tool = tool;
  studioCanvas.style.cursor = tool === "select" ? "default" : "crosshair";
  toolSelectBtn.setAttribute("aria-pressed", String(tool === "select"));
  toolRedactBtn.setAttribute("aria-pressed", String(tool === "redact"));
  toolRectBtn.setAttribute("aria-pressed", String(tool === "rect"));
  toolArrowBtn.setAttribute("aria-pressed", String(tool === "arrow"));
}

function syncToolbarStates(): void {
  const current = getActiveStep();
  const hasExportable = Boolean(activeProject && activeSteps.length > 0);
  exportHtmlBtn.disabled = !hasExportable;
  exportPrintBtn.disabled = !hasExportable;
  exportDocxBtn.disabled = !hasExportable;
  exportMdBtn.disabled = !hasExportable;
  if (copyMdBtn) copyMdBtn.disabled = !hasExportable;
  exportArchiveBtn.disabled = !hasExportable;
  deleteProjectBtn.disabled = !activeProject;
  insertNoteBtn.disabled = !activeProject;
  if (pasteStepImgBtn) pasteStepImgBtn.disabled = !activeProject;
  uploadStepImgBtn.disabled = !activeProject;

  if (!current) {
    deleteLayerBtn.disabled = true;
    editCalloutBtn.disabled = true;
    undoLayerBtn.disabled = true;
    if (redoLayerBtn) redoLayerBtn.disabled = true;
    if (copyStepPngBtn) copyStepPngBtn.disabled = true;
    zoom1xBtn.setAttribute("aria-pressed", "true");
    zoom15xBtn.setAttribute("aria-pressed", "false");
    zoom2xBtn.setAttribute("aria-pressed", "false");
    syncColorSwatches();
    return;
  }

  const { step } = current;
  deleteLayerBtn.disabled = !selectedLayerId;
  if (copyStepPngBtn) copyStepPngBtn.disabled = !activeBitmap;

  const selAnn = step.annotations.find((a) => a.id === selectedLayerId);
  editCalloutBtn.disabled = !(selAnn && (selAnn.type === "arrow" || selAnn.type === "callout"));

  const stack = undoStacks.get(step.id);
  undoLayerBtn.disabled = !stack || stack.length === 0;
  const rStack = redoStacks.get(step.id);
  if (redoLayerBtn) redoLayerBtn.disabled = !rStack || rStack.length === 0;

  const z = step.crop?.enabled ? step.crop.zoom : 1.0;
  zoom1xBtn.setAttribute("aria-pressed", String(!step.crop?.enabled || z < 1.25));
  zoom15xBtn.setAttribute("aria-pressed", String(Boolean(step.crop?.enabled && z >= 1.25 && z < 1.8)));
  zoom2xBtn.setAttribute("aria-pressed", String(Boolean(step.crop?.enabled && z >= 1.8)));

  syncActiveRedactStyleDropdown();
  syncColorSwatches();
}

function flushPendingProjectSave(): Promise<void> {
  return projectSaver.flush((saved, savedId) => {
    if (activeProject && activeProject.id === savedId) {
      activeProject = saved;
      syncProjectOptionLabel();
      announce(uiText(uiLang, "savedStatus"));
    }
  });
}

function scheduleProjectSave(patch: Partial<SopProject>): void {
  projectSaver.schedule(activeProject, patch, (saved, savedId) => {
    if (activeProject && activeProject.id === savedId) {
      activeProject = saved;
      syncProjectOptionLabel();
      announce(uiText(uiLang, "savedStatus"));
    }
  });
}

async function loadProjectsDropdown(preferredProjectId?: string | null): Promise<void> {
  await flushPendingProjectSave();
  projectsCache = await listProjects();
  clearChildren(projectSelect);

  if (projectsCache.length === 0) {
    projectSelect.appendChild(
      el("option", { value: "", text: uiLang === "zh-CN" ? "（暂无指南）" : "(No guides yet)" }),
    );
    activeProject = null;
    activeSteps = [];
    activeStepId = null;
    closeActiveBitmap();
    renderProjectMetadataForm();
    await renderStepCardsList();
    renderActiveCanvas();
    syncToolbarStates();
    return;
  }

  for (const p of projectsCache) {
    projectSelect.appendChild(
      el("option", {
        value: p.id,
        text: `${p.title} (${p.stepCount})`,
      }),
    );
  }

  const pickedId =
    preferredProjectId && projectsCache.some((p) => p.id === preferredProjectId)
      ? preferredProjectId
      : projectsCache[0]!.id;

  projectSelect.value = pickedId;
  await selectProject(pickedId);
}

async function selectProject(projectId: string): Promise<void> {
  await flushPendingProjectSave();
  const proj = await getProject(projectId);
  if (!proj) return;
  activeProject = proj;
  uiLang = proj.language;
  activeRedactStyleSelect.value = proj.redactionDefaultStyle;
  applyLocalizedChrome();
  renderProjectMetadataForm();

  activeSteps = await listSteps(proj.id);
  activeStepId = activeSteps[0]?.id ?? null;
  selectedLayerId = null;

  await renderStepCardsList();
  await loadActiveStepBitmapAndRender();
  syncToolbarStates();
}

function renderProjectMetadataForm(): void {
  const disabled = !activeProject;
  projTitleInput.disabled = disabled;
  projDescInput.disabled = disabled;
  projLangSelect.disabled = disabled;
  projRedactSelect.disabled = disabled;
  projAutoZoomChk.disabled = disabled;

  if (!activeProject) {
    projTitleInput.value = "";
    projDescInput.value = "";
    return;
  }

  projTitleInput.value = activeProject.title;
  projDescInput.value = activeProject.description;
  projLangSelect.value = activeProject.language;
  projRedactSelect.value = activeProject.redactionDefaultStyle;
  projAutoZoomChk.checked = activeProject.autoZoomDefault;
}

async function rebakeStepThumbnail(
  step: SopStep,
  stepNumber: number,
  patch: Partial<SopStep>,
): Promise<void> {
  const blobs = await getStepBlobs(step.id);
  if (!blobs?.rawBlob) {
    await updateStep(step.id, patch);
    return;
  }
  const bmp = await createImageBitmap(blobs.rawBlob);
  try {
    const rendered = renderStepToCanvas({
      source: bmp,
      step,
      stepNumber,
      maxWidth: 320,
    });
    const newThumb = await canvasToBlob(rendered.canvas, "image/png");
    await updateStep(step.id, patch, newThumb);
  } finally {
    bmp.close();
  }
}

async function renderStepCardsList(): Promise<void> {
  const renderGen = ++stepCardsRenderGen;
  revokeStepThumbs();
  clearChildren(stepListEl);

  stepsCountLabel.textContent = `${activeSteps.length} ${uiText(uiLang, "stepsUnit")}`;
  syncProjectOptionLabel();

  const snapshotSteps = [...activeSteps];
  for (let idx = 0; idx < snapshotSteps.length; idx++) {
    const step = snapshotSteps[idx]!;
    const stepNum = idx + 1;
    const isSelected = step.id === activeStepId;

    const card = await buildStudioStepCard(step, idx, stepNum, isSelected);
    if (renderGen !== stepCardsRenderGen) {
      return;
    }
    stepListEl.appendChild(card);
  }
}

async function activateStepInStudio(stepId: string): Promise<void> {
  if (activeStepId === stepId) return;
  activeStepId = stepId;
  selectedLayerId = null;
  await renderStepCardsList();
  await loadActiveStepBitmapAndRender();
  syncToolbarStates();
}

async function buildStudioStepCard(
  step: SopStep,
  idx: number,
  stepNum: number,
  isSelected: boolean,
): Promise<HTMLLIElement> {
  let titleSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let notesSaveTimer: ReturnType<typeof setTimeout> | null = null;

  const flushTitleSave = () => {
    if (titleSaveTimer) {
      clearTimeout(titleSaveTimer);
      titleSaveTimer = null;
      void (async () => {
        try {
          await updateStep(step.id, { title: step.title });
          announce(uiText(uiLang, "savedStatus"));
        } catch {
          // Step may have been deleted concurrently
        }
      })();
    }
  };

  const flushNotesSave = () => {
    if (notesSaveTimer) {
      clearTimeout(notesSaveTimer);
      notesSaveTimer = null;
      void (async () => {
        try {
          await updateStep(step.id, { notes: step.notes });
          announce(uiText(uiLang, "savedStatus"));
        } catch {
          // Step may have been deleted concurrently
        }
      })();
    }
  };

  const titleInput = el("input", {
    type: "text",
    value: step.title,
    placeholder: uiText(uiLang, "stepTitlePlaceholder"),
    attrs: { "aria-label": `Step ${stepNum} title` },
    on: {
      click: (ev) => ev.stopPropagation(),
      input: () => {
        step.title = titleInput.value;
        if (titleSaveTimer) clearTimeout(titleSaveTimer);
        titleSaveTimer = setTimeout(flushTitleSave, 300);
      },
      blur: flushTitleSave,
    },
  });

  const notesInput = el("textarea", {
    rows: 2,
    value: step.notes,
    placeholder: uiText(uiLang, "stepNotesPlaceholder"),
    attrs: { "aria-label": `Step ${stepNum} notes` },
    on: {
      click: (ev) => ev.stopPropagation(),
      input: () => {
        step.notes = notesInput.value;
        if (notesSaveTimer) clearTimeout(notesSaveTimer);
        notesSaveTimer = setTimeout(flushNotesSave, 350);
      },
      blur: flushNotesSave,
    },
  });

  const moveUpBtn = el(
    "button",
    {
      type: "button",
      className: "btn icon-btn btn-ghost",
      disabled: idx === 0,
      attrs: { "aria-label": `Move step ${stepNum} up` },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          if (stepMutationInFlight) return;
          void handleReorderStep(step.id, idx - 1);
        },
      },
    },
    [svgIcon(ICONS.up, 14)],
  );

  const moveDownBtn = el(
    "button",
    {
      type: "button",
      className: "btn icon-btn btn-ghost",
      disabled: idx === activeSteps.length - 1,
      attrs: { "aria-label": `Move step ${stepNum} down` },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          if (stepMutationInFlight) return;
          void handleReorderStep(step.id, idx + 1);
        },
      },
    },
    [svgIcon(ICONS.down, 14)],
  );

  const dupBtn = el(
    "button",
    {
      type: "button",
      className: "btn icon-btn btn-ghost",
      attrs: { "aria-label": `Duplicate step ${stepNum}` },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          if (stepMutationInFlight || dupBtn.disabled) return;
          stepMutationInFlight = true;
          dupBtn.disabled = true;
          void (async () => {
            try {
              const cloned = await duplicateStep(step.id);
              if (activeProject) {
                await sendRuntimeMessage({
                  type: "SOPTAPE_SYNC_PROJECT_COUNT",
                  projectId: activeProject.id,
                });
                activeSteps = await listSteps(activeProject.id);
                // Re-bake numbered thumbnails for duplicated and subsequent steps
                const startIdx = activeSteps.findIndex((s) => s.id === cloned.id);
                for (let i = Math.max(0, startIdx); i < activeSteps.length; i++) {
                  const s = activeSteps[i]!;
                  await rebakeStepThumbnail(s, i + 1, { order: s.order });
                }
                activeStepId = cloned.id;
                selectedLayerId = null;
                await renderStepCardsList();
                await loadActiveStepBitmapAndRender();
                syncToolbarStates();
              }
            } finally {
              stepMutationInFlight = false;
              dupBtn.disabled = false;
            }
          })();
        },
      },
    },
    [svgIcon(ICONS.copy, 14)],
  );

  const delBtn = el(
    "button",
    {
      type: "button",
      className: "btn icon-btn btn-ghost",
      attrs: { "aria-label": `Delete step ${stepNum}` },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          if (stepMutationInFlight || delBtn.disabled) return;
          stepMutationInFlight = true;
          delBtn.disabled = true;
          if (titleSaveTimer) {
            clearTimeout(titleSaveTimer);
            titleSaveTimer = null;
          }
          if (notesSaveTimer) {
            clearTimeout(notesSaveTimer);
            notesSaveTimer = null;
          }
          void (async () => {
            try {
              await deleteStepCascade(step.id);
              if (!activeProject) return;
              await sendRuntimeMessage({
                type: "SOPTAPE_SYNC_PROJECT_COUNT",
                projectId: activeProject.id,
              });
              activeSteps = await listSteps(activeProject.id);
              // Re-bake subsequent step thumbnails so dynamic step numbers update
              for (let i = Math.max(0, idx); i < activeSteps.length; i++) {
                const s = activeSteps[i]!;
                await rebakeStepThumbnail(s, i + 1, { order: s.order });
              }
              if (activeStepId === step.id) {
                activeStepId = activeSteps[Math.min(idx, activeSteps.length - 1)]?.id ?? null;
                selectedLayerId = null;
              }
              await renderStepCardsList();
              await loadActiveStepBitmapAndRender();
              syncToolbarStates();
            } finally {
              stepMutationInFlight = false;
              delBtn.disabled = false;
            }
          })();
        },
      },
    },
    [svgIcon(ICONS.trash, 14)],
  );

  const stepBadgeBtn = el("button", {
    type: "button",
    className: "step-num-pill",
    text: String(stepNum),
    attrs: {
      "aria-label": `Select step ${stepNum}`,
      "aria-current": isSelected ? "step" : undefined,
    },
    on: {
      click: (ev) => {
        ev.stopPropagation();
        void activateStepInStudio(step.id);
      },
    },
  });

  const stepActionsRow = el("div", null, [
    moveUpBtn,
    moveDownBtn,
    dupBtn,
    delBtn,
  ]);
  stepActionsRow.style.display = "flex";
  stepActionsRow.style.gap = "2px";

  const headerRow = el("div", { className: "brand-row" }, [
    stepBadgeBtn,
    stepActionsRow,
  ]);

  const cardChildren: HTMLElement[] = [headerRow];

  const blobs = await getStepBlobs(step.id);
  if (blobs?.thumbBlob) {
    const thumbUrl = URL.createObjectURL(blobs.thumbBlob);
    activeThumbUrls.push(thumbUrl);
    cardChildren.push(
      el("img", {
        className: "thumb-preview",
        src: thumbUrl,
        alt: step.title,
        dataset: { thumbStepId: step.id },
      }),
    );
  }

  cardChildren.push(titleInput, notesInput);

  if (step.sanitizedUrl) {
    cardChildren.push(
      el("div", {
        className: "muted-text",
        text: formatHostPath(step.sanitizedUrl),
      }),
    );
  }

  const card = el(
    "li",
    {
      className: isSelected ? "stream-card active" : "stream-card",
      draggable: true,
      dataset: { stepId: step.id },
      on: {
        click: () => {
          void activateStepInStudio(step.id);
        },
        dragstart: (ev) => {
          draggedStepId = step.id;
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "move";
            ev.dataTransfer.setData("text/plain", step.id);
          }
        },
        dragover: (ev) => {
          ev.preventDefault();
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        },
        drop: (ev) => {
          ev.preventDefault();
          if (draggedStepId && draggedStepId !== step.id) {
            const idToMove = draggedStepId;
            draggedStepId = null;
            void handleReorderStep(idToMove, idx);
          }
        },
      },
    },
    cardChildren,
  );

  return card;
}

async function handleReorderStep(stepId: string, targetIndex: number): Promise<void> {
  if (!activeProject || stepMutationInFlight) return;
  stepMutationInFlight = true;
  try {
    activeSteps = await reorderStep(activeProject.id, stepId, targetIndex);
    // Re-bake thumbnails so numbered beacons on thumbnails reflect new dynamic order!
    for (let i = 0; i < activeSteps.length; i++) {
      const s = activeSteps[i]!;
      await rebakeStepThumbnail(s, i + 1, { order: s.order });
    }
    await renderStepCardsList();
    renderActiveCanvas();
    announce(uiLang === "zh-CN" ? "已更新步骤顺序" : "Reordered steps");
  } finally {
    stepMutationInFlight = false;
  }
}

async function loadActiveStepBitmapAndRender(): Promise<void> {
  const loadGen = ++bitmapLoadGeneration;
  closeActiveBitmap();
  const current = getActiveStep();
  if (!current) {
    renderActiveCanvas();
    syncToolbarStates();
    return;
  }
  const targetStepId = current.step.id;
  const blobs = await getStepBlobs(targetStepId);
  if (loadGen !== bitmapLoadGeneration || activeStepId !== targetStepId) {
    return;
  }
  if (blobs?.rawBlob) {
    try {
      const bmp = await createImageBitmap(blobs.rawBlob);
      if (loadGen !== bitmapLoadGeneration || activeStepId !== targetStepId) {
        try {
          bmp.close();
        } catch {
          // ignore
        }
        return;
      }
      closeActiveBitmap();
      activeBitmap = bmp;
    } catch {
      announce(
        uiLang === "zh-CN"
          ? "无法解码当前步骤图像，请尝试重新截屏或删除该步骤"
          : "Unable to decode step image; try re-capturing or removing this step",
      );
    }
  }
  renderActiveCanvas();
  syncToolbarStates();
}

function renderActiveCanvas(previewHook?: (ctx: CanvasRenderingContext2D) => void): void {
  const current = getActiveStep();
  if (!current || !activeBitmap) {
    studioCanvas.hidden = true;
    emptyCanvasHint.hidden = false;
    return;
  }

  studioCanvas.hidden = false;
  emptyCanvasHint.hidden = true;

  renderStepToCanvas({
    source: activeBitmap,
    step: current.step,
    stepNumber: current.index + 1,
    targetCanvas: studioCanvas,
    selectedLayerId,
  });

  if (previewHook) {
    const ctx = studioCanvas.getContext("2d");
    if (ctx) previewHook(ctx);
  }
}

function findThumbImgElement(stepId: string): HTMLImageElement | null {
  const imgs = stepListEl.querySelectorAll("img[data-thumb-step-id]");
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i] as HTMLImageElement;
    if (img.dataset.thumbStepId === stepId) {
      return img;
    }
  }
  return null;
}

async function persistActiveStepAndThumb(): Promise<void> {
  const current = getActiveStep();
  if (!current || !activeBitmap) return;
  const { step, index } = current;

  const thumbRendered = renderStepToCanvas({
    source: activeBitmap,
    step,
    stepNumber: index + 1,
    maxWidth: 320,
  });
  const thumbBlob = await canvasToBlob(thumbRendered.canvas, "image/png");
  await updateStep(
    step.id,
    {
      redactions: step.redactions,
      annotations: step.annotations,
      crop: step.crop,
      clickPoint: step.clickPoint,
      targetHighlightColor: step.targetHighlightColor,
    },
    thumbBlob,
  );

  // Live-swap thumbnail in left step card without leaking previous ObjectURL or disrupting focus
  const imgEl = findThumbImgElement(step.id);
  if (imgEl) {
    const prevSrc = imgEl.src;
    const url = URL.createObjectURL(thumbBlob);
    activeThumbUrls.push(url);
    imgEl.src = url;
    revokeSingleThumbUrl(prevSrc);
  }

  syncToolbarStates();
  announce(uiText(uiLang, "savedStatus"));
}

// ============================================================================
// Interactive Canvas Pointer Hit-Testing, Resize Handles & Drawing Engine
// ============================================================================

function pointerEventToCanvasCoords(ev: MouseEvent | PointerEvent): { cx: number; cy: number } {
  const rect = studioCanvas.getBoundingClientRect();
  const scaleX = studioCanvas.width / Math.max(1, rect.width);
  const scaleY = studioCanvas.height / Math.max(1, rect.height);
  return {
    cx: (ev.clientX - rect.left) * scaleX,
    cy: (ev.clientY - rect.top) * scaleY,
  };
}

function updateHoverCursorOnCanvas(step: SopStep, cx: number, cy: number): void {
  if (activeTool !== "select") {
    studioCanvas.style.cursor = "crosshair";
    return;
  }

  const handleHit = hitTestSelectedLayerHandle(
    step,
    selectedLayerId,
    cx,
    cy,
    studioCanvas.width,
    studioCanvas.height,
  );
  if (handleHit) {
    if (handleHit.kind === "corner") {
      studioCanvas.style.cursor = cursorForCorner(handleHit.corner);
    } else {
      studioCanvas.style.cursor = "grab";
    }
    return;
  }

  const bodyHit = hitTestStepLayerBody(step, cx, cy, studioCanvas.width, studioCanvas.height);
  if (bodyHit) {
    studioCanvas.style.cursor = bodyHit.id === selectedLayerId ? "move" : "grab";
    return;
  }

  studioCanvas.style.cursor = "default";
}

function openCalloutDialogForAnnotation(ann: AnnotationItem): void {
  calloutTextDialog.returnValue = "";
  calloutTextInput.value = ann.text ?? "";
  calloutTextDialog.showModal();
  calloutTextInput.focus();
  calloutTextInput.select();
}

function wireCanvasInteractions(): void {
  let dragging = false;
  let dragMoved = false;
  let promotedDefaultBeacon = false;
  let hasSpeculativeSnapshot = false;
  let startCx = 0;
  let startCy = 0;
  let startNorm = { x: 0, y: 0 };
  let activeHandle: ActiveHandleHit | null = null;
  let moveOriginPoints: number[] | null = null;
  let moveOriginRect: NormalizedRect | null = null;

  studioCanvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const current = getActiveStep();
    if (!current || !activeBitmap) return;
    const { step } = current;
    const cropRect = getActiveCropRect(step, true);
    const { cx, cy } = pointerEventToCanvasCoords(ev);
    const norm = unprojectCanvasToNorm(cx, cy, cropRect, studioCanvas.width, studioCanvas.height);

    studioCanvas.setPointerCapture(ev.pointerId);
    dragging = true;
    dragMoved = false;
    promotedDefaultBeacon = false;
    hasSpeculativeSnapshot = false;
    startCx = cx;
    startCy = cy;
    startNorm = norm;
    activeHandle = null;
    moveOriginPoints = null;
    moveOriginRect = null;

    if (activeTool === "select") {
      // 1. Check 4-corner resize handles & arrow endpoint handles on the currently selected layer first!
      const handleHit = hitTestSelectedLayerHandle(
        step,
        selectedLayerId,
        cx,
        cy,
        studioCanvas.width,
        studioCanvas.height,
      );
      if (handleHit) {
        pushUndoSnapshot(step, false);
        hasSpeculativeSnapshot = true;
        activeHandle = handleHit;
        if (handleHit.kind === "corner") {
          studioCanvas.style.cursor = cursorForCorner(handleHit.corner);
          if (handleHit.layerKind === "redaction") {
            const red = step.redactions.find((r) => r.id === handleHit.layerId);
            if (red) moveOriginRect = { ...red.rect };
          } else {
            const ann = step.annotations.find((a) => a.id === handleHit.layerId);
            if (ann && ann.points.length >= 4) {
              moveOriginRect = {
                x: ann.points[0]!,
                y: ann.points[1]!,
                w: ann.points[2]!,
                h: ann.points[3]!,
              };
            }
          }
        } else {
          studioCanvas.style.cursor = "grabbing";
          const ann = step.annotations.find((a) => a.id === handleHit.layerId);
          if (ann) moveOriginPoints = [...ann.points];
        }
        renderActiveCanvas();
        syncToolbarStates();
        return;
      }

      // 2. Otherwise hit-test layer bodies
      const hit = hitTestStepLayerBody(step, cx, cy, studioCanvas.width, studioCanvas.height);
      if (!hit) {
        selectedLayerId = null;
        studioCanvas.style.cursor = "default";
        renderActiveCanvas();
        syncToolbarStates();
        dragging = false;
        try {
          studioCanvas.releasePointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        return;
      }

      pushUndoSnapshot(step, false);
      hasSpeculativeSnapshot = true;
      studioCanvas.style.cursor = "grabbing";

      if (hit.kind === "default-beacon" && step.clickPoint) {
        promotedDefaultBeacon = true;
        const promoted: AnnotationItem = {
          id: crypto.randomUUID(),
          type: "beacon",
          color: step.targetHighlightColor || "#EF4444",
          strokeWidth: 2.5,
          points: [step.clickPoint.x, step.clickPoint.y],
        };
        step.annotations.push(promoted);
        selectedLayerId = promoted.id;
        moveOriginPoints = [...promoted.points];
      } else if (hit.kind === "annotation") {
        selectedLayerId = hit.id;
        const ann = step.annotations.find((a) => a.id === hit.id);
        if (ann) moveOriginPoints = [...ann.points];
      } else if (hit.kind === "redaction") {
        selectedLayerId = hit.id;
        const red = step.redactions.find((r) => r.id === hit.id);
        if (red) moveOriginRect = { ...red.rect };
      }

      renderActiveCanvas();
      syncToolbarStates();
    } else {
      studioCanvas.style.cursor = "crosshair";
    }
  });

  studioCanvas.addEventListener("pointermove", (ev) => {
    const current = getActiveStep();
    if (!current || !activeBitmap) return;
    const { step } = current;
    const { cx, cy } = pointerEventToCanvasCoords(ev);

    if (!dragging) {
      updateHoverCursorOnCanvas(step, cx, cy);
      return;
    }

    const cropRect = getActiveCropRect(step, true);
    const currNorm = unprojectCanvasToNorm(
      cx,
      cy,
      cropRect,
      studioCanvas.width,
      studioCanvas.height,
    );

    if (Math.hypot(cx - startCx, cy - startCy) > 2.5) {
      dragMoved = true;
    }

    if (activeTool === "select" && selectedLayerId) {
      // Handle A: 4-corner resize (`nw`, `ne`, `sw`, `se`) on RedactionBox or rect AnnotationItem
      if (activeHandle && activeHandle.kind === "corner" && moveOriginRect) {
        const { rect: resized, activeCorner } = resizeNormalizedRectByCorner(
          moveOriginRect,
          activeHandle.corner,
          currNorm,
          0.01,
        );
        studioCanvas.style.cursor = cursorForCorner(activeCorner);

        if (activeHandle.layerKind === "redaction") {
          const red = step.redactions.find((r) => r.id === activeHandle!.layerId);
          if (red) {
            red.rect = resized;
            renderActiveCanvas();
            return;
          }
        } else {
          const ann = step.annotations.find((a) => a.id === activeHandle!.layerId);
          if (ann) {
            ann.points = [resized.x, resized.y, resized.w, resized.h];
            renderActiveCanvas();
            return;
          }
        }
      }

      // Handle B: Arrow / Callout independent `tail` or `tip` endpoint drag
      if (activeHandle && activeHandle.kind === "arrow-endpoint" && moveOriginPoints) {
        const ann = step.annotations.find((a) => a.id === activeHandle!.layerId);
        if (ann) {
          studioCanvas.style.cursor = "grabbing";
          ann.points = moveArrowEndpoint(moveOriginPoints, activeHandle.endpoint, currNorm);
          renderActiveCanvas();
          return;
        }
      }

      // Handle C: Layer body translation
      const dx = currNorm.x - startNorm.x;
      const dy = currNorm.y - startNorm.y;
      studioCanvas.style.cursor = "grabbing";

      const ann = step.annotations.find((a) => a.id === selectedLayerId);
      if (ann && moveOriginPoints) {
        if (ann.type === "beacon" && moveOriginPoints.length >= 2) {
          ann.points[0] = Math.max(0, Math.min(1, moveOriginPoints[0]! + dx));
          ann.points[1] = Math.max(0, Math.min(1, moveOriginPoints[1]! + dy));
          step.clickPoint = { x: ann.points[0], y: ann.points[1] };
        } else if (ann.type === "rect" && moveOriginPoints.length >= 4) {
          const w = moveOriginPoints[2]!;
          const h = moveOriginPoints[3]!;
          ann.points[0] = Math.max(0, Math.min(1 - w, moveOriginPoints[0]! + dx));
          ann.points[1] = Math.max(0, Math.min(1 - h, moveOriginPoints[1]! + dy));
        } else if (
          (ann.type === "arrow" || ann.type === "callout") &&
          moveOriginPoints.length >= 4
        ) {
          ann.points = translateArrowPoints(moveOriginPoints, dx, dy);
        }
        renderActiveCanvas();
        return;
      }

      const red = step.redactions.find((r) => r.id === selectedLayerId);
      if (red && moveOriginRect) {
        red.rect.x = Math.max(0, Math.min(1 - moveOriginRect.w, moveOriginRect.x + dx));
        red.rect.y = Math.max(0, Math.min(1 - moveOriginRect.h, moveOriginRect.y + dy));
        renderActiveCanvas();
        return;
      }
    }

    // Live rubber-band preview for drawing tools
    if (activeTool === "redact" || activeTool === "rect") {
      const rx = Math.min(startCx, cx);
      const ry = Math.min(startCy, cy);
      const rw = Math.abs(cx - startCx);
      const rh = Math.abs(cy - startCy);
      renderActiveCanvas((ctx) => {
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = activeTool === "redact" ? "#38BDF8" : activeAnnotationColor;
        ctx.fillStyle =
          activeTool === "redact"
            ? "rgba(15, 23, 42, 0.35)"
            : hexToRgba(activeAnnotationColor, 0.12);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      });
    } else if (activeTool === "arrow") {
      renderActiveCanvas((ctx) => {
        ctx.save();
        ctx.lineWidth = 3;
        ctx.strokeStyle = activeAnnotationColor;
        ctx.beginPath();
        ctx.moveTo(startCx, startCy);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.restore();
      });
    }
  });

  const finishPointerDrag = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    activeHandle = null;
    try {
      studioCanvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }

    const current = getActiveStep();
    if (!current || !activeBitmap) return;
    const { step } = current;
    const cropRect = getActiveCropRect(step, true);
    const { cx, cy } = pointerEventToCanvasCoords(ev);
    const endNorm = unprojectCanvasToNorm(
      cx,
      cy,
      cropRect,
      studioCanvas.width,
      studioCanvas.height,
    );

    if (activeTool === "select") {
      hasSpeculativeSnapshot = false;
      updateHoverCursorOnCanvas(step, cx, cy);
      if (dragMoved || promotedDefaultBeacon) {
        stepHistory.commitSpeculativeEdit(step.id);
        void persistActiveStepAndThumb();
      } else {
        // Discard speculative undo snapshot if user clicked to select without moving
        stepHistory.discardTopUndo(step.id);
        syncToolbarStates();
      }
      return;
    }

    const minX = Math.min(startNorm.x, endNorm.x);
    const minY = Math.min(startNorm.y, endNorm.y);
    const w = Math.abs(endNorm.x - startNorm.x);
    const h = Math.abs(endNorm.y - startNorm.y);

    if (activeTool === "redact") {
      if (w < 0.01 || h < 0.01) {
        renderActiveCanvas();
        return;
      }
      pushUndoSnapshot(step);
      const box: RedactionBox = {
        id: crypto.randomUUID(),
        rect: { x: minX, y: minY, w, h },
        style: (activeRedactStyleSelect.value as RedactionStyle) || "pixelate",
        source: "manual",
        reason: "manual",
      };
      step.redactions.push(box);
      selectedLayerId = box.id;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
      return;
    }

    if (activeTool === "rect") {
      if (w < 0.01 || h < 0.01) {
        renderActiveCanvas();
        return;
      }
      pushUndoSnapshot(step);
      const ann: AnnotationItem = {
        id: crypto.randomUUID(),
        type: "rect",
        color: activeAnnotationColor,
        strokeWidth: 2.5,
        points: [minX, minY, w, h],
      };
      step.annotations.push(ann);
      selectedLayerId = ann.id;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
      return;
    }

    if (activeTool === "arrow") {
      if (Math.hypot(w, h) < 0.015) {
        renderActiveCanvas();
        return;
      }
      pushUndoSnapshot(step);
      const ann: AnnotationItem = {
        id: crypto.randomUUID(),
        type: "arrow",
        color: activeAnnotationColor,
        strokeWidth: 3,
        points: [startNorm.x, startNorm.y, endNorm.x, endNorm.y],
      };
      step.annotations.push(ann);
      selectedLayerId = ann.id;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
    }
  };

  studioCanvas.addEventListener("pointerup", finishPointerDrag);
  studioCanvas.addEventListener("pointercancel", (ev) => {
    if (!dragging) return;
    dragging = false;
    activeHandle = null;
    if (hasSpeculativeSnapshot) {
      hasSpeculativeSnapshot = false;
      const current = getActiveStep();
      if (current) {
        stepHistory.revertSpeculativeEdit(current.step);
      }
    }
    try {
      studioCanvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    renderActiveCanvas();
    syncToolbarStates();
  });

  // Double-click on canvas:
  // 1) On an arrow / callout annotation -> immediately select and open calloutTextDialog!
  // 2) On empty canvas in Select mode -> place numbered click beacon if the step has none!
  studioCanvas.addEventListener("dblclick", (ev) => {
    const current = getActiveStep();
    if (!current || !activeBitmap) return;
    const { step } = current;
    const { cx, cy } = pointerEventToCanvasCoords(ev);

    const handleHit = hitTestSelectedLayerHandle(
      step,
      selectedLayerId,
      cx,
      cy,
      studioCanvas.width,
      studioCanvas.height,
    );
    if (handleHit && handleHit.kind === "arrow-endpoint") {
      const ann = step.annotations.find((a) => a.id === handleHit.layerId);
      if (ann && (ann.type === "arrow" || ann.type === "callout")) {
        selectedLayerId = ann.id;
        renderActiveCanvas();
        syncToolbarStates();
        openCalloutDialogForAnnotation(ann);
        return;
      }
    }

    const hit = hitTestStepLayerBody(step, cx, cy, studioCanvas.width, studioCanvas.height);
    if (hit && hit.kind === "annotation") {
      const ann = step.annotations.find((a) => a.id === hit.id);
      if (ann && (ann.type === "arrow" || ann.type === "callout")) {
        selectedLayerId = ann.id;
        renderActiveCanvas();
        syncToolbarStates();
        openCalloutDialogForAnnotation(ann);
        return;
      }
    }

    if (!hit && activeTool === "select") {
      const hasAnyBeacon =
        step.annotations.some((a) => a.type === "beacon") || Boolean(step.clickPoint);
      if (!hasAnyBeacon) {
        const cropRect = getActiveCropRect(step, true);
        const norm = unprojectCanvasToNorm(
          cx,
          cy,
          cropRect,
          studioCanvas.width,
          studioCanvas.height,
        );
        pushUndoSnapshot(step);
        const beacon: AnnotationItem = {
          id: crypto.randomUUID(),
          type: "beacon",
          color: activeAnnotationColor,
          strokeWidth: 2.5,
          points: [norm.x, norm.y],
        };
        step.clickPoint = { x: norm.x, y: norm.y };
        step.annotations.push(beacon);
        selectedLayerId = beacon.id;
        renderActiveCanvas();
        void persistActiveStepAndThumb();
        announce(uiText(uiLang, "placedBeacon"));
      }
    }
  });
}

// ============================================================================
// Offline Exporters & 1-Click Clipboard Copy (Step PNG + Standalone Markdown)
// ============================================================================

async function renderAllStepsForExport(redactionsOnly = false): Promise<
  Array<{
    step: SopStep;
    pngBlob: Blob;
    pngBytes: Uint8Array;
    dataUrl: string;
    width: number;
    height: number;
  }>
> {
  const results: Array<{
    step: SopStep;
    pngBlob: Blob;
    pngBytes: Uint8Array;
    dataUrl: string;
    width: number;
    height: number;
  }> = [];

  for (let i = 0; i < activeSteps.length; i++) {
    const step = activeSteps[i]!;
    const blobs = await getStepBlobs(step.id);
    const rawBlob =
      blobs?.rawBlob ??
      (await createNotePlaceholderBlob(step.title || `Step ${i + 1}`)).blob;

    const bmp = await createImageBitmap(rawBlob);
    try {
      const rendered = renderStepToCanvas({
        source: bmp,
        step,
        stepNumber: i + 1,
        redactionsOnly,
      });
      const pngBlob = await canvasToBlob(rendered.canvas, "image/png");
      const pngBytes = await blobToUint8Array(pngBlob);
      const dataUrl = await blobToDataUrl(pngBlob);
      results.push({
        step,
        pngBlob,
        pngBytes,
        dataUrl,
        width: rendered.width,
        height: rendered.height,
      });
    } finally {
      bmp.close();
    }
  }

  return results;
}

async function handleCopyActiveStepPng(): Promise<void> {
  const current = getActiveStep();
  if (!current || !activeBitmap) return;
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("Clipboard image API unavailable");
    }
    const rendered = renderStepToCanvas({
      source: activeBitmap,
      step: current.step,
      stepNumber: current.index + 1,
      selectedLayerId: null,
    });
    const pngBlob = await canvasToBlob(rendered.canvas, "image/png");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    flashCopyButtonState(copyStepPngBtn, true);
    announce(uiText(uiLang, "copiedStepPng"));
  } catch {
    flashCopyButtonState(copyStepPngBtn, false);
    announce(uiText(uiLang, "copyFailed"));
  }
}

async function handleCopyMarkdown(): Promise<void> {
  await flushPendingProjectSave();
  if (!activeProject || activeSteps.length === 0) return;
  const mdText = buildClipboardMarkdown({
    project: activeProject,
    steps: activeSteps,
  });
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("Clipboard text API unavailable");
    }
    await navigator.clipboard.writeText(mdText);
    flashCopyButtonState(copyMdBtn, true);
    announce(uiText(uiLang, "copiedMd"));
  } catch {
    flashCopyButtonState(copyMdBtn, false);
    announce(uiText(uiLang, "copyFailed"));
  }
}

async function handleExportHtml(triggerPrintTab: boolean): Promise<void> {
  await flushPendingProjectSave();
  if (!activeProject || activeSteps.length === 0) {
    announce(uiLang === "zh-CN" ? "请先录制或添加至少一个步骤再导出" : "Add or record at least one step before exporting");
    return;
  }
  announce(uiLang === "zh-CN" ? "正在烘焙脱敏图像并生成 HTML……" : "Baking redactions & building HTML...");
  const rendered = await renderAllStepsForExport(false);
  const htmlSteps: HtmlStepAsset[] = rendered.map((r) => ({
    step: r.step,
    dataUrl: r.dataUrl,
  }));
  const htmlString = buildStandaloneHtml({
    project: activeProject,
    steps: htmlSteps,
  });
  const blob = new Blob([htmlString], { type: "text/html;charset=utf-8" });
  const slug = slugifyFilename(activeProject.title);

  if (triggerPrintTab) {
    const url = URL.createObjectURL(blob);
    if (ext?.tabs?.create) {
      await ext.tabs.create({ url });
    } else {
      window.open(url, "_blank", "noopener");
    }
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
    announce(
      uiLang === "zh-CN"
        ? "已打开打印预览页，点击右上角「打印 / 另存为 PDF」或按 Ctrl+P 即可导出矢量 A4 PDF"
        : "Opened standalone guide — press Ctrl+P or click 'Print / Save PDF' for A4 vector PDF",
    );
  } else {
    await downloadBlob(blob, `${slug}.html`);
    announce(uiLang === "zh-CN" ? `已导出 ${slug}.html` : `Exported ${slug}.html`);
  }
}

async function handleExportDocx(): Promise<void> {
  await flushPendingProjectSave();
  if (!activeProject || activeSteps.length === 0) {
    announce(uiLang === "zh-CN" ? "请先录制或添加至少一个步骤再导出" : "Add or record at least one step before exporting");
    return;
  }
  announce(uiLang === "zh-CN" ? "正在生成原生 Word (.docx)……" : "Generating native Word (.docx)...");
  const rendered = await renderAllStepsForExport(false);
  const docxSteps: DocxStepAsset[] = rendered.map((r) => ({
    step: r.step,
    pngBytes: r.pngBytes,
    width: r.width,
    height: r.height,
  }));
  const docxBytes = await buildDocx({
    project: activeProject,
    steps: docxSteps,
  });
  const slug = slugifyFilename(activeProject.title);
  const blob = new Blob([docxBytes as unknown as BlobPart], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  await downloadBlob(blob, `${slug}.docx`);
  announce(uiLang === "zh-CN" ? `已导出 ${slug}.docx` : `Exported ${slug}.docx`);
}

async function handleExportMarkdown(): Promise<void> {
  await flushPendingProjectSave();
  if (!activeProject || activeSteps.length === 0) {
    announce(uiLang === "zh-CN" ? "请先录制或添加至少一个步骤再导出" : "Add or record at least one step before exporting");
    return;
  }
  announce(uiLang === "zh-CN" ? "正在打包 Markdown + PNG ZIP……" : "Packaging Markdown + PNG .zip...");
  const rendered = await renderAllStepsForExport(false);
  const mdSteps: MarkdownStepAsset[] = rendered.map((r) => ({
    step: r.step,
    pngBytes: r.pngBytes,
  }));
  const zipBytes = await buildMarkdownZip({
    project: activeProject,
    steps: mdSteps,
  });
  const slug = slugifyFilename(activeProject.title);
  const blob = new Blob([zipBytes as unknown as BlobPart], { type: "application/zip" });
  await downloadBlob(blob, `${slug}-markdown.zip`);
  announce(
    uiLang === "zh-CN" ? `已导出 ${slug}-markdown.zip` : `Exported ${slug}-markdown.zip`,
  );
}

async function ensurePngBytes(blob: Blob): Promise<Uint8Array> {
  const bytes = await blobToUint8Array(blob);
  const isPng =
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  if (isPng) return bytes;

  const bmp = await createImageBitmap(blob);
  try {
    const c = createCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error("2D context unavailable");
    ctx.drawImage(bmp, 0, 0);
    const pngBlob = await canvasToBlob(c, "image/png");
    return blobToUint8Array(pngBlob);
  } finally {
    bmp.close();
  }
}

async function runExportGuarded(task: () => Promise<void>): Promise<void> {
  if (exportInFlight) return;
  exportInFlight = true;
  try {
    await task();
  } catch (err) {
    announce(
      uiLang === "zh-CN"
        ? `导出失败：${err instanceof Error ? err.message : String(err)}`
        : `Export failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    exportInFlight = false;
  }
}

async function handleExportProjectArchive(mode: ArchiveExportMode): Promise<void> {
  await flushPendingProjectSave();
  if (!activeProject || activeSteps.length === 0) {
    announce(uiLang === "zh-CN" ? "请先录制或添加至少一个步骤再导出" : "Add or record at least one step before exporting");
    return;
  }
  announce(
    uiLang === "zh-CN" ? "正在打包 .soptape.zip 工程包……" : "Building .soptape.zip archive...",
  );

  const archiveSteps: Array<{ step: SopStep; imageBytes: Uint8Array }> = [];
  if (mode === "redacted") {
    const prebaked = await renderAllStepsForExport(true);
    for (const r of prebaked) {
      archiveSteps.push({ step: r.step, imageBytes: r.pngBytes });
    }
  } else {
    for (let i = 0; i < activeSteps.length; i++) {
      const step = activeSteps[i]!;
      const blobs = await getStepBlobs(step.id);
      const raw =
        blobs?.rawBlob ??
        (await createNotePlaceholderBlob(step.title || `Step ${i + 1}`)).blob;
      archiveSteps.push({ step, imageBytes: await ensurePngBytes(raw) });
    }
  }

  const zipBytes = await buildProjectArchiveZip({
    project: activeProject,
    steps: archiveSteps,
    mode,
  });
  const slug = slugifyFilename(activeProject.title);
  const blob = new Blob([zipBytes as unknown as BlobPart], { type: "application/zip" });
  await downloadBlob(blob, `${slug}.soptape.zip`);
  announce(
    uiLang === "zh-CN" ? `已导出 ${slug}.soptape.zip` : `Exported ${slug}.soptape.zip`,
  );
}

// ============================================================================
// Wire Controls, Toolbar Actions, Keyboard Shortcuts & Dialogs
// ============================================================================

function deleteSelectedLayer(): void {
  const current = getActiveStep();
  if (!current || !selectedLayerId) return;
  const { step } = current;

  pushUndoSnapshot(step);
  const beforeRed = step.redactions.length;
  step.redactions = step.redactions.filter((r) => r.id !== selectedLayerId);
  if (step.redactions.length === beforeRed) {
    const removedBeacon = step.annotations.some(
      (a) => a.id === selectedLayerId && a.type === "beacon",
    );
    step.annotations = step.annotations.filter((a) => a.id !== selectedLayerId);
    if (removedBeacon || selectedLayerId === "default-beacon") {
      // Clear fallback clickPoint so deleted beacon does not resurrect as ghost default-beacon
      step.clickPoint = undefined;
    }
  }
  selectedLayerId = null;
  renderActiveCanvas();
  void persistActiveStepAndThumb();
}

function undoActiveStepLayer(): void {
  const current = getActiveStep();
  if (!current) return;
  const { step } = current;
  if (!stepHistory.undo(step)) return;
  selectedLayerId = null;
  renderActiveCanvas();
  void persistActiveStepAndThumb();
}

function redoActiveStepLayer(): void {
  const current = getActiveStep();
  if (!current) return;
  const { step } = current;
  if (!stepHistory.redo(step)) return;
  selectedLayerId = null;
  renderActiveCanvas();
  void persistActiveStepAndThumb();
}

function setActiveStepZoom(zoom: number): void {
  const current = getActiveStep();
  if (!current) return;
  const { step } = current;
  pushUndoSnapshot(step);
  step.crop = computeSmartCrop({
    zoom,
    targetRect: step.targetRect,
    clickPoint: step.clickPoint,
  });
  renderActiveCanvas();
  void persistActiveStepAndThumb();
}

async function insertManualStepFromBlob(rawBlob: Blob, customTitle?: string): Promise<void> {
  if (!activeProject) return;
  const current = getActiveStep();
  const prevOrder = current ? current.step.order : (activeSteps.at(-1)?.order ?? null);
  const nextOrder =
    current && current.index < activeSteps.length - 1
      ? (activeSteps[current.index + 1]?.order ?? null)
      : null;
  const { order, needsRebalance } = computeOrderBetween(prevOrder, nextOrder);

  const bmp = await createImageBitmap(rawBlob);
  let width = 1280;
  let height = 720;
  let normalizedRawBlob: Blob = rawBlob;
  let thumbBlob: Blob = rawBlob;

  const title =
    customTitle ||
    (activeProject.language === "zh-CN" ? "补充说明步骤" : "Manual Instruction Step");

  const step: SopStep = {
    id: crypto.randomUUID(),
    projectId: activeProject.id,
    order,
    createdAt: Date.now(),
    actionKind: "manual_note",
    title,
    notes: "",
    sanitizedUrl: "",
    pageTitle: "",
    viewportWidth: bmp.width,
    viewportHeight: bmp.height,
    imageWidth: bmp.width,
    imageHeight: bmp.height,
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  };

  try {
    width = bmp.width;
    height = bmp.height;
    step.imageWidth = width;
    step.imageHeight = height;
    // Normalize non-PNG uploads (JPEG/WebP) to PNG so raw .soptape.zip exports always pass PNG magic verification
    if (rawBlob.type !== "image/png") {
      const normCanvas = createCanvas(width, height);
      const normCtx = normCanvas.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (normCtx) {
        normCtx.drawImage(bmp, 0, 0);
        normalizedRawBlob = await canvasToBlob(normCanvas, "image/png");
      }
    }
    const rendered = renderStepToCanvas({
      source: bmp,
      step,
      stepNumber: current ? current.index + 2 : activeSteps.length + 1,
      maxWidth: 320,
    });
    thumbBlob = await canvasToBlob(rendered.canvas, "image/png");
  } finally {
    bmp.close();
  }

  await addStepWithBlobs(step, normalizedRawBlob, thumbBlob);
  if (needsRebalance) {
    await rebalanceProjectStepOrders(activeProject.id);
  }
  await sendRuntimeMessage({
    type: "SOPTAPE_SYNC_PROJECT_COUNT",
    projectId: activeProject.id,
  });
  activeSteps = await listSteps(activeProject.id);
  // Re-bake any subsequent steps whose dynamic stepNumber shifted +1
  const insertedIdx = activeSteps.findIndex((s) => s.id === step.id);
  for (let i = Math.max(0, insertedIdx + 1); i < activeSteps.length; i++) {
    const s = activeSteps[i]!;
    await rebakeStepThumbnail(s, i + 1, { order: s.order });
  }
  activeStepId = step.id;
  selectedLayerId = null;
  await renderStepCardsList();
  await loadActiveStepBitmapAndRender();
  syncToolbarStates();
  announce(uiLang === "zh-CN" ? "已插入新步骤" : "Inserted manual step");
}

function wireStudioEvents(): void {
  window.addEventListener("pagehide", () => {
    void flushPendingProjectSave();
    revokeStepThumbs();
    closeActiveBitmap();
  });

  projectSelect.addEventListener("change", () => {
    if (projectSelect.value) {
      void selectProject(projectSelect.value);
    }
  });

  newProjectBtn.addEventListener("click", () => {
    if (stepMutationInFlight || newProjectBtn.disabled) return;
    stepMutationInFlight = true;
    newProjectBtn.disabled = true;
    void (async () => {
      try {
        await flushPendingProjectSave();
        const created = await createProject({ language: uiLang });
        await loadProjectsDropdown(created.id);
        announce(uiLang === "zh-CN" ? "已创建空白指南" : "Created new blank SOP guide");
      } finally {
        stepMutationInFlight = false;
        newProjectBtn.disabled = false;
      }
    })();
  });

  deleteProjectBtn.addEventListener("click", () => {
    if (!activeProject) return;
    deleteProjectDialog.returnValue = "";
    deleteProjectDialog.showModal();
  });

  deleteProjectDialog.addEventListener("close", () => {
    const val = deleteProjectDialog.returnValue;
    deleteProjectDialog.returnValue = "";
    if (val === "delete" && activeProject) {
      const targetId = activeProject.id;
      void (async () => {
        await flushPendingProjectSave();
        await deleteProjectCascade(targetId);
        await sendRuntimeMessage({
          type: "SOPTAPE_SYNC_PROJECT_COUNT",
          projectId: targetId,
        });
        await loadProjectsDropdown(null);
        announce(uiLang === "zh-CN" ? "已删除该本地指南" : "Deleted local guide");
      })();
    }
  });

  studioLangBtn.addEventListener("click", () => {
    uiLang = uiLang === "en" ? "zh-CN" : "en";
    applyLocalizedChrome();
    void renderStepCardsList();
  });

  studioThemeBtn?.addEventListener("click", () => {
    activeTheme = cycleThemePreference(activeTheme);
    applyThemeToDocument(activeTheme);
    syncStudioThemeButton();
    void saveThemePreference(activeTheme);
  });

  subscribeThemePreference((nextTheme) => {
    activeTheme = nextTheme;
    applyThemeToDocument(activeTheme);
    syncStudioThemeButton();
  });

  projTitleInput.addEventListener("input", () => {
    scheduleProjectSave({ title: projTitleInput.value });
  });
  projTitleInput.addEventListener("blur", () => {
    void flushPendingProjectSave();
  });

  projDescInput.addEventListener("input", () => {
    scheduleProjectSave({ description: projDescInput.value });
  });
  projDescInput.addEventListener("blur", () => {
    void flushPendingProjectSave();
  });

  projLangSelect.addEventListener("change", () => {
    const nextLang = (projLangSelect.value as SopLanguage) || "en";
    uiLang = nextLang;
    applyLocalizedChrome();
    if (!activeProject) return;
    const targetProjectId = activeProject.id;
    void (async () => {
      await flushPendingProjectSave();
      const updatedProj = await updateProject(targetProjectId, { language: nextLang });
      if (!activeProject || activeProject.id !== targetProjectId) return;
      activeProject = updatedProj;
      // Re-format steps that carry structured semantic targetLabel metadata & re-bake modified thumbnails
      for (let i = 0; i < activeSteps.length; i++) {
        const s = activeSteps[i]!;
        if (s.targetLabel && s.actionKind !== "manual_note") {
          const nextTitle = formatStepTitle({
            actionKind: s.actionKind,
            language: nextLang,
            targetLabel: s.targetLabel,
            optionText: s.optionText,
            shortcutCombo: s.shortcutCombo,
            url: s.sanitizedUrl,
            isSensitive: s.actionKind === "input_sensitive",
          });
          if (nextTitle !== s.title) {
            s.title = nextTitle;
            await rebakeStepThumbnail(s, i + 1, { title: s.title });
          }
        }
      }
      await renderStepCardsList();
      renderActiveCanvas();
      announce(
        nextLang === "zh-CN"
          ? "已将步骤模板切换为简体中文"
          : "Switched step templates to English",
      );
    })();
  });

  projRedactSelect.addEventListener("change", () => {
    const nextStyle = (projRedactSelect.value as RedactionStyle) || "pixelate";
    if (!activeProject) return;
    const targetProjectId = activeProject.id;
    const prevDefaultStyle = activeProject.redactionDefaultStyle;
    void (async () => {
      await flushPendingProjectSave();
      const updatedProj = await updateProject(targetProjectId, {
        redactionDefaultStyle: nextStyle,
      });
      if (!activeProject || activeProject.id !== targetProjectId) return;
      activeProject = updatedProj;
      // Apply new global redaction style across auto-detected & default-styled redaction boxes
      // and re-bake thumbBlob across ALL modified steps so every left-pane card updates immediately!
      for (let i = 0; i < activeSteps.length; i++) {
        const s = activeSteps[i]!;
        let changed = false;
        for (const r of s.redactions) {
          if ((r.source !== "manual" || r.style === prevDefaultStyle) && r.style !== nextStyle) {
            r.style = nextStyle;
            changed = true;
          }
        }
        if (changed) {
          await rebakeStepThumbnail(s, i + 1, { redactions: s.redactions });
        }
      }
      syncActiveRedactStyleDropdown();
      await renderStepCardsList();
      renderActiveCanvas();
      announce(
        uiLang === "zh-CN"
          ? "已重新烘焙全部步骤的隐私打码缩略图"
          : "Updated & re-baked redaction thumbnails across all modified steps",
      );
    })();
  });

  projAutoZoomChk.addEventListener("change", () => {
    scheduleProjectSave({ autoZoomDefault: projAutoZoomChk.checked });
  });

  insertNoteBtn.addEventListener("click", () => {
    if (!activeProject || stepMutationInFlight || insertNoteBtn.disabled) return;
    stepMutationInFlight = true;
    insertNoteBtn.disabled = true;
    void (async () => {
      try {
        const title = uiLang === "zh-CN" ? "注意事项与操作说明" : "Important Checkpoint";
        const sub =
          uiLang === "zh-CN"
            ? "可在左侧填写详细图文备注，或在右侧画布双击放置序号 / 添加批注"
            : "Add detailed step instructions on the left or annotate on canvas";
        const { blob } = await createNotePlaceholderBlob(title, sub);
        await insertManualStepFromBlob(blob, title);
      } finally {
        stepMutationInFlight = false;
        insertNoteBtn.disabled = !activeProject;
      }
    })();
  });

  uploadStepImgBtn.addEventListener("click", () => uploadStepImgInput.click());
  uploadStepImgInput.addEventListener("change", () => {
    const file = uploadStepImgInput.files?.[0];
    uploadStepImgInput.value = "";
    if (!file) return;
    void (async () => {
      try {
        await insertManualStepFromBlob(file, file.name.replace(/\.[^.]+$/, ""));
      } catch (err) {
        announce(
          uiLang === "zh-CN"
            ? `无法导入该图片：${err instanceof Error ? err.message : String(err)}`
            : `Failed to insert image: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
  });

  pasteStepImgBtn?.addEventListener("click", () => {
    if (!activeProject) return;
    void (async () => {
      try {
        if (!navigator.clipboard?.read) {
          announce(uiText(uiLang, "pasteUseShortcutHint"));
          return;
        }
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => /^image\//i.test(t));
          if (imgType) {
            const blob = await item.getType(imgType);
            await insertManualStepFromBlob(blob, uiText(uiLang, "pastedStepTitle"));
            announce(uiText(uiLang, "pastedStepSuccess"));
            return;
          }
        }
        announce(uiText(uiLang, "pasteNoImage"));
      } catch {
        announce(uiText(uiLang, "pasteUseShortcutHint"));
      }
    })();
  });

  window.addEventListener("paste", (ev: ClipboardEvent) => {
    if (deleteProjectDialog.open || calloutTextDialog.open || archiveModeDialog.open) {
      return;
    }
    const targetEl = ev.target as HTMLElement | null;
    const tag = (targetEl?.tagName || "").toUpperCase();
    const isTextInputTarget =
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      Boolean(targetEl && targetEl.isContentEditable);

    const imgBlob = extractClipboardImageForStudio(ev.clipboardData, isTextInputTarget);
    if (!imgBlob) {
      // Leave normal text pasting inside <input> / <textarea> completely untouched!
      return;
    }
    if (!activeProject) return;

    ev.preventDefault();
    void (async () => {
      try {
        await insertManualStepFromBlob(imgBlob, uiText(uiLang, "pastedStepTitle"));
        announce(uiText(uiLang, "pastedStepSuccess"));
      } catch (err) {
        announce(
          uiLang === "zh-CN"
            ? `粘贴截图失败：${err instanceof Error ? err.message : String(err)}`
            : `Failed to paste image: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
  });

  // Canvas Tools & 4-Color Annotation Palette
  toolSelectBtn.addEventListener("click", () => setTool("select"));
  toolRedactBtn.addEventListener("click", () => setTool("redact"));
  toolRectBtn.addEventListener("click", () => setTool("rect"));
  toolArrowBtn.addEventListener("click", () => setTool("arrow"));

  for (const btn of colorSwatchButtons) {
    btn.addEventListener("click", () => {
      const hex = (btn.dataset.annColor || "").toUpperCase();
      const matched = ANNOTATION_PALETTE.find((c) => c === hex);
      if (matched) {
        selectAnnotationColor(matched);
      }
    });
  }

  activeRedactStyleSelect.addEventListener("change", () => {
    const nextStyle = (activeRedactStyleSelect.value as RedactionStyle) || "pixelate";
    const current = getActiveStep();
    if (!current || !selectedLayerId) return;
    const red = current.step.redactions.find((r) => r.id === selectedLayerId);
    if (red && red.style !== nextStyle) {
      pushUndoSnapshot(current.step);
      red.style = nextStyle;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
    }
  });

  editCalloutBtn.addEventListener("click", () => {
    const current = getActiveStep();
    if (!current || !selectedLayerId) return;
    const ann = current.step.annotations.find((a) => a.id === selectedLayerId);
    if (!ann || (ann.type !== "arrow" && ann.type !== "callout")) return;
    openCalloutDialogForAnnotation(ann);
  });

  calloutCancelBtn?.addEventListener("click", () => {
    calloutTextDialog.close("cancel");
  });

  calloutTextDialog.addEventListener("close", () => {
    const val = calloutTextDialog.returnValue;
    calloutTextDialog.returnValue = "";
    if (val !== "save") return;
    const current = getActiveStep();
    if (!current || !selectedLayerId) return;
    const ann = current.step.annotations.find((a) => a.id === selectedLayerId);
    if (!ann) return;
    pushUndoSnapshot(current.step);
    const trimmed = calloutTextInput.value.trim();
    ann.text = trimmed || undefined;
    ann.type = trimmed ? "callout" : "arrow";
    renderActiveCanvas();
    void persistActiveStepAndThumb();
  });

  deleteLayerBtn.addEventListener("click", () => deleteSelectedLayer());
  undoLayerBtn.addEventListener("click", () => undoActiveStepLayer());
  redoLayerBtn?.addEventListener("click", () => redoActiveStepLayer());

  zoom1xBtn.addEventListener("click", () => setActiveStepZoom(1.0));
  zoom15xBtn.addEventListener("click", () => setActiveStepZoom(1.5));
  zoom2xBtn.addEventListener("click", () => setActiveStepZoom(2.0));

  // Clipboard Productivity Actions & Exporters
  copyStepPngBtn?.addEventListener("click", () => void handleCopyActiveStepPng());
  copyMdBtn?.addEventListener("click", () => void handleCopyMarkdown());

  exportHtmlBtn.addEventListener("click", () => void runExportGuarded(() => handleExportHtml(false)));
  exportPrintBtn.addEventListener("click", () => void runExportGuarded(() => handleExportHtml(true)));
  exportDocxBtn.addEventListener("click", () => void runExportGuarded(() => handleExportDocx()));
  exportMdBtn.addEventListener("click", () => void runExportGuarded(() => handleExportMarkdown()));
  exportArchiveBtn.addEventListener("click", () => {
    archiveModeDialog.returnValue = "";
    archiveModeDialog.showModal();
  });

  archiveModeDialog.addEventListener("close", () => {
    const val = archiveModeDialog.returnValue;
    archiveModeDialog.returnValue = "";
    if (val !== "export") return;
    const rawRadio = document.getElementById("arch-mode-raw") as HTMLInputElement | null;
    const mode: ArchiveExportMode = rawRadio?.checked ? "raw" : "redacted";
    void runExportGuarded(() => handleExportProjectArchive(mode));
  });

  importArchiveBtn.addEventListener("click", () => importArchiveInput.click());
  importArchiveInput.addEventListener("change", () => {
    const file = importArchiveInput.files?.[0];
    importArchiveInput.value = "";
    if (!file) return;
    void (async () => {
      try {
        await flushPendingProjectSave();
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await importProjectArchiveToDb(bytes);
        await loadProjectsDropdown(imported.id);
        announce(
          uiLang === "zh-CN"
            ? `已成功导入指南「${imported.title}」`
            : `Imported "${imported.title}"`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        announce(uiLang === "zh-CN" ? `导入失败：${msg}` : `Import failed: ${msg}`);
      }
    })();
  });

  // Keyboard shortcuts on Studio workbench
  window.addEventListener("keydown", (ev) => {
    if (deleteProjectDialog.open || calloutTextDialog.open || archiveModeDialog.open) return;
    const tag = ((ev.target as HTMLElement | null)?.tagName || "").toUpperCase();

    // Alt+ArrowUp / Alt+ArrowDown quick step navigation (skip native <select> dropdown open)
    if (
      tag !== "SELECT" &&
      ev.altKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.shiftKey &&
      (ev.key === "ArrowUp" || ev.key === "ArrowDown")
    ) {
      if (activeSteps.length === 0) return;
      ev.preventDefault();
      const current = getActiveStep();
      const nextIdx = current
        ? ev.key === "ArrowUp"
          ? Math.max(0, current.index - 1)
          : Math.min(activeSteps.length - 1, current.index + 1)
        : 0;
      const targetStep = activeSteps[nextIdx];
      if (targetStep && targetStep.id !== activeStepId) {
        void (async () => {
          await activateStepInStudio(targetStep.id);
          stepListEl
            .querySelector(".stream-card.active")
            ?.scrollIntoView?.({ block: "nearest" });
          announce(
            uiLang === "zh-CN"
              ? `第 ${nextIdx + 1} / ${activeSteps.length} 步`
              : `Step ${nextIdx + 1} of ${activeSteps.length}`,
          );
        })();
      }
      return;
    }

    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
      const lower = ev.key.toLowerCase();
      if (lower === "y" && !ev.shiftKey) {
        ev.preventDefault();
        redoActiveStepLayer();
        return;
      }
      if (lower === "z") {
        ev.preventDefault();
        if (ev.shiftKey) {
          redoActiveStepLayer();
        } else {
          undoActiveStepLayer();
        }
        return;
      }
    }
    if ((ev.key === "Delete" || ev.key === "Backspace") && selectedLayerId) {
      ev.preventDefault();
      deleteSelectedLayer();
      return;
    }
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const k = ev.key.toLowerCase();
      if (k === "v") setTool("select");
      else if (k === "r") setTool("redact");
      else if (k === "h") setTool("rect");
      else if (k === "a") setTool("arrow");
    }
  });

  ext?.runtime?.onMessage?.addListener?.((msg: RuntimeMessage) => {
    if (msg?.type === "SOPTAPE_STATE_BROADCAST" && activeProject) {
      if (
        msg.state.projectId === activeProject.id &&
        (msg.latestStepId || msg.state.stepCount !== activeSteps.length)
      ) {
        const targetProjectId = activeProject.id;
        void (async () => {
          const nextSteps = await listSteps(targetProjectId);
          if (!activeProject || activeProject.id !== targetProjectId) return;
          activeSteps = nextSteps;
          if (!activeStepId || !activeSteps.some((s) => s.id === activeStepId)) {
            activeStepId = activeSteps[0]?.id ?? null;
            selectedLayerId = null;
          }
          await renderStepCardsList();
          await loadActiveStepBitmapAndRender();
          syncToolbarStates();
        })();
      }
    }
  });
}

async function initStudio(): Promise<void> {
  wireStudioEvents();
  wireCanvasInteractions();
  const [savedTheme, stateRes] = await Promise.all([
    loadThemePreference(),
    sendRuntimeMessage({ type: "SOPTAPE_GET_STATE" }),
  ]);
  activeTheme = savedTheme;
  if (stateRes.state?.language === "zh-CN" || stateRes.state?.language === "en") {
    uiLang = stateRes.state.language;
  }
  applyThemeToDocument(activeTheme);
  applyLocalizedChrome();

  const params = new URLSearchParams(window.location.search);
  const requestedProjectId = params.get("project");
  await loadProjectsDropdown(requestedProjectId);
}

void initStudio();
