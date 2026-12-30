# Building SOPTape From Source (Mozilla AMO Reviewer Guide)

This document provides exact, deterministic commands to reproduce the Firefox (`dist-firefox/` and `soptape-firefox-0.1.0.xpi`) and Chromium (`dist-chromium/` and `soptape-chromium-0.1.0.zip`) Manifest V3 packages from `soptape-firefox-0.1.0-source.zip`.

## 1. Environment Requirements

- **Operating System**: Linux, macOS, or Windows (x64 / arm64)
- **Node.js**: `>= 22.0.0` (verified with Node `v22.x` LTS)
- **npm**: `>= 10.0.0` (bundled with Node.js 22)
- **Native / System Binaries**: **None required.** PNG icon generation (`scripts/generate-icons.mjs`) and `.xpi` / `.zip` archive creation (`scripts/build-extension.mjs`) use Node's built-in `node:zlib` with zero native C++ image add-ons and zero external CLI dependencies (`zip` or `python` are not required).
- **Runtime npm Dependencies**: **Zero** (`dependencies` is omitted; only `typescript`, `esbuild`, and `@types/node` are used at build/test time).

## 2. Step-by-Step Build Reproduction

Unpack `soptape-firefox-0.1.0-source.zip` into a clean directory and run:

```bash
# 1. Install build-only devDependencies (TypeScript + esbuild)
npm install

# 2. (Optional) Regenerate 16/32/48/128 PNG icons from pure-Node SDF renderer
npm run icons:gen

# 3. Build unminified extension bundles, run AMO 2026 static gate, and package .xpi/.zip
npm run build

# 4. Run full typecheck + unit/security/AMO test suite (node --test)
npm test
```

Or execute the complete verification pipeline in a single command:

```bash
npm run check
```

## 3. Build Architecture & Output Mapping

`scripts/build-extension.mjs` bundles TypeScript sources with **`minify: false`** and **`keepNames: true`** so every emitted JavaScript file in `dist-firefox/` is 100% human-readable and maps directly to `src/`:

| Source Entrypoint | Emitted File in `dist-firefox/` | Format | Purpose |
|---|---|---|---|
| `extension/manifest.base.json` | `manifest.json` | JSON | Injects `gecko` (`soptape@isot.si`, `strict_min_version: "140.0"`, `data_collection_permissions: { required: ["none"] }`), `background.scripts`, and `sidebar_action` |
| `src/background/background.ts` | `background.js` | ESM (`minify: false`) | MV3 Event Page recording coordinator & `captureVisibleTab` pacer |
| `src/content/recorder-content.ts` | `recorder-content.js` | IIFE (`minify: false`) | On-demand interaction capture, 7-tier accessible label extractor, and sensitive-field detector |
| `src/ui/popup.ts` | `popup.js` | ESM (`minify: false`) | Toolbar action popup UI |
| `src/ui/sidebar.ts` | `sidebar.js` | ESM (`minify: false`) | Live recording step stream sidebar UI |
| `src/ui/studio.ts` | `studio.js` | ESM (`minify: false`) | Non-destructive Canvas 2D editor & offline HTML / DOCX / Markdown / ZIP exporters |

Generated packages are written to `dist-extension/`:

- `dist-extension/soptape-firefox-0.1.0.xpi` — Exact contents of `dist-firefox/`
- `dist-extension/soptape-firefox-0.1.0-source.zip` — Clean source tree for AMO review
- `dist-extension/soptape-chromium-0.1.0.zip` — Exact contents of `dist-chromium/`
