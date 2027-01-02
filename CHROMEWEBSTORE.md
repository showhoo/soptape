# Chrome Web Store Listing — SOPTape — Local Privacy SOP & Step Recorder

> Last Updated: 2027-01-02

## Store Listing

**Extension Name** [REQUIRED]
SOPTape — Local Privacy SOP & Step Recorder

**Short Description** [REQUIRED]
Record step-by-step SOP guides 100% locally with automatic sensitive redaction and offline HTML, PDF, Word & Markdown export.

**Detailed Description** [REQUIRED]
Turn any browser workflow into a clean, redacted step-by-step SOP guide on your own machine — with zero accounts, zero cloud uploads, and free offline export to Word, HTML, PDF, and Markdown.

KEY FEATURES
• 100% Local & Air-Gapped by Design — Every screenshot and step stays inside your browser on your device. No sign-up, no external servers, no watermarks, and no guide limits.
• Automatic Privacy Shield — Automatically detects password fields, payment inputs, secret tokens, and visible emails or card numbers as you click, applying irreversible pixel redaction before you share.
• Zero Keylogging — Generates readable action titles from button and field labels (including international keyboard input, paste, and autofill) without ever recording what you type into text or password boxes.
• Full Visual Workbench — Reorder steps, paste desktop or native dialog screenshots directly from your clipboard (Ctrl+V), edit bilingual titles and notes (English & Simplified Chinese), zoom into clicked targets (1.5x / 2x), move or double-click to place numbered click beacons, style annotations in four high-contrast colors with full Undo & Redo, resize highlight and redaction boxes by their corners, drag arrow endpoints and double-click to edit callout labels, switch between Auto, Light, and Dark themes, or copy any step PNG or clean guide Markdown directly to your clipboard.
• Five Offline Export Formats — Download self-contained single-file HTML guides (with print-ready A4 PDF styling), native Microsoft Word (.docx) documents, Markdown + PNG (.zip) bundles for wikis and repositories, or portable (.soptape.zip) project archives, plus 1-click Copy Step PNG and Copy Markdown clipboard sharing.

HOW TO USE
1. Open the web page you want to document and click the SOPTape toolbar icon (or press Alt+Shift+R).
2. Click Start Recording and perform your workflow normally — SOPTape captures each step and redacts sensitive fields automatically.
3. Open the live Side Panel at any time to preview steps, rename titles on the fly, or pause recording.
4. Click Finish & Edit to refine annotations in SOPTape Studio and export to HTML, PDF, Word (.docx), or Markdown in one click.

PRIVACY
SOPTape does not collect, track, or upload any personal data, screenshots, or browsing history. Outbound network connections are blocked by design so your internal tools, ERP dashboards, customer records, and credentials never leave your computer.

PERMISSIONS
• Access to sites you visit — needed only during an active recording session so SOPTape can capture multi-page workflows, label clicked buttons, and mask sensitive fields automatically across internal portals and web apps.
• Read browser tabs — needed to capture screenshots of the tab you are documenting and follow navigation across pages in your recorded window.
• Manage downloads — needed to save your exported HTML, Word, Markdown, and project archive files directly to your local Downloads folder.
• Storage — needed to save your local guides, screenshots, and recording preferences on your device.

SUPPORT
Homepage: https://isot.si/soptape/
Privacy Policy: https://isot.si/soptape/privacy/
Contact: hello@isot.si

Version 0.1.0 — Initial Chrome Web Store release with local SOP recording, automatic sensitive redaction, live Side Panel, visual Studio editor, and offline HTML/PDF, Word (.docx), Markdown, and archive export.

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Records step-by-step webpage interactions and screenshots into locally stored SOP guides with automatic sensitive-data redaction and offline document export.

**Primary Language** [REQUIRED]
English (with built-in Simplified Chinese `zh_CN` localization)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `extension/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/01-local-studio-editor-and-redaction.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/02-live-side-panel-and-privacy-shield.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/03-offline-export-html-pdf-word-markdown.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `assets/cws-screenshots/promo-small-440x280.png` |

### Screenshot Notes
1. **Screenshot 1**: SOPTape Studio two-pane visual editor showing a 4-step Finance ERP invoice approval SOP with numbered click beacons, pixelated API secret and solid-blackout email redactions, callout arrow, 4-color annotation toolbar, and one-click HTML/PDF, Word (.docx), Markdown, and archive exports.
2. **Screenshot 2**: Chrome Side Panel live recording stream alongside the automatic Privacy Shield overview, highlighting zero keylogging, automatic password and visible PII redaction, three irreversible redaction styles, clean URL sanitization, and bilingual EN/中文 step titles.
3. **Screenshot 3**: Overview of all five offline export formats — Interactive HTML + A4 Print PDF, Native Word (.docx), Markdown + Clipboard Copy, Pre-Redacted Safe Team Archive, and Portable Personal Backup with offline re-import.
4. **Small Promo Tile**: 440×280 Chrome Web Store promotional tile featuring the SOPTape icon, value proposition, and core privacy/export badges.

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Persists active recording session state (recording/paused status, target window/tab ID, step counter, and privacy/theme preferences) locally across background worker restarts without syncing or transmitting data off-device. |
| `unlimitedStorage` | permissions | Allows users to store multi-step SOP projects and full-resolution local page screenshots on-device without hitting Chrome's default 5 MB local storage quota. |
| `tabs` | permissions | Reads the recorded tab's title and URL (stripped of sensitive query tokens) to label steps, captures visible tab screenshots while recording is active, re-attaches the recorder across multi-page navigations and newly opened tabs in the recorded window, and opens the local Studio editor tab when finished. |
| `scripting` | permissions | Dynamically injects the lightweight interaction recorder script into the recorded tab ONLY while the user is actively recording, and unloads it immediately when recording stops (zero background script injection during normal browsing). |
| `downloads` | permissions | Saves user-triggered offline export files (`.html`, `.docx`, `-markdown.zip`, and `.soptape.zip`) directly to the user's local Downloads folder and listens for download completion so temporary local file memory is released cleanly after writing to disk. |
| `sidePanel` | permissions | Displays the live step stream, inline title editor, project list, and recording controls in Chrome's native Side Panel alongside the recorded web page without covering page content. |
| `<all_urls>` | host_permissions | Required by Chromium's `tabs.captureVisibleTab()` API (which explicitly rejects `http://*/*` + `https://*/*` without `<all_urls>`) so users can capture multi-page SOP workflows across any internal intranet site, localhost portal, or web app — including link navigations, new tabs, and Side Panel recording triggers. Content-script injection in `background.ts` remains strictly restricted to `http://` and `https://` URLs only. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

SOPTape operates 100% locally on the user's device. No personal data, screenshots, browsing history, or telemetry are ever transmitted off-device to the developer or any third party, and `chrome.storage.sync` is not used. Extension pages enforce `"content_security_policy": { "extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:" }`.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | N/A (auto-redacted locally) | No |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A (payment fields auto-redacted locally) | No |
| Authentication info | No | No | N/A (passwords never read; fields auto-redacted) | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | Sanitized step URLs stored locally only during user-initiated recording | No |
| User activity | No | No | Clicks/labels recorded locally only during user-initiated recording | No |
| Website content | No | No | Page screenshots stored locally on-device only during user-initiated recording | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://isot.si/soptape/privacy/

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
| 0.1.0 | 2027-01-02 | Initial Chrome Web Store MV3 release: on-demand local SOP step recording, automatic sensitive-field and visible PII redaction, zero-keylogging step titles, live Chrome Side Panel, non-destructive Studio editor, 5 offline exporters (HTML/PDF, Word .docx, Markdown .zip, safe/backup .soptape.zip), and minimized Chromium permissions (redundant `activeTab` removed). | Ready for Submission |

## Review Notes

### Known Issues / Limitations
- Browser-internal pages (`chrome://*`, `about:*`, and Chrome Web Store pages) restrict extension scripting and screenshot capture by browser security policy; SOPTape degrades gracefully with a clean placeholder card if a manual capture is triggered on a restricted tab.
- Chromium package (`dist-extension/soptape-chromium-0.1.0.zip`) strips Firefox-specific manifest keys and redundant `activeTab`, keeping minimal permissions (`storage`, `unlimitedStorage`, `tabs`, `scripting`, `downloads`, `sidePanel`) plus `<all_urls>` host permission as strictly required by Chromium `tabs.captureVisibleTab()` for multi-page and Side Panel capture (script injection remains limited to `http://` and `https://`).
