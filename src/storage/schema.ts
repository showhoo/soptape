/**
 * Core IndexedDB data model for SOPTape (`soptape_db` v1).
 * Metadata and heavy binary image Blobs are separated across stores
 * so 100+ step lists render in < 10ms without memory spikes.
 */

export type SopLanguage = "en" | "zh-CN";

export type RedactionStyle = "pixelate" | "blur" | "solid";

export type RedactionSource = "auto-dom" | "auto-regex" | "manual";

export type AnnotationType = "beacon" | "rect" | "arrow" | "callout";

export type ActionKind =
  | "click"
  | "right_click"
  | "input_text"
  | "input_sensitive"
  | "select_option"
  | "toggle_check"
  | "shortcut"
  | "navigate"
  | "manual_note";

/** Normalized rectangle (0..1 relative to captured image width & height, DPI-independent). */
export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RedactionBox {
  id: string;
  rect: NormalizedRect;
  style: RedactionStyle;
  source: RedactionSource;
  reason?: string;
}

export interface AnnotationItem {
  id: string;
  type: AnnotationType;
  color: string;
  strokeWidth: number;
  /**
   * Normalized 0..1 coordinates:
   * - beacon: [x, y]
   * - rect: [x, y, w, h]
   * - arrow / callout: [x1, y1, x2, y2]
   */
  points: number[];
  text?: string;
}

export interface CropViewport {
  enabled: boolean;
  zoom: number;
  rect: NormalizedRect;
}

/** Store 1: "projects" (keyPath: "id", index: "by_updatedAt") */
export interface SopProject {
  id: string;
  title: string;
  description: string;
  language: SopLanguage;
  createdAt: number;
  updatedAt: number;
  stepCount: number;
  startOrigin: string;
  redactionDefaultStyle: RedactionStyle;
  autoZoomDefault: boolean;
}

/** Store 2: "steps" (keyPath: "id", index: "by_project_order" => [projectId, order]) */
export interface SopStep {
  id: string;
  projectId: string;
  /** Float-gap order (1000, 2000, 3000...) for O(1) single-record drag reorder. */
  order: number;
  createdAt: number;
  actionKind: ActionKind;
  title: string;
  /** Optional semantic raw fields so language template can be switched cleanly. */
  targetLabel?: string;
  optionText?: string;
  shortcutCombo?: string;
  notes: string;
  sanitizedUrl: string;
  pageTitle: string;
  viewportWidth: number;
  viewportHeight: number;
  imageWidth: number;
  imageHeight: number;
  clickPoint?: { x: number; y: number };
  targetRect?: NormalizedRect;
  targetHighlightColor?: string;
  redactions: RedactionBox[];
  annotations: AnnotationItem[];
  crop: CropViewport;
}

/** Store 3: "step_blobs" (keyPath: "stepId", index: "by_projectId") */
export interface SopStepBlobs {
  stepId: string;
  projectId: string;
  rawBlob: Blob;
  thumbBlob: Blob;
}

export const ORDER_STEP = 1000;
export const MIN_ORDER_GAP = 0.001;

export function defaultCropViewport(): CropViewport {
  return {
    enabled: false,
    zoom: 1.0,
    rect: { x: 0, y: 0, w: 1, h: 1 },
  };
}

/**
 * Computes a float-gap order value strictly between `prevOrder` and `nextOrder`.
 * Signals `needsRebalance` when precision becomes narrower than `MIN_ORDER_GAP`.
 */
export function computeOrderBetween(
  prevOrder: number | null,
  nextOrder: number | null,
): { order: number; needsRebalance: boolean } {
  if (prevOrder === null && nextOrder === null) {
    return { order: ORDER_STEP, needsRebalance: false };
  }
  if (prevOrder === null && nextOrder !== null) {
    const order = nextOrder / 2;
    return { order, needsRebalance: Math.abs(nextOrder - order) < MIN_ORDER_GAP };
  }
  if (prevOrder !== null && nextOrder === null) {
    return { order: prevOrder + ORDER_STEP, needsRebalance: false };
  }
  const low = prevOrder!;
  const high = nextOrder!;
  const order = (low + high) / 2;
  const gap = Math.min(Math.abs(order - low), Math.abs(high - order));
  return { order, needsRebalance: gap < MIN_ORDER_GAP };
}
