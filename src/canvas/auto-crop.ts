/**
 * Smart Boundary-Clamped Auto-Zoom Crop Calculator (`src/canvas/auto-crop.ts`).
 * Computes a `[0, 0, 1, 1]`-clamped crop window (`1.0x`, `1.5x`, `2.0x`) centered
 * on `targetRect` or `clickPoint` without ever producing out-of-bounds black bars.
 */
import {
  defaultCropViewport,
  type CropViewport,
  type NormalizedRect,
} from "../storage/schema.js";

export interface SmartCropInput {
  zoom: number;
  targetRect?: NormalizedRect;
  clickPoint?: { x: number; y: number };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function computeSmartCrop(input: SmartCropInput): CropViewport {
  const rawZoom = Number.isFinite(input.zoom) ? input.zoom : 1.0;
  if (rawZoom <= 1.01) {
    return defaultCropViewport();
  }

  const zoom = clamp(rawZoom, 1.0, 4.0);

  let cx = 0.5;
  let cy = 0.5;
  if (input.targetRect && input.targetRect.w > 0 && input.targetRect.h > 0) {
    cx = clamp(input.targetRect.x + input.targetRect.w / 2, 0, 1);
    cy = clamp(input.targetRect.y + input.targetRect.h / 2, 0, 1);
  } else if (input.clickPoint) {
    cx = clamp(input.clickPoint.x, 0, 1);
    cy = clamp(input.clickPoint.y, 0, 1);
  }

  let w = 1 / zoom;
  let h = 1 / zoom;

  // Ensure targetRect (plus 12% breathing room) is never clipped if it exceeds 1/zoom
  if (input.targetRect) {
    const neededScale = Math.max(input.targetRect.w * 1.12, input.targetRect.h * 1.12);
    if (neededScale > w) {
      const adjusted = clamp(neededScale, w, 1.0);
      w = adjusted;
      h = adjusted;
    }
  }

  const x = clamp(cx - w / 2, 0, Math.max(0, 1 - w));
  const y = clamp(cy - h / 2, 0, Math.max(0, 1 - h));

  return {
    enabled: w < 0.999 || h < 0.999,
    zoom: Number((1 / w).toFixed(2)),
    rect: {
      x,
      y,
      w,
      h,
    },
  };
}
