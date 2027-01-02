/**
 * `.soptape.zip` Project Archive Exporter & Hardened Importer (`src/export/archive-exporter.ts`).
 *
 * Defaults to `mode: "redacted"` (pre-bakes irreversible redactions into base PNGs and strips
 * raw redaction coordinates from `project.json` so sharing an archive with teammates NEVER
 * leaks underlying passwords or PII, while keeping titles, notes, beacons, arrows, and crop editable!).
 * Also supports `mode: "raw"` for personal lossless device backup.
 *
 * Importer Hardening:
 * - Strict `^images\/[A-Za-z0-9._-]+\.png$` image path whitelist (no `..` or traversal)
 * - 8-byte PNG magic header verification on every step image
 * - Strict `ActionKind`, `RedactionStyle`, `RedactionSource`, and `AnnotationType` enum validation
 * - Clamping of all `NormalizedRect`, `clickPoint`, `crop`, and `annotation.points` to finite `[0, 1]`
 */
import { canvasToBlob, renderStepToCanvas } from "../canvas/renderer.js";
import { sanitizeUrl } from "../shared/sanitize.js";
import { addStepWithBlobs, createProject, deleteProjectCascade } from "../storage/idb.js";
import {
  defaultCropViewport,
  ORDER_STEP,
  type ActionKind,
  type AnnotationItem,
  type AnnotationType,
  type CropViewport,
  type NormalizedRect,
  type RedactionBox,
  type RedactionSource,
  type RedactionStyle,
  type SopProject,
  type SopStep,
} from "../storage/schema.js";
import {
  buildZip,
  decodeUtf8,
  readZipEntries,
  type ZipEntryInput,
} from "./zip-writer.js";

export type ArchiveExportMode = "redacted" | "raw";

export interface ArchiveStepInput {
  step: SopStep;
  /** Pre-redacted PNG bytes when `mode === "redacted"`, or raw PNG bytes when `mode === "raw"`. */
  imageBytes: Uint8Array;
}

export interface BuildArchiveInput {
  project: SopProject;
  steps: readonly ArchiveStepInput[];
  mode?: ArchiveExportMode;
}

export interface SopArchiveManifest {
  format: "soptape-archive";
  manifestVersion: 1;
  mode: ArchiveExportMode;
  exportedAt: number;
  project: SopProject;
  steps: Array<{
    step: SopStep;
    imagePath: string;
  }>;
}

export interface ParsedProjectArchive {
  manifestVersion: 1;
  mode: ArchiveExportMode;
  exportedAt: number;
  project: SopProject;
  steps: Array<{
    step: SopStep;
    imageBytes: Uint8Array;
  }>;
}

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_ARCHIVE_IMAGE_PATH_RE = /^images\/[A-Za-z0-9._-]+\.png$/;
const MAX_ARCHIVE_STEPS = 300;
const MAX_VALID_TIMESTAMP_MS = 8.64e15;

const VALID_ACTION_KINDS = new Set<ActionKind>([
  "click",
  "right_click",
  "input_text",
  "input_sensitive",
  "select_option",
  "toggle_check",
  "shortcut",
  "navigate",
  "manual_note",
]);

const VALID_REDACTION_STYLES = new Set<RedactionStyle>(["pixelate", "blur", "solid"]);
const VALID_REDACTION_SOURCES = new Set<RedactionSource>(["auto-dom", "auto-regex", "manual"]);
const VALID_ANNOTATION_TYPES = new Set<AnnotationType>(["beacon", "rect", "arrow", "callout"]);

function hasValidPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 33) return false;
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // First chunk MUST be 13-byte IHDR with positive finite dimensions
  const ihdrLen = view.getUint32(8, false);
  if (
    ihdrLen !== 13 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return false;
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width >= 1 && width <= 16384 && height >= 1 && height <= 16384;
}

function sanitizeTimestamp(val: unknown, fallback: number): number {
  if (
    typeof val === "number" &&
    Number.isFinite(val) &&
    val >= 0 &&
    val <= MAX_VALID_TIMESTAMP_MS
  ) {
    return val;
  }
  return fallback;
}

function clampUnit(val: unknown, fallback = 0): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return val < 0 ? 0 : val > 1 ? 1 : val;
}

function sanitizePositiveDim(val: unknown, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) return fallback;
  return Math.max(1, Math.min(16384, Math.round(val)));
}

function sanitizeNormalizedRect(raw: unknown, minSize = 0.001): NormalizedRect | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  let x = clampUnit(r.x, 0);
  let y = clampUnit(r.y, 0);
  if (x > 1 - minSize) x = Math.max(0, 1 - minSize);
  if (y > 1 - minSize) y = Math.max(0, 1 - minSize);

  const rawW = typeof r.w === "number" && Number.isFinite(r.w) ? r.w : minSize;
  const rawH = typeof r.h === "number" && Number.isFinite(r.h) ? r.h : minSize;
  const w = Math.max(minSize, Math.min(1 - x, rawW));
  const h = Math.max(minSize, Math.min(1 - y, rawH));

  return { x, y, w, h };
}

function sanitizeClickPoint(raw: unknown): { x: number; y: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const p = raw as Record<string, unknown>;
  return {
    x: clampUnit(p.x, 0.5),
    y: clampUnit(p.y, 0.5),
  };
}

function sanitizeCropViewport(raw: unknown): CropViewport {
  if (!raw || typeof raw !== "object") return defaultCropViewport();
  const c = raw as Record<string, unknown>;
  if (!c.enabled) return defaultCropViewport();
  const rect = sanitizeNormalizedRect(c.rect, 0.05) ?? { x: 0, y: 0, w: 1, h: 1 };
  const rawZoom = typeof c.zoom === "number" && Number.isFinite(c.zoom) ? c.zoom : 1.0;
  const zoom = Math.max(1.0, Math.min(4.0, rawZoom));
  const enabled = Boolean(c.enabled) && (rect.w < 0.999 || rect.h < 0.999);
  if (!enabled) return defaultCropViewport();
  return { enabled: true, zoom, rect };
}

function sanitizeRedactionBox(raw: unknown): RedactionBox {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid redaction entry in archive");
  }
  const box = raw as Record<string, unknown>;
  const style = box.style as RedactionStyle;
  if (typeof style !== "string" || !VALID_REDACTION_STYLES.has(style)) {
    throw new Error(`Invalid redaction.style in archive: ${String(box.style)}`);
  }
  const rect = sanitizeNormalizedRect(box.rect, 0.001);
  if (!rect) {
    throw new Error("Invalid redaction.rect in archive");
  }
  const rawSource = box.source as RedactionSource;
  const source: RedactionSource = VALID_REDACTION_SOURCES.has(rawSource) ? rawSource : "manual";

  return {
    id: typeof box.id === "string" && box.id.trim() ? box.id.slice(0, 64) : crypto.randomUUID(),
    rect,
    style,
    source,
    reason: typeof box.reason === "string" ? box.reason.slice(0, 64) : undefined,
  };
}

function sanitizeAnnotationItem(raw: unknown): AnnotationItem {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid annotation entry in archive");
  }
  const ann = raw as Record<string, unknown>;
  const type = ann.type as AnnotationType;
  if (typeof type !== "string" || !VALID_ANNOTATION_TYPES.has(type)) {
    throw new Error(`Invalid annotation.type in archive: ${String(ann.type)}`);
  }
  if (!Array.isArray(ann.points)) {
    throw new Error("Invalid annotation.points in archive");
  }

  let points: number[];
  if (type === "beacon") {
    if (ann.points.length < 2) throw new Error("Beacon annotation requires 2 coordinates");
    points = [clampUnit(ann.points[0], 0.5), clampUnit(ann.points[1], 0.5)];
  } else if (type === "rect") {
    if (ann.points.length < 4) throw new Error("Rect annotation requires 4 coordinates");
    const r = sanitizeNormalizedRect(
      { x: ann.points[0], y: ann.points[1], w: ann.points[2], h: ann.points[3] },
      0.005,
    )!;
    points = [r.x, r.y, r.w, r.h];
  } else {
    if (ann.points.length < 4) throw new Error("Arrow/callout annotation requires 4 coordinates");
    points = [
      clampUnit(ann.points[0], 0),
      clampUnit(ann.points[1], 0),
      clampUnit(ann.points[2], 1),
      clampUnit(ann.points[3], 1),
    ];
  }

  const rawStroke =
    typeof ann.strokeWidth === "number" && Number.isFinite(ann.strokeWidth)
      ? ann.strokeWidth
      : 2.5;
  const strokeWidth = Math.max(1, Math.min(16, rawStroke));
  const color =
    typeof ann.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(ann.color.trim())
      ? ann.color.trim()
      : "#EF4444";

  return {
    id: typeof ann.id === "string" && ann.id.trim() ? ann.id.slice(0, 64) : crypto.randomUUID(),
    type,
    color,
    strokeWidth,
    points,
    text: typeof ann.text === "string" && ann.text.trim() ? ann.text.trim().slice(0, 200) : undefined,
  };
}

export async function buildProjectArchiveZip(
  input: BuildArchiveInput,
): Promise<Uint8Array> {
  const mode: ArchiveExportMode = input.mode ?? "redacted";
  const stepEntries: SopArchiveManifest["steps"] = [];
  const zipEntries: ZipEntryInput[] = [];

  input.steps.forEach((item, idx) => {
    const pad = String(idx + 1).padStart(3, "0");
    const imagePath = `images/step-${pad}.png`;
    const serializedStep: SopStep = {
      ...structuredClone(item.step),
      order: (idx + 1) * ORDER_STEP,
      // In safe "redacted" sharing mode, redactions are already permanently baked into imageBytes
      redactions: mode === "redacted" ? [] : structuredClone(item.step.redactions),
    };

    stepEntries.push({
      step: serializedStep,
      imagePath,
    });

    zipEntries.push({
      path: imagePath,
      data: item.imageBytes,
      store: true,
    });
  });

  const manifest: SopArchiveManifest = {
    format: "soptape-archive",
    manifestVersion: 1,
    mode,
    exportedAt: Date.now(),
    project: {
      ...structuredClone(input.project),
      stepCount: input.steps.length,
    },
    steps: stepEntries,
  };

  zipEntries.unshift({
    path: "project.json",
    data: JSON.stringify(manifest, null, 2),
  });

  return buildZip(zipEntries);
}

export async function parseProjectArchiveZip(
  zipBytes: Uint8Array,
): Promise<ParsedProjectArchive> {
  const files = await readZipEntries(zipBytes);
  const manifestBytes = files.get("project.json");
  if (!manifestBytes) {
    throw new Error("Invalid .soptape.zip archive: missing project.json");
  }

  let parsed: SopArchiveManifest;
  try {
    parsed = JSON.parse(decodeUtf8(manifestBytes)) as SopArchiveManifest;
  } catch {
    throw new Error("Invalid .soptape.zip archive: malformed project.json");
  }

  if (parsed?.format !== "soptape-archive" || !parsed.project || !Array.isArray(parsed.steps)) {
    throw new Error("Unsupported .soptape.zip archive format");
  }
  if (parsed.steps.length > MAX_ARCHIVE_STEPS) {
    throw new Error(`Archive exceeds maximum allowed step count (${parsed.steps.length} > ${MAX_ARCHIVE_STEPS})`);
  }

  const rawProj = parsed.project as unknown as Record<string, unknown>;
  const projRedactStyle =
    rawProj.redactionDefaultStyle === undefined ? "pixelate" : rawProj.redactionDefaultStyle;
  if (
    typeof projRedactStyle !== "string" ||
    !VALID_REDACTION_STYLES.has(projRedactStyle as RedactionStyle)
  ) {
    throw new Error(
      `Invalid project.redactionDefaultStyle in archive: ${String(projRedactStyle)}`,
    );
  }

  const sanitizedProject: SopProject = {
    id: typeof rawProj.id === "string" && rawProj.id ? rawProj.id.slice(0, 64) : crypto.randomUUID(),
    title: typeof rawProj.title === "string" ? rawProj.title.slice(0, 200) : "Imported SOP Guide",
    description: typeof rawProj.description === "string" ? rawProj.description.slice(0, 4000) : "",
    language: rawProj.language === "zh-CN" ? "zh-CN" : "en",
    createdAt: sanitizeTimestamp(rawProj.createdAt, Date.now()),
    updatedAt: sanitizeTimestamp(rawProj.updatedAt, Date.now()),
    stepCount: 0,
    startOrigin:
      typeof rawProj.startOrigin === "string" ? sanitizeUrl(rawProj.startOrigin) : "",
    redactionDefaultStyle: projRedactStyle as RedactionStyle,
    autoZoomDefault: Boolean(rawProj.autoZoomDefault),
  };

  const loadedSteps: ParsedProjectArchive["steps"] = [];
  for (let idx = 0; idx < parsed.steps.length; idx++) {
    const item = parsed.steps[idx];
    if (!item || typeof item !== "object" || !item.step || typeof item.imagePath !== "string") {
      throw new Error(`Malformed step manifest entry at index ${idx}`);
    }

    if (!SAFE_ARCHIVE_IMAGE_PATH_RE.test(item.imagePath) || item.imagePath.includes("..")) {
      throw new Error(`Unsafe or invalid step imagePath in archive: ${item.imagePath}`);
    }

    const imgBytes = files.get(item.imagePath);
    if (!imgBytes) {
      throw new Error(`Archive missing step image: ${item.imagePath}`);
    }
    if (!hasValidPngSignature(imgBytes)) {
      throw new Error(`Invalid PNG header for archive step image: ${item.imagePath}`);
    }

    const rawStep = item.step as unknown as Record<string, unknown>;
    const actionKind = rawStep.actionKind as ActionKind;
    if (typeof actionKind !== "string" || !VALID_ACTION_KINDS.has(actionKind)) {
      throw new Error(`Invalid step actionKind in archive: ${String(rawStep.actionKind)}`);
    }

    const redactions = Array.isArray(rawStep.redactions)
      ? rawStep.redactions.map((r) => sanitizeRedactionBox(r))
      : [];
    const annotations = Array.isArray(rawStep.annotations)
      ? rawStep.annotations.map((a) => sanitizeAnnotationItem(a))
      : [];

    const sanitizedStep: SopStep = {
      id:
        typeof rawStep.id === "string" && rawStep.id.trim()
          ? rawStep.id.slice(0, 64)
          : crypto.randomUUID(),
      projectId: sanitizedProject.id,
      order: (idx + 1) * ORDER_STEP,
      createdAt: sanitizeTimestamp(rawStep.createdAt, Date.now() + idx),
      actionKind,
      title: typeof rawStep.title === "string" ? rawStep.title.slice(0, 300) : `Step ${idx + 1}`,
      targetLabel:
        typeof rawStep.targetLabel === "string" ? rawStep.targetLabel.slice(0, 120) : undefined,
      optionText:
        typeof rawStep.optionText === "string" ? rawStep.optionText.slice(0, 120) : undefined,
      shortcutCombo:
        typeof rawStep.shortcutCombo === "string" ? rawStep.shortcutCombo.slice(0, 64) : undefined,
      notes: typeof rawStep.notes === "string" ? rawStep.notes.slice(0, 8000) : "",
      sanitizedUrl:
        typeof rawStep.sanitizedUrl === "string" ? sanitizeUrl(rawStep.sanitizedUrl) : "",
      pageTitle: typeof rawStep.pageTitle === "string" ? rawStep.pageTitle.slice(0, 160) : "",
      viewportWidth: sanitizePositiveDim(rawStep.viewportWidth, 1280),
      viewportHeight: sanitizePositiveDim(rawStep.viewportHeight, 720),
      imageWidth: sanitizePositiveDim(rawStep.imageWidth, 1280),
      imageHeight: sanitizePositiveDim(rawStep.imageHeight, 720),
      clickPoint: sanitizeClickPoint(rawStep.clickPoint),
      targetRect: sanitizeNormalizedRect(rawStep.targetRect, 0.001),
      targetHighlightColor:
        typeof rawStep.targetHighlightColor === "string" &&
        /^#[0-9a-fA-F]{3,8}$/.test(rawStep.targetHighlightColor.trim())
          ? rawStep.targetHighlightColor.trim()
          : undefined,
      redactions,
      annotations,
      crop: sanitizeCropViewport(rawStep.crop),
    };

    loadedSteps.push({
      step: sanitizedStep,
      imageBytes: imgBytes,
    });
  }

  sanitizedProject.stepCount = loadedSteps.length;

  return {
    manifestVersion: 1,
    mode: parsed.mode === "raw" ? "raw" : "redacted",
    exportedAt: sanitizeTimestamp(parsed.exportedAt, Date.now()),
    project: sanitizedProject,
    steps: loadedSteps,
  };
}

/**
 * Imports a `.soptape.zip` archive into IndexedDB under a fresh UUID so existing guides
 * are never overwritten, regenerating pre-redacted `320px` `thumbBlob` previews when
 * `OffscreenCanvas` / `createImageBitmap` are available.
 */
export async function importProjectArchiveToDb(zipBytes: Uint8Array): Promise<SopProject> {
  const archive = await parseProjectArchiveZip(zipBytes);
  const now = Date.now();

  // Pre-decode and bake thumbnails BEFORE creating any IndexedDB project so corrupt PNG payloads
  // are rejected atomically without leaving broken projects in IndexedDB.
  const preparedSteps: Array<{
    step: SopStep;
    rawBlob: Blob;
    thumbBlob: Blob;
  }> = [];

  for (let idx = 0; idx < archive.steps.length; idx++) {
    const entry = archive.steps[idx]!;
    const rawBlob = new Blob([entry.imageBytes as unknown as BlobPart], { type: "image/png" });
    let thumbBlob: Blob = rawBlob;

    const newStep: SopStep = {
      ...entry.step,
      id: crypto.randomUUID(),
      projectId: "",
      order: (idx + 1) * ORDER_STEP,
      createdAt: entry.step.createdAt || now + idx,
    };

    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(rawBlob);
      } catch {
        throw new Error(`Archive contains undecodable PNG image at step ${idx + 1}`);
      }
      try {
        newStep.imageWidth = bmp.width;
        newStep.imageHeight = bmp.height;
        const rendered = renderStepToCanvas({
          source: bmp,
          step: newStep,
          stepNumber: idx + 1,
          maxWidth: 320,
        });
        thumbBlob = await canvasToBlob(rendered.canvas, "image/png");
      } finally {
        bmp.close();
      }
    }

    preparedSteps.push({ step: newStep, rawBlob, thumbBlob });
  }

  const newProject = await createProject({
    title: archive.project.title || "Imported SOP Guide",
    description: archive.project.description || "",
    language: archive.project.language === "zh-CN" ? "zh-CN" : "en",
    createdAt: now,
    updatedAt: now,
    stepCount: 0,
    startOrigin: archive.project.startOrigin || "",
    redactionDefaultStyle: archive.project.redactionDefaultStyle || "pixelate",
    autoZoomDefault: Boolean(archive.project.autoZoomDefault),
  });

  try {
    for (const item of preparedSteps) {
      item.step.projectId = newProject.id;
      await addStepWithBlobs(item.step, item.rawBlob, item.thumbBlob);
    }
  } catch (err) {
    await deleteProjectCascade(newProject.id).catch(() => undefined);
    throw err;
  }

  newProject.stepCount = preparedSteps.length;
  return newProject;
}
