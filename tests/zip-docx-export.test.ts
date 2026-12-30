import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import {
  buildDocx,
  computeDocxImageEmu,
  DOCX_MAX_HEIGHT_EMU,
  DOCX_MAX_WIDTH_EMU,
} from "../src/export/docx-exporter.js";
import {
  buildZip,
  crc32,
  decodeUtf8,
  readZipEntries,
} from "../src/export/zip-writer.js";
import { defaultCropViewport, type SopProject, type SopStep } from "../src/storage/schema.js";

const SAMPLE_PNG = new Uint8Array([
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

test("PKZIP writer sets UTF-8 bit 11 flag, valid PK signatures, and passes Node zlib raw decompression", async () => {
  const repeatedXml = "<root>" + "<item>步带 SOPTape 离线导出</item>".repeat(40) + "</root>";
  const zipBytes = await buildZip([
    { path: "指南/说明.xml", data: repeatedXml },
    { path: "media/step-001.png", data: SAMPLE_PNG },
  ]);

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  // Local File Header signature 0x04034b50 & UTF-8 flag bit 11 (0x0800)
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800);
  assert.equal(view.getUint16(8, true), 8, "Compressible XML entry must use DEFLATE (method 8)");

  // Independently decompress first entry payload with Node built-in zlib.inflateRawSync
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const compSize = view.getUint32(18, true);
  const expectedCrc = view.getUint32(14, true);
  const rawCompSlice = zipBytes.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize);
  const nodeInflated = zlib.inflateRawSync(rawCompSlice);
  assert.equal(crc32(new Uint8Array(nodeInflated)), expectedCrc);
  assert.equal(nodeInflated.toString("utf8"), repeatedXml);

  // Round-trip via readZipEntries
  const map = await readZipEntries(zipBytes);
  assert.equal(decodeUtf8(map.get("指南/说明.xml")!), repeatedXml);
  assert.deepEqual(map.get("media/step-001.png"), SAMPLE_PNG);
});

test("Pure-TS OOXML .docx generator builds valid A4 Word document with strict XML escaping and EMU math", async () => {
  // Verify exact A4 EMU proportional scaling math
  const landscape = computeDocxImageEmu(1920, 1080);
  assert.equal(landscape.cx, DOCX_MAX_WIDTH_EMU);
  assert.equal(landscape.cy, Math.round(DOCX_MAX_WIDTH_EMU * (1080 / 1920)));

  // Tall portrait screenshot caps height at DOCX_MAX_HEIGHT_EMU proportionally
  const portrait = computeDocxImageEmu(800, 3200);
  assert.equal(portrait.cy, DOCX_MAX_HEIGHT_EMU);
  assert.ok(portrait.cx < DOCX_MAX_WIDTH_EMU);

  const project: SopProject = {
    id: "proj-docx-1",
    title: 'ERP Guide <script>alert("xss")</script> & "Billing"',
    description: "Line 1 & 'Line 2'\x07\x00",
    language: "en",
    createdAt: 1767000000000,
    updatedAt: 1767000000000,
    stepCount: 2,
    startOrigin: "https://erp.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const makeStep = (idx: number, title: string, notes: string): SopStep => ({
    id: `s-${idx}`,
    projectId: project.id,
    order: idx * 1000,
    createdAt: 1767000000000 + idx,
    actionKind: "click",
    title,
    notes,
    sanitizedUrl: "https://erp.example.com/order?id=42&token=[REDACTED]",
    pageTitle: "Order #42",
    viewportWidth: 1600,
    viewportHeight: 900,
    imageWidth: 1600,
    imageHeight: 900,
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  });

  const docxBytes = await buildDocx({
    project,
    steps: [
      {
        step: makeStep(1, 'Click <button>&"Approve"\'</button>', "Verify amount > $0 & < $10,000"),
        pngBytes: SAMPLE_PNG,
        width: 1600,
        height: 900,
      },
      {
        step: makeStep(2, "点击「确认提交」", "归档回执编号"),
        pngBytes: SAMPLE_PNG,
        width: 1600,
        height: 900,
      },
    ],
  });

  const entries = await readZipEntries(docxBytes);
  for (const requiredPath of [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/styles.xml",
    "word/_rels/document.xml.rels",
    "word/document.xml",
    "word/media/step-001.png",
    "word/media/step-002.png",
  ]) {
    assert.ok(entries.has(requiredPath), `Missing OOXML part: ${requiredPath}`);
  }

  assert.deepEqual(entries.get("word/media/step-001.png"), SAMPLE_PNG);

  const relsXml = decodeUtf8(entries.get("word/_rels/document.xml.rels")!);
  assert.match(relsXml, /Id="rIdImg1"[^>]+Target="media\/step-001\.png"/);
  assert.match(relsXml, /Id="rIdImg2"[^>]+Target="media\/step-002\.png"/);

  const docXml = decodeUtf8(entries.get("word/document.xml")!);
  // Illegal XML 1.0 control chars (\x00, \x07) MUST be stripped
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(docXml), false);
  // Raw unescaped <script> or <button> MUST NOT exist
  assert.equal(docXml.includes("<script>"), false);
  assert.equal(docXml.includes("<button>"), false);
  // Escaped XML entities MUST be present
  assert.ok(docXml.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
  assert.ok(docXml.includes("&amp;&quot;Approve&quot;&apos;"));
  assert.ok(docXml.includes(`cx="${DOCX_MAX_WIDTH_EMU}" cy="3224975"`));
  assert.ok(docXml.includes('r:embed="rIdImg1"'));
  assert.ok(docXml.includes('r:embed="rIdImg2"'));
});
