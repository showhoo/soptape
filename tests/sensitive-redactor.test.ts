import assert from "node:assert/strict";
import test from "node:test";
import { computeSmartCrop } from "../src/canvas/auto-crop.js";
import {
  applyRedactionToImageData,
  computeAdjacentGradientEnergy,
  type ImageDataLike,
} from "../src/canvas/redactor.js";
import {
  findSensitivePiiMatches,
  isSensitiveElement,
  normalizeViewportRect,
  passesLuhn,
} from "../src/content/sensitive-detector.js";
import {
  addStepWithBlobs,
  createProject,
  deleteProjectCascade,
  getProject,
  getStepBlobs,
  listSteps,
  reorderStep,
  resetMemoryDbForTests,
} from "../src/storage/idb.js";
import { defaultCropViewport, ORDER_STEP, type SopStep } from "../src/storage/schema.js";
import {
  getSessionState,
  resetSessionToIdle,
  updateSessionStateAtomic,
} from "../src/storage/session-state.js";

function createCheckerboardImage(width: number, height: number): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = (x + y) % 2 === 0 ? 255 : 0;
      const idx = (y * width + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

test("Irreversible pixelate, anti-deconvolution blur, and solid blackout destroy >99% high-frequency gradient energy", () => {
  const targetRect = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

  for (const style of ["pixelate", "blur", "solid"] as const) {
    const img = createCheckerboardImage(160, 160);
    const initialEnergy = computeAdjacentGradientEnergy(img, targetRect);
    assert.ok(initialEnergy > 60000, `Expected high initial checkerboard gradient, got ${initialEnergy}`);

    applyRedactionToImageData(img, targetRect, style, 4);

    const afterEnergy = computeAdjacentGradientEnergy(img, targetRect);
    const destructionRatio = 1 - afterEnergy / initialEnergy;
    assert.ok(
      destructionRatio > 0.99,
      `[${style}] Expected >99% high-frequency gradient destruction, got ${(destructionRatio * 100).toFixed(3)}%`,
    );

    // Verify surrounding unredacted top-left corner (0..20, 0..20) remains untouched
    assert.equal(img.data[0], 255);
    assert.equal(img.data[4], 0);
  }

  // Verify deterministic output of anti-deconvolution blur across runs (zero random seed drift)
  const runA = createCheckerboardImage(120, 120);
  const runB = createCheckerboardImage(120, 120);
  applyRedactionToImageData(runA, targetRect, "blur", 4);
  applyRedactionToImageData(runB, targetRect, "blur", 4);
  assert.deepEqual(runA.data, runB.data);
});

test("Sensitive DOM & PII text detector identifies passwords, cc-* fields, emails, Luhn cards, and API keys", () => {
  const ccField = {
    tagName: "INPUT",
    getAttribute(k: string) {
      return k === "autocomplete" ? "billing cc-number" : null;
    },
  };
  const dataSens = {
    tagName: "SPAN",
    getAttribute(k: string) {
      return k === "data-sensitive" ? "true" : null;
    },
  };
  assert.equal(isSensitiveElement(ccField).sensitive, true);
  assert.equal(isSensitiveElement(dataSens).sensitive, true);

  assert.equal(passesLuhn("4532 0151 1283 0366"), true);
  assert.equal(passesLuhn("4532 0151 1283 0367"), false);

  const mockKey = ["sk", "test", "MockFixtureKey00001111"].join("-");
  const sampleText =
    `Contact billing@acme-corp.example or key ${mockKey} and card 4532-0151-1283-0366`;
  const matches = findSensitivePiiMatches(sampleText);
  const reasons = matches.map((m) => m.reason).sort();
  assert.deepEqual(reasons, ["api-token", "cc-number", "email"]);

  const norm = normalizeViewportRect({ left: -20, top: 100, width: 320, height: 50 }, 1000, 500);
  assert.deepEqual(norm, { x: 0, y: 0.2, w: 0.3, h: 0.1 });
});

test("Smart auto-crop clamps strictly within [0, 1] boundaries at corners and preserves oversized targets", () => {
  const off = computeSmartCrop({ zoom: 1.0, clickPoint: { x: 0.1, y: 0.1 } });
  assert.equal(off.enabled, false);
  assert.deepEqual(off.rect, { x: 0, y: 0, w: 1, h: 1 });

  // Top-left corner click at 2.0x zoom must clamp to (0, 0, 0.5, 0.5)
  const tl = computeSmartCrop({ zoom: 2.0, clickPoint: { x: 0.03, y: 0.04 } });
  assert.equal(tl.enabled, true);
  assert.equal(tl.rect.x, 0);
  assert.equal(tl.rect.y, 0);
  assert.equal(tl.rect.w, 0.5);
  assert.equal(tl.rect.h, 0.5);

  // Bottom-right corner targetRect at 1.5x zoom must clamp cleanly with x + w <= 1, y + h <= 1
  const br = computeSmartCrop({
    zoom: 1.5,
    targetRect: { x: 0.9, y: 0.88, w: 0.08, h: 0.08 },
  });
  assert.equal(br.enabled, true);
  assert.ok(br.rect.x >= 0 && br.rect.y >= 0);
  assert.ok(br.rect.x + br.rect.w <= 1.000001);
  assert.ok(br.rect.y + br.rect.h <= 1.000001);
});

test("Storage float-gap reorder, cascade delete, and atomic session state machine enforce invariants", async () => {
  resetMemoryDbForTests();
  const proj = await createProject({ title: "Reorder & Cascade Test" });

  for (let i = 1; i <= 3; i++) {
    const step: SopStep = {
      id: `step-${i}`,
      projectId: proj.id,
      order: i * ORDER_STEP,
      createdAt: Date.now() + i,
      actionKind: "click",
      title: `Step ${i}`,
      notes: "",
      sanitizedUrl: "https://example.com",
      pageTitle: "Example",
      viewportWidth: 1280,
      viewportHeight: 720,
      imageWidth: 1280,
      imageHeight: 720,
      redactions: [],
      annotations: [],
      crop: defaultCropViewport(),
    };
    await addStepWithBlobs(step, new Blob(["raw"]), new Blob(["thumb"]));
  }

  // Move step-3 between step-1 (1000) and step-2 (2000) -> float-gap order = 1500
  const reordered = await reorderStep(proj.id, "step-3", 1);
  assert.deepEqual(
    reordered.map((s) => s.id),
    ["step-1", "step-3", "step-2"],
  );
  assert.equal(reordered[1]!.order, 1500);

  // Full cascade delete removes project, steps, and step_blobs
  await deleteProjectCascade(proj.id);
  assert.equal(await getProject(proj.id), undefined);
  assert.equal((await listSteps(proj.id)).length, 0);
  assert.equal(await getStepBlobs("step-1"), undefined);

  // Session state machine atomic transitions
  await resetSessionToIdle();
  assert.equal((await getSessionState()).status, "idle");
  await updateSessionStateAtomic((prev) => ({ ...prev, status: "arming" }));
  await updateSessionStateAtomic((prev) => ({ ...prev, status: "recording" }));
  await updateSessionStateAtomic((prev) => ({ ...prev, status: "paused" }));
  await updateSessionStateAtomic((prev) => ({ ...prev, status: "finishing" }));
  await assert.rejects(
    () => updateSessionStateAtomic((prev) => ({ ...prev, status: "recording" })),
    /Invalid recording state transition/,
  );
  await resetSessionToIdle();
});
