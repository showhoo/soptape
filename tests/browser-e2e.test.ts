import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/* eslint-disable @typescript-eslint/no-explicit-any */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findLocalChromiumBinary(): string | null {
  const candidates = [
    process.env.CHROME_BIN,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

class MinimalCdpSession {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  readonly runtimeExceptions: string[] = [];
  readonly consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data);
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails;
        this.runtimeExceptions.push(
          details?.exception?.description || details?.text || "Runtime exception",
        );
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args ?? [])
          .map((a: any) => a?.value ?? a?.description ?? "")
          .join(" ");
        this.consoleErrors.push(text);
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
        this.consoleErrors.push(String(msg.params.entry.text || "Log error"));
      }
    });
  }

  static async connect(wsUrl: string): Promise<MinimalCdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), 8000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP WebSocket connection error"));
        },
        { once: true },
      );
    });
    return new MinimalCdpSession(ws);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP timeout waiting for ${method}`));
        }
      }, 25_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string, awaitPromise = true): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(
        `Browser evaluate threw: ${
          res.exceptionDetails.exception?.description || res.exceptionDetails.text
        }`,
      );
    }
    return res?.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function fetchJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(2500, () => {
      req.destroy(new Error("HTTP JSON poll timeout"));
    });
  });
}

async function terminateProcessTree(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  const exitPromise = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });

  if (process.platform === "win32" && typeof proc.pid === "number") {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }

  await Promise.race([exitPromise, sleep(3000)]);
}

test("Live headless Chromium CDP E2E: Blink DOM PII & password bounding-box detection, zero keylogging, OffscreenCanvas, CompressionStream, and IndexedDB soptape_db round-trip", async (t) => {
  const chromeBin = findLocalChromiumBinary();
  if (!chromeBin) {
    t.skip("No local Chromium/Edge binary available on host");
    return;
  }

  const root = process.cwd();
  const recorderBundlePath = path.join(root, "dist-chromium", "recorder-content.js");
  if (!fs.existsSync(recorderBundlePath)) {
    execFileSync(process.execPath, [path.join(root, "scripts", "build-extension.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  }
  const recorderContentJs = fs.readFileSync(recorderBundlePath, "utf8");

  // Place temporary Chrome profile strictly in workspace Temp/soptape-e2e (deleted unconditionally in finally!)
  const workspaceParent = path.resolve(root, "..", "..");
  const e2eTempRoot = fs.existsSync(workspaceParent)
    ? path.join(workspaceParent, "Temp", "soptape-e2e")
    : path.join(os.tmpdir(), "soptape-e2e");
  const chromeProfileDir = path.join(e2eTempRoot, "chrome-profile");

  // Construct synthetic fixture credentials dynamically so git history contains zero token patterns
  const syntheticBearer = ["sk", "test", "E2eFixtureToken9876543210abcdef"].join("-");
  const syntheticSecretPwd = ["Fixture", "Vault", "Pass99!"].join("_");

  const fixtureHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>ERP Invoice Portal — SOPTape E2E</title>
  <link rel="icon" href="data:,">
  <style>
    body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #0f172a; }
    .panel { max-width: 640px; padding: 20px; border: 1px solid #cbd5e1; border-radius: 12px; }
    .row { margin-bottom: 14px; display: flex; flex-direction: column; gap: 6px; }
    input { height: 36px; padding: 6px 10px; font-size: 14px; }
    pre { padding: 12px; background: #f1f5f9; border-radius: 8px; font-size: 13px; }
    button { height: 38px; padding: 0 18px; background: #ef4444; color: #fff; border: 0; border-radius: 8px; font-weight: 600; }
  </style>
</head>
<body>
  <main class="panel">
    <h1>Invoice Approval Login</h1>
    <div class="row">
      <label for="emp-email">Approver Email</label>
      <input id="emp-email" type="email" placeholder="approver@acme.example">
    </div>
    <div class="row">
      <label for="emp-pwd">Account Password</label>
      <input id="emp-pwd" type="password" name="password" value="${syntheticSecretPwd}">
    </div>
    <pre id="api-box">Authorization: Bearer ${syntheticBearer}
Billing Contact: finance-ops@acme.example</pre>
    <button id="approve-btn" type="button">Approve Invoice</button>
  </main>
</body>
</html>`;

  let server: http.Server | null = null;
  let chromeProc: ChildProcess | null = null;
  let cdp: MinimalCdpSession | null = null;

  fs.rmSync(e2eTempRoot, { recursive: true, force: true });
  fs.mkdirSync(chromeProfileDir, { recursive: true });

  try {
    server = http.createServer((req, res) => {
      if (!req.url || req.url === "/" || req.url.startsWith("/?")) {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          Connection: "close",
        });
        res.end(fixtureHtml);
        return;
      }
      res.writeHead(204, { Connection: "close" });
      res.end();
    });

    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => resolve());
    });

    const addr = server.address();
    assert.ok(addr && typeof addr === "object", "Expected bound local HTTP fixture port");
    const fixtureUrl = `http://127.0.0.1:${addr.port}/?token=demo_query_secret`;

    let stderrLog = "";
    let resolveWsPort: ((port: number) => void) | null = null;
    const wsPortPromise = new Promise<number>((resolve, reject) => {
      resolveWsPort = resolve;
      setTimeout(
        () => reject(new Error(`Timed out waiting for Chrome DevTools port. Stderr: ${stderrLog}`)),
        20_000,
      );
    });

    chromeProc = spawn(
      chromeBin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-features=NetworkServiceSandbox,OptimizationHints,MediaRouter,Translate",
        "--remote-debugging-port=0",
        `--user-data-dir=${chromeProfileDir}`,
        "--window-size=1280,800",
        "--no-proxy-server",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-client-side-phishing-detection",
        "--disable-domain-reliability",
        "--safebrowsing-disable-auto-update",
        "--metrics-recording-only",
        "--password-store=basic",
        "--no-pings",
        "--disable-sync",
        "--disable-default-apps",
        "--mute-audio",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    chromeProc.stderr?.setEncoding("utf8");
    chromeProc.stderr?.on("data", (chunk: string) => {
      stderrLog += chunk;
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderrLog);
      if (m && resolveWsPort) {
        const port = Number.parseInt(m[1]!, 10);
        const done = resolveWsPort;
        resolveWsPort = null;
        done(port);
      }
    });

    const debugPort = await wsPortPromise;

    // Poll /json/list until the page target is registered
    let pageWsUrl = "";
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
        if (Array.isArray(targets)) {
          const match = targets.find(
            (item: any) =>
              item.type === "page" && typeof item.webSocketDebuggerUrl === "string",
          );
          if (match) {
            pageWsUrl = match.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await sleep(100);
    }
    assert.ok(pageWsUrl, "Failed to discover page target WebSocket URL");

    cdp = await MinimalCdpSession.connect(pageWsUrl);
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const navResult = await cdp.send<{ frameId?: string; errorText?: string }>("Page.navigate", {
      url: fixtureUrl,
    });
    assert.equal(
      navResult?.errorText,
      undefined,
      `CDP Page.navigate failed: ${navResult?.errorText}`,
    );

    // Wait for fixture DOM (not initial about:blank!) to commit and complete layout
    let fixtureReady = false;
    let lastDebugState = "";
    for (let i = 0; i < 60; i++) {
      const probe = await cdp.evaluate<{ ready: boolean; info: string }>(
        '({ ready: document.readyState === "complete" && Boolean(document.getElementById("emp-pwd")) && Boolean(document.getElementById("approve-btn")), info: location.href + " | " + document.readyState + " | " + (document.title || "") })',
        false,
      );
      fixtureReady = Boolean(probe?.ready);
      lastDebugState = probe?.info || "";
      if (fixtureReady) break;
      await sleep(80);
    }
    assert.equal(
      fixtureReady,
      true,
      `Fixture DOM failed to finish loading in headless Chromium (${lastDebugState})`,
    );

    // 1. Install mock chrome.runtime bridge + HTMLInputElement.prototype.value zero-keylogging spy
    await cdp.evaluate(
      `(() => {
        window.__soptapeSent = [];
        window.__soptapeOnMsg = null;
        window.__soptapeValueReads = 0;

        const origDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        if (origDesc && origDesc.get) {
          Object.defineProperty(HTMLInputElement.prototype, "value", {
            configurable: true,
            enumerable: origDesc.enumerable,
            get() {
              window.__soptapeValueReads++;
              return origDesc.get.call(this);
            },
            set(v) {
              return origDesc.set.call(this, v);
            }
          });
        }

        window.chrome = {
          runtime: {
            onMessage: {
              addListener(fn) { window.__soptapeOnMsg = fn; },
              removeListener() {}
            },
            sendMessage(msg) {
              if (msg && msg.type === "SOPTAPE_GET_STATE") {
                return Promise.resolve({
                  ok: true,
                  state: {
                    status: "recording",
                    stepCount: 0,
                    inPageHud: false,
                    piiScan: true,
                    autoRedact: true,
                    language: "en",
                    redactionStyle: "pixelate"
                  }
                });
              }
              window.__soptapeSent.push(msg);
              return Promise.resolve({ ok: true });
            }
          }
        };
      })()`,
      false,
    );

    // 2. Evaluate the REAL built dist-chromium/recorder-content.js bundle inside Blink DOM
    await cdp.evaluate(recorderContentJs, false);

    // 3. Verify real Blink layout Range.getClientRects() PII + password bounding-box detection
    const shieldSnapshot = await cdp.evaluate<any>(
      `new Promise((resolve) => {
        window.__soptapeOnMsg(
          {
            type: "SOPTAPE_COLLECT_VIEWPORT_SHIELD",
            autoRedact: true,
            piiScan: true,
            redactionStyle: "pixelate"
          },
          {},
          (res) => resolve(res.data)
        );
      })`,
      true,
    );

    const expectedDims = await cdp.evaluate<{ vw: number; vh: number }>(
      "({ vw: window.innerWidth, vh: window.innerHeight })",
      false,
    );
    assert.equal(shieldSnapshot.viewportWidth, expectedDims.vw);
    assert.equal(shieldSnapshot.viewportHeight, expectedDims.vh);
    assert.ok(shieldSnapshot.viewportWidth >= 1200 && shieldSnapshot.viewportHeight >= 700);
    const reasons = (shieldSnapshot.redactions as any[]).map((r) => `${r.source}:${r.reason}`);
    assert.ok(
      reasons.includes("auto-dom:password"),
      `Expected Blink auto-dom:password redaction, got ${JSON.stringify(reasons)}`,
    );
    assert.ok(
      reasons.includes("auto-regex:api-token"),
      `Expected Blink Range.getClientRects() auto-regex:api-token redaction for Bearer token, got ${JSON.stringify(reasons)}`,
    );
    assert.ok(
      reasons.includes("auto-regex:email"),
      `Expected Blink Range.getClientRects() auto-regex:email redaction, got ${JSON.stringify(reasons)}`,
    );
    for (const box of shieldSnapshot.redactions as any[]) {
      assert.ok(box.rect.w > 0.02 && box.rect.h > 0.01, "Redaction bounding box must be non-empty");
      assert.ok(box.rect.x >= 0 && box.rect.y >= 0 && box.rect.x + box.rect.w <= 1.0001);
    }

    // 4. Dispatch real Blink DOM button click & password input events and verify zero keylogging
    const interactionSummary = await cdp.evaluate<any>(
      `(() => {
        const btn = document.getElementById("approve-btn");
        const br = btn.getBoundingClientRect();
        btn.dispatchEvent(new PointerEvent("pointerdown", {
          bubbles: true,
          composed: true,
          button: 0,
          clientX: br.left + br.width / 2,
          clientY: br.top + br.height / 2
        }));

        const pwd = document.getElementById("emp-pwd");
        pwd.dispatchEvent(new InputEvent("input", {
          bubbles: true,
          composed: true,
          data: "X"
        }));
        pwd.dispatchEvent(new FocusEvent("focusout", {
          bubbles: true,
          composed: true
        }));

        return {
          valueReads: window.__soptapeValueReads,
          events: window.__soptapeSent
        };
      })()`,
      false,
    );

    assert.equal(
      interactionSummary.valueReads,
      0,
      "STRICT ZERO-KEYLOGGING: HTMLInputElement.prototype.value must NEVER be read in Blink!",
    );
    assert.equal(interactionSummary.events.length, 2);
    assert.equal(interactionSummary.events[0].payload.actionKind, "click");
    assert.equal(interactionSummary.events[0].payload.targetLabel, "Approve Invoice");
    assert.equal(interactionSummary.events[1].payload.actionKind, "input_sensitive");
    assert.equal(interactionSummary.events[1].payload.targetLabel, "Account Password");
    assert.equal(interactionSummary.events[1].payload.isSensitiveTarget, true);
    assert.equal(
      JSON.stringify(interactionSummary.events).includes(syntheticSecretPwd),
      false,
      "Password value must never appear in recorded payloads",
    );

    // 5. Exercise real browser OffscreenCanvas + CompressionStream("deflate-raw") + IndexedDB (soptape_db)
    const runtimeVerification = await cdp.evaluate<any>(
      `(async () => {
        // A. OffscreenCanvas rendering + pixel redaction + PNG Blob + createImageBitmap
        const canvas = new OffscreenCanvas(320, 200);
        const ctx = canvas.getContext("2d");
        for (let y = 0; y < 200; y += 10) {
          for (let x = 0; x < 320; x += 10) {
            ctx.fillStyle = ((x + y) / 10) % 2 === 0 ? "#0f172a" : "#f8fafc";
            ctx.fillRect(x, y, 10, 10);
          }
        }
        // Solid redaction overwrite over center region
        ctx.fillStyle = "#0F172A";
        ctx.fillRect(80, 50, 160, 100);
        const pngBlob = await canvas.convertToBlob({ type: "image/png" });
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const bmp = await createImageBitmap(pngBlob);
        const bmpDims = { w: bmp.width, h: bmp.height };
        bmp.close();

        // B. CompressionStream("deflate-raw") + DecompressionStream("deflate-raw") round-trip
        const sampleXml = "<sop><brand>SOPTape 映步 🚀</brand>" + "<step>Verify</step>".repeat(25) + "</sop>";
        const plainBytes = new TextEncoder().encode(sampleXml);

        async function pipeBytes(input, transform) {
          const writer = transform.writable.getWriter();
          const wp = (async () => {
            await writer.write(input);
            await writer.close();
          })();
          const reader = transform.readable.getReader();
          const chunks = [];
          let total = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.byteLength;
          }
          await wp;
          const out = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            out.set(c, off);
            off += c.byteLength;
          }
          return out;
        }

        const deflated = await pipeBytes(plainBytes, new CompressionStream("deflate-raw"));
        const inflated = await pipeBytes(deflated, new DecompressionStream("deflate-raw"));
        const roundTripXml = new TextDecoder().decode(inflated);

        // C. IndexedDB (soptape_db v1) projects + steps + step_blobs Blob persistence round-trip
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open("soptape_db", 1);
          req.onupgradeneeded = () => {
            const d = req.result;
            d.createObjectStore("projects", { keyPath: "id" }).createIndex("by_updatedAt", "updatedAt");
            d.createObjectStore("steps", { keyPath: "id" }).createIndex("by_project_order", ["projectId", "order"]);
            d.createObjectStore("step_blobs", { keyPath: "stepId" }).createIndex("by_projectId", "projectId");
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });

        await new Promise((resolve, reject) => {
          const tx = db.transaction(["projects", "steps", "step_blobs"], "readwrite");
          tx.objectStore("projects").put({
            id: "e2e-proj-1",
            title: "SOPTape 映步 E2E",
            updatedAt: Date.now(),
            stepCount: 1
          });
          tx.objectStore("steps").put({
            id: "e2e-step-1",
            projectId: "e2e-proj-1",
            order: 1000,
            title: "Click Approve Invoice"
          });
          tx.objectStore("step_blobs").put({
            stepId: "e2e-step-1",
            projectId: "e2e-proj-1",
            rawBlob: pngBlob,
            thumbBlob: pngBlob
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });

        const stored = await new Promise((resolve, reject) => {
          const tx = db.transaction(["projects", "step_blobs"], "readonly");
          const pReq = tx.objectStore("projects").get("e2e-proj-1");
          const bReq = tx.objectStore("step_blobs").get("e2e-step-1");
          tx.oncomplete = () => resolve({ proj: pReq.result, blobs: bReq.result });
          tx.onerror = () => reject(tx.error);
        });
        db.close();

        return {
          pngMagic: Array.from(pngBytes.slice(0, 4)),
          pngSize: pngBlob.size,
          bmpDims,
          compressedSmaller: deflated.byteLength < plainBytes.byteLength,
          xmlMatches: roundTripXml === sampleXml,
          storedTitle: stored.proj.title,
          storedBlobSize: stored.blobs.rawBlob.size
        };
      })()`,
      true,
    );

    assert.deepEqual(runtimeVerification.pngMagic, [0x89, 0x50, 0x4e, 0x47]);
    assert.deepEqual(runtimeVerification.bmpDims, { w: 320, h: 200 });
    assert.equal(runtimeVerification.compressedSmaller, true);
    assert.equal(runtimeVerification.xmlMatches, true);
    assert.equal(runtimeVerification.storedTitle, "SOPTape 映步 E2E");
    assert.equal(runtimeVerification.storedBlobSize, runtimeVerification.pngSize);

    assert.deepEqual(cdp.runtimeExceptions, [], "Expected zero browser Runtime exceptions");
    assert.deepEqual(cdp.consoleErrors, [], "Expected zero browser console/log errors");
  } finally {
    if (cdp) {
      cdp.close();
      cdp = null;
    }
    await terminateProcessTree(chromeProc);
    chromeProc = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    fs.rmSync(e2eTempRoot, {
      recursive: true,
      force: true,
      maxRetries: 15,
      retryDelay: 150,
    });
    assert.equal(
      fs.existsSync(e2eTempRoot),
      false,
      `Temporary E2E profile directory MUST be completely deleted: ${e2eTempRoot}`,
    );
  }
});
