import assert from "node:assert/strict";
import test from "node:test";
import { processCapturedStep } from "../src/background/capture-pacer.js";
import { DebouncedProjectSaver, StepHistoryManager } from "../src/canvas/layer-history.js";
import {
  getActiveCropRect,
  projectNormToCanvas,
  unprojectCanvasToNorm,
} from "../src/canvas/renderer.js";
import {
  buildClipboardMarkdown,
  buildMarkdownDocument,
} from "../src/export/markdown-exporter.js";
import {
  buildZip,
  crc32,
  encodeUtf8,
  readZipEntries,
  type ZipEntryInput,
} from "../src/export/zip-writer.js";
import { base64ToBytes, bytesToBase64 } from "../src/shared/sanitize.js";
import {
  addStepWithBlobs,
  createProject,
  deleteProjectCascade,
  getProject,
  getStep,
  getStepBlobs,
  listSteps,
  resetMemoryDbForTests,
  updateProject,
  updateStep,
} from "../src/storage/idb.js";
import {
  defaultCropViewport,
  ORDER_STEP,
  type SopProject,
  type SopStep,
} from "../src/storage/schema.js";
import { createDefaultSessionState } from "../src/storage/session-state.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeStep(projectId: string, id = "step-reg-1"): SopStep {
  return {
    id,
    projectId,
    order: ORDER_STEP,
    createdAt: 1767000000000,
    actionKind: "click",
    title: 'Click "Confirm"',
    notes: "Regression test step",
    sanitizedUrl: "https://erp.example.com/orders",
    pageTitle: "Orders",
    viewportWidth: 1280,
    viewportHeight: 720,
    imageWidth: 1280,
    imageHeight: 720,
    clickPoint: { x: 0.75, y: 0.8 },
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  };
}

test("Bug T-1: DebouncedProjectSaver accumulates multi-field patches and prevents cross-project overwrite on switch", async () => {
  resetMemoryDbForTests();

  const proj1 = await createProject({
    title: "Original Project 1",
    description: "Initial Desc 1",
    language: "en",
    autoZoomDefault: false,
  });
  const proj2 = await createProject({
    title: "Original Project 2",
    description: "Initial Desc 2",
    language: "zh-CN",
    autoZoomDefault: false,
  });

  let activeProject: SopProject | null = structuredClone(proj1);
  const saver = new DebouncedProjectSaver(updateProject, 40);

  const onSaved = (saved: SopProject, savedId: string) => {
    if (activeProject && activeProject.id === savedId) {
      activeProject = saved;
    }
  };

  // (a) Rapid edits to title, description, and autoZoomDefault within the debounce window
  //     must accumulate atomically without dropping earlier fields
  saver.schedule(activeProject, { title: "Updated Title A" }, onSaved);
  saver.schedule(activeProject, { description: "Updated Desc B" }, onSaved);
  saver.schedule(activeProject, { autoZoomDefault: true }, onSaved);

  await sleep(70);

  const storedProj1AfterAccum = await getProject(proj1.id);
  assert.ok(storedProj1AfterAccum);
  assert.equal(storedProj1AfterAccum.title, "Updated Title A");
  assert.equal(storedProj1AfterAccum.description, "Updated Desc B");
  assert.equal(storedProj1AfterAccum.autoZoomDefault, true);

  // (b) Edit title on Project 1, then immediately switch activeProject to Project 2 BEFORE timer fires:
  //     Project 1 must receive its pending patch, and Project 2 must NEVER be overwritten!
  saver.schedule(activeProject, { title: "Project 1 Final Title" }, onSaved);
  assert.equal(saver.hasPending(), true);
  assert.equal(saver.getPendingProjectId(), proj1.id);

  // Simulate Studio project switch (`selectProject(proj2.id)`)
  activeProject = structuredClone(proj2);
  await saver.flush(onSaved);

  // Wait past original debounce window to verify no stray timer fires against Project 2
  await sleep(70);

  const finalProj1 = await getProject(proj1.id);
  const finalProj2 = await getProject(proj2.id);
  assert.ok(finalProj1 && finalProj2);
  assert.equal(finalProj1.title, "Project 1 Final Title");
  assert.equal(finalProj1.description, "Updated Desc B");
  assert.equal(finalProj2.title, "Original Project 2");
  assert.equal(finalProj2.description, "Initial Desc 2");
  assert.equal(activeProject.id, proj2.id);
  assert.equal(activeProject.title, "Original Project 2");

  // Also verify StepHistoryManager.revertSpeculativeEdit restores cancelled pointer drags cleanly
  const history = new StepHistoryManager(10);
  const step = makeStep(proj1.id);
  history.pushUndo(step, false);
  step.annotations.push({
    id: "temp-ann",
    type: "beacon",
    color: "#EF4444",
    strokeWidth: 2.5,
    points: [0.5, 0.5],
  });
  assert.equal(history.revertSpeculativeEdit(step), true);
  assert.equal(step.annotations.length, 0);
  assert.equal(history.canUndo(step.id), false);
  assert.equal(history.canRedo(step.id), false);
});

test("Bug T-2: getActiveCropRect clamps out-of-bounds and non-finite crop rects so project/unproject round-trip without stretch", () => {
  const step = makeStep("proj-crop");

  // 1. Out-of-bounds x + w > 1 and y + h > 1
  step.crop = {
    enabled: true,
    zoom: 2,
    rect: { x: 0.78, y: 0.82, w: 0.5, h: 0.5 },
  };
  const clampedBr = getActiveCropRect(step, true);
  assert.deepEqual(clampedBr, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  assert.ok(clampedBr.x + clampedBr.w <= 1);
  assert.ok(clampedBr.y + clampedBr.h <= 1);

  const outW = Math.round(step.imageWidth * clampedBr.w);
  const outH = Math.round(step.imageHeight * clampedBr.h);
  for (const pt of [
    { x: 0.5, y: 0.5 },
    { x: 0.75, y: 0.8 },
    { x: 1.0, y: 1.0 },
  ]) {
    const canvasPt = projectNormToCanvas(pt.x, pt.y, clampedBr, outW, outH);
    const roundTrip = unprojectCanvasToNorm(canvasPt.x, canvasPt.y, clampedBr, outW, outH);
    assert.ok(Math.abs(roundTrip.x - pt.x) < 1e-9, `X drift on ${JSON.stringify(pt)}`);
    assert.ok(Math.abs(roundTrip.y - pt.y) < 1e-9, `Y drift on ${JSON.stringify(pt)}`);
  }

  // 2. Negative x/y and undersized/oversized w/h
  step.crop = {
    enabled: true,
    zoom: 4,
    rect: { x: -0.4, y: -0.2, w: 0.01, h: 1.6 },
  };
  const clampedNeg = getActiveCropRect(step, true);
  assert.deepEqual(clampedNeg, { x: 0, y: 0, w: 0.05, h: 1 });

  // 3. Non-finite NaN / Infinity coordinates fall back safely to full frame
  step.crop = {
    enabled: true,
    zoom: 1.5,
    rect: { x: Number.NaN, y: 0.2, w: 0.5, h: 0.5 },
  };
  assert.deepEqual(getActiveCropRect(step, true), { x: 0, y: 0, w: 1, h: 1 });

  step.crop = {
    enabled: true,
    zoom: 1.5,
    rect: { x: 0.1, y: 0.1, w: Number.POSITIVE_INFINITY, h: 0.5 },
  };
  assert.deepEqual(getActiveCropRect(step, true), { x: 0, y: 0, w: 1, h: 1 });
});

test("Bug T-3: base64ToBytes returns a dedicated standalone ArrayBuffer without Node 8KB slab pool aliasing", () => {
  // Prime Node's 8192-byte Buffer slab pool with canary bytes right before decoding
  const canary = Buffer.from("SENSITIVE_ADJACENT_SLAB_MEMORY_CANARY_BYTES");
  assert.ok(canary.length > 0);

  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad]);
  const b64 = bytesToBase64(sample);
  const decoded = base64ToBytes(b64);

  assert.deepEqual(decoded, sample);
  assert.equal(
    decoded.byteOffset,
    0,
    `Expected standalone ArrayBuffer with byteOffset === 0, got ${decoded.byteOffset}`,
  );
  assert.equal(
    decoded.buffer.byteLength,
    decoded.byteLength,
    `Expected exact ArrayBuffer byteLength (${decoded.byteLength}), got pooled ${decoded.buffer.byteLength}`,
  );
});

test("Bug T-4: addStepWithBlobs and processCapturedStep refuse to insert orphan steps or blobs when parent project is deleted", async () => {
  resetMemoryDbForTests();

  const proj = await createProject({ title: "Ephemeral Recording Guide" });
  const validStep = makeStep(proj.id, "step-valid");
  const firstInsert = await addStepWithBlobs(
    validStep,
    new Blob(["raw-1"]),
    new Blob(["thumb-1"]),
  );
  assert.equal(firstInsert, true);
  assert.equal((await getProject(proj.id))?.stepCount, 1);

  // Delete project while an in-flight capture is about to commit step-orphan
  await deleteProjectCascade(proj.id);

  const orphanStep = makeStep(proj.id, "step-orphan");
  const orphanInserted = await addStepWithBlobs(
    orphanStep,
    new Blob(["raw-orphan-megabytes"]),
    new Blob(["thumb-orphan"]),
  );

  assert.equal(orphanInserted, false, "addStepWithBlobs must return false when project is missing");
  assert.equal(await getStep("step-orphan"), undefined, "Orphan step metadata must not exist");
  assert.equal(
    await getStepBlobs("step-orphan"),
    undefined,
    "Orphan PNG blobs must not leak into step_blobs",
  );
  assert.equal((await listSteps(proj.id)).length, 0);

  // updateStep on a deleted step/project must reject rather than resurrecting an orphan record
  await assert.rejects(
    () => updateStep("step-valid", { title: "Resurrected?" }),
    /Step not found/,
  );
  assert.equal(await getStep("step-valid"), undefined);

  // processCapturedStep must also return null cleanly when session.projectId was deleted
  const staleSession = {
    ...createDefaultSessionState(),
    status: "recording" as const,
    projectId: proj.id,
    stepCount: 1,
  };
  const capturedAfterDelete = await processCapturedStep({
    session: staleSession,
    payload: {
      actionKind: "click",
      targetLabel: "Save",
      isSensitiveTarget: false,
      targetSignature: "click:button#save@10,10",
      rawUrl: "https://erp.example.com/save",
      pageTitle: "Save",
      viewportWidth: 1280,
      viewportHeight: 720,
      redactions: [],
      clientTimestamp: Date.now(),
    },
    stepOrder: 2000,
    stepNumber: 2,
  });
  assert.equal(capturedAfterDelete, null);
  assert.equal((await listSteps(proj.id)).length, 0);
});

test("Bug T-5: readZipEntries ignores fake 0x06054b50 EOCD bytes in stored payloads/comments, rejects encrypted bit-0 entries, and buildZip guards >65535 entries", async () => {
  // 1. Stored PNG containing embedded PKZIP EOCD magic bytes (0x06054b50 = 50 4B 05 06) near end of archive
  const pngWithFakeEocd = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    // Fake EOCD signature inside image payload + arbitrary non-matching comment length
    0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x01, 0x00, 0x30, 0x00, 0x00, 0x00,
    0x10, 0x00, 0x00, 0x00, 0x99, 0x00, 0xaa, 0xbb,
  ]);

  const validArchive = await buildZip([
    { path: "project.json", data: '{"ok":true}' },
    { path: "images/step-001.png", data: pngWithFakeEocd, store: true },
  ]);

  // Append a valid 28-byte ZIP comment that ALSO contains a fake 50 4B 05 06 sequence!
  const commentBytes = new Uint8Array(28);
  commentBytes.set([0x41, 0x42, 0x50, 0x4b, 0x05, 0x06, 0x99, 0x88], 0);
  const commentedArchive = new Uint8Array(validArchive.byteLength + commentBytes.byteLength);
  commentedArchive.set(validArchive, 0);
  commentedArchive.set(commentBytes, validArchive.byteLength);
  // Update real EOCD commentLen at validArchive.byteLength - 2
  new DataView(commentedArchive.buffer).setUint16(
    validArchive.byteLength - 2,
    commentBytes.byteLength,
    true,
  );

  const parsedEntries = await readZipEntries(commentedArchive);
  assert.deepEqual(parsedEntries.get("images/step-001.png"), pngWithFakeEocd);

  // Truncate off the real EOCD so ONLY the fake 0x06054b50 inside pngWithFakeEocd remains -> must reject!
  const truncatedAtPayload = validArchive.subarray(0, validArchive.byteLength - 30);
  await assert.rejects(
    () => readZipEntries(truncatedAtPayload),
    /EOCD signature not found/,
  );

  // 2. Reject encrypted ZIP entries (General Purpose Bit 0 = 0x0001)
  const makeFlaggedZip = (cdFlag: number, lfhFlag: number): Uint8Array => {
    const name = encodeUtf8("secret.txt");
    const body = encodeUtf8("cipher");
    const entryCrc = crc32(body);
    const lfhLen = 30 + name.byteLength + body.byteLength;
    const cdLen = 46 + name.byteLength;
    const buf = new Uint8Array(lfhLen + cdLen + 22);
    const dv = new DataView(buf.buffer);

    // Local File Header
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, lfhFlag, true);
    dv.setUint16(8, 0, true);
    dv.setUint32(14, entryCrc, true);
    dv.setUint32(18, body.byteLength, true);
    dv.setUint32(22, body.byteLength, true);
    dv.setUint16(26, name.byteLength, true);
    buf.set(name, 30);
    buf.set(body, 30 + name.byteLength);

    // Central Directory Header
    dv.setUint32(lfhLen, 0x02014b50, true);
    dv.setUint16(lfhLen + 4, 20, true);
    dv.setUint16(lfhLen + 6, 20, true);
    dv.setUint16(lfhLen + 8, cdFlag, true);
    dv.setUint16(lfhLen + 10, 0, true);
    dv.setUint32(lfhLen + 16, entryCrc, true);
    dv.setUint32(lfhLen + 20, body.byteLength, true);
    dv.setUint32(lfhLen + 24, body.byteLength, true);
    dv.setUint16(lfhLen + 28, name.byteLength, true);
    dv.setUint32(lfhLen + 42, 0, true);
    buf.set(name, lfhLen + 46);

    // EOCD
    const eocdPos = lfhLen + cdLen;
    dv.setUint32(eocdPos, 0x06054b50, true);
    dv.setUint16(eocdPos + 8, 1, true);
    dv.setUint16(eocdPos + 10, 1, true);
    dv.setUint32(eocdPos + 12, cdLen, true);
    dv.setUint32(eocdPos + 16, lfhLen, true);
    return buf;
  };

  await assert.rejects(
    () => readZipEntries(makeFlaggedZip(0x0801, 0x0801)),
    /Encrypted ZIP entries are not supported/,
  );
  await assert.rejects(
    () => readZipEntries(makeFlaggedZip(0x0800, 0x0801)),
    /Encrypted ZIP entries are not supported/,
  );

  // 3. Guard > 65535 entries in buildZip so uint16 entry counts never wrap modulo 65536
  const oversizedList = { length: 65536 } as unknown as readonly ZipEntryInput[];
  await assert.rejects(
    () => buildZip(oversizedList),
    /exceeds 65535-entry PKZIP limit/,
  );
});

test("Bug T-6: buildClipboardMarkdown and buildMarkdownDocument escape backticks and strip newlines in source URLs", () => {
  const project: SopProject = {
    id: "proj-md-bt",
    title: "Markdown Escape Regression",
    description: "",
    language: "en",
    createdAt: 1767000000000,
    updatedAt: 1767000000000,
    stepCount: 2,
    startOrigin: "https://docs.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const stepHttpsBacktick: SopStep = {
    ...makeStep(project.id, "s-bt-1"),
    title: "Click [Submit]",
    sanitizedUrl: "https://docs.example.com/wiki/code`span?q=val`1#heading`anchor",
  };
  const stepRelativeNewline: SopStep = {
    ...makeStep(project.id, "s-bt-2"),
    title: "Verify Relative Route",
    sanitizedUrl: "/internal/route`inject`\r\n## Fake Injected Heading",
  };

  const clipEn = buildClipboardMarkdown({
    project,
    steps: [stepHttpsBacktick, stepRelativeNewline],
  });
  const docZh = buildMarkdownDocument({
    project: { ...project, language: "zh-CN" },
    steps: [
      { step: stepHttpsBacktick, pngBytes: new Uint8Array([1]) },
      { step: stepRelativeNewline, pngBytes: new Uint8Array([2]) },
    ],
  });

  for (const md of [clipEn, docZh]) {
    const sourceLines = md
      .split("\n")
      .filter((l) => l.startsWith("> Source:") || l.startsWith("> 页面来源："));
    assert.equal(sourceLines.length, 2, `Expected 2 source lines in:\n${md}`);
    for (const line of sourceLines) {
      const backtickCount = (line.match(/`/g) ?? []).length;
      assert.equal(
        backtickCount,
        2,
        `Source URL code span must have exactly 2 outer backticks, got: ${line}`,
      );
      assert.ok(line.includes("%60"), `Expected percent-encoded %60 in: ${line}`);
    }
    assert.equal(
      md.includes("\n## Fake Injected Heading"),
      false,
      "Newlines inside URL must never break out into Markdown headings",
    );
  }

  // Verify bracket characters in TOC step titles are escaped cleanly
  assert.ok(docZh.includes("1. [Click \\[Submit\\]](#step-1)"));
});
