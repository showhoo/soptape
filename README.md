# SOPTape 映步 — Local Privacy-First SOP & Step-by-Step Guide Recorder

[简体中文文档](./README.zh-CN.md) · [AMO Build Guide](./BUILD.md) · [Chrome Web Store Spec](./CHROMEWEBSTORE.md)

**SOPTape (`soptape`)** is a 100% local, zero-cloud, zero-telemetry Manifest V3 browser extension for **Firefox 140.0+** and **Chrome / Edge 120+** that automatically turns any web workflow into a clean, redacted step-by-step SOP guide.

---

## Why SOPTape?

- **100% Air-Gapped Local Architecture**: Declares Firefox `data_collection_permissions: { required: ["none"] }` and locks extension pages with `content_security_policy: "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"` — physically preventing outbound network requests from extension pages. Safe for internal ERPs, banking back-offices, healthcare portals, and confidential client workflows.
- **On-Demand Dynamic Injection (0-Byte Idle Overhead)**: No static `<all_urls>` content script slowing down everyday browsing. `recorder-content.js` is injected via `scripting.executeScript` only while recording is active and cleanly disposed the instant you finish.
- **Capture-Time Privacy Shield & Anti-Deconvolution Redaction**:
  - Automatically detects `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]`, API key/secret fields, and visible PII text (emails, Luhn-validated credit cards, `Bearer` / `Basic` / `x-api-key` headers, and `sk-` / `ghp_` / `glpat-` / `AKIA` tokens) via `Range.getClientRects()`.
  - Applies **irreversible pixel destruction** (`pixelate` RGB block-averaging, `blur` 12× area downsample + 3-pass box blur + ±3 deterministic luminance dither with zero reliance on `ctx.filter`, or `solid` `#0F172A` blackout) before any file is exported.
- **Zero-Keylogging Semantic Titles**: Extracts human-readable labels via a 7-tier accessible waterfall (`aria-label` → `aria-labelledby` → `<label>` → button text → `placeholder`/`alt` → humanized `name` → role fallback) in **English (`en`)** and **Simplified Chinese (`zh-CN`)** without ever reading `element.value` on text or password fields.
- **Five Zero-Dependency Offline Exporters + 1-Click Clipboard Sharing**:
  1. **Single-File Interactive HTML + A4 Print-to-PDF** (`<slug>.html` with embedded images, sticky TOC, live search, light/dark theme toggle, `<dialog>` zoom lightbox, and `@media print` A4 `break-inside: avoid` CSS)
  2. **Native Microsoft Word (`.docx`)** (pure-TypeScript ECMA-376 OOXML generator with exact A4 `5,733,288 EMUs` proportional scaling)
  3. **Markdown + PNG Assets (`.zip`)** + **1-Click Copy Markdown** & **Copy Step PNG** to system clipboard for instant pasting into GitHub Issues/PRs, Feishu, Notion, Linear, or Slack
  4. **Safe Shared Project Archive (`.soptape.zip`)** (defaults to pre-baked irreversible redactions while keeping beacons, arrows, zoom crop, and text re-editable)
  5. **Lossless Personal Backup (`.soptape.zip` Raw Mode)** + hardened offline archive importer.

---

## Quick Start & Build

Requires **Node.js >= 22.0.0**:

```bash
npm install
npm run check
```

### Generated Artifacts

- `dist-firefox/` & `dist-extension/soptape-firefox-0.1.0.xpi` — Mozilla Firefox 140.0+ MV3 package (unminified readable JS)
- `dist-extension/soptape-firefox-0.1.0-source.zip` — Self-contained AMO reviewer source bundle
- `dist-chromium/` & `dist-extension/soptape-chromium-0.1.0.zip` — Chrome / Edge 120+ MV3 package

### Loading Unpacked for Development

- **Firefox 140+**: Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `dist-firefox/manifest.json`.
- **Chrome / Edge 120+**: Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `dist-chromium/`.

---

## Keyboard Shortcuts

| Action | Default Shortcut |
|---|---|
| Start / Finish SOP Recording | `Alt+Shift+R` |
| Capture Manual Screenshot Step | `Alt+Shift+S` |
| Studio: Paste OS Screenshot as New Step | `Ctrl+V` |
| Studio: Previous / Next Step | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio Canvas: Select / Redact / Highlight / Arrow | `V` / `R` / `H` / `A` |
| Studio Canvas: Undo / Redo / Delete Selected Layer | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) / `Delete` |

## License

[MIT](./LICENSE) © 2026 showhoo
