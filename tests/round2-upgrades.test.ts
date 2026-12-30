import assert from "node:assert/strict";
import test from "node:test";
import {
  ANNOTATION_PALETTE,
  extractClipboardImageForStudio,
  StepHistoryManager,
} from "../src/canvas/layer-history.js";
import { hexToRgba } from "../src/canvas/renderer.js";
import { findSensitivePiiMatches } from "../src/content/sensitive-detector.js";
import { buildDocx } from "../src/export/docx-exporter.js";
import { buildStandaloneHtml } from "../src/export/html-exporter.js";
import { decodeUtf8, readZipEntries } from "../src/export/zip-writer.js";
import {
  applyThemeToDocument,
  cycleThemePreference,
  openSidebarSync,
  requiresWindowIdForSidebar,
  supportsSidebarApi,
} from "../src/shared/platform.js";
import { escapeXml, stripInvalidXml10Chars, uint8ArrayToDataUrl } from "../src/shared/sanitize.js";
import { defaultCropViewport, type SopProject, type SopStep } from "../src/storage/schema.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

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

function makeTestStep(): SopStep {
  return {
    id: "step-r2-1",
    projectId: "proj-r2-1",
    order: 1000,
    createdAt: 1767000000000,
    actionKind: "click",
    title: 'Click "Submit"',
    notes: "Confirm submission",
    sanitizedUrl: "https://app.example.com/submit",
    pageTitle: "Submit",
    viewportWidth: 1280,
    viewportHeight: 720,
    imageWidth: 1280,
    imageHeight: 720,
    clickPoint: { x: 0.5, y: 0.5 },
    targetRect: { x: 0.45, y: 0.45, w: 0.1, h: 0.08 },
    redactions: [],
    annotations: [],
    crop: defaultCropViewport(),
  };
}

test("openSidebarSync preserves synchronous gesture and guards unsupported platforms & unresolved windowId", async () => {
  const g = globalThis as Record<string, any>;
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;

  try {
    // 1. Unsupported platform (e.g. Firefox for Android: neither sidebarAction nor sidePanel exists)
    g.browser = {};
    g.chrome = {};
    assert.equal(supportsSidebarApi(), false);
    assert.equal(requiresWindowIdForSidebar(), false);
    const unsupportedRes = openSidebarSync(undefined);
    assert.equal(unsupportedRes.invoked, false);
    assert.equal(unsupportedRes.promise, undefined);

    // 2. Chromium sidePanel when currentWindowId has NOT resolved yet -> must NOT invoke or close popup!
    let sidePanelCalls: Array<{ windowId: number }> = [];
    let sidePanelSyncTick = false;
    g.browser = undefined;
    g.chrome = {
      sidePanel: {
        open(opts: { windowId: number }) {
          sidePanelSyncTick = true;
          sidePanelCalls.push(opts);
          return Promise.resolve();
        },
      },
    };
    assert.equal(supportsSidebarApi(), true);
    assert.equal(requiresWindowIdForSidebar(), true);

    const missingWinRes = openSidebarSync(undefined);
    assert.equal(missingWinRes.invoked, false);
    assert.equal(sidePanelCalls.length, 0);

    // Once currentWindowId resolves, openSidebarSync invokes sidePanel.open synchronously on tick 0
    const validWinRes = openSidebarSync(17);
    assert.equal(sidePanelSyncTick, true, "sidePanel.open must run synchronously before returning");
    assert.equal(validWinRes.invoked, true);
    assert.deepEqual(sidePanelCalls, [{ windowId: 17 }]);
    await validWinRes.promise;

    // 3. Firefox Desktop sidebarAction.open requires no windowId and runs synchronously on tick 0
    let ffOpenedSync = false;
    g.chrome = undefined;
    g.browser = {
      sidebarAction: {
        open() {
          ffOpenedSync = true;
          return Promise.resolve();
        },
      },
    };
    assert.equal(supportsSidebarApi(), true);
    assert.equal(requiresWindowIdForSidebar(), false);
    const ffRes = openSidebarSync(undefined);
    assert.equal(ffOpenedSync, true);
    assert.equal(ffRes.invoked, true);
    await ffRes.promise;
  } finally {
    g.browser = prevBrowser;
    g.chrome = prevChrome;
  }
});

test("StepHistoryManager supports multi-step Undo + Redo, 4-color annotation transitions, and speculative select cancel", () => {
  assert.deepEqual(ANNOTATION_PALETTE, ["#EF4444", "#0284C7", "#10B981", "#F59E0B"]);
  assert.equal(hexToRgba("#0284C7", 0.18), "rgba(2, 132, 199, 0.18)");
  assert.equal(hexToRgba("#10B981", 0.12), "rgba(16, 185, 129, 0.12)");

  const history = new StepHistoryManager(10);
  const step = makeTestStep();

  assert.equal(history.canUndo(step.id), false);
  assert.equal(history.canRedo(step.id), false);

  // Edit 1: Add a Crimson beacon
  history.pushUndo(step);
  step.annotations.push({
    id: "b1",
    type: "beacon",
    color: "#EF4444",
    strokeWidth: 2.5,
    points: [0.5, 0.5],
  });

  // Edit 2: Recolor beacon + targetHighlightColor to Sky Blue (#0284C7)
  history.pushUndo(step);
  step.annotations[0]!.color = "#0284C7";
  step.targetHighlightColor = "#0284C7";

  // Edit 3: Add an Emerald arrow (#10B981)
  history.pushUndo(step);
  step.annotations.push({
    id: "a1",
    type: "arrow",
    color: "#10B981",
    strokeWidth: 3,
    points: [0.2, 0.2, 0.45, 0.45],
  });

  assert.equal(history.canUndo(step.id), true);
  assert.equal(history.canRedo(step.id), false);

  // Undo Edit 3 -> arrow removed, Sky Blue beacon remains
  assert.equal(history.undo(step), true);
  assert.equal(step.annotations.length, 1);
  assert.equal(step.annotations[0]!.color, "#0284C7");
  assert.equal(step.targetHighlightColor, "#0284C7");
  assert.equal(history.canRedo(step.id), true);

  // Speculative pointerdown click-to-select without dragging MUST NOT wipe out Redo stack!
  history.pushUndo(step, false);
  history.discardTopUndo(step.id);
  assert.equal(history.canRedo(step.id), true);

  // Undo Edit 2 -> beacon reverts to Crimson (#EF4444) & targetHighlightColor reverts to undefined
  assert.equal(history.undo(step), true);
  assert.equal(step.annotations[0]!.color, "#EF4444");
  assert.equal(step.targetHighlightColor, undefined);

  // Redo Edit 2 -> Sky Blue restored
  assert.equal(history.redo(step), true);
  assert.equal(step.annotations[0]!.color, "#0284C7");
  assert.equal(step.targetHighlightColor, "#0284C7");

  // Redo Edit 3 -> Emerald arrow restored
  assert.equal(history.redo(step), true);
  assert.equal(step.annotations.length, 2);
  assert.equal(step.annotations[1]!.color, "#10B981");
  assert.equal(history.canRedo(step.id), false);

  // Undo once, then make a brand-new edit -> redoStacks MUST be cleared!
  assert.equal(history.undo(step), true);
  assert.equal(history.canRedo(step.id), true);
  history.pushUndo(step, true);
  step.annotations[0]!.color = "#F59E0B";
  assert.equal(history.canRedo(step.id), false);
});

test("extractClipboardImageForStudio extracts OS screenshots while preserving normal text paste in inputs", () => {
  const pngBlob = new Blob([SAMPLE_PNG], { type: "image/png" });

  // 1. Pure OS screenshot (Win+Shift+S / Cmd+Shift+4: image/png only, no text/plain)
  const osScreenshotClip = {
    types: ["Files"],
    getData: () => "",
    items: [
      {
        kind: "file",
        type: "image/png",
        getAsFile: () => pngBlob,
      },
    ],
  };
  assert.equal(extractClipboardImageForStudio(osScreenshotClip, false), pngBlob);
  assert.equal(
    extractClipboardImageForStudio(osScreenshotClip, true),
    pngBlob,
    "Pure screenshot with zero text/plain should paste even if a step input still had focus",
  );

  // 2. Normal plain text copied -> returns null everywhere so native input paste works untouched
  const plainTextClip = {
    types: ["text/plain"],
    getData: (fmt: string) => (fmt === "text/plain" ? "Monthly Invoice SOP" : ""),
    items: [
      {
        kind: "string",
        type: "text/plain",
        getAsFile: () => null,
      },
    ],
  };
  assert.equal(extractClipboardImageForStudio(plainTextClip, true), null);
  assert.equal(extractClipboardImageForStudio(plainTextClip, false), null);

  // 3. Hybrid rich clipboard (spreadsheet cell carrying BOTH text/plain AND image/png):
  //    inside <input>/<textarea> -> let native text paste win; on Studio canvas -> paste image!
  const hybridClip = {
    types: ["text/plain", "Files"],
    getData: (fmt: string) => (fmt === "text/plain" ? "INV-2026-0042" : ""),
    items: [
      {
        kind: "string",
        type: "text/plain",
        getAsFile: () => null,
      },
      {
        kind: "file",
        type: "image/png",
        getAsFile: () => pngBlob,
      },
    ],
  };
  assert.equal(extractClipboardImageForStudio(hybridClip, true), null);
  assert.equal(extractClipboardImageForStudio(hybridClip, false), pngBlob);
});

test("3-state theme cycle and applyThemeToDocument synchronize data-theme and meta color-scheme", () => {
  assert.equal(cycleThemePreference("auto"), "light");
  assert.equal(cycleThemePreference("light"), "dark");
  assert.equal(cycleThemePreference("dark"), "auto");

  const rootAttrs = new Map<string, string>();
  const metaAttrs = new Map<string, string>([["content", "light dark"]]);
  const mockDoc: any = {
    documentElement: {
      setAttribute(k: string, v: string) {
        rootAttrs.set(k, v);
      },
      removeAttribute(k: string) {
        rootAttrs.delete(k);
      },
    },
    querySelector(sel: string) {
      if (sel === 'meta[name="color-scheme"]') {
        return {
          setAttribute(k: string, v: string) {
            metaAttrs.set(k, v);
          },
        };
      }
      return null;
    },
  };

  applyThemeToDocument("dark", mockDoc);
  assert.equal(rootAttrs.get("data-theme"), "dark");
  assert.equal(metaAttrs.get("content"), "dark");

  applyThemeToDocument("light", mockDoc);
  assert.equal(rootAttrs.get("data-theme"), "light");
  assert.equal(metaAttrs.get("content"), "light");

  applyThemeToDocument("auto", mockDoc);
  assert.equal(rootAttrs.has("data-theme"), false);
  assert.equal(metaAttrs.get("content"), "light dark");
});

test("escapeXml strips lone UTF-16 surrogates & XML 1.0 non-characters while preserving valid emoji pairs, and .docx includes 0.75pt #CBD5E1 frame border", async () => {
  // Valid astral emoji surrogate pairs (🚀 = \uD83D\uDE80, ✨ = \u2728, 🧪 = \uD83E\uDDEA)
  const validEmojis = "Launch 🚀 & Test 🧪";
  assert.equal(escapeXml(validEmojis), "Launch 🚀 &amp; Test 🧪");

  // Unpaired high surrogate, unpaired low surrogate, reversed surrogates, half-corrupted pairs, and \uFFFE/\uFFFF
  const corrupted =
    "High:\uD83D Low:\uDE80 Rev:\uDE80\uD83D DoubleHigh:\uD83D\uD83D\uDE80 DoubleLow:\uD83D\uDE80\uDE80 SplitNull:\uD83D\x00\uDE80 NonChar:\uFFFE\uFFFF";
  const cleaned = stripInvalidXml10Chars(corrupted);
  assert.equal(
    cleaned,
    "High: Low: Rev: DoubleHigh:🚀 DoubleLow:🚀 SplitNull: NonChar:",
  );
  // Ensure zero lone surrogates remain
  assert.equal(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cleaned),
    false,
  );

  const project: SopProject = {
    id: "proj-docx-r2",
    title: "SOPTape 映步 🚀\uD83D Guide\uFFFF",
    description: "Clean XML 1.0 output\uDE80",
    language: "zh-CN",
    createdAt: 1767000000000,
    updatedAt: 1767000000000,
    stepCount: 1,
    startOrigin: "https://erp.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const step = makeTestStep();
  step.title = "点击「提交审批 🚀」\uD83D";

  const docxBytes = await buildDocx({
    project,
    steps: [{ step, pngBytes: SAMPLE_PNG, width: 1280, height: 720 }],
  });

  const entries = await readZipEntries(docxBytes);
  const docXml = decodeUtf8(entries.get("word/document.xml")!);

  // Valid emojis preserved, lone surrogates & \uFFFF stripped
  assert.ok(docXml.includes("SOPTape 映步 🚀 Guide"));
  assert.ok(docXml.includes("点击「提交审批 🚀」"));
  assert.equal(docXml.includes("\uFFFD"), false, "Must not emit U+FFFD replacement char from broken UTF-16");

  // Crisp 0.75pt (9525 EMUs) #CBD5E1 DrawingML screenshot border inside <pic:spPr>
  assert.ok(
    docXml.includes('<a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>'),
    "Expected 0.75pt #CBD5E1 frame border inside <pic:spPr>",
  );
});

test("buildStandaloneHtml localizes SOPTape 映步 for zh-CN and wires TOC filter-reset, beforeprint/afterprint, and Copy Step buttons", () => {
  const validDataUrl = uint8ArrayToDataUrl(SAMPLE_PNG, "image/png");
  const step = makeTestStep();
  step.title = "点击「财务复核」";

  const zhProject: SopProject = {
    id: "proj-html-zh",
    title: "月度付款审批流程",
    description: "适用于财务部复核岗位",
    language: "zh-CN",
    createdAt: 1767000000000,
    updatedAt: 1767000000000,
    stepCount: 1,
    startOrigin: "https://erp.example.com",
    redactionDefaultStyle: "pixelate",
    autoZoomDefault: false,
  };

  const zhHtml = buildStandaloneHtml({
    project: zhProject,
    steps: [{ step, dataUrl: validDataUrl }],
  });

  assert.ok(zhHtml.includes("<title>月度付款审批流程 — SOPTape 映步</title>"));
  assert.ok(zhHtml.includes('<span class="brand-pill"><span class="brand-dot"></span>SOPTape 映步</span>'));
  assert.ok(zhHtml.includes('class="btn btn-sm copy-step-btn"'));
  assert.ok(zhHtml.includes(">复制本步</button>"));
  assert.ok(zhHtml.includes('window.addEventListener("beforeprint"'));
  assert.ok(zhHtml.includes('window.addEventListener("afterprint"'));
  assert.ok(zhHtml.includes('.toc a[href^="#step-"]'));
  assert.equal(/\son[a-z]+\s*=/i.test(zhHtml), false, "Standalone HTML must contain zero inline on*= handlers");

  const enHtml = buildStandaloneHtml({
    project: { ...zhProject, title: "Payment Approval", language: "en" },
    steps: [{ step: { ...step, title: 'Click "Review"' }, dataUrl: validDataUrl }],
  });
  assert.ok(enHtml.includes("<title>Payment Approval — SOPTape</title>"));
  assert.ok(enHtml.includes('<span class="brand-pill"><span class="brand-dot"></span>SOPTape</span>'));
  assert.ok(enHtml.includes(">Copy Step</button>"));
});

test("findSensitivePiiMatches detects Bearer tokens, Basic base64 credentials, and x-api-key headers with zero prose false positives", () => {
  const bearerTok = ["tok", "prod", "9f8a7b6c5d4e3f2a1b0c"].join("_");
  const skTok = ["sk", "test", "FixtureKey9988776655443322"].join("-");
  const basicCred = Buffer.from("ops_user:DemoFixturePass99", "utf8").toString("base64");
  const xApiKeyVal = ["ak", "live", "445566778899aabbccdd"].join("_");

  const devText = [
    `Authorization: Bearer ${bearerTok}`,
    `curl -H "Authorization: Bearer ${skTok}"`,
    `Proxy-Authorization: Basic ${basicCred}`,
    `x-api-key: ${xApiKeyVal}`,
  ].join("\n");

  const matches = findSensitivePiiMatches(devText);
  assert.equal(
    matches.length,
    4,
    `Expected 4 distinct non-overlapping credential matches, got ${matches.length}`,
  );
  assert.ok(matches.every((m) => m.reason === "api-token"));
  assert.ok(devText.slice(matches[0]!.start, matches[0]!.end).includes(bearerTok));
  assert.ok(devText.slice(matches[1]!.start, matches[1]!.end).includes(skTok));
  assert.ok(devText.slice(matches[2]!.start, matches[2]!.end).includes(basicCred));
  assert.ok(devText.slice(matches[3]!.start, matches[3]!.end).includes(xApiKeyVal));

  // Must NOT false-positive on normal SaaS documentation / UI prose
  const benignProse =
    "Select Basic Authentication or Bearer Authentication under Basic Configuration and Basic Subscription.";
  assert.deepEqual(findSensitivePiiMatches(benignProse), []);
});
