# Chrome Web Store Listing — SOPTape — Local Privacy SOP & Step Recorder

> Last Updated: 2026-12-30

## Store Listing

**Extension Name** [REQUIRED]
SOPTape — Local Privacy SOP & Step Recorder

**Short Description** [REQUIRED]
Record step-by-step SOP guides 100% locally with automatic sensitive redaction and offline HTML, PDF, Word & Markdown export.

**Detailed Description** [REQUIRED]
Turn any browser workflow into a clean, redacted step-by-step SOP guide on your own machine — with zero accounts, zero cloud uploads, and free offline export to Word, HTML, PDF, and Markdown.

Key Features:
100% Local & Air-Gapped by Design — Every screenshot and step stays inside your browser on your device. No sign-up, no external servers, no watermarks, and no guide limits.
Automatic Privacy Shield — Automatically detects password fields, payment inputs, secret tokens, and visible emails or card numbers as you click, applying irreversible pixel redaction before you share.
Zero Keylogging — Generates readable action titles from button and field labels (including full CJK input method, paste, and autofill support) without ever recording what you type into text or password boxes.
Full Visual Workbench — Reorder steps, paste OS or native dialog screenshots directly from your clipboard (Ctrl+V), edit bilingual titles and notes (English & Simplified Chinese), zoom into clicked targets (1.5x / 2x), move or double-click to place numbered click beacons, style annotations in four high-contrast colors with full Undo & Redo, resize highlight and redaction boxes by their corners, drag arrow endpoints and double-click to edit callout labels, switch between Auto, Light, and Dark themes, or copy any step PNG or clean guide Markdown directly to your clipboard.
Five Offline Export Formats — Download self-contained single-file HTML guides (with print-ready A4 PDF styling), native Microsoft Word (.docx) documents, Markdown + PNG (.zip) bundles for wikis and Git repos, or portable (.soptape.zip) project archives, plus 1-click Copy Step PNG and Copy Markdown clipboard sharing.

How to Use:
1. Open the web page you want to document and click the SOPTape toolbar icon (or press Alt+Shift+R).
2. Click Start Recording and perform your workflow normally — SOPTape captures each step and redacts sensitive fields automatically.
3. Open the live Side Panel at any time to preview steps, rename titles on the fly, or pause recording.
4. Click Finish & Edit to refine annotations in SOPTape Studio and export to HTML, PDF, Word (.docx), or Markdown in one click.

Privacy Guarantee:
SOPTape enforces a strict offline Content Security Policy that blocks outbound network connections from extension pages. Your internal tools, ERP dashboards, customer records, and credentials never leave your computer.

Support & Feedback:
Homepage: https://isot.si/soptape/
Contact: hello@isot.si

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Records user interactions and viewport screenshots on web pages into locally stored step-by-step SOP guides with sensitive-data redaction and offline document export.

**Primary Language** [REQUIRED]
English (with built-in Simplified Chinese `zh_CN` localization)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `extension/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ⬜ Capture before submission | `store-assets/screenshot-1-studio.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ⬜ Capture before submission | `store-assets/screenshot-2-live-sidebar.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ⬜ Capture before submission | `store-assets/screenshot-3-exports.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Create before submission | `store-assets/promo-small-440x280.png` |

### Screenshot Notes
1. **Screenshot 1**: SOPTape Studio two-pane workbench showing a 5-step invoice approval guide with numbered click beacons, an irreversible pixelated password field, a red callout arrow, and the top HTML / Word (.docx) / Markdown export bar.
2. **Screenshot 2**: Live recording view with the browser Side Panel open alongside an internal web app, showing real-time auto-redacted step cards appearing as buttons are clicked.
3. **Screenshot 3**: Side-by-side preview of the exported single-file interactive HTML guide (dark/light mode + A4 print PDF preview) and native Word `.docx` document opened in Word/LibreOffice.

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Persists active recording session state (recording/paused status, target window ID, and privacy toggle preferences) across background worker restarts. |
| `unlimitedStorage` | permissions | Allows users to store multi-step SOP projects and high-resolution local viewport screenshots in browser IndexedDB without hitting the default 5 MB storage ceiling. |
| `tabs` | permissions | Reads the active tab's title and URL (sanitized of sensitive query tokens) to label recorded steps, captures visible tab screenshots during active recording, and re-attaches the recorder across multi-page navigations in the recorded window. |
| `activeTab` | permissions | Enables immediate single-tab screenshot capture when triggered directly via the extension toolbar popup or keyboard shortcuts (`Alt+Shift+R` / `Alt+Shift+S`). |
| `scripting` | permissions | Dynamically injects the lightweight interaction recorder script into the recorded tab ONLY when the user explicitly clicks Start Recording, and unloads it immediately when recording finishes (zero background content script overhead on normal browsing). |
| `downloads` | permissions | Saves user-requested offline exports (`.html`, `.docx`, `-markdown.zip`, and `.soptape.zip`) directly to the user's local Downloads folder. |
| `sidePanel` | permissions | Displays the live step stream, inline title editor, and recording controls in Chrome's native Side Panel alongside the recorded web page without covering page content. |
| `http://*/*`, `https://*/*` | host_permissions | Required so users can record multi-page SOP workflows across any internal intranet site, localhost environment, or web application they choose to document, including automatic recorder continuation when clicking links that navigate across pages or subdomains during an active recording session. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

SOPTape operates 100% locally on the user's device. No personal data, screenshots, browsing history, or telemetry are ever transmitted off-device to the developer or any third party. Extension pages enforce `"content_security_policy": { "extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:" }`.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | N/A (auto-redacted locally) | No |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A (auto-redacted locally) | No |
| Authentication info | No | No | N/A (passwords never read; fields auto-redacted) | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | Sanitized step URLs stored locally only during user-initiated recording | No |
| User activity | No | No | Clicks/labels recorded locally only during user-initiated recording | No |
| Website content | No | No | Viewport screenshots stored locally in IndexedDB only during user-initiated recording | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://isot.si/soptape/privacy

### Hosted Privacy Policy Text

> **Privacy Policy for SOPTape**
>
> Last updated: 2026-12-30
>
> SOPTape ("SOPTape — Local Privacy SOP & Step Recorder") does not collect, transmit, rent, or sell any personal data, screenshots, or browsing information.
>
> 1. **100% Local Processing & Storage**: Recording runs only when explicitly started by the user. All captured step labels, sanitized page URLs, and viewport screenshots are stored exclusively on the user's own device inside the browser's local storage and IndexedDB.
> 2. **Zero Keylogging & Automatic Redaction**: SOPTape never reads or stores typed text values from text or password inputs, strips sensitive URL tokens (`token`, `code`, `api_key`, `session`, `jwt`, `password`), and provides irreversible local pixel redaction before files are exported.
> 3. **Zero Network Transmission & Zero Third Parties**: SOPTape contains no analytics, telemetry SDKs, remote scripts, cloud accounts, or external API calls. Outbound network connections from extension pages are blocked by Content Security Policy (`connect-src 'self' data: blob:`).
> 4. **User Control & Deletion**: Users can edit or permanently delete individual steps or entire SOP guides at any time from the SOPTape Sidebar or Studio, or remove all local data by uninstalling the extension.
> 5. **Contact**: For privacy questions, contact `hello@isot.si`.

---

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
showhoo

**Contact Email** [REQUIRED]
hello@isot.si

**Support URL / Email** [RECOMMENDED]
https://isot.si/soptape/

**Homepage URL** [RECOMMENDED]
https://isot.si/soptape/

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.1.0 | 2026-12-30 | Initial dual-browser MV3 release: on-demand local SOP step capture, 7-tier accessible semantic labels, zero-keylogging input handling, automatic sensitive DOM & PII redaction shield, Studio non-destructive Canvas editor, and 5 zero-dependency offline exporters (HTML/PDF, Word .docx, Markdown .zip, .soptape.zip). | Draft |

## Review Notes

### Known Issues / Limitations
- Browser-internal pages (`chrome://*`, `edge://*`, `about:*`, and Chrome Web Store pages) restrict extension scripting and `captureVisibleTab` by browser security policy; SOPTape degrades gracefully with a clean placeholder card if a manual capture is triggered on a restricted tab.
