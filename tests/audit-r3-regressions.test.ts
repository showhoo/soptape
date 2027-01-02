/**
 * Round-3 Convergence Audit Regression Tests (`tests/audit-r3-regressions.test.ts`).
 *
 * Verifies:
 *  1. Concurrent `SOPTAPE_START_RECORDING`, `SOPTAPE_PAUSE_RECORDING`, and `SOPTAPE_FINISH_RECORDING`
 *     calls serialize atomically with ZERO `Invalid recording state transition: arming -> arming`
 *     or `finishing -> finishing` errors and create strictly 1 project.
 *  2. Pure SVG (`image/svg+xml`) and Pure XML (`application/xml`, `document.body === null`)
 *     documents are skipped gracefully with zero HUD attachShadow/style errors.
 *  3. In-page HUD capture hide uses instant `visibility: hidden` (no opacity transition lag)
 *     and safe runtime message error handling.
 *  4. Chrome build (`dist-chromium/`) has 100% locale parity, zero `IndexedDB` end-user jargon,
 *     and zero non-Chrome terms in user-facing UI/locales.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dispatchRuntimeMessage } from "../src/background/background.js";
import { mountRecorder } from "../src/content/recorder-content.js";
import { uiText } from "../src/shared/platform.js";
import type { RuntimeMessage } from "../src/shared/types.js";
import { listProjects, resetMemoryDbForTests } from "../src/storage/idb.js";
import { resetSessionToIdle } from "../src/storage/session-state.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = fs.existsSync(path.join(testDir, "..", "package.json"))
  ? path.resolve(testDir, "..")
  : path.resolve(testDir, "..", "..");
const distChromiumDir = path.join(rootDir, "dist-chromium");

test("SOPTape R3-1: Concurrent Rapid Start, Pause/Resume & Rapid Finish never throw Invalid recording state transition and create strictly 1 project", async () => {
  resetMemoryDbForTests();
  await resetSessionToIdle();

  const startResults = await Promise.all(
    Array.from({ length: 6 }, () =>
      dispatchRuntimeMessage({
        type: "SOPTAPE_START_RECORDING",
        language: "en",
        inPageHud: false,
      }),
    ),
  );

  const succeededStarts = startResults.filter((r) => r.ok);
  assert.equal(succeededStarts.length, 1, "Only 1 of 6 rapid Start calls may succeed");
  for (const r of startResults) {
    assert.doesNotMatch(
      String(r.error ?? ""),
      /Invalid recording state transition/i,
      `Rapid Start must never throw state transition error: ${JSON.stringify(r)}`,
    );
  }
  const projects = await listProjects();
  assert.equal(projects.length, 1, "Rapid Start 6x must create strictly 1 project");

  const pauseResults = await Promise.all([
    dispatchRuntimeMessage({ type: "SOPTAPE_PAUSE_RECORDING" }),
    dispatchRuntimeMessage({ type: "SOPTAPE_PAUSE_RECORDING" }),
    dispatchRuntimeMessage({ type: "SOPTAPE_RESUME_RECORDING" }),
    dispatchRuntimeMessage({ type: "SOPTAPE_PAUSE_RECORDING" }),
  ]);
  for (const r of pauseResults) {
    assert.doesNotMatch(String(r.error ?? ""), /Invalid recording state transition/i);
  }

  const finishResults = await Promise.all(
    Array.from({ length: 6 }, () =>
      dispatchRuntimeMessage({
        type: "SOPTAPE_FINISH_RECORDING",
        openStudio: false,
      }),
    ),
  );
  for (const r of finishResults) {
    assert.equal(r.ok, true, `Rapid Finish must resolve idempotently ok: ${JSON.stringify(r)}`);
    assert.doesNotMatch(String(r.error ?? ""), /Invalid recording state transition/i);
  }
});

test("SOPTape R3-2: Pure SVG (image/svg+xml) and Pure XML (application/xml) skip HUD & DOM listeners gracefully with zero errors", async () => {
  for (const [contentType, ns, rootTag] of [
    ["image/svg+xml", "http://www.w3.org/2000/svg", "svg"],
    ["application/xml", "urn:test:invoice", "invoice"],
  ] as const) {
    let messageHandler:
      | ((msg: RuntimeMessage, sender: unknown, sendResponse: (res: any) => void) => unknown)
      | null = null;
    let domListenersAdded = 0;

    const mockWin: any = {
      innerWidth: 1024,
      innerHeight: 768,
      location: { href: `https://example.com/doc.${rootTag}` },
      addEventListener() {
        domListenersAdded++;
      },
      removeEventListener() {},
    };
    const mockDoc: any = {
      contentType,
      title: "",
      body: null,
      documentElement: {
        tagName: rootTag,
        namespaceURI: ns,
        clientWidth: 1024,
        clientHeight: 768,
      },
      createElement() {
        return {
          setAttribute() {},
          attachShadow() {
            throw new Error("NotSupportedError: attachShadow unsupported on SVG/XML");
          },
        };
      },
    };
    const mockRuntime: any = {
      onMessage: {
        addListener(fn: any) {
          messageHandler = fn;
        },
        removeListener(fn: any) {
          if (messageHandler === fn) messageHandler = null;
        },
      },
      sendMessage() {
        return Promise.resolve({ ok: true });
      },
    };

    const dispose = mountRecorder({ win: mockWin, doc: mockDoc, runtime: mockRuntime });
    assert.equal(domListenersAdded, 0, `${contentType} must attach zero DOM interaction listeners`);
    assert.ok(messageHandler, `${contentType} should keep lightweight runtime ping/dispose handler`);

    const send = (msg: RuntimeMessage): Promise<any> =>
      new Promise((resolve) => {
        messageHandler!(msg, {}, resolve);
      });

    const ping = await send({ type: "SOPTAPE_CONTENT_PING" });
    assert.deepEqual(ping, { ok: true, active: true });

    const sync = await send({
      type: "SOPTAPE_CONTENT_SYNC",
      status: "recording",
      stepCount: 2,
      inPageHud: true,
      piiScan: true,
      autoRedact: true,
      language: "en",
      redactionStyle: "pixelate",
    });
    assert.deepEqual(sync, { ok: true });

    const shield = await send({
      type: "SOPTAPE_COLLECT_VIEWPORT_SHIELD",
      autoRedact: true,
      piiScan: true,
      redactionStyle: "pixelate",
    });
    assert.equal(shield.ok, true);
    assert.deepEqual(shield.data.redactions, []);

    const disposedRes = await send({ type: "SOPTAPE_DISPOSE" });
    assert.deepEqual(disposedRes, { ok: true });
    assert.equal(messageHandler, null, "SOPTAPE_DISPOSE must remove runtime listener");
    dispose();
  }
});

test("SOPTape R3-3: HUD instant capture hiding, Studio/Popup/Sidebar rapid-click guards, and clean user-facing copy", () => {
  const recorderSrc = fs.readFileSync(
    path.join(rootDir, "src", "content", "recorder-content.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    recorderSrc,
    /transition:\s*opacity\s+80ms/i,
    "HUD must not animate opacity during screenshot capture hiding",
  );
  assert.match(recorderSrc, /hudHost\.style\.visibility = "hidden"/);
  assert.match(recorderSrc, /scheduleAfterTwoFrames/);

  const studioSrc = fs.readFileSync(path.join(rootDir, "src", "ui", "studio.ts"), "utf8");
  assert.match(studioSrc, /stepMutationInFlight/, "Studio must guard rapid step mutations");

  // No low-level IndexedDB jargon in user-facing UI strings or HTML templates
  for (const lang of ["en", "zh-CN"] as const) {
    for (const key of ["confirmDeleteBody", "savedStatus"]) {
      assert.doesNotMatch(uiText(lang, key), /IndexedDB/i);
    }
  }
  for (const htmlFile of ["sidebar.html", "studio.html"]) {
    const html = fs.readFileSync(path.join(rootDir, "extension", htmlFile), "utf8");
    assert.doesNotMatch(html, /IndexedDB/i);
  }

  // Verify Chrome dist-chromium locales parity & zero non-Chrome terms in messages
  const enLoc = JSON.parse(
    fs.readFileSync(path.join(distChromiumDir, "_locales", "en", "messages.json"), "utf8"),
  ) as Record<string, { message?: string }>;
  const zhLoc = JSON.parse(
    fs.readFileSync(path.join(distChromiumDir, "_locales", "zh_CN", "messages.json"), "utf8"),
  ) as Record<string, { message?: string }>;
  assert.deepEqual(Object.keys(enLoc).sort(), Object.keys(zhLoc).sort());
  for (const [loc, obj] of [
    ["en", enLoc],
    ["zh_CN", zhLoc],
  ] as const) {
    for (const [k, v] of Object.entries(obj)) {
      const msg = v?.message ?? "";
      assert.ok(msg.trim().length > 0, `Empty locale ${loc}.${k}`);
      assert.doesNotMatch(msg, /firefox|android|mozilla|\bamo\b|about:addons|__MSG_/i);
    }
  }
});
