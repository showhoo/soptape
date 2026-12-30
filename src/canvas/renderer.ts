/**
 * Isomorphic Non-Destructive Canvas 2D Compositor & Geometry Engine (`src/canvas/renderer.ts`).
 *
 * Works identically on `OffscreenCanvas` (Background Event Page / Service Worker)
 * and `HTMLCanvasElement` (Studio 60fps interactive editor).
 *
 * Pipeline order:
 *  1. Base image draw + irreversible pixel redactions (`pixelate` / `blur` / `solid`)
 *  2. Optional smart auto-zoom crop (`1.0x` / `1.5x` / `2.0x`)
 *  3. High-contrast double-stroke target highlight ring
 *  4. Click pulse ripple + dynamically numbered step beacon (`1, 2, 3...`)
 *  5. Custom vector annotations (`rect`, `arrow`, `callout`)
 */
import type {
  AnnotationItem,
  NormalizedRect,
  SopStep,
} from "../storage/schema.js";
import { applyAllRedactionsToImageData, normRectToSafePixelBounds } from "./redactor.js";

export type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
export type AnyCtx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export type DrawableImageSource =
  | ImageBitmap
  | HTMLImageElement
  | OffscreenCanvas
  | HTMLCanvasElement;

export type CornerHandle = "nw" | "ne" | "sw" | "se";
export type ArrowEndpointHandle = "tail" | "tip";

export type ActiveHandleHit =
  | {
      kind: "corner";
      layerKind: "redaction" | "rect";
      layerId: string;
      corner: CornerHandle;
    }
  | {
      kind: "arrow-endpoint";
      layerId: string;
      endpoint: ArrowEndpointHandle;
    };

export interface LayerBodyHit {
  kind: "annotation" | "redaction" | "default-beacon";
  id: string;
}

export function getSourceDimensions(source: DrawableImageSource): { width: number; height: number } {
  const w =
    "naturalWidth" in source && source.naturalWidth > 0
      ? source.naturalWidth
      : source.width;
  const h =
    "naturalHeight" in source && source.naturalHeight > 0
      ? source.naturalHeight
      : source.height;
  return {
    width: Math.max(1, Math.round(w)),
    height: Math.max(1, Math.round(h)),
  };
}

export function createCanvas(width: number, height: number): AnyCanvas {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  throw new Error("Neither OffscreenCanvas nor HTMLCanvasElement is available");
}

export async function canvasToBlob(
  canvas: AnyCanvas,
  type = "image/png",
  quality?: number,
): Promise<Blob> {
  if ("convertToBlob" in canvas && typeof canvas.convertToBlob === "function") {
    return canvas.convertToBlob({ type, quality });
  }
  const htmlCanvas = canvas as HTMLCanvasElement;
  return new Promise<Blob>((resolve, reject) => {
    htmlCanvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error("canvas.toBlob returned null"));
      },
      type,
      quality,
    );
  });
}

export function getActiveCropRect(step: SopStep, applyCrop = true): NormalizedRect {
  if (!applyCrop || !step.crop?.enabled) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const r = step.crop.rect;
  if (
    !r ||
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.w) ||
    !Number.isFinite(r.h) ||
    r.w <= 0 ||
    r.h <= 0
  ) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const w = Math.min(1, Math.max(0.05, r.w));
  const h = Math.min(1, Math.max(0.05, r.h));
  const x = Math.max(0, Math.min(1 - w, r.x));
  const y = Math.max(0, Math.min(1 - h, r.y));
  return { x, y, w, h };
}

export function projectNormToCanvas(
  nx: number,
  ny: number,
  cropRect: NormalizedRect,
  outW: number,
  outH: number,
): { x: number; y: number } {
  return {
    x: ((nx - cropRect.x) / cropRect.w) * outW,
    y: ((ny - cropRect.y) / cropRect.h) * outH,
  };
}

export function unprojectCanvasToNorm(
  cx: number,
  cy: number,
  cropRect: NormalizedRect,
  outW: number,
  outH: number,
): { x: number; y: number } {
  const safeW = Math.max(1, outW);
  const safeH = Math.max(1, outH);
  const nx = cropRect.x + (cx / safeW) * cropRect.w;
  const ny = cropRect.y + (cy / safeH) * cropRect.h;
  return {
    x: Math.max(0, Math.min(1, nx)),
    y: Math.max(0, Math.min(1, ny)),
  };
}

export function computeOverlayScale(outW: number): number {
  return Math.max(0.55, Math.min(2.2, outW / 1100));
}

export function cursorForCorner(corner: CornerHandle): "nwse-resize" | "nesw-resize" {
  return corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize";
}

export function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Resizes a `NormalizedRect` by dragging one of its 4 corners (`nw`, `ne`, `sw`, `se`),
 * anchoring the opposite corner, flipping gracefully if dragged past the opposite edge,
 * and clamping cleanly to `[0, 1]` with `minSize` (default `0.01`).
 */
export function resizeNormalizedRectByCorner(
  originRect: NormalizedRect,
  corner: CornerHandle,
  pointerNorm: { x: number; y: number },
  minSize = 0.01,
): { rect: NormalizedRect; activeCorner: CornerHandle } {
  const safeMin = Math.max(0.001, Math.min(0.5, minSize));
  const ax =
    corner === "nw" || corner === "sw"
      ? clamp01(originRect.x + originRect.w)
      : clamp01(originRect.x);
  const ay =
    corner === "nw" || corner === "ne"
      ? clamp01(originRect.y + originRect.h)
      : clamp01(originRect.y);

  const px = clamp01(pointerNorm.x);
  const py = clamp01(pointerNorm.y);

  const eastSide = px >= ax;
  const southSide = py >= ay;
  const activeCorner: CornerHandle = southSide
    ? eastSide
      ? "se"
      : "sw"
    : eastSide
      ? "ne"
      : "nw";

  let x0 = Math.min(ax, px);
  let x1 = Math.max(ax, px);
  if (x1 - x0 < safeMin) {
    if (eastSide) {
      x0 = ax;
      x1 = Math.min(1, ax + safeMin);
      if (x1 - x0 < safeMin) x0 = Math.max(0, x1 - safeMin);
    } else {
      x1 = ax;
      x0 = Math.max(0, ax - safeMin);
      if (x1 - x0 < safeMin) x1 = Math.min(1, x0 + safeMin);
    }
  }

  let y0 = Math.min(ay, py);
  let y1 = Math.max(ay, py);
  if (y1 - y0 < safeMin) {
    if (southSide) {
      y0 = ay;
      y1 = Math.min(1, ay + safeMin);
      if (y1 - y0 < safeMin) y0 = Math.max(0, y1 - safeMin);
    } else {
      y1 = ay;
      y0 = Math.max(0, ay - safeMin);
      if (y1 - y0 < safeMin) y1 = Math.min(1, y0 + safeMin);
    }
  }

  return {
    rect: {
      x: x0,
      y: y0,
      w: Math.max(safeMin, Math.min(1 - x0, x1 - x0)),
      h: Math.max(safeMin, Math.min(1 - y0, y1 - y0)),
    },
    activeCorner,
  };
}

/**
 * Repositions a single endpoint (`tail` or `tip`) of an `arrow` / `callout` annotation
 * within `[0, 1]` while keeping the opposite endpoint anchored.
 */
export function moveArrowEndpoint(
  originPoints: readonly number[],
  endpoint: ArrowEndpointHandle,
  pointerNorm: { x: number; y: number },
): [number, number, number, number] {
  const x1 = clamp01(originPoints[0] ?? 0);
  const y1 = clamp01(originPoints[1] ?? 0);
  const x2 = clamp01(originPoints[2] ?? 1);
  const y2 = clamp01(originPoints[3] ?? 1);
  const px = clamp01(pointerNorm.x);
  const py = clamp01(pointerNorm.y);

  if (endpoint === "tail") {
    return [px, py, x2, y2];
  }
  return [x1, y1, px, py];
}

/**
 * Rigidly translates an `arrow` / `callout` vector by `(dx, dy)` within `[0, 1]`,
 * preserving exact arrow length and angle at canvas edges.
 */
export function translateArrowPoints(
  originPoints: readonly number[],
  dx: number,
  dy: number,
): [number, number, number, number] {
  const x1 = clamp01(originPoints[0] ?? 0);
  const y1 = clamp01(originPoints[1] ?? 0);
  const x2 = clamp01(originPoints[2] ?? 1);
  const y2 = clamp01(originPoints[3] ?? 1);

  const minDx = -Math.min(x1, x2);
  const maxDx = 1 - Math.max(x1, x2);
  const minDy = -Math.min(y1, y2);
  const maxDy = 1 - Math.max(y1, y2);

  const clampedDx = Math.max(minDx, Math.min(maxDx, dx));
  const clampedDy = Math.max(minDy, Math.min(maxDy, dy));

  return [
    clamp01(x1 + clampedDx),
    clamp01(y1 + clampedDy),
    clamp01(x2 + clampedDx),
    clamp01(y2 + clampedDy),
  ];
}

function getBoxCornerCanvasPoints(
  rect: NormalizedRect,
  cropRect: NormalizedRect,
  outW: number,
  outH: number,
): Record<CornerHandle, { x: number; y: number }> {
  const tl = projectNormToCanvas(rect.x, rect.y, cropRect, outW, outH);
  const br = projectNormToCanvas(rect.x + rect.w, rect.y + rect.h, cropRect, outW, outH);
  return {
    nw: { x: tl.x - 3, y: tl.y - 3 },
    ne: { x: br.x + 3, y: tl.y - 3 },
    sw: { x: tl.x - 3, y: br.y + 3 },
    se: { x: br.x + 3, y: br.y + 3 },
  };
}

/**
 * Hit-tests resize corners or arrow endpoints on the currently selected layer.
 * Checked before body hit-testing so handles are always grabbable even when overlapping.
 */
export function hitTestSelectedLayerHandle(
  step: SopStep,
  selectedLayerId: string | null,
  cx: number,
  cy: number,
  outW: number,
  outH: number,
): ActiveHandleHit | null {
  if (!selectedLayerId || outW <= 0 || outH <= 0) return null;
  const cropRect = getActiveCropRect(step, true);
  const scale = computeOverlayScale(outW);
  const cornerRadius = Math.max(10, 12 * scale);

  const selRed = step.redactions.find((r) => r.id === selectedLayerId);
  if (selRed) {
    const corners = getBoxCornerCanvasPoints(selRed.rect, cropRect, outW, outH);
    let bestCorner: CornerHandle | null = null;
    let bestDist = cornerRadius;
    for (const c of ["nw", "ne", "sw", "se"] as const) {
      const d = Math.hypot(cx - corners[c].x, cy - corners[c].y);
      if (d <= bestDist) {
        bestDist = d;
        bestCorner = c;
      }
    }
    if (bestCorner) {
      return {
        kind: "corner",
        layerKind: "redaction",
        layerId: selRed.id,
        corner: bestCorner,
      };
    }
    return null;
  }

  const selAnn = step.annotations.find((a) => a.id === selectedLayerId);
  if (!selAnn) return null;

  if (selAnn.type === "rect" && selAnn.points.length >= 4) {
    const rect: NormalizedRect = {
      x: selAnn.points[0]!,
      y: selAnn.points[1]!,
      w: selAnn.points[2]!,
      h: selAnn.points[3]!,
    };
    const corners = getBoxCornerCanvasPoints(rect, cropRect, outW, outH);
    let bestCorner: CornerHandle | null = null;
    let bestDist = cornerRadius;
    for (const c of ["nw", "ne", "sw", "se"] as const) {
      const d = Math.hypot(cx - corners[c].x, cy - corners[c].y);
      if (d <= bestDist) {
        bestDist = d;
        bestCorner = c;
      }
    }
    if (bestCorner) {
      return {
        kind: "corner",
        layerKind: "rect",
        layerId: selAnn.id,
        corner: bestCorner,
      };
    }
    return null;
  }

  if ((selAnn.type === "arrow" || selAnn.type === "callout") && selAnn.points.length >= 4) {
    const p1 = projectNormToCanvas(selAnn.points[0]!, selAnn.points[1]!, cropRect, outW, outH);
    const p2 = projectNormToCanvas(selAnn.points[2]!, selAnn.points[3]!, cropRect, outW, outH);
    const endpointRadius = Math.max(11, 13 * scale);
    const dTail = Math.hypot(cx - p1.x, cy - p1.y);
    const dTip = Math.hypot(cx - p2.x, cy - p2.y);

    if (dTip <= endpointRadius && dTip <= dTail) {
      return { kind: "arrow-endpoint", layerId: selAnn.id, endpoint: "tip" };
    }
    if (dTail <= endpointRadius) {
      return { kind: "arrow-endpoint", layerId: selAnn.id, endpoint: "tail" };
    }
  }

  return null;
}

function estimateCalloutPillCanvasRect(
  x1: number,
  y1: number,
  text: string | undefined,
  scale: number,
  outW: number,
  outH: number,
): { x: number; y: number; w: number; h: number } | null {
  const label = text?.trim();
  if (!label) return null;
  const fontSize = Math.round(Math.max(11, 13 * scale));
  // Estimate char width conservatively for Latin & CJK so hit-testing works without a 2D context
  let estTextWidth = 0;
  for (let i = 0; i < label.length; i++) {
    estTextWidth += label.charCodeAt(i) > 0x2e7f ? fontSize * 1.05 : fontSize * 0.62;
  }
  const padX = Math.max(7, 10 * scale);
  const padY = Math.max(5, 7 * scale);
  const boxW = Math.min(outW - 12, estTextWidth + padX * 2);
  const boxH = fontSize + padY * 2;
  const bx = Math.max(6, Math.min(outW - boxW - 6, x1 - boxW / 2));
  const by = Math.max(6, Math.min(outH - boxH - 6, y1 - boxH / 2));
  return { x: bx, y: by, w: boxW, h: boxH };
}

/**
 * Hit-tests annotation bodies, redaction boxes, and implicit default beacons in reverse paint order.
 * Uses accurate point-to-segment distance + callout bubble rect for arrows/callouts.
 */
export function hitTestStepLayerBody(
  step: SopStep,
  cx: number,
  cy: number,
  outW: number,
  outH: number,
): LayerBodyHit | null {
  if (outW <= 0 || outH <= 0) return null;
  const cropRect = getActiveCropRect(step, true);
  const scale = computeOverlayScale(outW);

  // 1. Check annotations in reverse paint order
  for (let i = step.annotations.length - 1; i >= 0; i--) {
    const ann = step.annotations[i]!;
    if (ann.type === "beacon" && ann.points.length >= 2) {
      const pt = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
      if (Math.hypot(cx - pt.x, cy - pt.y) <= Math.max(20, 30 * scale)) {
        return { kind: "annotation", id: ann.id };
      }
      continue;
    }

    if (ann.type === "rect" && ann.points.length >= 4) {
      const bounds = getAnnotationCanvasBounds(ann, cropRect, outW, outH, scale);
      if (
        bounds &&
        cx >= bounds.x - 4 &&
        cx <= bounds.x + bounds.w + 4 &&
        cy >= bounds.y - 4 &&
        cy <= bounds.y + bounds.h + 4
      ) {
        return { kind: "annotation", id: ann.id };
      }
      continue;
    }

    if ((ann.type === "arrow" || ann.type === "callout") && ann.points.length >= 4) {
      const p1 = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
      const p2 = projectNormToCanvas(ann.points[2]!, ann.points[3]!, cropRect, outW, outH);
      const segHitTol = Math.max(10, 12 * scale);
      if (distancePointToSegment(cx, cy, p1.x, p1.y, p2.x, p2.y) <= segHitTol) {
        return { kind: "annotation", id: ann.id };
      }
      const pill = estimateCalloutPillCanvasRect(p1.x, p1.y, ann.text, scale, outW, outH);
      if (
        pill &&
        cx >= pill.x - 4 &&
        cx <= pill.x + pill.w + 4 &&
        cy >= pill.y - 4 &&
        cy <= pill.y + pill.h + 4
      ) {
        return { kind: "annotation", id: ann.id };
      }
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
    if (cx >= tl.x - 3 && cx <= br.x + 3 && cy >= tl.y - 3 && cy <= br.y + 3) {
      return { kind: "redaction", id: red.id };
    }
  }

  // 3. Check implicit default beacon if step has clickPoint and no explicit beacon annotation
  if (!step.annotations.some((a) => a.type === "beacon") && step.clickPoint) {
    const pt = projectNormToCanvas(step.clickPoint.x, step.clickPoint.y, cropRect, outW, outH);
    if (Math.hypot(cx - pt.x, cy - pt.y) <= Math.max(20, 30 * scale)) {
      return { kind: "default-beacon", id: "default-beacon" };
    }
  }

  return null;
}

function drawRoundedRectPath(
  ctx: AnyCtx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.min(Math.abs(w), Math.abs(h)) / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

function drawContrastHighlightRect(
  ctx: AnyCtx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  scale: number,
): void {
  if (w < 2 || h < 2) return;
  const pad = 3 * scale;
  const rx = x - pad;
  const ry = y - pad;
  const rw = w + pad * 2;
  const rh = h + pad * 2;
  const radius = Math.max(4, 7 * scale);

  ctx.save();
  // Outer white contrast halo
  drawRoundedRectPath(ctx, rx, ry, rw, rh, radius);
  ctx.lineWidth = Math.max(2.5, 4.5 * scale);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
  ctx.stroke();

  // Inner vivid accent ring
  drawRoundedRectPath(ctx, rx, ry, rw, rh, radius);
  ctx.lineWidth = Math.max(1.6, 2.6 * scale);
  ctx.strokeStyle = color || "#EF4444";
  ctx.stroke();
  ctx.restore();
}

export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Math.max(0, Math.min(1, alpha));
  const cleaned = (hex || "").trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = Number.parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = Number.parseInt(cleaned[2]! + cleaned[2]!, 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  if (/^[0-9a-fA-F]{6,8}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  return `rgba(239, 68, 68, ${safeAlpha})`;
}

function drawNumberedBeacon(
  ctx: AnyCtx2D,
  px: number,
  py: number,
  stepNumber: number,
  color: string,
  scale: number,
  outW: number,
  outH: number,
): void {
  const accent = color || "#EF4444";
  const ringR = Math.max(10, 20 * scale);
  const badgeR = Math.max(10, 14 * scale);

  ctx.save();
  // Translucent click ripple
  ctx.beginPath();
  ctx.arc(px, py, ringR, 0, Math.PI * 2);
  ctx.fillStyle = hexToRgba(accent, 0.18);
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, 2.2 * scale);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(px, py, ringR - 1.2 * scale, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.2, 2 * scale);
  ctx.strokeStyle = accent;
  ctx.stroke();

  // Center pinpoint dot
  ctx.beginPath();
  ctx.arc(px, py, Math.max(2.5, 3.5 * scale), 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  // Offset solid numbered badge (clamped inside canvas so edge clicks never clip)
  let bx = px + ringR * 0.78;
  let by = py - ringR * 0.78;
  const margin = badgeR + 3;
  if (bx > outW - margin) bx = px - ringR * 0.78;
  if (by < margin) by = py + ringR * 0.78;
  bx = Math.max(margin, Math.min(outW - margin, bx));
  by = Math.max(margin, Math.min(outH - margin, by));

  ctx.beginPath();
  ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, 2.2 * scale);
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();

  const fontSize = Math.round(Math.max(10, (stepNumber >= 10 ? 12 : 13.5) * scale));
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillStyle = "#FFFFFF";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(stepNumber), bx, by + 0.5 * scale);
  ctx.restore();
}

function drawArrowAndCallout(
  ctx: AnyCtx2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  text: string | undefined,
  color: string,
  scale: number,
  outW: number,
  outH: number,
): void {
  const accent = color || "#EF4444";
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLen = Math.max(10, 15 * scale);
  const headSpread = Math.PI / 6.5;

  const hx1 = x2 - headLen * Math.cos(angle - headSpread);
  const hy1 = y2 - headLen * Math.sin(angle - headSpread);
  const hx2 = x2 - headLen * Math.cos(angle + headSpread);
  const hy2 = y2 - headLen * Math.sin(angle + headSpread);
  const shaftEndX = x2 - headLen * 0.65 * Math.cos(angle);
  const shaftEndY = y2 - headLen * 0.65 * Math.sin(angle);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // White contrast halo shaft
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.lineWidth = Math.max(3.5, 5.5 * scale);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
  ctx.stroke();

  // Accent shaft
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.lineWidth = Math.max(2, 3.2 * scale);
  ctx.strokeStyle = accent;
  ctx.stroke();

  // Arrowhead triangle
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(hx1, hy1);
  ctx.lineTo(hx2, hy2);
  ctx.closePath();
  ctx.lineWidth = Math.max(1.5, 2 * scale);
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.fill();

  // Optional callout text pill anchored at arrow tail (x1, y1)
  const label = text?.trim();
  if (label) {
    const fontSize = Math.round(Math.max(11, 13 * scale));
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    const metrics = ctx.measureText(label);
    const padX = Math.max(7, 10 * scale);
    const padY = Math.max(5, 7 * scale);
    const boxW = Math.min(outW - 12, metrics.width + padX * 2);
    const boxH = fontSize + padY * 2;
    const bx = Math.max(6, Math.min(outW - boxW - 6, x1 - boxW / 2));
    const by = Math.max(6, Math.min(outH - boxH - 6, y1 - boxH / 2));

    drawRoundedRectPath(ctx, bx, by, boxW, boxH, Math.max(5, 8 * scale));
    ctx.fillStyle = "#0F172A";
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, 2 * scale);
    ctx.strokeStyle = accent;
    ctx.stroke();

    ctx.fillStyle = "#F8FAFC";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + padX, by + boxH / 2 + 0.5, boxW - padX * 2);
  }
  ctx.restore();
}

function drawSelectionOutline(
  ctx: AnyCtx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  scale: number,
): void {
  ctx.save();
  ctx.setLineDash([5 * scale, 4 * scale]);
  ctx.lineWidth = Math.max(1.5, 2 * scale);
  ctx.strokeStyle = "#38BDF8";
  ctx.strokeRect(x - 3, y - 3, w + 6, h + 6);
  ctx.setLineDash([]);

  const handleSize = Math.max(7, 8 * scale);
  ctx.fillStyle = "#38BDF8";
  ctx.strokeStyle = "#0F172A";
  ctx.lineWidth = 1.6;
  for (const [hx, hy] of [
    [x - 3, y - 3],
    [x + w + 3, y - 3],
    [x - 3, y + h + 3],
    [x + w + 3, y + h + 3],
  ]) {
    ctx.fillRect(hx! - handleSize / 2, hy! - handleSize / 2, handleSize, handleSize);
    ctx.strokeRect(hx! - handleSize / 2, hy! - handleSize / 2, handleSize, handleSize);
  }
  ctx.restore();
}

function drawArrowSelectionHandles(
  ctx: AnyCtx2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  scale: number,
): void {
  const handleR = Math.max(5.5, 6.5 * scale);
  ctx.save();
  ctx.setLineDash([4 * scale, 4 * scale]);
  ctx.lineWidth = Math.max(1.3, 1.8 * scale);
  ctx.strokeStyle = "#38BDF8";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const [hx, hy] of [
    [x1, y1],
    [x2, y2],
  ]) {
    ctx.beginPath();
    ctx.arc(hx!, hy!, handleR + 1.5, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(hx!, hy!, handleR, 0, Math.PI * 2);
    ctx.fillStyle = "#38BDF8";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#0F172A";
    ctx.stroke();
  }
  ctx.restore();
}

function drawBeaconSelectionOutline(
  ctx: AnyCtx2D,
  px: number,
  py: number,
  scale: number,
): void {
  const r = Math.max(15, 25 * scale);
  ctx.save();
  ctx.setLineDash([4 * scale, 4 * scale]);
  ctx.lineWidth = Math.max(1.6, 2.2 * scale);
  ctx.strokeStyle = "#38BDF8";
  ctx.beginPath();
  ctx.arc(px, py, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

export interface RenderStepOptions {
  source: DrawableImageSource;
  step: SopStep;
  stepNumber: number;
  targetCanvas?: AnyCanvas;
  maxWidth?: number;
  applyCrop?: boolean;
  /** When true, bakes ONLY irreversible redactions (no beacons/arrows/crop) for safe `.soptape.zip` archive sharing. */
  redactionsOnly?: boolean;
  selectedLayerId?: string | null;
}

export function renderStepToCanvas(options: RenderStepOptions): {
  canvas: AnyCanvas;
  width: number;
  height: number;
  cropRect: NormalizedRect;
} {
  const { source, step, stepNumber } = options;
  const { width: srcW, height: srcH } = getSourceDimensions(source);

  // Step 1: Full-frame base canvas + irreversible pixel redactions BEFORE crop
  const cropRect = options.redactionsOnly
    ? { x: 0, y: 0, w: 1, h: 1 }
    : getActiveCropRect(step, options.applyCrop !== false);

  const rawCropPixelW = Math.max(1, Math.round(srcW * cropRect.w));
  const rawCropPixelH = Math.max(1, Math.round(srcH * cropRect.h));

  let outW = rawCropPixelW;
  let outH = rawCropPixelH;
  if (options.maxWidth && outW > options.maxWidth) {
    const ratio = options.maxWidth / outW;
    outW = Math.max(1, Math.round(outW * ratio));
    outH = Math.max(1, Math.round(outH * ratio));
  }

  // Working buffer scale: full resolution for exports/Studio, or proportional for thumbnails
  const workScale = options.maxWidth
    ? Math.min(1, Math.max(outW / rawCropPixelW, 640 / Math.max(1, srcW)))
    : 1;
  const workW = Math.max(1, Math.round(srcW * workScale));
  const workH = Math.max(1, Math.round(srcH * workScale));

  const workCanvas = createCanvas(workW, workH);
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: step.redactions.length > 0 }) as AnyCtx2D | null;
  if (!workCtx) {
    throw new Error("Failed to acquire 2D context on working canvas");
  }
  workCtx.drawImage(source, 0, 0, workW, workH);

  if (step.redactions.length > 0) {
    const safetyPad = Math.max(2, Math.round(4 * workScale));
    const imgData = workCtx.getImageData(0, 0, workW, workH);
    applyAllRedactionsToImageData(imgData, step.redactions, safetyPad);
    workCtx.putImageData(imgData, 0, 0);

    // Subtle frosted border on blur boxes (visual polish after irreversible pixel overwrite)
    for (const box of step.redactions) {
      if (box.style === "blur") {
        const b = normRectToSafePixelBounds(box.rect, workW, workH, safetyPad);
        if (b) {
          workCtx.save();
          workCtx.strokeStyle = "rgba(148, 163, 184, 0.45)";
          workCtx.lineWidth = Math.max(1, 1.5 * workScale);
          workCtx.strokeRect(b.x0 + 0.5, b.y0 + 0.5, b.x1 - b.x0 - 1, b.y1 - b.y0 - 1);
          workCtx.restore();
        }
      }
    }
  }

  // Step 2: Blit cropped region onto output canvas
  const outCanvas = options.targetCanvas ?? createCanvas(outW, outH);
  if (outCanvas.width !== outW) outCanvas.width = outW;
  if (outCanvas.height !== outH) outCanvas.height = outH;

  const outCtx = outCanvas.getContext("2d") as AnyCtx2D | null;
  if (!outCtx) {
    throw new Error("Failed to acquire 2D context on output canvas");
  }

  const sx = Math.max(0, Math.min(workW - 1, cropRect.x * workW));
  const sy = Math.max(0, Math.min(workH - 1, cropRect.y * workH));
  const sw = Math.max(1, Math.min(workW - sx, cropRect.w * workW));
  const sh = Math.max(1, Math.min(workH - sy, cropRect.h * workH));

  outCtx.clearRect(0, 0, outW, outH);
  outCtx.drawImage(workCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  if (options.redactionsOnly) {
    return { canvas: outCanvas, width: outW, height: outH, cropRect };
  }

  // Step 3: Vector Overlays (pure Canvas 2D path primitives — zero SVG blobs!)
  const overlayScale = computeOverlayScale(outW);

  // Auto target highlight ring (if present)
  const explicitBeacon = step.annotations.find((a) => a.type === "beacon");
  const targetAccent = step.targetHighlightColor || explicitBeacon?.color || "#EF4444";
  if (step.targetRect && step.targetRect.w > 0 && step.targetRect.h > 0) {
    const tl = projectNormToCanvas(step.targetRect.x, step.targetRect.y, cropRect, outW, outH);
    const br = projectNormToCanvas(
      step.targetRect.x + step.targetRect.w,
      step.targetRect.y + step.targetRect.h,
      cropRect,
      outW,
      outH,
    );
    drawContrastHighlightRect(
      outCtx,
      tl.x,
      tl.y,
      br.x - tl.x,
      br.y - tl.y,
      targetAccent,
      overlayScale,
    );
  }

  // Check if step has an explicit beacon annotation; otherwise render default beacon at clickPoint
  const hasExplicitBeacon = Boolean(explicitBeacon);
  if (!hasExplicitBeacon && step.clickPoint) {
    const pt = projectNormToCanvas(step.clickPoint.x, step.clickPoint.y, cropRect, outW, outH);
    if (pt.x >= -20 && pt.y >= -20 && pt.x <= outW + 20 && pt.y <= outH + 20) {
      drawNumberedBeacon(
        outCtx,
        pt.x,
        pt.y,
        stepNumber,
        step.targetHighlightColor || "#EF4444",
        overlayScale,
        outW,
        outH,
      );
    }
  }

  // Render custom annotations (rect, arrow, callout, beacon) + type-specific selection handles
  for (const ann of step.annotations) {
    renderAnnotationItem(outCtx, ann, stepNumber, cropRect, outW, outH, overlayScale);
    if (options.selectedLayerId && options.selectedLayerId === ann.id) {
      if ((ann.type === "arrow" || ann.type === "callout") && ann.points.length >= 4) {
        const p1 = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
        const p2 = projectNormToCanvas(ann.points[2]!, ann.points[3]!, cropRect, outW, outH);
        drawArrowSelectionHandles(outCtx, p1.x, p1.y, p2.x, p2.y, overlayScale);
      } else if (ann.type === "beacon" && ann.points.length >= 2) {
        const pt = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
        drawBeaconSelectionOutline(outCtx, pt.x, pt.y, overlayScale);
      } else if (ann.type === "rect" && ann.points.length >= 4) {
        const tl = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
        const br = projectNormToCanvas(
          ann.points[0]! + ann.points[2]!,
          ann.points[1]! + ann.points[3]!,
          cropRect,
          outW,
          outH,
        );
        drawSelectionOutline(outCtx, tl.x, tl.y, br.x - tl.x, br.y - tl.y, overlayScale);
      }
    }
  }

  // Selection outline + 4 corner resize handles on selected redaction box (in Studio editor)
  if (options.selectedLayerId) {
    const selRed = step.redactions.find((r) => r.id === options.selectedLayerId);
    if (selRed) {
      const tl = projectNormToCanvas(selRed.rect.x, selRed.rect.y, cropRect, outW, outH);
      const br = projectNormToCanvas(
        selRed.rect.x + selRed.rect.w,
        selRed.rect.y + selRed.rect.h,
        cropRect,
        outW,
        outH,
      );
      drawSelectionOutline(outCtx, tl.x, tl.y, br.x - tl.x, br.y - tl.y, overlayScale);
    }
  }

  return { canvas: outCanvas, width: outW, height: outH, cropRect };
}

function renderAnnotationItem(
  ctx: AnyCtx2D,
  ann: AnnotationItem,
  stepNumber: number,
  cropRect: NormalizedRect,
  outW: number,
  outH: number,
  scale: number,
): void {
  if (ann.type === "beacon" && ann.points.length >= 2) {
    const pt = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    drawNumberedBeacon(ctx, pt.x, pt.y, stepNumber, ann.color, scale, outW, outH);
    return;
  }

  if (ann.type === "rect" && ann.points.length >= 4) {
    const tl = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    const br = projectNormToCanvas(
      ann.points[0]! + ann.points[2]!,
      ann.points[1]! + ann.points[3]!,
      cropRect,
      outW,
      outH,
    );
    drawContrastHighlightRect(ctx, tl.x, tl.y, br.x - tl.x, br.y - tl.y, ann.color, scale);
    return;
  }

  if ((ann.type === "arrow" || ann.type === "callout") && ann.points.length >= 4) {
    const p1 = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    const p2 = projectNormToCanvas(ann.points[2]!, ann.points[3]!, cropRect, outW, outH);
    drawArrowAndCallout(ctx, p1.x, p1.y, p2.x, p2.y, ann.text, ann.color, scale, outW, outH);
  }
}

export function getAnnotationCanvasBounds(
  ann: AnnotationItem,
  cropRect: NormalizedRect,
  outW: number,
  outH: number,
  scale = 1,
): { x: number; y: number; w: number; h: number } | null {
  if (ann.type === "beacon" && ann.points.length >= 2) {
    const pt = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    const r = Math.max(18, 28 * scale);
    return { x: pt.x - r, y: pt.y - r, w: r * 2, h: r * 2 };
  }
  if (ann.type === "rect" && ann.points.length >= 4) {
    const tl = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    const br = projectNormToCanvas(
      ann.points[0]! + ann.points[2]!,
      ann.points[1]! + ann.points[3]!,
      cropRect,
      outW,
      outH,
    );
    return { x: tl.x, y: tl.y, w: Math.max(8, br.x - tl.x), h: Math.max(8, br.y - tl.y) };
  }
  if ((ann.type === "arrow" || ann.type === "callout") && ann.points.length >= 4) {
    const p1 = projectNormToCanvas(ann.points[0]!, ann.points[1]!, cropRect, outW, outH);
    const p2 = projectNormToCanvas(ann.points[2]!, ann.points[3]!, cropRect, outW, outH);
    const minX = Math.min(p1.x, p2.x) - 10;
    const minY = Math.min(p1.y, p2.y) - 10;
    const maxX = Math.max(p1.x, p2.x) + 10;
    const maxY = Math.max(p1.y, p2.y) + 10;
    return { x: minX, y: minY, w: Math.max(16, maxX - minX), h: Math.max(16, maxY - minY) };
  }
  return null;
}

/** Generates a clean placeholder slate PNG Blob for manual note steps or restricted browser pages. */
export async function createNotePlaceholderBlob(
  headline: string,
  subtext = "SOPTape Local Note Step",
  width = 1280,
  height = 720,
): Promise<{ blob: Blob; width: number; height: number }> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as AnyCtx2D | null;
  if (!ctx) throw new Error("2D context unavailable");

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, "#0F172A");
  grad.addColorStop(1, "#1E293B");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  drawRoundedRectPath(ctx, 80, 80, width - 160, height - 160, 24);
  ctx.fillStyle = "rgba(30, 41, 59, 0.75)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
  ctx.stroke();

  ctx.fillStyle = "#F8FAFC";
  ctx.font = '700 36px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(headline.slice(0, 56), width / 2, height / 2 - 20, width - 240);

  ctx.fillStyle = "#94A3B8";
  ctx.font = '500 20px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(subtext.slice(0, 80), width / 2, height / 2 + 34, width - 240);

  const blob = await canvasToBlob(canvas, "image/png");
  return { blob, width, height };
}
