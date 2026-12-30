#!/usr/bin/env node
/**
 * Pure-Node zero-dependency PNG icon generator for SOPTape.
 * Generates real RGBA PNG files at exact 16x16, 32x32, 48x48, and 128x128 dimensions
 * using 4x4 supersampled signed-distance-field rendering + Node built-in zlib.deflateSync.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = path.join(root, "extension", "icons");

// Precompute IEEE 802.3 CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sdRoundedRect(nx, ny, cx, cy, hw, hh, r) {
  const qx = Math.abs(nx - cx) - hw + r;
  const qy = Math.abs(ny - cy) - hh + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sampleIconPixel(nx, ny) {
  // Normalized coordinates nx, ny in [0, 1]
  // 1. Rounded squircle slate background
  const bgDist = sdRoundedRect(nx, ny, 0.5, 0.5, 0.45, 0.45, 0.21);
  if (bgDist > 0.005) {
    return [0, 0, 0, 0];
  }

  // Background slate gradient (#0F172A -> #1E293B) with subtle top border highlight
  const t = clamp01((nx * 0.35 + ny * 0.65));
  let r = Math.round(17 + (30 - 17) * t);
  let g = Math.round(25 + (42 - 25) * t);
  let b = Math.round(44 + (66 - 44) * t);

  // Subtle inner rim
  if (bgDist > -0.025) {
    r = Math.min(255, r + 26);
    g = Math.min(255, g + 34);
    b = Math.min(255, b + 52);
  }

  // 2. Coral-red recording beacon circle on top-left (center 0.34, 0.36)
  const beaconDist = Math.hypot(nx - 0.34, ny - 0.36);
  // Outer soft pulse ring
  if (beaconDist < 0.205 && beaconDist > 0.145) {
    r = Math.round(r * 0.5 + 239 * 0.5);
    g = Math.round(g * 0.5 + 68 * 0.5);
    b = Math.round(b * 0.5 + 68 * 0.5);
  }
  // Solid coral-red core (#EF4444 -> #F87171)
  if (beaconDist <= 0.135) {
    r = 244;
    g = 67;
    b = 74;
  }
  // Crisp white center dot inside beacon
  if (beaconDist <= 0.052) {
    r = 255;
    g = 255;
    b = 255;
  }

  // 3. White SOP step bars ("tape tracks") on right & bottom
  const bar1 = sdRoundedRect(nx, ny, 0.67, 0.36, 0.13, 0.048, 0.045);
  const bar2 = sdRoundedRect(nx, ny, 0.50, 0.62, 0.29, 0.048, 0.045);
  const bar3 = sdRoundedRect(nx, ny, 0.44, 0.76, 0.23, 0.046, 0.043);

  if (bar1 <= 0 || bar2 <= 0) {
    r = 248;
    g = 250;
    b = 252;
  } else if (bar3 <= 0) {
    // Sky-cyan accent step bar (#38BDF8) representing privacy shield
    r = 56;
    g = 189;
    b = 248;
  }

  return [r, g, b, 255];
}

function renderIconSize(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for crisp anti-aliased edges
  const totalSamples = samples * samples;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let sy = 0; sy < samples; sy++) {
        const ny = (y + (sy + 0.5) / samples) / size;
        for (let sx = 0; sx < samples; sx++) {
          const nx = (x + (sx + 0.5) / samples) / size;
          const [pr, pg, pb, pa] = sampleIconPixel(nx, ny);
          const alphaWeight = pa / 255;
          sumR += pr * alphaWeight;
          sumG += pg * alphaWeight;
          sumB += pb * alphaWeight;
          sumA += pa;
        }
      }

      const idx = (y * size + x) * 4;
      const avgA = Math.round(sumA / totalSamples);
      if (avgA === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const alphaSum = sumA / 255;
        rgba[idx] = Math.min(255, Math.round(sumR / alphaSum));
        rgba[idx + 1] = Math.min(255, Math.round(sumG / alphaSum));
        rgba[idx + 2] = Math.min(255, Math.round(sumB / alphaSum));
        rgba[idx + 3] = avgA;
      }
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

fs.mkdirSync(iconsDir, { recursive: true });
const sizes = [16, 32, 48, 128];
for (const size of sizes) {
  const outPath = path.join(iconsDir, `icon-${size}.png`);
  const png = renderIconSize(size);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${size}x${size}px, ${png.length} bytes)`);
}
