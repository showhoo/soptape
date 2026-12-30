import assert from "node:assert/strict";
import test from "node:test";
import {
  buildProjectArchiveZip,
  importProjectArchiveToDb,
  parseProjectArchiveZip,
} from "../src/export/archive-exporter.js";
import { buildStandaloneHtml } from "../src/export/html-exporter.js";
import { buildMarkdownZip } from "../src/export/markdown-exporter.js";
import { decodeUtf8, readZipEntries } from "../src/export/zip-writer.js";
import { uint8ArrayToDataUrl } from "../src/shared/sanitize.js";
import { listSteps, resetMemoryDbForTests } from "../src/storage/idb.js";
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

function createSampleFixture(): { project: SopProject; step: SopStep } {
  const project: SopProject = {
    id: "proj-html-1",
    title: 'Onboarding </script><script>alert(1)</script> & <img src=x onerror=alert(2)>',
    description: "Safe offline guide <svg onload=alert(3)>",
    language: "en",
    createdAt: 1767000000000,
    updatedAt: 1767000000000,
    stepCount: 1,
    startOrigin: "https://app.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const step: SopStep = {
    id: "step-html-1",
    projectId: project.id,
    order: 1000,
    createdAt: 1767000001000,
    actionKind: "click",
    title: 'Click "<img src=x onerror=alert(1)>"',
    notes: 'Warning: "</script><script>evil()</script>"',
    sanitizedUrl: "https://app.example.com/login?token=[REDACTED]",
    pageTitle: "Login",
    viewportWidth: 1280,
    viewportHeight: 720,
    imageWidth: 1280,
    imageHeight: 720,
    clickPoint: { x: 0.4, y: 0.5 },
    redactions: [
      {
        id: "red-1",
        rect: { x: 0.2, y: 0.3, w: 0.3, h: 0.08 },
        style: "pixelate",
        source: "auto-dom",
        reason: "password",
      },
    ],
    annotations: [
      {
        id: "ann-1",
        type: "beacon",
        color: "#EF4444",
        strokeWidth: 2.5,
        points: [0.4, 0.5],
      },
    ],
    crop: defaultCropViewport(),
  };

  return { project, step };
}

test("Single-file HTML exporter neutralizes XSS payloads, rejects non-image dataUrls, and includes A4 @media print CSS", () => {
  const { project, step } = createSampleFixture();
  const validDataUrl = uint8ArrayToDataUrl(SAMPLE_PNG, "image/png");

  const html = buildStandaloneHtml({
    project,
    steps: [
      { step, dataUrl: validDataUrl },
      {
        step: { ...step, id: "step-2", title: "Malicious image url test" },
        dataUrl: 'javascript:alert("xss")',
      },
    ],
  });

  // Zero unescaped XSS vectors
  assert.equal(html.includes("<img src=x"), false);
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal(html.includes("<script>evil()</script>"), false);
  assert.equal(html.includes("<svg onload="), false);
  assert.equal(html.includes('javascript:alert("xss")'), false);

  // Escaped text entities are preserved safely
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("&lt;/script&gt;&lt;script&gt;evil()&lt;/script&gt;"));

  // Print-to-PDF A4 stylesheet & native zoom <dialog>
  assert.match(html, /@media\s+print/);
  assert.match(html, /size:\s*A4/);
  assert.match(html, /break-inside:\s*avoid/);
  assert.match(html, /<dialog\s+id="zoom-dialog"/);

  // Zero external http/https CDN assets (only escaped text inside <code>https://app.example.com...</code>)
  const withoutCode = html.replace(/<code>[\s\S]*?<\/code>/g, "");
  assert.equal(/https?:\/\//.test(withoutCode), false);
});

test("Markdown .zip exporter packages YAML-frontmatter README.md and PNG assets", async () => {
  const { project, step } = createSampleFixture();
  const mdZip = await buildMarkdownZip({
    project: { ...project, title: "Invoice Approval Guide", description: "Finance SOP" },
    steps: [{ step: { ...step, title: 'Click "Approve"' }, pngBytes: SAMPLE_PNG }],
  });

  const entries = await readZipEntries(mdZip);
  assert.ok(entries.has("README.md"));
  assert.ok(entries.has("assets/step-001.png"));
  assert.deepEqual(entries.get("assets/step-001.png"), SAMPLE_PNG);

  const readme = decodeUtf8(entries.get("README.md")!);
  assert.match(readme, /^---\ntitle: "Invoice Approval Guide"/);
  assert.match(readme, /steps: 1/);
  assert.match(readme, /## 1\. Click "Approve"/);
  assert.match(readme, /!\[1\. Click "Approve"\]\(\.\/assets\/step-001\.png\)/);
});

test(".soptape.zip archive exporter defaults to redacted sharing mode and supports full round-trip DB import", async () => {
  resetMemoryDbForTests();
  const { project, step } = createSampleFixture();

  // Default safe sharing mode ("redacted") strips raw redaction box metadata while keeping annotations
  const safeZip = await buildProjectArchiveZip({
    project,
    steps: [{ step, imageBytes: SAMPLE_PNG }],
  });
  const parsedSafe = await parseProjectArchiveZip(safeZip);
  assert.equal(parsedSafe.mode, "redacted");
  assert.equal(parsedSafe.steps.length, 1);
  assert.equal(parsedSafe.steps[0]!.step.redactions.length, 0);
  assert.equal(parsedSafe.steps[0]!.step.annotations.length, 1);
  assert.deepEqual(parsedSafe.steps[0]!.imageBytes, SAMPLE_PNG);

  // Personal backup mode ("raw") preserves redaction box metadata for non-destructive repositioning
  const rawZip = await buildProjectArchiveZip({
    project,
    steps: [{ step, imageBytes: SAMPLE_PNG }],
    mode: "raw",
  });
  const parsedRaw = await parseProjectArchiveZip(rawZip);
  assert.equal(parsedRaw.mode, "raw");
  assert.equal(parsedRaw.steps[0]!.step.redactions.length, 1);

  // Import archive into IndexedDB under a fresh non-colliding UUID
  const importedProj = await importProjectArchiveToDb(rawZip);
  assert.notEqual(importedProj.id, project.id);
  const importedSteps = await listSteps(importedProj.id);
  assert.equal(importedSteps.length, 1);
  assert.equal(importedSteps[0]!.redactions.length, 1);
});
