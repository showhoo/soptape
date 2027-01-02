<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><b><a href="README.md">English</a></b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **Turn any web workflow into a clean, redacted step-by-step SOP guide — 100% locally, with zero cloud uploads.**

**SOPTape (映步)** (`soptape@isot.si`) is a 100% local, zero-cloud, zero-telemetry Manifest V3 browser extension for **Firefox 140.0+** (Desktop & Android `142.0+`) and **Chrome / Edge 120+** that captures web interactions, permanently redacts sensitive data in-memory before export, and outputs interactive HTML, print-ready A4 PDF, native Word `.docx`, Markdown `.zip`, and re-editable `.soptape.zip` archives directly from your browser.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Install on Microsoft Edge</a></b> · <a href="https://isot.si/soptape/">Homepage</a> · <a href="BUILD.md">AMO Build Guide</a> · <a href="CHROMEWEBSTORE.md">Chrome Web Store Spec</a> · <a href="LICENSE">License</a></p>

---

## Core Capabilities

| Area | Architecture & Implementation | Key Guarantees |
|---|---|---|
| **100% Air-Gapped Local Architecture** | Declares Firefox `data_collection_permissions: { required: ["none"] }` and enforces strict extension-page CSP: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` | Zero sign-up, zero accounts, zero cloud servers, zero watermarks, zero guide limits. Safe for ERPs, banking back-offices, healthcare portals, and air-gapped intranets |
| **On-Demand Dynamic Injection** | Zero static `<all_urls>` content script (0-byte idle overhead). Dynamically attached via `scripting.executeScript` (`injectImmediately: true`) on `loading`, `complete`, `tabs.onCreated`, and `tabs.onActivated` | Optional closed Shadow DOM HUD pill, instant cleanup via `SOPTAPE_DISPOSE` on finish, `520ms` capture pacer, and `350ms` burst deduplication |
| **Capture-Time Privacy Shield & Redaction** | Auto-detects `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]`, and secret/key inputs; manual viewport shield (`SOPTAPE_COLLECT_VIEWPORT_SHIELD` for `Alt+Shift+S`); visible PII scan via `Range.getClientRects()` (emails, Luhn-validated cards, `Bearer` / `Basic` / `x-api-key`, `sk-` / `ghp_` / `glpat-` / `AKIA` tokens) | Irreversible pixel destruction before export: `pixelate` RGB block-averaging, `blur` 12× downsample + 3-pass box blur + ±3 deterministic luminance dither (zero `ctx.filter` dependency), or `solid` `#0F172A` blackout |
| **Zero-Keylogging Semantic Titles & CJK IME** | 7-tier accessible waterfall (`aria-label` → `aria-labelledby` → `<label>` → button text → `placeholder`/`alt` → humanized `name` → role fallback) in **EN** / **`zh-CN`**; open Shadow DOM target resolution via `ev.composedPath()[0]` | Capture-phase `compositionstart` / `compositionend` / `input` support for CJK IME, paste, and autofill without ever reading `element.value` or `InputEvent.data`. Sanitizes `token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session`, and `password` from URL queries and hashes |
| **Studio 2-Pane Non-Destructive Workbench** | Atomic IndexedDB `soptape_db` v1 (`projects` / `steps` / `step_blobs`) with single-transaction cascade safety, float-gap O(1) reorder + live badge sync, and `DebouncedProjectSaver` guarding against cross-project overwrites | Drag & button reorder, 4-corner resize handles (`nw`/`ne`/`sw`/`se` with cross-edge flip), independent arrow `tail`/`tip` endpoint dragging, double-click callout editing & beacon placement, 4-color high-contrast palette (`#EF4444`, `#0284C7`, `#10B981`, `#F59E0B`), `1×` / `1.5×` / `2×` boundary-clamped smart auto-zoom crop, 30-step Undo/Redo (`StepHistoryManager`), `Ctrl+V` OS screenshot paste, `Alt+ArrowUp` / `Alt+ArrowDown` step nav, global & per-box redaction thumbnail re-baking, and 3-state `Auto` / `Light` / `Dark` theme toggle across Popup, Sidebar & Studio |

---

## Five Zero-Dependency Offline Exporters + Clipboard Sharing

Every exporter runs 100% locally in pure TypeScript with zero runtime npm dependencies and zero network calls.

| # | Format | Output & Technical Highlights |
|---|---|---|
| 1 | **Interactive HTML + A4 Print-to-PDF** | Self-contained single-file `<slug>.html` with base64-embedded PNGs, sticky TOC with auto-clearing search filter, `beforeprint` / `afterprint` hooks for crisp A4 print pagination, per-step Copy button, native `<dialog>` zoom lightbox, light/dark theme toggle, and localized `SOPTape 映步` branding in `zh-CN` |
| 2 | **Native Word (`.docx`)** | Pure-TS ECMA-376 OOXML generator with exact A4 printable width scaling (`5,733,288 EMUs`), `0.75pt` `#CBD5E1` screenshot frame borders, and strict XML 1.0 lone-surrogate stripping that preserves valid emojis |
| 3 | **Markdown + PNG Assets (`.zip`)** | Wiki- and Git-ready bundle with YAML frontmatter, escaped backticks in URLs, and organized image assets — paired with 1-click **Copy Markdown** and **Copy Step PNG** clipboard actions for GitHub, Notion, Linear, Feishu, and Slack |
| 4 | **Safe Shared Project Archive (`.soptape.zip`)** | Defaults to pre-baked irreversible redactions so recipients never receive raw sensitive pixels, while keeping click beacons, arrows, crop regions, titles, and notes fully re-editable |
| 5 | **Lossless Personal Backup (`.soptape.zip` Raw Mode)** | Retains original unbaked screenshots for personal re-editing with a hardened offline importer: max `300` ZIP entries, `150 MB` streaming decompression cap, Zip-Slip path rejection, encrypted bit-0 rejection, `images/*.png` whitelist, 8-byte PNG magic-header check, and `[0, 1]` coordinate clamping |

---

## Keyboard Shortcuts

| Action | Default Shortcut |
|---|---|
| Start / Finish SOP Recording | `Alt+Shift+R` |
| Capture Manual Screenshot Step (with viewport privacy shield) | `Alt+Shift+S` |
| Studio: Paste OS Screenshot as New Step | `Ctrl+V` |
| Studio: Previous / Next Step | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio Canvas: Select / Redact / Highlight / Arrow | `V` / `R` / `H` / `A` |
| Studio Canvas: Undo / Redo / Delete Selected Layer | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) / `Delete` |

---

## Build, Test & Package From Source

Requires **Node.js >= 22.0.0** (zero native binaries, zero Python, zero runtime npm dependencies):

```bash
npm install
npm run check
```

Runs TypeScript strict typechecking, unminified esbuild bundling, the full automated test suite (**41/41** tests passing, including live Headless Chrome CDP E2E), and the Mozilla AMO static compliance gate (`web-ext lint --warnings-as-errors`: **0 errors / 0 warnings / 0 notices**).

Generated packages in `dist-extension/`:

- `dist-extension/soptape-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+` (Desktop & Android `142.0+`) MV3 package
- `dist-extension/soptape-firefox-0.1.0-source.zip` — Self-contained AMO reviewer source bundle
- `dist-extension/soptape-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 package

---

## Load Unpacked in Browsers

- **Firefox 140+**: Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `dist-firefox/manifest.json`.
- **Microsoft Edge (1-Click Store Install)**: [Install from Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki)
- **Chrome / Edge 120+ (Load Unpacked)**: Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `dist-chromium/`.

---

## Privacy, Security & AMO Compliance

- **Zero Dynamic Code or Unsafe DOM Sinks**: Zero `eval()`, zero `new Function()`, zero `.innerHTML` assignments, zero inline event handlers, and zero remote CDN or font URLs anywhere in the built extension.
- **Unminified Auditable Output**: `scripts/build-extension.mjs` bundles all extension scripts with `minify: false` and `keepNames: true` so emitted files in `dist-firefox/` map cleanly to `src/`.
- **Kernel-Enforced Offline CSP**: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` prevents extension pages from making outbound network calls.
- **Explicit Zero-Data Declaration**: Firefox manifest declares `data_collection_permissions: { required: ["none"] }` with zero analytics, accounts, or telemetry.

---

## Homepage & License

- **Homepage**: [https://isot.si/soptape/](https://isot.si/soptape/)
- **AMO Build Guide**: [BUILD.md](BUILD.md)
- **Chrome Web Store Spec**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **License**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## Maintainer

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
