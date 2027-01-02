import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  importProjectArchiveToDb,
  parseProjectArchiveZip,
} from "../src/export/archive-exporter.js";
import { buildDocx } from "../src/export/docx-exporter.js";
import { buildStandaloneHtml } from "../src/export/html-exporter.js";
import {
  buildClipboardMarkdown,
  buildMarkdownDocument,
  buildMarkdownZip,
} from "../src/export/markdown-exporter.js";
import { buildZip, decodeUtf8, encodeUtf8, readZipEntries } from "../src/export/zip-writer.js";
import { uint8ArrayToDataUrl } from "../src/shared/sanitize.js";
import { listProjects, resetMemoryDbForTests } from "../src/storage/idb.js";
import { defaultCropViewport, type SopProject, type SopStep } from "../src/storage/schema.js";

const VALID_1X1_PNG = new Uint8Array([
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

function createAdversarialFixture(): { project: SopProject; step: SopStep } {
  const project: SopProject = {
    id: "proj-r2-adv",
    title: '<script>window.__xss=1</script><img src=x onerror=window.__xss=2> \x00\x0b\x1f ]]> & < > " \' 中英🚀',
    description: 'Desc \x00\x0b\x1f ]]> <script>window.__xss=3</script> & < > " \' 🚀',
    language: "zh-CN",
    createdAt: 1e20, // out-of-range finite timestamp
    updatedAt: 1e20,
    stepCount: 1,
    startOrigin: "https://erp.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };
  const step: SopStep = {
    id: "step-r2-adv",
    projectId: project.id,
    order: 1000,
    createdAt: 1e20,
    actionKind: "click",
    title: '<script>window.__xss=1</script><img src=x onerror=window.__xss=2> \x00\x0b\x1f ]]> 中英🚀 \\',
    notes: 'Line1 \x00\x0b\x1f ]]>\n<img src=x onerror=window.__xss=4> & < > " \' 🚀',
    sanitizedUrl: "https://erp.example.com/step?token=[REDACTED]",
    pageTitle: "ERP",
    viewportWidth: 1280,
    viewportHeight: 720,
    imageWidth: 1280,
    imageHeight: 720,
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  };
  return { project, step };
}

test("SOPTape R2-1: Exported standalone HTML <script> has zero JS SyntaxError and zero raw NUL/control bytes", () => {
  const { project, step } = createAdversarialFixture();
  const html = buildStandaloneHtml({
    project,
    steps: [{ step, dataUrl: uint8ArrayToDataUrl(VALID_1X1_PNG, "image/png") }],
  });

  // Extract inline <script> block and compile it with V8 via vm.Script to guarantee 0 SyntaxError!
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(scriptMatch && scriptMatch[1], "Exported HTML must include inline interactive <script>");
  assert.doesNotThrow(
    () => new vm.Script(scriptMatch[1]!),
    "Exported HTML inline <script> must parse with zero SyntaxError (no raw newline inside string literals)",
  );

  // Zero NUL / illegal C0 control bytes in output HTML
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(html), false);
  // Zero unescaped XSS payloads
  assert.equal(html.includes("<script>window.__xss"), false);
  assert.equal(html.includes("<img src=x onerror="), false);
});

test("SOPTape R2-2: Markdown ZIP & Clipboard export strip control chars from YAML, escape raw HTML tags, and preserve trailing backslashes in links/alts", async () => {
  const { project, step } = createAdversarialFixture();

  const mdZip = await buildMarkdownZip({
    project,
    steps: [{ step, pngBytes: VALID_1X1_PNG }],
  });
  const entries = await readZipEntries(mdZip);
  const mdDoc = decodeUtf8(entries.get("README.md")!);
  assert.deepEqual(entries.get("assets/step-001.png"), VALID_1X1_PNG);
  // Also verify buildMarkdownDocument with a valid deterministic timestamp matches identically
  const deterministicProj = { ...project, createdAt: 1767000000000, updatedAt: 1767000000000 };
  assert.equal(
    buildMarkdownDocument({ project: deterministicProj, steps: [{ step, pngBytes: VALID_1X1_PNG }] }),
    decodeUtf8((await readZipEntries(await buildMarkdownZip({ project: deterministicProj, steps: [{ step, pngBytes: VALID_1X1_PNG }] }))).get("README.md")!),
  );

  // Zero illegal control characters anywhere in README.md (including YAML frontmatter)
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(mdDoc), false);

  // Zero unescaped raw <script> or <img onerror=...> tags
  assert.equal(mdDoc.includes("<script>"), false);
  assert.equal(mdDoc.includes("<img src=x"), false);
  assert.ok(mdDoc.includes("&lt;script&gt;window.__xss=1&lt;/script&gt;"));

  // Trailing backslash in step title must be escaped as \\ so it NEVER escapes closing `]`!
  assert.equal(mdDoc.includes(" \\](#step-1)"), false);
  assert.equal(mdDoc.includes(" \\](./assets/step-001.png)"), false);
  assert.ok(mdDoc.includes("\\\\](#step-1)"));
  assert.ok(mdDoc.includes("\\\\](./assets/step-001.png)"));

  const clip = buildClipboardMarkdown({ project, steps: [step] });
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(clip), false);
  assert.equal(clip.includes("<script>"), false);
  assert.equal(clip.includes("<img src=x"), false);

  // Out-of-range finite timestamps (1e20) must never crash DOCX exporter either
  const docxBytes = await buildDocx({
    project,
    steps: [{ step, pngBytes: VALID_1X1_PNG, width: 1280, height: 720 }],
  });
  assert.ok(docxBytes.byteLength > 100);
});

test("SOPTape R2-3: Archive importer rejects PNG magic with invalid/missing IHDR, clamps out-of-range timestamps, and never pollutes IDB", async () => {
  resetMemoryDbForTests();

  const baseManifest = {
    format: "soptape-archive",
    manifestVersion: 1,
    mode: "raw",
    exportedAt: 1e20,
    project: {
      id: "p-r2",
      title: "Corrupt PNG Test",
      language: "en",
      createdAt: 1e20,
      updatedAt: 1e20,
      redactionDefaultStyle: "pixelate",
    },
    steps: [
      {
        imagePath: "images/step-001.png",
        step: {
          id: "s-1",
          actionKind: "click",
          title: "Step 1",
          createdAt: 1e20,
          redactions: [],
          annotations: [],
        },
      },
    ],
  };

  // 1. Valid 8-byte PNG signature followed by garbage (no valid IHDR) must be rejected BEFORE creating any IDB project
  const fakePngBody = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...encodeUtf8("GARBAGE_NOT_AN_IHDR_CHUNK_1234567890"),
  ]);
  const corruptZip = await buildZip([
    { path: "project.json", data: JSON.stringify(baseManifest) },
    { path: "images/step-001.png", data: fakePngBody },
  ]);

  await assert.rejects(() => parseProjectArchiveZip(corruptZip), /Invalid PNG header/);
  await assert.rejects(() => importProjectArchiveToDb(corruptZip), /Invalid PNG header/);
  assert.equal((await listProjects()).length, 0, "Failed import must NOT leave a poisoned project in IDB");

  // 2. Out-of-range finite timestamps (1e20) are sanitized into valid ISO-8601 range
  const validZip = await buildZip([
    { path: "project.json", data: JSON.stringify(baseManifest) },
    { path: "images/step-001.png", data: VALID_1X1_PNG },
  ]);
  const parsed = await parseProjectArchiveZip(validZip);
  assert.doesNotThrow(() => new Date(parsed.project.createdAt).toISOString());
  assert.doesNotThrow(() => new Date(parsed.project.updatedAt).toISOString());
  assert.doesNotThrow(() => new Date(parsed.exportedAt).toISOString());

  // 3. Manifest step-fanout bomb (> 300 steps pointing to 1 PNG) is rejected
  const fanoutManifest = structuredClone(baseManifest);
  fanoutManifest.steps = Array.from({ length: 301 }, (_, i) => ({
    imagePath: "images/step-001.png",
    step: { ...baseManifest.steps[0]!.step, id: `s-${i}` },
  }));
  const fanoutZip = await buildZip([
    { path: "project.json", data: JSON.stringify(fanoutManifest) },
    { path: "images/step-001.png", data: VALID_1X1_PNG },
  ]);
  await assert.rejects(() => parseProjectArchiveZip(fanoutZip), /exceeds maximum allowed step count/);

  resetMemoryDbForTests();
});

test("SOPTape R2-4: callout-cancel-btn uses type=button so Enter submits Apply Label, and all dialogs reset returnValue before showModal", () => {
  const root = process.cwd();
  const studioHtml = fs.readFileSync(path.join(root, "extension", "studio.html"), "utf8");
  assert.ok(
    studioHtml.includes('<button type="button" id="callout-cancel-btn"'),
    "callout-cancel-btn must be type=button so Enter inside #callout-text-input triggers #callout-save-btn",
  );

  const studioTs = fs.readFileSync(path.join(root, "src", "ui", "studio.ts"), "utf8");
  assert.ok(studioTs.includes('deleteProjectDialog.returnValue = ""'));
  assert.ok(studioTs.includes('calloutTextDialog.returnValue = ""'));
  assert.ok(studioTs.includes('archiveModeDialog.returnValue = ""'));
  assert.ok(studioTs.includes('calloutTextDialog.close("cancel")'));

  const sidebarTs = fs.readFileSync(path.join(root, "src", "ui", "sidebar.ts"), "utf8");
  assert.ok(sidebarTs.includes('confirmDialog.returnValue = ""'));
});
