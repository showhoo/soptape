/**
 * Irreversible Anti-Deconvolution Pixel Redaction Engine (`src/canvas/redactor.ts`).
 *
 * Operates directly on raw RGBA pixel buffers (`ImageDataLike`) with ZERO reliance
 * on `ctx.filter`, guaranteeing bit-identical irreversible redaction across
 * Firefox Gecko, Chromium Blink, OffscreenCanvas, HTMLCanvasElement, and Node tests:
 *  - `pixelate`: RGB block-averaging & full block pixel overwrite
 *  - `blur`: 12x area-averaging downsample + 3-pass separable box blur + bilinear upsample
 *            + +-3 deterministic luminance dither (destroys high-frequency glyph edges &
 *            defeats Wiener / Depix linear deconvolution)
 *  - `solid`: `#0F172A` opaque slate blackout
 */
import type { NormalizedRect, RedactionBox, RedactionStyle } from "../storage/schema.js";

export interface ImageDataLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PixelBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function normRectToSafePixelBounds(
  norm: NormalizedRect,
  imgWidth: number,
  imgHeight: number,
  safetyPadPx = 4,
): PixelBounds | null {
  if (imgWidth <= 0 || imgHeight <= 0) return null;
  const rawX0 = Math.floor(norm.x * imgWidth) - safetyPadPx;
  const rawY0 = Math.floor(norm.y * imgHeight) - safetyPadPx;
  const rawX1 = Math.ceil((norm.x + norm.w) * imgWidth) + safetyPadPx;
  const rawY1 = Math.ceil((norm.y + norm.h) * imgHeight) + safetyPadPx;

  const x0 = Math.max(0, Math.min(imgWidth, rawX0));
  const y0 = Math.max(0, Math.min(imgHeight, rawY0));
  const x1 = Math.max(0, Math.min(imgWidth, rawX1));
  const y1 = Math.max(0, Math.min(imgHeight, rawY1));

  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function deterministicLuminanceDither(x: number, y: number): number {
  // Pure integer hash mapped deterministically to [-3, +3]
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  const u = (h ^ (h >>> 16)) >>> 0;
  return (u % 7) - 3;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function applySolidBlackout(data: Uint8ClampedArray, imgW: number, b: PixelBounds): void {
  // #0F172A -> R=15, G=23, B=42, A=255
  for (let y = b.y0; y < b.y1; y++) {
    let offset = (y * imgW + b.x0) * 4;
    for (let x = b.x0; x < b.x1; x++) {
      data[offset] = 15;
      data[offset + 1] = 23;
      data[offset + 2] = 42;
      data[offset + 3] = 255;
      offset += 4;
    }
  }
}

function applyPixelateMosaic(
  data: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  b: PixelBounds,
): void {
  const blockSize = Math.max(10, Math.round(Math.min(imgW, imgH) * 0.014));

  for (let by = b.y0; by < b.y1; by += blockSize) {
    const yEnd = Math.min(b.y1, by + blockSize);
    for (let bx = b.x0; bx < b.x1; bx += blockSize) {
      const xEnd = Math.min(b.x1, bx + blockSize);
      const count = (xEnd - bx) * (yEnd - by);
      if (count <= 0) continue;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;

      for (let y = by; y < yEnd; y++) {
        let off = (y * imgW + bx) * 4;
        for (let x = bx; x < xEnd; x++) {
          sumR += data[off] ?? 0;
          sumG += data[off + 1] ?? 0;
          sumB += data[off + 2] ?? 0;
          off += 4;
        }
      }

      const avgR = Math.round(sumR / count);
      const avgG = Math.round(sumG / count);
      const avgB = Math.round(sumB / count);

      for (let y = by; y < yEnd; y++) {
        let off = (y * imgW + bx) * 4;
        for (let x = bx; x < xEnd; x++) {
          data[off] = avgR;
          data[off + 1] = avgG;
          data[off + 2] = avgB;
          data[off + 3] = 255;
          off += 4;
        }
      }
    }
  }
}

function boxBlur3x3Pass(src: Float32Array, dst: Float32Array, w: number, h: number): void {
  const clampX = (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x);
  const clampY = (y: number) => (y < 0 ? 0 : y >= h ? h - 1 : y);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const sy = clampY(y + dy);
        for (let dx = -1; dx <= 1; dx++) {
          const sx = clampX(x + dx);
          const idx = (sy * w + sx) * 3;
          r += src[idx] ?? 0;
          g += src[idx + 1] ?? 0;
          b += src[idx + 2] ?? 0;
        }
      }
      const outIdx = (y * w + x) * 3;
      dst[outIdx] = r / 9;
      dst[outIdx + 1] = g / 9;
      dst[outIdx + 2] = b / 9;
    }
  }
}

function applyAntiDeconvolutionBlur(
  data: Uint8ClampedArray,
  imgW: number,
  b: PixelBounds,
): void {
  const rw = b.x1 - b.x0;
  const rh = b.y1 - b.y0;
  const downsampleFactor = 12;
  const dw = Math.max(1, Math.ceil(rw / downsampleFactor));
  const dh = Math.max(1, Math.ceil(rh / downsampleFactor));

  // Step 1: 12x area-averaging downsample (physically destroys high-frequency features)
  let bufA = new Float32Array(dw * dh * 3);
  let bufB = new Float32Array(dw * dh * 3);

  for (let cy = 0; cy < dh; cy++) {
    const sy0 = b.y0 + Math.floor((cy * rh) / dh);
    const sy1 = Math.max(sy0 + 1, Math.min(b.y1, b.y0 + Math.floor(((cy + 1) * rh) / dh)));
    for (let cx = 0; cx < dw; cx++) {
      const sx0 = b.x0 + Math.floor((cx * rw) / dw);
      const sx1 = Math.max(sx0 + 1, Math.min(b.x1, b.x0 + Math.floor(((cx + 1) * rw) / dw)));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;

      for (let y = sy0; y < sy1; y++) {
        let off = (y * imgW + sx0) * 4;
        for (let x = sx0; x < sx1; x++) {
          sumR += data[off] ?? 0;
          sumG += data[off + 1] ?? 0;
          sumB += data[off + 2] ?? 0;
          count++;
          off += 4;
        }
      }

      const cIdx = (cy * dw + cx) * 3;
      bufA[cIdx] = count > 0 ? sumR / count : 0;
      bufA[cIdx + 1] = count > 0 ? sumG / count : 0;
      bufA[cIdx + 2] = count > 0 ? sumB / count : 0;
    }
  }

  // Step 2: 3-pass separable 3x3 box blur on the 12x downsampled grid
  for (let pass = 0; pass < 3; pass++) {
    boxBlur3x3Pass(bufA, bufB, dw, dh);
    const swap = bufA;
    bufA = bufB;
    bufB = swap;
  }

  // Step 3: Bilinear upsample + +-3 deterministic luminance dither back into target region
  const sampleChannel = (cx: number, cy: number, ch: number): number => {
    const ix = cx < 0 ? 0 : cx >= dw ? dw - 1 : cx;
    const iy = cy < 0 ? 0 : cy >= dh ? dh - 1 : cy;
    return bufA[(iy * dw + ix) * 3 + ch] ?? 0;
  };

  for (let y = b.y0; y < b.y1; y++) {
    const gy = ((y - b.y0 + 0.5) / rh) * dh - 0.5;
    const y0 = Math.floor(gy);
    const fy = gy - y0;

    let off = (y * imgW + b.x0) * 4;
    for (let x = b.x0; x < b.x1; x++) {
      const gx = ((x - b.x0 + 0.5) / rw) * dw - 0.5;
      const x0 = Math.floor(gx);
      const fx = gx - x0;

      const dither = deterministicLuminanceDither(x, y);

      for (let ch = 0; ch < 3; ch++) {
        const c00 = sampleChannel(x0, y0, ch);
        const c10 = sampleChannel(x0 + 1, y0, ch);
        const c01 = sampleChannel(x0, y0 + 1, ch);
        const c11 = sampleChannel(x0 + 1, y0 + 1, ch);
        const top = c00 + (c10 - c00) * fx;
        const bot = c01 + (c11 - c01) * fx;
        const val = top + (bot - top) * fy + dither;
        data[off + ch] = clampByte(val);
      }
      data[off + 3] = 255;
      off += 4;
    }
  }
}

/**
 * Irreversibly redacts `normRect` inside `img` in-place using `style` (`pixelate` | `blur` | `solid`)
 * with `safetyPadPx` (default `4px`) outward safety margin.
 */
export function applyRedactionToImageData(
  img: ImageDataLike,
  normRect: NormalizedRect,
  style: RedactionStyle,
  safetyPadPx = 4,
): PixelBounds | null {
  const bounds = normRectToSafePixelBounds(normRect, img.width, img.height, safetyPadPx);
  if (!bounds) return null;

  switch (style) {
    case "solid":
      applySolidBlackout(img.data, img.width, bounds);
      break;
    case "blur":
      applyAntiDeconvolutionBlur(img.data, img.width, bounds);
      break;
    case "pixelate":
    default:
      applyPixelateMosaic(img.data, img.width, img.height, bounds);
      break;
  }

  return bounds;
}

export function applyAllRedactionsToImageData(
  img: ImageDataLike,
  redactions: readonly RedactionBox[],
  safetyPadPx = 4,
): void {
  for (const box of redactions) {
    applyRedactionToImageData(img, box.rect, box.style, safetyPadPx);
  }
}

/**
 * Measures mean squared adjacent-pixel horizontal + vertical luminance gradient inside `normRect`.
 * Used by security unit tests to verify > 99% high-frequency edge energy destruction.
 */
export function computeAdjacentGradientEnergy(
  img: ImageDataLike,
  normRect: NormalizedRect,
): number {
  const b = normRectToSafePixelBounds(normRect, img.width, img.height, 0);
  if (!b) return 0;

  const lumAt = (x: number, y: number): number => {
    const off = (y * img.width + x) * 4;
    return (
      0.299 * (img.data[off] ?? 0) +
      0.587 * (img.data[off + 1] ?? 0) +
      0.114 * (img.data[off + 2] ?? 0)
    );
  };

  let sumSq = 0;
  let pairs = 0;
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      const l = lumAt(x, y);
      if (x + 1 < b.x1) {
        const dx = lumAt(x + 1, y) - l;
        sumSq += dx * dx;
        pairs++;
      }
      if (y + 1 < b.y1) {
        const dy = lumAt(x, y + 1) - l;
        sumSq += dy * dy;
        pairs++;
      }
    }
  }
  return pairs > 0 ? sumSq / pairs : 0;
}
