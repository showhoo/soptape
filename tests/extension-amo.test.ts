import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { decodeUtf8, readZipEntries } from "../src/export/zip-writer.js";

const root = process.cwd();
const extDir = path.join(root, "extension");
const distFirefox = path.join(root, "dist-firefox");
const distChromium = path.join(root, "dist-chromium");
const distExt = path.join(root, "dist-extension");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

test("Firefox MV3 manifest meets Mozilla AMO 2026 strict requirements", () => {
  const manifestPath = path.join(distFirefox, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist-firefox/manifest.json must exist");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.browser_specific_settings?.gecko?.id, "soptape@isot.si");
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "140.0");
  assert.deepEqual(
    manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required,
    ["none"],
  );
  assert.deepEqual(manifest.background, {
    scripts: ["background.js"],
    type: "module",
  });
  assert.equal(manifest.sidebar_action?.default_panel, "sidebar.html");
  assert.equal(manifest.side_panel, undefined);
  assert.ok(!manifest.permissions.includes("sidePanel"));
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:",
  );
});

test("Chromium MV3 manifest meets Chrome Web Store requirements without Firefox keys", () => {
  const manifestPath = path.join(distChromium, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist-chromium/manifest.json must exist");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, "120");
  assert.deepEqual(manifest.background, {
    service_worker: "background.js",
    type: "module",
  });
  assert.deepEqual(manifest.side_panel, { default_path: "sidebar.html" });
  assert.deepEqual(manifest.permissions, [
    "storage",
    "unlimitedStorage",
    "tabs",
    "scripting",
    "downloads",
    "sidePanel",
  ]);
  assert.ok(!manifest.permissions.includes("activeTab"));
  assert.deepEqual(manifest.host_permissions, ["<all_urls>"]);
  assert.equal(manifest.sidebar_action, undefined);
  assert.equal(manifest.browser_specific_settings, undefined);
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:",
  );
});

test("Locale message files exist in EN and zh_CN with <= 132 char short descriptions", () => {
  for (const locale of ["en", "zh_CN"]) {
    const p = path.join(extDir, "_locales", locale, "messages.json");
    assert.ok(fs.existsSync(p), `Missing locale file: ${p}`);
    const messages = JSON.parse(fs.readFileSync(p, "utf8"));
    assert.ok(messages.extensionName?.message?.length > 0);
    assert.ok(messages.extensionDescription?.message?.length > 0);
    assert.ok(
      messages.extensionDescription.message.length <= 132,
      `${locale} extensionDescription exceeds 132 chars (${messages.extensionDescription.message.length})`,
    );
  }
});

test("All PNG icons have valid magic bytes and exact 16/32/48/128 IHDR pixel dimensions", () => {
  for (const dir of [extDir, distFirefox, distChromium]) {
    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(dir, "icons", `icon-${size}.png`);
      assert.ok(fs.existsSync(iconPath), `Missing icon ${iconPath}`);
      const buf = fs.readFileSync(iconPath);
      assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), `Invalid PNG signature in ${iconPath}`);
      assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
      assert.equal(buf.readUInt32BE(16), size, `Width mismatch on ${iconPath}`);
      assert.equal(buf.readUInt32BE(20), size, `Height mismatch on ${iconPath}`);
    }
  }
});

test("Zero eval, new Function, innerHTML, inline scripts, or remote URLs in src/extension/dist", () => {
  const forbiddenCodeRules = [
    { re: /\beval\s*\(/, name: "eval()" },
    { re: /\bnew\s+Function\s*\(/, name: "new Function()" },
    { re: /\bsetTimeout\s*\(\s*["'`]/, name: "string setTimeout" },
    { re: /\bsetInterval\s*\(\s*["'`]/, name: "string setInterval" },
    { re: /\.innerHTML\s*=/, name: ".innerHTML =" },
    { re: /\.outerHTML\s*=/, name: ".outerHTML =" },
    { re: /\binsertAdjacentHTML\s*\(/, name: "insertAdjacentHTML(" },
    { re: /\bdocument\.write\s*\(/, name: "document.write(" },
  ];

  for (const dir of [path.join(root, "src"), extDir, distFirefox, distChromium]) {
    for (const file of listFiles(dir)) {
      if (file.endsWith(".ts") || file.endsWith(".js")) {
        const text = fs.readFileSync(file, "utf8");
        for (const rule of forbiddenCodeRules) {
          assert.equal(
            rule.re.test(text),
            false,
            `Forbidden ${rule.name} found in ${path.relative(root, file)}`,
          );
        }
      } else if (file.endsWith(".html")) {
        const html = fs.readFileSync(file, "utf8");
        const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
        for (const tag of scripts) {
          assert.match(tag, /\bsrc\s*=\s*["'][^"']+["']/i, `Inline script in ${file}: ${tag}`);
        }
        assert.equal(/\son[a-z]+\s*=/i.test(html), false, `Inline handler in ${file}`);
        const htmlWithoutSafeAnchors = html.replace(/<a\b[^>]*>/gi, (tag) => {
          const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
          if (!hrefMatch || !/^https?:\/\//i.test(hrefMatch[1]!)) return tag;
          assert.match(
            hrefMatch[1]!,
            /^https:\/\/isot\.si\/(?:zh\/)?soptape\/(?:privacy\/)?$/,
            `Unauthorized external <a> URL in ${file}: ${tag}`,
          );
          assert.match(tag, /\btarget\s*=\s*["']_blank["']/i, `Missing target=_blank in ${file}: ${tag}`);
          assert.match(
            tag,
            /\brel\s*=\s*["'][^"']*\bnoopener\b[^"']*\bnoreferrer\b[^"']*["']/i,
            `Missing rel="noopener noreferrer" in ${file}: ${tag}`,
          );
          return "";
        });
        assert.equal(
          /https?:\/\//i.test(htmlWithoutSafeAnchors),
          false,
          `External resource URL in ${file}`,
        );
        assert.match(html, /<meta\s+name=["']color-scheme["']\s+content=["']light dark["']\s*>/i);
      } else if (file.endsWith(".css")) {
        const css = fs.readFileSync(file, "utf8");
        assert.equal(/https?:\/\//i.test(css), false, `External URL in ${file}`);
      }
    }
  }
});

test("Packaged .xpi, -source.zip, and chromium .zip archives exist and verify CRC32 integrity", async () => {
  const xpiPath = path.join(distExt, "soptape-firefox-0.1.0.xpi");
  const srcZipPath = path.join(distExt, "soptape-firefox-0.1.0-source.zip");
  const crZipPath = path.join(distExt, "soptape-chromium-0.1.0.zip");

  for (const archivePath of [xpiPath, srcZipPath, crZipPath]) {
    assert.ok(fs.existsSync(archivePath), `Missing package: ${archivePath}`);
    const stat = fs.statSync(archivePath);
    assert.ok(stat.size > 4096, `Unexpectedly small archive (${stat.size}B): ${archivePath}`);
  }

  const xpiEntries = await readZipEntries(new Uint8Array(fs.readFileSync(xpiPath)));
  assert.ok(xpiEntries.has("manifest.json"));
  assert.ok(xpiEntries.has("background.js"));
  assert.ok(xpiEntries.has("recorder-content.js"));
  assert.ok(xpiEntries.has("popup.html"));
  assert.ok(xpiEntries.has("sidebar.html"));
  assert.ok(xpiEntries.has("studio.html"));

  // Ensure Firefox JS bundle is readable and unminified
  const bgJs = decodeUtf8(xpiEntries.get("background.js")!);
  assert.ok(bgJs.split("\n").length > 100, "Firefox background.js must be readable unminified JS");

  const crEntries = await readZipEntries(new Uint8Array(fs.readFileSync(crZipPath)));
  assert.ok(crEntries.has("manifest.json"));
  assert.ok(crEntries.has("background.js"));
  assert.ok(crEntries.has("recorder-content.js"));
  assert.ok(crEntries.has("popup.html"));
  assert.ok(crEntries.has("sidebar.html"));
  assert.ok(crEntries.has("studio.html"));
  const crManifest = JSON.parse(decodeUtf8(crEntries.get("manifest.json")!));
  assert.equal(crManifest.browser_specific_settings, undefined);
  assert.ok(!crManifest.permissions.includes("activeTab"));
  assert.deepEqual(crManifest.host_permissions, ["<all_urls>"]);
  for (const key of crEntries.keys()) {
    assert.ok(!key.startsWith(".git/"), ".git must be excluded from chromium zip");
    assert.ok(!key.startsWith("node_modules/"), "node_modules must be excluded from chromium zip");
    assert.ok(!key.endsWith(".map"), "source maps must be excluded from chromium zip");
    assert.ok(!key.endsWith(".md"), "markdown docs must be excluded from chromium zip");
  }

  const srcEntries = await readZipEntries(new Uint8Array(fs.readFileSync(srcZipPath)));
  assert.ok(srcEntries.has("package.json"));
  assert.ok(srcEntries.has("tsconfig.json"));
  assert.ok(srcEntries.has("BUILD.md"));
  assert.ok(srcEntries.has("README.md"));
  assert.ok(srcEntries.has("CHROMEWEBSTORE.md"));
  assert.ok(srcEntries.has("scripts/build-extension.mjs"));
  assert.ok(srcEntries.has("src/background/background.ts"));
  for (const key of srcEntries.keys()) {
    assert.ok(!key.startsWith("node_modules/"), "node_modules must be excluded from -source.zip");
    assert.ok(!key.startsWith("dist-firefox/"), "dist-firefox must be excluded from -source.zip");
    assert.ok(!key.startsWith(".git/"), ".git must be excluded from -source.zip");
  }
});
