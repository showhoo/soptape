import assert from "node:assert/strict";
import test from "node:test";
import {
  cursorForCorner,
  hitTestSelectedLayerHandle,
  hitTestStepLayerBody,
  moveArrowEndpoint,
  resizeNormalizedRectByCorner,
  translateArrowPoints,
} from "../src/canvas/renderer.js";
import { parseProjectArchiveZip } from "../src/export/archive-exporter.js";
import { buildClipboardMarkdown } from "../src/export/markdown-exporter.js";
import {
  buildZip,
  crc32,
  deflateRaw,
  encodeUtf8,
  readZipEntries,
} from "../src/export/zip-writer.js";
import { defaultCropViewport, type SopProject, type SopStep } from "../src/storage/schema.js";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

/** Craft a raw PKZIP archive without path normalization to test hostile Zip-Slip archives. */
async function craftRawZip(
  entries: Array<{ rawName: string; data: Uint8Array; method?: 0 | 8; spoofedUncompSize?: number }>,
): Promise<Uint8Array> {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const e of entries) {
    const nameBytes = encodeUtf8(e.rawName);
    const method = e.method ?? 0;
    const payload = method === 8 ? await deflateRaw(e.data) : e.data;
    const crc = crc32(e.data);
    const uncompSize = e.spoofedUncompSize ?? e.data.byteLength;

    const lfh = new Uint8Array(30 + nameBytes.byteLength + payload.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);
    lfh.set(payload, 30 + nameBytes.byteLength);
    localParts.push(lfh);

    const cdh = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, localOffset, true);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    localOffset += lfh.byteLength;
  }

  const cdTotal = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdTotal, true);
  ev.setUint32(16, localOffset, true);

  const total = localOffset + cdTotal + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

test("Studio 4-corner resize, cross-edge flipping, arrow endpoint drag, and shaft hit-testing work accurately", () => {
  const origin = { x: 0.2, y: 0.3, w: 0.4, h: 0.2 };

  // 1. Standard SE corner resize clamped within [0, 1]
  const se = resizeNormalizedRectByCorner(origin, "se", { x: 0.85, y: 1.4 });
  assert.equal(se.activeCorner, "se");
  assert.equal(cursorForCorner(se.activeCorner), "nwse-resize");
  assert.ok(Math.abs(se.rect.x - 0.2) < 1e-6);
  assert.ok(Math.abs(se.rect.y - 0.3) < 1e-6);
  assert.ok(Math.abs(se.rect.w - 0.65) < 1e-6);
  assert.ok(Math.abs(se.rect.h - 0.7) < 1e-6);

  // 2. Dragging SE corner past the top-left anchor (0.2, 0.3) -> flips gracefully to NW!
  const flipped = resizeNormalizedRectByCorner(origin, "se", { x: 0.05, y: 0.1 });
  assert.equal(flipped.activeCorner, "nw");
  assert.ok(Math.abs(flipped.rect.x - 0.05) < 1e-6);
  assert.ok(Math.abs(flipped.rect.y - 0.1) < 1e-6);
  assert.ok(Math.abs(flipped.rect.w - 0.15) < 1e-6);
  assert.ok(Math.abs(flipped.rect.h - 0.2) < 1e-6);

  // 3. Dragging NE corner left of X-anchor flips to SW/NW with nesw/nwse cursor & enforces 0.01 minSize
  const collapsed = resizeNormalizedRectByCorner(origin, "ne", { x: 0.2, y: 0.5 }, 0.01);
  assert.ok(collapsed.rect.w >= 0.01 - 1e-9);
  assert.ok(collapsed.rect.h >= 0.01 - 1e-9);

  // 4. Arrow tail / tip independent drag & rigid boundary-clamped translation
  const arrowPts = [0.2, 0.2, 0.6, 0.5];
  assert.deepEqual(moveArrowEndpoint(arrowPts, "tip", { x: 0.9, y: 1.5 }), [0.2, 0.2, 0.9, 1]);
  assert.deepEqual(moveArrowEndpoint(arrowPts, "tail", { x: -0.3, y: 0.1 }), [0, 0.1, 0.6, 0.5]);

  // Rigid translation against right wall (dx = +0.8) clamps dx to +0.4 so vector width stays 0.4!
  const translated = translateArrowPoints(arrowPts, 0.8, 0.1);
  assert.ok(Math.abs(translated[2] - translated[0] - 0.4) < 1e-6);
  assert.ok(Math.abs(translated[3] - translated[1] - 0.3) < 1e-6);
  assert.equal(translated[2], 1);

  // 5. Handle & body hit-testing on 1000x1000 canvas
  const mockStep: SopStep = {
    id: "step-geom",
    projectId: "p1",
    order: 1000,
    createdAt: 1,
    actionKind: "click",
    title: "Test",
    notes: "",
    sanitizedUrl: "",
    pageTitle: "",
    viewportWidth: 1000,
    viewportHeight: 1000,
    imageWidth: 1000,
    imageHeight: 1000,
    redactions: [
      {
        id: "red-box",
        rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        style: "pixelate",
        source: "manual",
      },
    ],
    annotations: [
      {
        id: "diag-arrow",
        type: "callout",
        color: "#EF4444",
        strokeWidth: 3,
        points: [0.2, 0.2, 0.8, 0.8],
        text: "Verify Tax ID",
      },
    ],
    crop: defaultCropViewport(),
  };

  // Hit NW corner of selected redaction box (at ~97, 97)
  const cornerHit = hitTestSelectedLayerHandle(mockStep, "red-box", 98, 98, 1000, 1000);
  assert.deepEqual(cornerHit, {
    kind: "corner",
    layerKind: "redaction",
    layerId: "red-box",
    corner: "nw",
  });

  // Hit tip of selected arrow (at 800, 800)
  const tipHit = hitTestSelectedLayerHandle(mockStep, "diag-arrow", 802, 799, 1000, 1000);
  assert.deepEqual(tipHit, {
    kind: "arrow-endpoint",
    layerId: "diag-arrow",
    endpoint: "tip",
  });

  // Point on diagonal arrow midpoint (500, 500) hits arrow body, while empty corner (250, 750) does NOT!
  assert.deepEqual(hitTestStepLayerBody(mockStep, 500, 500, 1000, 1000), {
    kind: "annotation",
    id: "diag-arrow",
  });
  assert.equal(hitTestStepLayerBody(mockStep, 250, 750, 1000, 1000), null);
});

test("readZipEntries blocks Zip-Slip paths, entry-count floods, and spoofed-header decompression bombs", async () => {
  const payload = encodeUtf8("malicious");

  for (const unsafePath of [
    "../project.json",
    "images/../../etc/passwd",
    "/etc/passwd",
    "images\\step-001.png",
    "C:project.json",
    "images/step\x00.png",
  ]) {
    const hostileZip = await craftRawZip([{ rawName: unsafePath, data: payload }]);
    await assert.rejects(
      () => readZipEntries(hostileZip),
      /Unsafe ZIP entry path/,
      `Expected rejection for unsafe path: ${unsafePath}`,
    );
  }

  // Entry count flood (> maxEntries)
  const manyZip = await craftRawZip([
    { rawName: "a.txt", data: payload },
    { rawName: "b.txt", data: payload },
    { rawName: "c.txt", data: payload },
  ]);
  await assert.rejects(
    () => readZipEntries(manyZip, { maxEntries: 2 }),
    /exceeds maximum allowed entry count/,
  );

  // Streaming deflate bomb where header lies about uncompSize (spoofs 16B while inflating to 8KB)
  const bigPlain = new Uint8Array(8192).fill(65);
  const spoofedBombZip = await craftRawZip([
    { rawName: "project.json", data: bigPlain, method: 8, spoofedUncompSize: 16 },
  ]);
  await assert.rejects(
    () => readZipEntries(spoofedBombZip, { maxTotalUncompressedBytes: 1024 }),
    /exceeds maximum allowed uncompressed size/,
  );
});

test("parseProjectArchiveZip enforces imagePath whitelist, PNG magic header, enums, and [0, 1] coordinate clamping", async () => {
  const baseManifest = {
    format: "soptape-archive",
    manifestVersion: 1,
    mode: "raw",
    exportedAt: 1767000000000,
    project: {
      id: "p-1",
      title: "Untrusted Import",
      description: "",
      language: "en",
      createdAt: 1,
      updatedAt: 1,
      stepCount: 1,
      startOrigin: "https://erp.example.com?token=leak123",
      redactionDefaultStyle: "pixelate",
      autoZoomDefault: false,
    },
    steps: [
      {
        imagePath: "images/step-001.png",
        step: {
          id: "s-1",
          projectId: "p-1",
          order: 1000,
          createdAt: 1,
          actionKind: "click",
          title: "Step 1",
          notes: "",
          sanitizedUrl: "https://erp.example.com/pay?secret=topsecret&id=9",
          pageTitle: "Pay",
          viewportWidth: -100,
          viewportHeight: 999999,
          imageWidth: 1280,
          imageHeight: 720,
          clickPoint: { x: -4.5, y: 9.2 },
          targetRect: { x: -0.5, y: 0.8, w: 5.0, h: 4.0 },
          redactions: [
            {
              id: "r1",
              rect: { x: 0.5, y: 0.5, w: 3.5, h: 2.0 },
              style: "blur",
              source: "auto-dom",
            },
          ],
          annotations: [
            {
              id: "a1",
              type: "arrow",
              color: "javascript:evil()",
              strokeWidth: 999,
              points: [-2, -1, 5, 10],
            },
          ],
          crop: {
            enabled: true,
            zoom: 99,
            rect: { x: -1, y: -1, w: 0.5, h: 0.5 },
          },
        },
      },
    ],
  };

  // 1. Reject non-whitelisted imagePath (e.g. outside images/*.png)
  const badPathManifest = structuredClone(baseManifest);
  badPathManifest.steps[0]!.imagePath = "assets/step-001.png";
  const badPathZip = await buildZip([
    { path: "project.json", data: JSON.stringify(badPathManifest) },
    { path: "assets/step-001.png", data: VALID_PNG },
  ]);
  await assert.rejects(() => parseProjectArchiveZip(badPathZip), /Unsafe or invalid step imagePath/);

  // 2. Reject non-PNG image payload masquerading as images/step-001.png
  const fakePngZip = await buildZip([
    { path: "project.json", data: JSON.stringify(baseManifest) },
    { path: "images/step-001.png", data: encodeUtf8("<html>not a png image body at all</html>") },
  ]);
  await assert.rejects(() => parseProjectArchiveZip(fakePngZip), /Invalid PNG header/);

  // 3. Reject invalid actionKind enum
  const badActionManifest = structuredClone(baseManifest);
  (badActionManifest.steps[0]!.step as Record<string, unknown>).actionKind = "exec_command";
  const badActionZip = await buildZip([
    { path: "project.json", data: JSON.stringify(badActionManifest) },
    { path: "images/step-001.png", data: VALID_PNG },
  ]);
  await assert.rejects(() => parseProjectArchiveZip(badActionZip), /Invalid step actionKind/);

  // 4. Reject invalid redaction.style enum (blocks `"style": "none"` redaction bypass!)
  const badStyleManifest = structuredClone(baseManifest);
  (badStyleManifest.steps[0]!.step.redactions[0] as Record<string, unknown>).style = "none";
  const badStyleZip = await buildZip([
    { path: "project.json", data: JSON.stringify(badStyleManifest) },
    { path: "images/step-001.png", data: VALID_PNG },
  ]);
  await assert.rejects(() => parseProjectArchiveZip(badStyleZip), /Invalid redaction\.style/);

  // 5. Valid PNG + out-of-range coordinates -> sanitized & clamped cleanly into [0, 1]
  const clampedZip = await buildZip([
    { path: "project.json", data: JSON.stringify(baseManifest) },
    { path: "images/step-001.png", data: VALID_PNG },
  ]);
  const parsed = await parseProjectArchiveZip(clampedZip);
  assert.equal(parsed.project.startOrigin, "https://erp.example.com/?token=[REDACTED]");
  const s = parsed.steps[0]!.step;
  assert.equal(s.sanitizedUrl, "https://erp.example.com/pay?secret=[REDACTED]&id=9");
  assert.deepEqual(s.clickPoint, { x: 0, y: 1 });
  assert.ok(s.targetRect);
  assert.equal(s.targetRect.x, 0);
  assert.equal(s.targetRect.y, 0.8);
  assert.equal(s.targetRect.w, 1);
  assert.ok(Math.abs(s.targetRect.h - 0.2) < 1e-9);
  assert.deepEqual(s.redactions[0]!.rect, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  assert.deepEqual(s.annotations[0]!.points, [0, 0, 1, 1]);
  assert.equal(s.annotations[0]!.color, "#EF4444");
  assert.equal(s.annotations[0]!.strokeWidth, 16);
  assert.equal(s.crop.zoom, 4);
  assert.deepEqual(s.crop.rect, { x: 0, y: 0, w: 0.5, h: 0.5 });
});

test("buildClipboardMarkdown outputs clean standalone Markdown in EN and zh-CN without broken relative links", () => {
  const project: SopProject = {
    id: "p-md",
    title: "Monthly Expense Approval",
    description: "Requires Finance Manager role.",
    language: "en",
    createdAt: 1,
    updatedAt: 1,
    stepCount: 2,
    startOrigin: "https://erp.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const steps: SopStep[] = [
    {
      id: "s1",
      projectId: "p-md",
      order: 1000,
      createdAt: 1,
      actionKind: "click",
      title: 'Click "Review Claims"',
      notes: "Verify receipt currency matches invoice.",
      sanitizedUrl: "https://erp.example.com/claims?token=secret123",
      pageTitle: "Claims",
      viewportWidth: 1280,
      viewportHeight: 720,
      imageWidth: 1280,
      imageHeight: 720,
      redactions: [],
      annotations: [],
      crop: defaultCropViewport(),
    },
  ];

  const enMd = buildClipboardMarkdown({ project, steps });
  assert.match(enMd, /^# Monthly Expense Approval\n/);
  assert.match(enMd, /Requires Finance Manager role\./);
  assert.match(enMd, /## 1\. Click "Review Claims"/);
  assert.match(enMd, /> Source: `https:\/\/erp\.example\.com\/claims\?token=\[REDACTED\]`/);
  assert.match(enMd, /Verify receipt currency matches invoice\./);
  assert.equal(enMd.includes("./assets/"), false);
  assert.equal(enMd.includes("<a id="), false);
  assert.equal(enMd.includes("secret123"), false);

  const zhMd = buildClipboardMarkdown({
    project: { ...project, title: "月度报销审批 SOP", language: "zh-CN" },
    steps: [{ ...steps[0]!, title: "点击「审核报销单」" }],
  });
  assert.match(zhMd, /^# 月度报销审批 SOP\n/);
  assert.match(zhMd, /> 页面来源：`https:\/\/erp\.example\.com\/claims\?token=\[REDACTED\]`/);
});
