import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { processCapturedStep } from "../src/background/capture-pacer.js";
import { downloadBlob } from "../src/shared/platform.js";
import {
  addStepWithBlobs,
  createProject,
  duplicateStep,
  listSteps,
  resetMemoryDbForTests,
} from "../src/storage/idb.js";
import { defaultCropViewport, ORDER_STEP, type SopStep } from "../src/storage/schema.js";
import { createDefaultSessionState } from "../src/storage/session-state.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

test("SOPTape Regression 1: captureWindowPngBlob retries once on Chrome MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota error instead of dropping to placeholder", async () => {
  resetMemoryDbForTests();
  const proj = await createProject({ title: "Quota Retry Test", language: "en" });

  const realPngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";

  const g = globalThis as Record<string, any>;
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;
  let calls = 0;

  g.browser = undefined;
  g.chrome = {
    tabs: {
      async captureVisibleTab() {
        calls++;
        if (calls === 1) {
          throw new Error("This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.");
        }
        return realPngDataUrl;
      },
    },
  };

  try {
    const session = {
      ...createDefaultSessionState(),
      status: "recording" as const,
      projectId: proj.id,
      windowId: 1,
      tabId: 10,
    };

    const step = await processCapturedStep({
      session,
      stepOrder: ORDER_STEP,
      stepNumber: 1,
      payload: {
        actionKind: "click",
        targetLabel: "Submit",
        isSensitiveTarget: false,
        targetSignature: "click:button#submit@1,1",
        rawUrl: "https://app.example.com/form",
        pageTitle: "Form",
        viewportWidth: 1280,
        viewportHeight: 800,
        redactions: [],
        clientTimestamp: Date.now(),
      },
    });

    assert.ok(step, "Step must be persisted after quota retry");
    assert.equal(calls, 2, "captureVisibleTab must retry once on quota error");
  } finally {
    if (prevBrowser === undefined) delete g.browser;
    else g.browser = prevBrowser;
    if (prevChrome === undefined) delete g.chrome;
    else g.chrome = prevChrome;
    resetMemoryDbForTests();
  }
});

test("SOPTape Regression 2: duplicateStep rebalances float-gap orders when gap collapses below MIN_ORDER_GAP", async () => {
  resetMemoryDbForTests();
  const proj = await createProject({ title: "Reorder Precision Test", language: "en" });

  const makeStep = (id: string, order: number, title: string): SopStep => ({
    id,
    projectId: proj.id,
    order,
    createdAt: Date.now(),
    actionKind: "click",
    title,
    notes: "",
    sanitizedUrl: "",
    pageTitle: "",
    viewportWidth: 1280,
    viewportHeight: 720,
    imageWidth: 1280,
    imageHeight: 720,
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  });

  const dummyBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
  await addStepWithBlobs(makeStep("s1", 1000, "First"), dummyBlob, dummyBlob);
  await addStepWithBlobs(makeStep("s2", 1000.0015, "Second"), dummyBlob, dummyBlob);

  // Duplicating s1 creates a gap of 0.00075 < MIN_ORDER_GAP (0.001), triggering rebalance
  await duplicateStep("s1");
  const steps = await listSteps(proj.id);
  assert.equal(steps.length, 3);
  assert.deepEqual(
    steps.map((s) => s.order),
    [1000, 2000, 3000],
    "Orders must rebalance cleanly to 1000, 2000, 3000",
  );
  resetMemoryDbForTests();
});

test("SOPTape Regression 3: downloadBlob detaches onChanged listener even when download completes synchronously during downloads.download()", async () => {
  const g = globalThis as Record<string, any>;
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;
  const listeners = new Set<(delta: { id?: number; state?: { current?: string } }) => void>();

  g.browser = undefined;
  g.chrome = {
    downloads: {
      onChanged: {
        addListener(fn: (delta: { id?: number; state?: { current?: string } }) => void) {
          listeners.add(fn);
        },
        removeListener(fn: (delta: { id?: number; state?: { current?: string } }) => void) {
          listeners.delete(fn);
        },
      },
      async download() {
        // Simulate fast local blob download completing BEFORE promise resolves
        for (const fn of Array.from(listeners)) {
          fn({ id: 77, state: { current: "complete" } });
        }
        return 77;
      },
    },
  };

  try {
    await downloadBlob(new Blob(["hello"], { type: "text/plain" }), "test.txt");
    assert.equal(
      listeners.size,
      0,
      "downloads.onChanged listener must be detached immediately when download completes early",
    );
  } finally {
    if (prevBrowser === undefined) delete g.browser;
    else g.browser = prevBrowser;
    if (prevChrome === undefined) delete g.chrome;
    else g.chrome = prevChrome;
  }
});

test("SOPTape Regression 4: studio.html & sidebar.ts enforce complete zh-CN localization hooks and async project-list render generation lock", () => {
  const root = process.cwd();
  const studioHtml = fs.readFileSync(path.join(root, "extension", "studio.html"), "utf8");
  for (const requiredId of [
    "opt-proj-redact-pixelate",
    "opt-active-redact-pixelate",
    "del-proj-cancel-btn",
    "del-proj-confirm-btn",
    "callout-dlg-desc",
    "callout-save-btn",
    "archive-dlg-desc",
    "arch-redacted-title",
    "arch-raw-title",
    "arch-export-btn",
  ]) {
    assert.ok(
      studioHtml.includes(`id="${requiredId}"`),
      `studio.html must define localization target id="${requiredId}"`,
    );
  }

  const sidebarTs = fs.readFileSync(path.join(root, "src", "ui", "sidebar.ts"), "utf8");
  assert.ok(
    sidebarTs.includes("projectsListRenderGen"),
    "sidebar.ts renderProjectsList must guard against async duplicate rendering via projectsListRenderGen",
  );

  const studioTs = fs.readFileSync(path.join(root, "src", "ui", "studio.ts"), "utf8");
  assert.ok(
    !studioTs.includes('style: "display: flex; gap: 2px;"'),
    "studio.ts must not pass unsupported style attr to el()",
  );
});
