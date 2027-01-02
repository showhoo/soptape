/**
 * Round-4 Brand & Privacy Link Verification Tests (`tests/audit-r4-brand-links.test.ts`).
 *
 * Verifies:
 *  1. `getBrandLinks()` returns exact EN & zh-CN `isot.si/soptape` & privacy URLs and labels.
 *  2. `syncBrandLinksInDocument()` updates `href`, `textContent`, `target="_blank"`,
 *     `rel="noopener noreferrer"`, and `<nav>` `aria-label` synchronously on EN <-> zh-CN switch.
 *  3. All 3 extension UI pages (`popup.html`, `sidebar.html`, `studio.html`) in `extension/`,
 *     `dist-firefox/`, and `dist-chromium/` expose both official `isot.si` links with safe attributes,
 *     and their controllers wire `syncBrandLinksInDocument()`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getBrandLinks, syncBrandLinksInDocument } from "../src/shared/platform.js";

const root = process.cwd();

test("SOPTape R4-1: getBrandLinks() maps EN and zh-CN to exact isot.si/soptape and privacy URLs", () => {
  const en = getBrandLinks("en");
  assert.equal(en.siteUrl, "https://isot.si/soptape/");
  assert.equal(en.siteLabel, "isot.si/soptape");
  assert.equal(en.privacyUrl, "https://isot.si/soptape/privacy/");
  assert.equal(en.privacyLabel, "Privacy");
  assert.equal(en.navAriaLabel, "Official links");

  const zh = getBrandLinks("zh-CN");
  assert.equal(zh.siteUrl, "https://isot.si/zh/soptape/");
  assert.equal(zh.siteLabel, "isot.si/soptape");
  assert.equal(zh.privacyUrl, "https://isot.si/zh/soptape/privacy/");
  assert.equal(zh.privacyLabel, "隐私");
  assert.equal(zh.navAriaLabel, "官方链接");
});

test("SOPTape R4-2: syncBrandLinksInDocument() synchronously updates href, copy, and target/rel on EN <-> zh-CN toggle", () => {
  const navAttrs = new Map<string, string>();
  const fakeNav = {
    setAttribute(k: string, v: string) {
      navAttrs.set(k, v);
    },
  };
  const fakeSiteLink = { href: "", textContent: "", target: "", rel: "" };
  const fakePrivacyLink = { href: "", textContent: "", target: "", rel: "" };

  const fakeDoc = {
    querySelectorAll(selector: string) {
      if (selector === "[data-brand-links-nav]") return [fakeNav];
      if (selector === 'a[data-brand-link="site"]') return [fakeSiteLink];
      if (selector === 'a[data-brand-link="privacy"]') return [fakePrivacyLink];
      return [];
    },
  } as unknown as Document;

  syncBrandLinksInDocument("zh-CN", fakeDoc);
  assert.equal(navAttrs.get("aria-label"), "官方链接");
  assert.equal(fakeSiteLink.href, "https://isot.si/zh/soptape/");
  assert.equal(fakeSiteLink.textContent, "isot.si/soptape");
  assert.equal(fakeSiteLink.target, "_blank");
  assert.equal(fakeSiteLink.rel, "noopener noreferrer");
  assert.equal(fakePrivacyLink.href, "https://isot.si/zh/soptape/privacy/");
  assert.equal(fakePrivacyLink.textContent, "隐私");
  assert.equal(fakePrivacyLink.target, "_blank");
  assert.equal(fakePrivacyLink.rel, "noopener noreferrer");

  syncBrandLinksInDocument("en", fakeDoc);
  assert.equal(navAttrs.get("aria-label"), "Official links");
  assert.equal(fakeSiteLink.href, "https://isot.si/soptape/");
  assert.equal(fakeSiteLink.textContent, "isot.si/soptape");
  assert.equal(fakePrivacyLink.href, "https://isot.si/soptape/privacy/");
  assert.equal(fakePrivacyLink.textContent, "Privacy");
});

test("SOPTape R4-3: popup.html, sidebar.html, and studio.html carry safe isot.si links across source and built dists, wired in TS controllers", () => {
  for (const dir of ["extension", "dist-firefox", "dist-chromium"]) {
    for (const page of ["popup.html", "sidebar.html", "studio.html"]) {
      const html = fs.readFileSync(path.join(root, dir, page), "utf8");
      assert.match(
        html,
        /<a\b[^>]*data-brand-link="site"[^>]*href="https:\/\/isot\.si\/soptape\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>isot\.si\/soptape<\/a>/,
        `Missing safe isot.si/soptape link in ${dir}/${page}`,
      );
      assert.match(
        html,
        /<a\b[^>]*data-brand-link="privacy"[^>]*href="https:\/\/isot\.si\/soptape\/privacy\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Privacy<\/a>/,
        `Missing safe isot.si/soptape/privacy link in ${dir}/${page}`,
      );
    }
  }

  for (const uiFile of ["popup.ts", "sidebar.ts", "studio.ts"]) {
    const src = fs.readFileSync(path.join(root, "src", "ui", uiFile), "utf8");
    assert.match(
      src,
      /syncBrandLinksInDocument\(/,
      `${uiFile} must call syncBrandLinksInDocument() on language render`,
    );
  }

  const css = fs.readFileSync(path.join(root, "extension", "styles", "ui.css"), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /:where\([^)]*\ba\b[^)]*\):focus-visible/);
});
