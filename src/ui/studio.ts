/**
 * SOPTape Studio 2-Pane SOP Workbench (`src/ui/studio.ts`).
 *
 * Left Pane:
 *  - Project metadata editor (title, description, EN/zh-CN language toggle,
 *    global redaction style, global auto-zoom toggle)
 *  - Step cards with Move Up / Move Down / Drag reorder (updating float-gap `order`),
 *    Insert Manual Note Step, Insert Local Screenshot Step, Duplicate/Delete step,
 *    inline title & notes editor
 *
 * Right Pane:
 *  - Interactive non-destructive `<canvas>` editor with pointer hit-testing & drawing tools:
 *    `Select / Move Beacon`, `Draw Redaction Box`, `Draw Highlight Box`, `Draw Arrow / Callout`,
 *    `Delete Selected Layer`, per-step `1x / 1.5x / 2x` Smart Zoom toggle, and Undo
 *  - Top toolbar with 1-click offline export (`HTML / PDF`, `Print PDF`, `Word .docx`,
 *    `Markdown .zip`, `.soptape.zip` Export & Import).
 */
import { computeSmartCrop } from "../canvas/auto-crop.js";
import {
  canvasToBlob,
  createNotePlaceholderBlob,
  getActiveCropRect,
  getAnnotationCanvasBounds,
  projectNormToCanvas,
  renderStepToCanvas,
  unprojectCanvasToNorm,
} from "../canvas/renderer.js";
import { formatStepTitle } from "../content/semantic-label.js";
import {
  buildProjectArchiveZip,
  importProjectArchiveToDb,
  type ArchiveExportMode,
} from "../export/archive-exporter.js";
import { buildDocx, type DocxStepAsset } from "../export/docx-exporter.js";
import { buildStandaloneHtml, type HtmlStepAsset } from "../export/html-exporter.js";
import { buildMarkdownZip, type MarkdownStepAsset } from "../export/markdown-exporter.js";
import { clearChildren, el, ICONS, svgIcon } from "../shared/dom.js";
import { downloadBlob, ext, uiText } from "../shared/platform.js";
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
  reorderStep,
  updateProject,
  updateStep,
} from "../storage/idb.js";
import {
  computeOrderBetween,
  defaultCropViewport,
  type AnnotationItem,
  type CropViewport,
  type NormalizedRect,
  type RedactionBox,
  type RedactionStyle,
  type SopLanguage,
  type SopProject,
  type SopStep,
} from "../storage/schema.js";

type CanvasTool = "select" | "redact" | "rect" | "arrow";

interface StepLayerSnapshot {
  redactions: RedactionBox[];
  annotations: AnnotationItem[];
  crop: CropViewport;
  clickPoint?: { x: number; y: number };
}

let uiLang: SopLanguage = "en";
let projectsCache: SopProject[] = [];
let activeProject: SopProject | null = null;
let activeSteps: SopStep[] = [];
let activeStepId: string | null = null;
let activeBitmap: ImageBitmap | null = null;
let activeTool: CanvasTool = "select";
let selectedLayerId: string | null = null;
let draggedStepId: string | null = null;

const undoStacks = new Map<string, StepLayerSnapshot[]>();
const activeThumbUrls: string[] = [];

// DOM References
const projectSelect = document.getElementById("project-select") as HTMLSelectElement;
const newProjectBtn = document.getElementById("new-project-btn") as HTMLButtonElement;
const deleteProjectBtn = document.getElementById("delete-project-btn") as HTMLButtonElement;
const studioLangBtn = document.getElementById("studio-lang-btn") as HTMLButtonElement;
const studioStatus = document.getElementById("studio-status") as HTMLElement;

const exportHtmlBtn = document.getElementById("export-html-btn") as HTMLButtonElement;
const exportPrintBtn = document.getElementById("export-print-btn") as HTMLButtonElement;
const exportDocxBtn = document.getElementById("export-docx-btn") as HTMLButtonElement;
const exportMdBtn = document.getElementById("export-md-btn") as HTMLButtonElement;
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
const uploadStepImgBtn = document.getElementById("upload-step-img-btn") as HTMLButtonElement;
const uploadStepImgInput = document.getElementById("upload-step-img-input") as HTMLInputElement;
const stepListEl = document.getElementById("studio-step-list") as HTMLOListElement;

const toolSelectBtn = document.getElementById("tool-select-btn") as HTMLButtonElement;
const toolRedactBtn = document.getElementById("tool-redact-btn") as HTMLButtonElement;
const activeRedactStyleSelect = document.getElementById("active-redact-style") as HTMLSelectElement;
const toolRectBtn = document.getElementById("tool-rect-btn") as HTMLButtonElement;
const toolArrowBtn = document.getElementById("tool-arrow-btn") as HTMLButtonElement;

const editCalloutBtn = document.getElementById("edit-callout-btn") as HTMLButtonElement;
const deleteLayerBtn = document.getElementById("delete-layer-btn") as HTMLButtonElement;
const undoLayerBtn = document.getElementById("undo-layer-btn") as HTMLButtonElement;
const zoom1xBtn = document.getElementById("zoom-1x-btn") as HTMLButtonElement;
const zoom15xBtn = document.getElementById("zoom-15x-btn") as HTMLButtonElement;
const zoom2xBtn = document.getElementById("zoom-2x-btn") as HTMLButtonElement;

const emptyCanvasHint = document.getElementById("empty-canvas-hint") as HTMLElement;
const studioCanvas = document.getElementById("studio-canvas") as HTMLCanvasElement;

const deleteProjectDialog = document.getElementById("delete-project-dialog") as HTMLDialogElement;
const calloutTextDialog = document.getElementById("callout-text-dialog") as HTMLDialogElement;
const calloutTextInput = document.getElementById("callout-text-input") as HTMLInputElement;
const archiveModeDialog = document.getElementById("archive-mode-dialog") as HTMLDialogElement;

function announce(msg: string): void {
  if (studioStatus) studioStatus.textContent = msg;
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

function pushUndoSnapshot(step: SopStep): void {
  const stack = undoStacks.get(step.id) ?? [];
  stack.push({
    redactions: structuredClone(step.redactions),
    annotations: structuredClone(step.annotations),
    crop: structuredClone(step.crop),
    clickPoint: step.clickPoint ? { ...step.clickPoint } : undefined,
  });
  if (stack.length > 30) stack.shift();
  undoStacks.set(step.id, stack);
  syncToolbarStates();
}

function applyLocalizedChrome(): void {
  document.documentElement.lang = uiLang;
  studioLangBtn.textContent = uiLang === "zh-CN" ? "中文" : "EN";

  const metaHeading = document.getElementById("meta-heading");
  const lblProjTitle = document.getElementById("lbl-proj-title");
  const lblProjDesc = document.getElementById("lbl-proj-desc");
  const lblProjLang = document.getElementById("lbl-proj-lang");
  const lblProjRedact = document.getElementById("lbl-proj-redact");
  const lblProjAutoZoom = document.getElementById("lbl-proj-autozoom");

  if (metaHeading) metaHeading.textContent = uiText(uiLang, "projectMeta");
  if (lblProjTitle) lblProjTitle.textContent = uiText(uiLang, "projectTitle");
  if (lblProjDesc) lblProjDesc.textContent = uiText(uiLang, "projectDesc");
  if (lblProjLang) lblProjLang.textContent = uiText(uiLang, "stepLang");
  if (lblProjRedact) lblProjRedact.textContent = uiText(uiLang, "redactStyle");
  if (lblProjAutoZoom) lblProjAutoZoom.textContent = uiText(uiLang, "autoZoom");

  insertNoteBtn.textContent = uiText(uiLang, "insertNoteStep");
  exportHtmlBtn.textContent = uiText(uiLang, "exportHtml");
  exportPrintBtn.textContent = uiText(uiLang, "exportPrintPdf");
  exportDocxBtn.textContent = uiText(uiLang, "exportDocx");
  exportMdBtn.textContent = uiText(uiLang, "exportMd");
  exportArchiveBtn.textContent = uiText(uiLang, "exportArchive");
  importArchiveBtn.textContent = uiText(uiLang, "importArchive");

  toolSelectBtn.textContent = uiText(uiLang, "toolSelect");
  toolRedactBtn.textContent = uiText(uiLang, "toolRedact");
  toolRectBtn.textContent = uiText(uiLang, "toolHighlight");
  toolArrowBtn.textContent = uiText(uiLang, "toolArrow");
  editCalloutBtn.textContent = uiText(uiLang, "editCallout");
  deleteLayerBtn.textContent = uiText(uiLang, "deleteLayer");
  undoLayerBtn.textContent = uiText(uiLang, "undo");
  emptyCanvasHint.textContent = uiText(uiLang, "emptyStudio");
}

function setTool(tool: CanvasTool): void {
  activeTool = tool;
  studioCanvas.dataset.tool = tool;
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
  exportArchiveBtn.disabled = !hasExportable;
  deleteProjectBtn.disabled = !activeProject;
  insertNoteBtn.disabled = !activeProject;
  uploadStepImgBtn.disabled = !activeProject;

  if (!current) {
    deleteLayerBtn.disabled = true;
    editCalloutBtn.disabled = true;
    undoLayerBtn.disabled = true;
    zoom1xBtn.setAttribute("aria-pressed", "true");
    zoom15xBtn.setAttribute("aria-pressed", "false");
    zoom2xBtn.setAttribute("aria-pressed", "false");
    return;
  }

  const { step } = current;
  deleteLayerBtn.disabled = !selectedLayerId;

  const selAnn = step.annotations.find((a) => a.id === selectedLayerId);
  editCalloutBtn.disabled = !(selAnn && (selAnn.type === "arrow" || selAnn.type === "callout"));

  const stack = undoStacks.get(step.id);
  undoLayerBtn.disabled = !stack || stack.length === 0;

  const z = step.crop?.enabled ? step.crop.zoom : 1.0;
  zoom1xBtn.setAttribute("aria-pressed", String(!step.crop?.enabled || z < 1.25));
  zoom15xBtn.setAttribute("aria-pressed", String(Boolean(step.crop?.enabled && z >= 1.25 && z < 1.8)));
  zoom2xBtn.setAttribute("aria-pressed", String(Boolean(step.crop?.enabled && z >= 1.8)));
}

async function loadProjectsDropdown(preferredProjectId?: string | null): Promise<void> {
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

async function renderStepCardsList(): Promise<void> {
  revokeStepThumbs();
  clearChildren(stepListEl);

  stepsCountLabel.textContent = `${activeSteps.length} ${uiText(uiLang, "stepsUnit")}`;

  for (let idx = 0; idx < activeSteps.length; idx++) {
    const step = activeSteps[idx]!;
    const stepNum = idx + 1;
    const isSelected = step.id === activeStepId;

    const card = await buildStudioStepCard(step, idx, stepNum, isSelected);
    stepListEl.appendChild(card);
  }
}

async function buildStudioStepCard(
  step: SopStep,
  idx: number,
  stepNum: number,
  isSelected: boolean,
): Promise<HTMLLIElement> {
  let titleSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let notesSaveTimer: ReturnType<typeof setTimeout> | null = null;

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
        titleSaveTimer = setTimeout(() => {
          void (async () => {
            await updateStep(step.id, { title: step.title });
            announce(uiText(uiLang, "savedStatus"));
          })();
        }, 300);
      },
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
        notesSaveTimer = setTimeout(() => {
          void (async () => {
            await updateStep(step.id, { notes: step.notes });
            announce(uiText(uiLang, "savedStatus"));
          })();
        }, 350);
      },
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
          void (async () => {
            const cloned = await duplicateStep(step.id);
            if (activeProject) {
              activeSteps = await listSteps(activeProject.id);
              activeStepId = cloned.id;
              await renderStepCardsList();
              await loadActiveStepBitmapAndRender();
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
          void (async () => {
            await deleteStepCascade(step.id);
            if (!activeProject) return;
            activeSteps = await listSteps(activeProject.id);
            if (activeStepId === step.id) {
              activeStepId = activeSteps[Math.min(idx, activeSteps.length - 1)]?.id ?? null;
            }
            await renderStepCardsList();
            await loadActiveStepBitmapAndRender();
            syncToolbarStates();
          })();
        },
      },
    },
    [svgIcon(ICONS.trash, 14)],
  );

  const headerRow = el("div", { className: "brand-row" }, [
    el("span", { className: "step-num-pill", text: String(stepNum) }),
    el("div", { style: "display: flex; gap: 2px;" } as never, [
      moveUpBtn,
      moveDownBtn,
      dupBtn,
      delBtn,
    ]),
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
          if (activeStepId !== step.id) {
            activeStepId = step.id;
            selectedLayerId = null;
            void (async () => {
              await renderStepCardsList();
              await loadActiveStepBitmapAndRender();
              syncToolbarStates();
            })();
          }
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
  if (!activeProject) return;
  activeSteps = await reorderStep(activeProject.id, stepId, targetIndex);
  // Re-bake thumbnails so numbered beacons on thumbnails reflect new dynamic order!
  for (let i = 0; i < activeSteps.length; i++) {
    const s = activeSteps[i]!;
    const blobs = await getStepBlobs(s.id);
    if (blobs?.rawBlob) {
      const bmp = await createImageBitmap(blobs.rawBlob);
      try {
        const rendered = renderStepToCanvas({
          source: bmp,
          step: s,
          stepNumber: i + 1,
          maxWidth: 320,
        });
        const newThumb = await canvasToBlob(rendered.canvas, "image/png");
        await updateStep(s.id, { order: s.order }, newThumb);
      } finally {
        bmp.close();
      }
    }
  }
  await renderStepCardsList();
  renderActiveCanvas();
  announce(uiLang === "zh-CN" ? "已更新步骤顺序" : "Reordered steps");
}

async function loadActiveStepBitmapAndRender(): Promise<void> {
  closeActiveBitmap();
  const current = getActiveStep();
  if (!current) {
    renderActiveCanvas();
    return;
  }
  const blobs = await getStepBlobs(current.step.id);
  if (blobs?.rawBlob) {
    activeBitmap = await createImageBitmap(blobs.rawBlob);
  }
  renderActiveCanvas();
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
    },
    thumbBlob,
  );

  // Live-swap thumbnail in left step card without disrupting focus
  const imgEl = stepListEl.querySelector(
    `img[data-thumb-step-id="${step.id}"]`,
  ) as HTMLImageElement | null;
  if (imgEl) {
    const url = URL.createObjectURL(thumbBlob);
    activeThumbUrls.push(url);
    imgEl.src = url;
  }

  syncToolbarStates();
  announce(uiText(uiLang, "savedStatus"));
}

// ============================================================================
// Interactive Canvas Pointer Hit-Testing & Drawing Engine
// ============================================================================

function pointerEventToCanvasCoords(ev: PointerEvent): { cx: number; cy: number } {
  const rect = studioCanvas.getBoundingClientRect();
  const scaleX = studioCanvas.width / Math.max(1, rect.width);
  const scaleY = studioCanvas.height / Math.max(1, rect.height);
  return {
    cx: (ev.clientX - rect.left) * scaleX,
    cy: (ev.clientY - rect.top) * scaleY,
  };
}

function hitTestLayerOnCanvas(
  step: SopStep,
  cx: number,
  cy: number,
): { kind: "annotation" | "redaction" | "default-beacon"; id: string } | null {
  const cropRect = getActiveCropRect(step, true);
  const outW = studioCanvas.width;
  const outH = studioCanvas.height;
  const scale = Math.max(0.55, Math.min(2.2, outW / 1100));

  // 1. Check annotations in reverse paint order
  for (let i = step.annotations.length - 1; i >= 0; i--) {
    const ann = step.annotations[i]!;
    const bounds = getAnnotationCanvasBounds(ann, cropRect, outW, outH, scale);
    if (
      bounds &&
      cx >= bounds.x &&
      cx <= bounds.x + bounds.w &&
      cy >= bounds.y &&
      cy <= bounds.y + bounds.h
    ) {
      return { kind: "annotation", id: ann.id };
    }
  }

  // 2. Check redaction boxes in reverse order
  for (let i = step.redactions.length - 1; i >= 0; i--) {
    const red = step.redactions[i]!;
    const tl = projectNormToCanvas(red.rect.x, red.rect.y, cropRect, outW, outH);
    const br = projectNormToCanvas(
      red.rect.x + red.rect.w,
      red.rect.y + red.rect.h,
      cropRect,
      outW,
      outH,
    );
    if (cx >= tl.x && cx <= br.x && cy >= tl.y && cy <= br.y) {
      return { kind: "redaction", id: red.id };
    }
  }

  // 3. Check implicit default beacon if step has clickPoint and no explicit beacon annotation
  if (!step.annotations.some((a) => a.type === "beacon") && step.clickPoint) {
    const pt = projectNormToCanvas(step.clickPoint.x, step.clickPoint.y, cropRect, outW, outH);
    if (Math.hypot(cx - pt.x, cy - pt.y) <= 30 * scale) {
      return { kind: "default-beacon", id: "default-beacon" };
    }
  }

  return null;
}

function wireCanvasInteractions(): void {
  let dragging = false;
  let dragMoved = false;
  let startCx = 0;
  let startCy = 0;
  let startNorm = { x: 0, y: 0 };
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
    startCx = cx;
    startCy = cy;
    startNorm = norm;
    moveOriginPoints = null;
    moveOriginRect = null;

    if (activeTool === "select") {
      const hit = hitTestLayerOnCanvas(step, cx, cy);
      if (!hit) {
        selectedLayerId = null;
        renderActiveCanvas();
        syncToolbarStates();
        dragging = false;
        return;
      }

      pushUndoSnapshot(step);

      if (hit.kind === "default-beacon" && step.clickPoint) {
        const promoted: AnnotationItem = {
          id: crypto.randomUUID(),
          type: "beacon",
          color: "#EF4444",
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
    }
  });

  studioCanvas.addEventListener("pointermove", (ev) => {
    if (!dragging) return;
    const current = getActiveStep();
    if (!current || !activeBitmap) return;
    const { step } = current;
    const cropRect = getActiveCropRect(step, true);
    const { cx, cy } = pointerEventToCanvasCoords(ev);
    const currNorm = unprojectCanvasToNorm(
      cx,
      cy,
      cropRect,
      studioCanvas.width,
      studioCanvas.height,
    );

    if (Math.hypot(cx - startCx, cy - startCy) > 3) {
      dragMoved = true;
    }

    if (activeTool === "select" && selectedLayerId) {
      const dx = currNorm.x - startNorm.x;
      const dy = currNorm.y - startNorm.y;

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
          ann.points[0] = Math.max(0, Math.min(1, moveOriginPoints[0]! + dx));
          ann.points[1] = Math.max(0, Math.min(1, moveOriginPoints[1]! + dy));
          ann.points[2] = Math.max(0, Math.min(1, moveOriginPoints[2]! + dx));
          ann.points[3] = Math.max(0, Math.min(1, moveOriginPoints[3]! + dy));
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
        ctx.strokeStyle = activeTool === "redact" ? "#38BDF8" : "#EF4444";
        ctx.fillStyle =
          activeTool === "redact" ? "rgba(15, 23, 42, 0.35)" : "rgba(239, 68, 68, 0.12)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      });
    } else if (activeTool === "arrow") {
      renderActiveCanvas((ctx) => {
        ctx.save();
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#EF4444";
        ctx.beginPath();
        ctx.moveTo(startCx, startCy);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.restore();
      });
    }
  });

  studioCanvas.addEventListener("pointerup", (ev) => {
    if (!dragging) return;
    dragging = false;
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
      if (dragMoved) {
        void persistActiveStepAndThumb();
      } else {
        // Undo the speculative snapshot if user only clicked to select without moving
        const stack = undoStacks.get(step.id);
        if (stack && stack.length > 0) stack.pop();
        syncToolbarStates();
      }
      return;
    }

    const minX = Math.min(startNorm.x, endNorm.x);
    const minY = Math.min(startNorm.y, endNorm.y);
    const w = Math.abs(endNorm.x - startNorm.x);
    const h = Math.abs(endNorm.y - startNorm.y);

    if (activeTool === "redact") {
      if (w < 0.008 || h < 0.008) {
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
      if (w < 0.008 || h < 0.008) {
        renderActiveCanvas();
        return;
      }
      pushUndoSnapshot(step);
      const ann: AnnotationItem = {
        id: crypto.randomUUID(),
        type: "rect",
        color: "#EF4444",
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
        color: "#EF4444",
        strokeWidth: 3,
        points: [startNorm.x, startNorm.y, endNorm.x, endNorm.y],
      };
      step.annotations.push(ann);
      selectedLayerId = ann.id;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
    }
  });
}

// ============================================================================
// Offline Exporters (HTML, Print PDF, Word .docx, Markdown .zip, .soptape.zip)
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

async function handleExportHtml(triggerPrintTab: boolean): Promise<void> {
  if (!activeProject) return;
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
        ? "已打开打印预览页，点击右上角「打印 / 另存为 PDF」即可导出矢量 A4 PDF"
        : "Opened standalone guide — click 'Print / Save PDF' in the top bar for A4 vector PDF",
    );
  } else {
    await downloadBlob(blob, `${slug}.html`);
    announce(uiLang === "zh-CN" ? `已导出 ${slug}.html` : `Exported ${slug}.html`);
  }
}

async function handleExportDocx(): Promise<void> {
  if (!activeProject) return;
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
  if (!activeProject) return;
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

async function handleExportProjectArchive(mode: ArchiveExportMode): Promise<void> {
  if (!activeProject) return;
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
      archiveSteps.push({ step, imageBytes: await blobToUint8Array(raw) });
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
    step.annotations = step.annotations.filter((a) => a.id !== selectedLayerId);
  }
  selectedLayerId = null;
  renderActiveCanvas();
  void persistActiveStepAndThumb();
}

function undoActiveStepLayer(): void {
  const current = getActiveStep();
  if (!current) return;
  const { step } = current;
  const stack = undoStacks.get(step.id);
  const snap = stack?.pop();
  if (!snap) return;

  step.redactions = snap.redactions;
  step.annotations = snap.annotations;
  step.crop = snap.crop;
  step.clickPoint = snap.clickPoint;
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
  const { order } = computeOrderBetween(prevOrder, nextOrder);

  const bmp = await createImageBitmap(rawBlob);
  let width = 1280;
  let height = 720;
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
    const rendered = renderStepToCanvas({
      source: bmp,
      step,
      stepNumber: (current ? current.index + 2 : activeSteps.length + 1),
      maxWidth: 320,
    });
    thumbBlob = await canvasToBlob(rendered.canvas, "image/png");
  } finally {
    bmp.close();
  }

  await addStepWithBlobs(step, rawBlob, thumbBlob);
  activeSteps = await listSteps(activeProject.id);
  activeStepId = step.id;
  selectedLayerId = null;
  await renderStepCardsList();
  await loadActiveStepBitmapAndRender();
  syncToolbarStates();
  announce(uiLang === "zh-CN" ? "已插入新步骤" : "Inserted manual step");
}

function wireStudioEvents(): void {
  projectSelect.addEventListener("change", () => {
    if (projectSelect.value) {
      void selectProject(projectSelect.value);
    }
  });

  newProjectBtn.addEventListener("click", () => {
    void (async () => {
      const created = await createProject({ language: uiLang });
      await loadProjectsDropdown(created.id);
      announce(uiLang === "zh-CN" ? "已创建空白指南" : "Created new blank SOP guide");
    })();
  });

  deleteProjectBtn.addEventListener("click", () => {
    if (!activeProject) return;
    deleteProjectDialog.showModal();
  });

  deleteProjectDialog.addEventListener("close", () => {
    const val = deleteProjectDialog.returnValue;
    deleteProjectDialog.returnValue = "";
    if (val === "delete" && activeProject) {
      const targetId = activeProject.id;
      void (async () => {
        await deleteProjectCascade(targetId);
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

  let metaTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleProjectSave = (patch: Partial<SopProject>) => {
    if (!activeProject) return;
    Object.assign(activeProject, patch);
    if (metaTimer) clearTimeout(metaTimer);
    metaTimer = setTimeout(() => {
      if (!activeProject) return;
      void (async () => {
        activeProject = await updateProject(activeProject.id, patch);
        const opt = projectSelect.querySelector(
          `option[value="${activeProject.id}"]`,
        ) as HTMLOptionElement | null;
        if (opt) opt.textContent = `${activeProject.title} (${activeSteps.length})`;
        announce(uiText(uiLang, "savedStatus"));
      })();
    }, 300);
  };

  projTitleInput.addEventListener("input", () => {
    scheduleProjectSave({ title: projTitleInput.value });
  });

  projDescInput.addEventListener("input", () => {
    scheduleProjectSave({ description: projDescInput.value });
  });

  projLangSelect.addEventListener("change", () => {
    const nextLang = (projLangSelect.value as SopLanguage) || "en";
    uiLang = nextLang;
    applyLocalizedChrome();
    if (!activeProject) return;
    void (async () => {
      activeProject = await updateProject(activeProject.id, { language: nextLang });
      // Re-format steps that still carry structured semantic targetLabel metadata
      for (const s of activeSteps) {
        if (s.targetLabel && s.actionKind !== "manual_note") {
          s.title = formatStepTitle({
            actionKind: s.actionKind,
            language: nextLang,
            targetLabel: s.targetLabel,
            optionText: s.optionText,
            shortcutCombo: s.shortcutCombo,
            url: s.sanitizedUrl,
            isSensitive: s.actionKind === "input_sensitive",
          });
          await updateStep(s.id, { title: s.title });
        }
      }
      await renderStepCardsList();
      announce(
        nextLang === "zh-CN"
          ? "已将步骤模板切换为简体中文"
          : "Switched step templates to English",
      );
    })();
  });

  projRedactSelect.addEventListener("change", () => {
    const nextStyle = (projRedactSelect.value as RedactionStyle) || "pixelate";
    activeRedactStyleSelect.value = nextStyle;
    if (!activeProject) return;
    void (async () => {
      activeProject = await updateProject(activeProject.id, {
        redactionDefaultStyle: nextStyle,
      });
      // Apply new global redaction style across auto-detected redaction boxes
      for (const s of activeSteps) {
        let changed = false;
        for (const r of s.redactions) {
          if (r.source !== "manual" && r.style !== nextStyle) {
            r.style = nextStyle;
            changed = true;
          }
        }
        if (changed) {
          await updateStep(s.id, { redactions: s.redactions });
        }
      }
      renderActiveCanvas();
      await persistActiveStepAndThumb();
    })();
  });

  projAutoZoomChk.addEventListener("change", () => {
    scheduleProjectSave({ autoZoomDefault: projAutoZoomChk.checked });
  });

  insertNoteBtn.addEventListener("click", () => {
    void (async () => {
      const title = uiLang === "zh-CN" ? "注意事项与操作说明" : "Important Checkpoint";
      const sub =
        uiLang === "zh-CN"
          ? "可在左侧填写详细图文备注，或在右侧画布添加批注"
          : "Add detailed step instructions on the left or annotate on canvas";
      const { blob } = await createNotePlaceholderBlob(title, sub);
      await insertManualStepFromBlob(blob, title);
    })();
  });

  uploadStepImgBtn.addEventListener("click", () => uploadStepImgInput.click());
  uploadStepImgInput.addEventListener("change", () => {
    const file = uploadStepImgInput.files?.[0];
    uploadStepImgInput.value = "";
    if (!file) return;
    void insertManualStepFromBlob(file, file.name.replace(/\.[^.]+$/, ""));
  });

  // Canvas Tools
  toolSelectBtn.addEventListener("click", () => setTool("select"));
  toolRedactBtn.addEventListener("click", () => setTool("redact"));
  toolRectBtn.addEventListener("click", () => setTool("rect"));
  toolArrowBtn.addEventListener("click", () => setTool("arrow"));

  activeRedactStyleSelect.addEventListener("change", () => {
    const current = getActiveStep();
    if (!current || !selectedLayerId) return;
    const red = current.step.redactions.find((r) => r.id === selectedLayerId);
    if (red) {
      pushUndoSnapshot(current.step);
      red.style = activeRedactStyleSelect.value as RedactionStyle;
      renderActiveCanvas();
      void persistActiveStepAndThumb();
    }
  });

  editCalloutBtn.addEventListener("click", () => {
    const current = getActiveStep();
    if (!current || !selectedLayerId) return;
    const ann = current.step.annotations.find((a) => a.id === selectedLayerId);
    if (!ann || (ann.type !== "arrow" && ann.type !== "callout")) return;
    calloutTextInput.value = ann.text ?? "";
    calloutTextDialog.showModal();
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

  zoom1xBtn.addEventListener("click", () => setActiveStepZoom(1.0));
  zoom15xBtn.addEventListener("click", () => setActiveStepZoom(1.5));
  zoom2xBtn.addEventListener("click", () => setActiveStepZoom(2.0));

  // Exporters
  exportHtmlBtn.addEventListener("click", () => void handleExportHtml(false));
  exportPrintBtn.addEventListener("click", () => void handleExportHtml(true));
  exportDocxBtn.addEventListener("click", () => void handleExportDocx());
  exportMdBtn.addEventListener("click", () => void handleExportMarkdown());
  exportArchiveBtn.addEventListener("click", () => archiveModeDialog.showModal());

  archiveModeDialog.addEventListener("close", () => {
    const val = archiveModeDialog.returnValue;
    archiveModeDialog.returnValue = "";
    if (val !== "export") return;
    const rawRadio = document.getElementById("arch-mode-raw") as HTMLInputElement | null;
    const mode: ArchiveExportMode = rawRadio?.checked ? "raw" : "redacted";
    void handleExportProjectArchive(mode);
  });

  importArchiveBtn.addEventListener("click", () => importArchiveInput.click());
  importArchiveInput.addEventListener("change", () => {
    const file = importArchiveInput.files?.[0];
    importArchiveInput.value = "";
    if (!file) return;
    void (async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await importProjectArchiveToDb(bytes);
        await loadProjectsDropdown(imported.id);
        announce(
          uiLang === "zh-CN"
            ? `已成功导入指南「${imported.title}」`
            : `Imported "${imported.title}"`,
        );
      } catch (err) {
        announce(
          `Import failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
  });

  // Keyboard shortcuts on Studio workbench (when not typing inside input/textarea/select)
  window.addEventListener("keydown", (ev) => {
    const tag = ((ev.target as HTMLElement | null)?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (deleteProjectDialog.open || calloutTextDialog.open || archiveModeDialog.open) return;

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      undoActiveStepLayer();
      return;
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
    if (msg?.type === "SOPTAPE_STATE_BROADCAST" && msg.latestStepId && activeProject) {
      if (msg.state.projectId === activeProject.id) {
        void (async () => {
          activeSteps = await listSteps(activeProject!.id);
          await renderStepCardsList();
          syncToolbarStates();
        })();
      }
    }
  });
}

async function initStudio(): Promise<void> {
  wireStudioEvents();
  wireCanvasInteractions();
  applyLocalizedChrome();

  const params = new URLSearchParams(window.location.search);
  const requestedProjectId = params.get("project");
  await loadProjectsDropdown(requestedProjectId);
}

void initStudio();
