/**
 * Single-File Self-Contained Interactive HTML + A4 Print-to-PDF Exporter (`src/export/html-exporter.ts`).
 *
 * Security & Quality Guarantees:
 * - Strict `escapeHtml()` on every user/page string (zero XSS even on malicious `<script>` / `onerror=` titles)
 * - Validates embedded image Data URLs (`data:image/png;base64,...` or `data:image/webp;base64,...`)
 * - Zero external CDN fonts, stylesheets, or scripts (100% air-gapped offline ready)
 * - Native `<dialog>` image zoom lightbox, live step filter, light/dark theme override,
 *   and `@media print` A4 `break-inside: avoid` stylesheet for vector-text browser PDF export.
 */
import { escapeHtml, formatSafeIsoTimestamp } from "../shared/sanitize.js";
import type { SopProject, SopStep } from "../storage/schema.js";

export interface HtmlStepAsset {
  step: SopStep;
  dataUrl: string;
}

export interface BuildStandaloneHtmlInput {
  project: SopProject;
  steps: readonly HtmlStepAsset[];
}

function sanitizeImageDataUrl(dataUrl: string): string {
  if (/^data:image\/(?:png|webp|jpeg|gif);base64,[A-Za-z0-9+/=\s]+$/.test(dataUrl)) {
    return dataUrl.replace(/\s+/g, "");
  }
  return "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
}

export function buildStandaloneHtml(input: BuildStandaloneHtmlInput): string {
  const { project, steps } = input;
  const isZh = project.language === "zh-CN";
  const htmlLang = isZh ? "zh-CN" : "en";
  const brandName = isZh ? "SOPTape 映步" : "SOPTape";
  const safeTitle = escapeHtml(project.title || (isZh ? "SOP 操作指南" : "SOP Guide"));
  const safeDesc = project.description?.trim() ? escapeHtml(project.description.trim()) : "";
  const updatedDate = escapeHtml(
    formatSafeIsoTimestamp(project.updatedAt).slice(0, 10),
  );

  const lblSteps = isZh ? `${steps.length} 个步骤` : `${steps.length} steps`;
  const lblSearch = isZh ? "搜索步骤或说明……" : "Filter steps...";
  const lblTheme = isZh ? "切换深浅色" : "Theme";
  const lblPrint = isZh ? "打印 / 另存为 PDF" : "Print / Save PDF";
  const lblToc = isZh ? "步骤目录" : "Contents";
  const lblClose = isZh ? "关闭大图" : "Close preview";
  const lblZoomHint = isZh ? "点击截图放大查看" : "Click screenshot to zoom";
  const lblCopyStep = isZh ? "复制本步" : "Copy Step";
  const lblCopiedStep = isZh ? "已复制" : "Copied";

  const tocItems = steps
    .map((item, idx) => {
      const n = idx + 1;
      const stepTitle = escapeHtml(
        item.step.title || (isZh ? `步骤 ${n}` : `Step ${n}`),
      );
      return `<li><a href="#step-${n}"><span class="toc-num">${n}</span><span class="toc-txt">${stepTitle}</span></a></li>`;
    })
    .join("\n          ");

  const stepCards = steps
    .map((item, idx) => {
      const n = idx + 1;
      const rawStepTitle = item.step.title || (isZh ? `步骤 ${n}` : `Step ${n}`);
      const stepTitle = escapeHtml(rawStepTitle);
      const safeUrl = item.step.sanitizedUrl ? escapeHtml(item.step.sanitizedUrl) : "";
      const notesBlock = item.step.notes?.trim()
        ? `<p class="step-notes">${escapeHtml(item.step.notes.trim()).replace(/\r?\n/g, "<br>")}</p>`
        : "";
      const urlBlock = safeUrl
        ? `<div class="step-source"><code>${safeUrl}</code></div>`
        : "";
      const safeImgSrc = sanitizeImageDataUrl(item.dataUrl);

      return [
        `<article class="step-card" id="step-${n}" data-step-card="1">`,
        `  <header class="step-head">`,
        `    <span class="step-badge">${n}</span>`,
        `    <div class="step-head-text">`,
        `      <h2>${stepTitle}</h2>`,
        urlBlock,
        `    </div>`,
        `    <button type="button" class="btn btn-sm copy-step-btn" data-step-num="${n}" data-source-prefix="${isZh ? "页面来源：" : "Source: "}" data-label-default="${lblCopyStep}" data-label-copied="${lblCopiedStep}">${lblCopyStep}</button>`,
        `  </header>`,
        notesBlock,
        `  <figure class="step-figure">`,
        `    <button type="button" class="zoom-trigger" data-zoom-src="${safeImgSrc}" data-zoom-alt="${stepTitle}" aria-label="${lblZoomHint}: ${stepTitle}">`,
        `      <img src="${safeImgSrc}" alt="${stepTitle}" loading="lazy">`,
        `    </button>`,
        `  </figure>`,
        `</article>`,
      ].join("\n        ");
    })
    .join("\n\n        ");

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${safeTitle} — ${brandName}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg-light: #f8fafc;
      --bg-dark: #0b1120;
      --surface-light: #ffffff;
      --surface-dark: #111827;
      --text-light: #0f172a;
      --text-dark: #f1f5f9;
      --muted-light: #64748b;
      --muted-dark: #94a3b8;
      --border-light: #e2e8f0;
      --border-dark: #1e293b;
      --accent: #ef4444;
      --bg: var(--bg-light);
      --surface: var(--surface-light);
      --text: var(--text-light);
      --muted: var(--muted-light);
      --border: var(--border-light);
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg: var(--bg-dark);
        --surface: var(--surface-dark);
        --text: var(--text-dark);
        --muted: var(--muted-dark);
        --border: var(--border-dark);
      }
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: var(--bg-dark);
      --surface: var(--surface-dark);
      --text: var(--text-dark);
      --muted: var(--muted-dark);
      --border: var(--border-dark);
    }
    :root[data-theme="light"] {
      color-scheme: light;
      --bg: var(--bg-light);
      --surface: var(--surface-light);
      --text: var(--text-light);
      --muted: var(--muted-light);
      --border: var(--border-light);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.55;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 24px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    .brand-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13px;
      color: var(--muted);
    }
    .brand-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      color: var(--text);
    }
    .brand-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--accent);
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .search-input {
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 13px;
      min-width: 210px;
    }
    .btn {
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      min-height: 32px;
    }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .btn-sm {
      padding: 4px 10px;
      font-size: 12px;
      min-height: 28px;
      flex-shrink: 0;
    }
    .btn[data-copied="1"] {
      border-color: #10b981;
      color: #059669;
    }
    :root[data-theme="dark"] .btn[data-copied="1"] {
      color: #34d399;
    }
    .layout {
      max-width: 1240px;
      margin: 0 auto;
      padding: 28px 24px 64px;
      display: grid;
      grid-template-columns: 260px minmax(0, 1fr);
      gap: 28px;
      align-items: start;
    }
    @media (max-width: 880px) {
      .layout { grid-template-columns: 1fr; }
      .toc { position: static !important; }
    }
    .toc {
      position: sticky;
      top: 72px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
      max-height: calc(100vh - 96px);
      overflow-y: auto;
    }
    .toc h2 {
      margin: 0 0 10px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .toc ol {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .toc a {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 8px;
      color: var(--text);
      text-decoration: none;
      font-size: 13px;
    }
    .toc a:hover { background: var(--bg); }
    .toc-num {
      flex-shrink: 0;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: var(--bg);
      border: 1px solid var(--border);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 700;
    }
    .toc-txt {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .doc-header {
      margin-bottom: 24px;
    }
    .doc-header h1 {
      margin: 0 0 8px;
      font-size: 28px;
      line-height: 1.25;
    }
    .doc-desc {
      margin: 8px 0 0;
      color: var(--muted);
      white-space: pre-wrap;
    }
    .steps-stack {
      display: flex;
      flex-direction: column;
      gap: 22px;
    }
    .step-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
      scroll-margin-top: 76px;
    }
    .step-head {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      margin-bottom: 12px;
    }
    .step-badge {
      flex-shrink: 0;
      width: 30px;
      height: 30px;
      border-radius: 50%;
      background: var(--accent);
      color: #ffffff;
      font-weight: 700;
      font-size: 14px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .step-head-text {
      flex: 1;
      min-width: 0;
    }
    .step-head h2 {
      margin: 2px 0 0;
      font-size: 18px;
      line-height: 1.35;
    }
    .step-source {
      margin-top: 4px;
      font-size: 12px;
      color: var(--muted);
      word-break: break-all;
    }
    .step-notes {
      margin: 0 0 14px;
      padding: 10px 14px;
      border-left: 3px solid var(--accent);
      background: var(--bg);
      border-radius: 0 8px 8px 0;
      font-size: 14px;
    }
    .step-figure {
      margin: 0;
    }
    .zoom-trigger {
      display: block;
      width: 100%;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--bg);
      cursor: zoom-in;
    }
    .zoom-trigger img {
      display: block;
      width: 100%;
      height: auto;
    }
    dialog:modal {
      max-width: 94vw;
      max-height: 92vh;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      overscroll-behavior: contain;
    }
    dialog::backdrop {
      background: rgba(2, 6, 23, 0.78);
      overflow: hidden;
      overscroll-behavior: contain;
    }
    .zoom-dialog-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 8px;
    }
    .zoom-dialog-img {
      display: block;
      max-width: 90vw;
      max-height: 82vh;
      width: auto;
      height: auto;
      border-radius: 8px;
    }
    @page {
      size: A4;
      margin: 16mm;
    }
    @media print {
      :root {
        color-scheme: light !important;
        --bg: #ffffff !important;
        --surface: #ffffff !important;
        --text: #0f172a !important;
        --muted: #475569 !important;
        --border: #cbd5e1 !important;
      }
      .topbar, .toc, .copy-step-btn, dialog { display: none !important; }
      .layout {
        display: block;
        max-width: 100%;
        padding: 0;
      }
      .step-card {
        break-inside: avoid;
        page-break-inside: avoid;
        margin-bottom: 16px;
        box-shadow: none;
      }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand-meta">
      <span class="brand-pill"><span class="brand-dot"></span>${brandName}</span>
      <span>${lblSteps}</span>
      <span>·</span>
      <span>${updatedDate}</span>
    </div>
    <div class="controls">
      <input type="search" id="step-filter" class="search-input" placeholder="${lblSearch}" aria-label="${lblSearch}">
      <button type="button" id="theme-btn" class="btn">${lblTheme}</button>
      <button type="button" id="print-btn" class="btn btn-primary">${lblPrint}</button>
    </div>
  </header>

  <div class="layout">
    <nav class="toc" aria-label="${lblToc}">
      <h2>${lblToc}</h2>
      <ol>
        ${tocItems}
      </ol>
    </nav>

    <main>
      <header class="doc-header">
        <h1>${safeTitle}</h1>
        ${safeDesc ? `<p class="doc-desc">${safeDesc}</p>` : ""}
      </header>
      <div class="steps-stack" id="steps-list">
        ${stepCards}
      </div>
    </main>
  </div>

  <dialog id="zoom-dialog" aria-labelledby="zoom-caption" closedby="any">
    <div class="zoom-dialog-bar">
      <strong id="zoom-caption"></strong>
      <form method="dialog">
        <button type="submit" class="btn" autofocus>${lblClose}</button>
      </form>
    </div>
    <img id="zoom-img" class="zoom-dialog-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" alt="">
  </dialog>

  <script>
    (function () {
      var filterInput = document.getElementById("step-filter");
      var cards = document.querySelectorAll("[data-step-card]");

      function applyFilter(rawQuery) {
        var q = (rawQuery || "").trim().toLowerCase();
        for (var i = 0; i < cards.length; i++) {
          var card = cards[i];
          var txt = (card.textContent || "").toLowerCase();
          card.hidden = q.length > 0 && txt.indexOf(q) === -1;
        }
      }

      if (filterInput) {
        filterInput.addEventListener("input", function () {
          applyFilter(filterInput.value);
        });
      }

      var tocLinks = document.querySelectorAll('.toc a[href^="#step-"]');
      for (var t = 0; t < tocLinks.length; t++) {
        tocLinks[t].addEventListener("click", function (ev) {
          var link = ev.currentTarget;
          var href = link ? link.getAttribute("href") : "";
          if (!href || href.charAt(0) !== "#") return;
          var targetCard = document.getElementById(href.slice(1));
          if (targetCard && targetCard.hidden) {
            if (filterInput) filterInput.value = "";
            applyFilter("");
          }
        });
      }

      var filterBeforePrint = null;
      window.addEventListener("beforeprint", function () {
        if (filterInput && (filterInput.value || "").trim().length > 0) {
          filterBeforePrint = filterInput.value;
          applyFilter("");
        }
      });
      window.addEventListener("afterprint", function () {
        if (filterBeforePrint !== null) {
          var prevQuery = filterBeforePrint;
          filterBeforePrint = null;
          applyFilter(filterInput ? (filterInput.value || prevQuery) : prevQuery);
        }
      });

      function copyPlainText(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          return navigator.clipboard.writeText(text);
        }
        return new Promise(function (resolve, reject) {
          try {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            var ok = document.execCommand("copy");
            ta.remove();
            if (ok) resolve();
            else reject(new Error("Copy rejected"));
          } catch (err) {
            reject(err);
          }
        });
      }

      var copyBtns = document.querySelectorAll(".copy-step-btn");
      for (var c = 0; c < copyBtns.length; c++) {
        copyBtns[c].addEventListener("click", function (ev) {
          var btn = ev.currentTarget;
          if (!btn) return;
          var card = btn.closest ? btn.closest("[data-step-card]") : null;
          var num = btn.getAttribute("data-step-num") || "1";
          var srcPrefix = btn.getAttribute("data-source-prefix") || "Source: ";
          var h2 = card ? card.querySelector("h2") : null;
          var codeEl = card ? card.querySelector(".step-source code") : null;
          var notesEl = card ? card.querySelector(".step-notes") : null;
          var parts = [num + ". " + (h2 && h2.textContent ? h2.textContent.trim() : "")];
          if (codeEl && codeEl.textContent) {
            parts.push(srcPrefix + codeEl.textContent.trim());
          }
          if (notesEl && notesEl.innerText) {
            parts.push(notesEl.innerText.trim());
          } else if (notesEl && notesEl.textContent) {
            parts.push(notesEl.textContent.trim());
          }
          var text = parts.join("\\n");
          var defLbl = btn.getAttribute("data-label-default") || "Copy Step";
          var okLbl = btn.getAttribute("data-label-copied") || "Copied";
          copyPlainText(text).then(function () {
            btn.textContent = okLbl;
            btn.setAttribute("data-copied", "1");
            setTimeout(function () {
              btn.textContent = defLbl;
              btn.removeAttribute("data-copied");
            }, 1600);
          }).catch(function () {});
        });
      }

      var themeBtn = document.getElementById("theme-btn");
      if (themeBtn) {
        themeBtn.addEventListener("click", function () {
          var root = document.documentElement;
          var current = root.getAttribute("data-theme");
          var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
          var next = current === "dark" ? "light" : current === "light" ? "dark" : (prefersDark ? "light" : "dark");
          root.setAttribute("data-theme", next);
        });
      }

      var printBtn = document.getElementById("print-btn");
      if (printBtn) {
        printBtn.addEventListener("click", function () {
          window.print();
        });
      }

      var dialog = document.getElementById("zoom-dialog");
      var zoomImg = document.getElementById("zoom-img");
      var zoomCaption = document.getElementById("zoom-caption");
      var triggers = document.querySelectorAll(".zoom-trigger");
      for (var j = 0; j < triggers.length; j++) {
        triggers[j].addEventListener("click", function (ev) {
          var btn = ev.currentTarget;
          if (!dialog || !zoomImg || !btn) return;
          var src = btn.getAttribute("data-zoom-src") || "";
          var alt = btn.getAttribute("data-zoom-alt") || "";
          zoomImg.setAttribute("src", src);
          zoomImg.setAttribute("alt", alt);
          if (zoomCaption) zoomCaption.textContent = alt;
          if (typeof dialog.showModal === "function") {
            dialog.showModal();
          }
        });
      }
    })();
  </script>
</body>
</html>
`;
}
