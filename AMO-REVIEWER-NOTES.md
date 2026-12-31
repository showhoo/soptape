# Mozilla AMO Reviewer Notes — SOPTape v0.1.0 (`soptape@isot.si`)

Thank you for reviewing **SOPTape — Local Privacy SOP & Step Recorder**! This guide covers our unminified build reproduction steps, 30-second local reviewer test checklist, air-gapped security model, and permission justifications.

---

## 1. Reproducible Unminified Build From Source

All extension scripts inside `dist-firefox/` (`background.js`, `popup.js`, `sidebar.js`, `studio.js`, `recorder-content.js`) are bundled by `esbuild` with **`minify: false`** and **`keepNames: true`** so every emitted file is human-readable and maps cleanly back to `src/`.

### Environment Requirements
- **Operating System**: Linux, macOS, or Windows (x64 / arm64)
- **Node.js**: `>= 22.0.0` (LTS) and **npm `>= 10.0.0`**
- **Zero Native / Python / CLI Binaries**: Pure JavaScript icon generation (`scripts/generate-icons.mjs`) and deterministic PKZIP/XPI packaging (`scripts/build-extension.mjs`) using Node's built-in `node:zlib`. Zero runtime `dependencies`.

### Exact Reproduction Commands
Unpack `soptape-firefox-0.1.0-source.zip` into an empty directory and run:

```bash
npm ci
npm run build
```

Or execute the complete verification suite (typecheck, build, 41 automated unit/security/CDP tests, and static AMO gate):

```bash
npm ci
npm run check
```

Generated artifacts in `dist-extension/`:
- `dist-extension/soptape-firefox-0.1.0.xpi` (exact contents of `dist-firefox/`)
- `dist-extension/soptape-firefox-0.1.0-source.zip` (clean source tree)

See `BUILD.md` for the full entrypoint-to-output mapping table.

---

## 2. 30-Second Functional Testing Steps for Reviewers

1. Install `soptape-firefox-0.1.0.xpi` in Firefox 140+ (or Firefox for Android 142+).
2. Open any HTTP/HTTPS webpage (including forms with password or email inputs).
3. Click the **SOPTape** toolbar icon (or press `Alt+Shift+R`) and click **Start Recording**.
4. Click buttons, interact with inputs, or press `Alt+Shift+S` to capture a manual privacy-shield screenshot. Observe that password/secret fields and visible PII are automatically masked and typed input values are never recorded.
5. Open the **Live Sidebar** to see captured step cards appear in real time, then click **Finish & Edit** to launch **SOPTape Studio**.
6. In Studio, test non-destructive **Redact Box** (`Pixelate` / `Safe Blur` / `Solid`), **Highlight Box**, **Arrow / Callout**, `1.5×`/`2×` smart zoom, `Undo`/`Redo`, `Ctrl+V` screenshot paste, and offline export to **HTML / PDF**, **Word (.docx)**, **Markdown (.zip)**, or **Archive (.soptape.zip)**.

---

## 3. Air-Gapped Privacy, Zero-Keylogging & Security Architecture

- **Kernel-Enforced Offline CSP**: `"extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"` prevents extension pages from initiating outbound network requests.
- **Explicit Zero Data Collection**: Declares `data_collection_permissions: { required: ["none"] }` with zero analytics, zero telemetry, zero user accounts, and zero cloud servers.
- **Zero Dynamic Code or Unsafe DOM Sinks**: Zero `eval()`, zero `new Function()`, zero `.innerHTML` / `.outerHTML` / `insertAdjacentHTML` / `document.write`, zero inline scripts/event handlers, and zero external CDN links.
- **Strict Zero-Keylogging**: `src/content/recorder-content.ts` generates semantic action labels purely from accessible metadata (`aria-label`, `aria-labelledby`, `<label>`, button text, `placeholder`/`alt`, humanized `name`, role) and **never reads `element.value` or `InputEvent.data`**. Sensitive query/hash keys (`token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session`, `password`) are stripped from URLs before storage.
- **Hardened Archive Importer**: Re-importing `.soptape.zip` files enforces a 300-entry cap, 150 MB streaming decompression cap, Zip-Slip path rejection, encrypted-bit rejection, `images/*.png` whitelist, 8-byte PNG magic-header verification, and `[0, 1]` coordinate clamping.

---

## 4. Permission Justifications

- `storage` & `unlimitedStorage`: Persists active recording session state and stores local multi-step SOP projects and high-resolution viewport screenshots inside browser IndexedDB without hitting the 5 MB quota.
- `tabs`: Reads active tab titles and sanitized URLs to label steps, captures visible viewport screenshots during active recording, and re-attaches the recorder across multi-page navigations in the recorded window.
- `activeTab`: Supports immediate single-tab screenshot capture when triggered via toolbar click or keyboard shortcuts (`Alt+Shift+R` / `Alt+Shift+S`).
- `scripting`: Dynamically injects `recorder-content.js` **only** while a recording session is active (0-byte idle overhead during normal browsing) and disposes it immediately upon finish via `SOPTAPE_DISPOSE`.
- `downloads`: Saves user-requested offline exports (`.html`, `.docx`, `-markdown.zip`, `.soptape.zip`) directly to the user's Downloads folder.
- `host_permissions` (`http://*/*`, `https://*/*`): Required so users can record multi-page SOP workflows across any public site, internal intranet, or localhost application they choose to document, automatically continuing capture across link navigations during an active recording session.
