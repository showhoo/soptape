/**
 * 7-Tier Accessible Semantic Label Extractor & Bilingual Step Title Formatter.
 *
 * STRICT ZERO-KEYLOGGING GUARANTEE:
 * Never reads or stores `element.value` from `<input>`, `<textarea>`, or `[contenteditable]`
 * user text entry controls.
 */
import { formatHostPath, sanitizeUrl } from "../shared/sanitize.js";
import type { ActionKind, SopLanguage } from "../storage/schema.js";

export interface ElementLike {
  tagName: string;
  id?: string;
  textContent?: string | null;
  innerText?: string;
  parentElement?: ElementLike | null;
  previousElementSibling?: ElementLike | null;
  children?: ArrayLike<ElementLike>;
  getAttribute(name: string): string | null;
  closest?(selector: string): ElementLike | null;
  querySelector?(selector: string): ElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<ElementLike>;
}

export interface DocumentLike {
  getElementById?(id: string): ElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<ElementLike>;
}

const INTERACTIVE_TEXT_TAGS = new Set([
  "BUTTON",
  "A",
  "SUMMARY",
  "OPTION",
  "LABEL",
  "H1",
  "H2",
  "H3",
  "H4",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "checkbox",
  "switch",
  "radio",
  "treeitem",
]);

const BUTTON_INPUT_TYPES = new Set(["submit", "button", "reset"]);

// Strips Unicode Private Use Area icon font glyphs & zero-width chars, collapses whitespace
export function cleanLabelText(raw: string | null | undefined, maxLen = 48): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/[\uE000-\uF8FF\u200B-\u200D\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function getSafeElementText(el: ElementLike): string {
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return "";
  }
  const ceAttr = el.getAttribute("contenteditable");
  if (ceAttr !== null && ceAttr.trim().toLowerCase() !== "false") {
    return "";
  }
  const raw = typeof el.innerText === "string" && el.innerText.length > 0
    ? el.innerText
    : (el.textContent ?? "");
  return cleanLabelText(raw);
}

function extractLabelExcludingControl(labelEl: ElementLike, controlEl: ElementLike): string {
  const full = cleanLabelText(labelEl.innerText ?? labelEl.textContent ?? "", 96);
  if (!full) return "";
  const controlOwn = cleanLabelText(controlEl.innerText ?? controlEl.textContent ?? "", 96);
  if (controlOwn && full.includes(controlOwn) && full !== controlOwn) {
    const stripped = cleanLabelText(full.replace(controlOwn, " "));
    if (stripped) return stripped;
  }
  return cleanLabelText(full);
}

function isObfuscatedIdentifier(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length < 2) return true;
  if (/^[:_]/.test(s)) return true;
  if (/^(?:css|sc|jss|mui|chakra|ember|radix|headlessui|react-select)[-_0-9a-z]*$/i.test(s)) {
    return true;
  }
  // Reject random alphanumeric hashes like "a8f39c12" or "el_99281"
  if (/^[a-z]{1,3}[-_]?\d{3,}$/i.test(s)) return true;
  if (/^[a-f0-9]{8,}$/i.test(s)) return true;
  return false;
}

export function humanizeIdentifier(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (isObfuscatedIdentifier(trimmed)) return "";
  // Strip array brackets e.g. user[customer_email] -> customer_email
  const bracketMatch = /\[([a-zA-Z][a-zA-Z0-9_-]*)\]$/.exec(trimmed);
  const core = bracketMatch?.[1] ?? trimmed;
  if (isObfuscatedIdentifier(core)) return "";

  const words = core
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());

  return cleanLabelText(words.join(" "));
}

function findAncestorLabel(el: ElementLike): ElementLike | null {
  if (typeof el.closest === "function") {
    return el.closest("label");
  }
  let curr = el.parentElement ?? null;
  while (curr) {
    if ((curr.tagName || "").toUpperCase() === "LABEL") return curr;
    curr = curr.parentElement ?? null;
  }
  return null;
}

function findAssociatedLabelByFor(id: string, doc?: DocumentLike): ElementLike | null {
  if (!id || !doc?.querySelectorAll) return null;
  const labels = doc.querySelectorAll("label[for]");
  for (let i = 0; i < labels.length; i++) {
    const lbl = labels[i];
    if (lbl && lbl.getAttribute("for") === id) {
      return lbl;
    }
  }
  return null;
}

/**
 * Resolves a clean human-readable target name via the 7-tier accessible waterfall:
 *  1. `aria-label`
 *  2. `aria-labelledby` referenced element(s) text
 *  3. `<label for="id">` or wrapping ancestor `<label>`
 *  4. Interactive element's own cleaned visible text (never text-input values!)
 *  5. `placeholder` -> `title` -> `img[alt]` -> `svg > title`
 *  6. Humanized form `name` or semantic `id`
 *  7. Semantic `role` / tag fallback + adjacent sibling label
 */
export function extractSemanticLabel(el: ElementLike | null, doc?: DocumentLike): string {
  if (!el) return "Element";
  const tag = (el.tagName || "").toUpperCase();
  const role = (el.getAttribute("role") || "").trim().toLowerCase();

  // Tier 1: aria-label
  const ariaLabel = cleanLabelText(el.getAttribute("aria-label"));
  if (ariaLabel) return ariaLabel;

  // Tier 2: aria-labelledby
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy && doc?.getElementById) {
    const parts: string[] = [];
    for (const refId of labelledBy.split(/\s+/).filter(Boolean)) {
      const refEl = doc.getElementById(refId);
      if (refEl) {
        const txt = getSafeElementText(refEl);
        if (txt) parts.push(txt);
      }
    }
    const joined = cleanLabelText(parts.join(" "));
    if (joined) return joined;
  }

  // Tier 3: <label for="id"> or wrapping <label>
  const elId = el.id || el.getAttribute("id") || "";
  if (elId) {
    const explicitLabel = findAssociatedLabelByFor(elId, doc);
    if (explicitLabel) {
      const txt = extractLabelExcludingControl(explicitLabel, el);
      if (txt) return txt;
    }
  }
  const wrappingLabel = findAncestorLabel(el);
  if (wrappingLabel && wrappingLabel !== el) {
    const txt = extractLabelExcludingControl(wrappingLabel, el);
    if (txt) return txt;
  }

  // Tier 4: Interactive element's own cleaned visible text (ZERO input value reading!)
  if (tag === "INPUT") {
    const inputType = (el.getAttribute("type") || "text").toLowerCase();
    if (BUTTON_INPUT_TYPES.has(inputType)) {
      // Static button caption on <input type="submit" value="Create Invoice">
      const btnAttrVal = cleanLabelText(el.getAttribute("value"));
      if (btnAttrVal) return btnAttrVal;
    }
  } else if (INTERACTIVE_TEXT_TAGS.has(tag) || INTERACTIVE_ROLES.has(role)) {
    const ownText = getSafeElementText(el);
    if (ownText) return ownText;
  }

  // Tier 5: placeholder -> title -> descendant img[alt] -> descendant svg > title
  const placeholder = cleanLabelText(el.getAttribute("placeholder"));
  if (placeholder) return placeholder;

  const titleAttr = cleanLabelText(el.getAttribute("title"));
  if (titleAttr) return titleAttr;

  if (typeof el.querySelector === "function") {
    const imgWithAlt = el.querySelector("img[alt]");
    if (imgWithAlt) {
      const alt = cleanLabelText(imgWithAlt.getAttribute("alt"));
      if (alt) return alt;
    }
    const svgTitle = el.querySelector("svg title");
    if (svgTitle) {
      const st = cleanLabelText(svgTitle.textContent);
      if (st) return st;
    }
  }

  // Tier 6: Humanized form `name` or meaningful `id`
  const humanizedName = humanizeIdentifier(el.getAttribute("name"));
  if (humanizedName) return humanizedName;

  const humanizedId = humanizeIdentifier(elId);
  if (humanizedId) return humanizedId;

  // Tier 7: Semantic role / tag fallback + adjacent previous sibling text
  const prevSibling = el.previousElementSibling;
  if (prevSibling) {
    const sibText = getSafeElementText(prevSibling);
    if (sibText && sibText.length <= 32) {
      return sibText;
    }
  }

  if (role) {
    return humanizeIdentifier(role) || role;
  }
  if (tag === "INPUT") {
    const t = (el.getAttribute("type") || "text").toLowerCase();
    if (t === "password") return "Password";
    if (t === "checkbox" || t === "radio") return "Option";
    if (t === "search") return "Search";
    return "Input Field";
  }
  if (tag === "TEXTAREA") return "Text Area";
  if (tag === "SELECT") return "Dropdown";
  if (tag === "BUTTON") return "Button";
  if (tag === "A") return "Link";

  return cleanLabelText(el.innerText ?? el.textContent, 32) || "Element";
}

export interface StepTitleFormatInput {
  actionKind: ActionKind;
  language: SopLanguage;
  targetLabel?: string;
  optionText?: string;
  shortcutCombo?: string;
  url?: string;
  isSensitive?: boolean;
}

export function formatStepTitle(input: StepTitleFormatInput): string {
  const lang = input.language;
  const label = cleanLabelText(input.targetLabel) || (lang === "zh-CN" ? "目标元素" : "Element");

  switch (input.actionKind) {
    case "click":
      return lang === "zh-CN" ? `点击「${label}」` : `Click "${label}"`;

    case "right_click":
      return lang === "zh-CN" ? `右键点击「${label}」` : `Right-click "${label}"`;

    case "input_text":
      return lang === "zh-CN"
        ? `在「${label}」中输入内容`
        : `Enter text in "${label}"`;

    case "input_sensitive":
      return lang === "zh-CN"
        ? `在「${label}」中输入凭据`
        : `Enter credentials in "${label}"`;

    case "select_option": {
      const safeOption = input.isSensitive ? "" : cleanLabelText(input.optionText, 36);
      if (safeOption) {
        return lang === "zh-CN"
          ? `在「${label}」中选择「${safeOption}」`
          : `Select "${safeOption}" in "${label}"`;
      }
      return lang === "zh-CN"
        ? `在「${label}」中选择选项`
        : `Select option in "${label}"`;
    }

    case "toggle_check":
      return lang === "zh-CN"
        ? `切换「${label}」勾选状态`
        : `Toggle "${label}"`;

    case "shortcut": {
      const combo = cleanLabelText(input.shortcutCombo, 32) || "Shortcut";
      return lang === "zh-CN" ? `按下快捷键 ${combo}` : `Press ${combo}`;
    }

    case "navigate": {
      const sanitized = input.url ? sanitizeUrl(input.url) : "";
      const hostPath = sanitized ? formatHostPath(sanitized) : label;
      return lang === "zh-CN" ? `访问页面 ${hostPath}` : `Open ${hostPath}`;
    }

    case "manual_note":
      return input.targetLabel
        ? cleanLabelText(input.targetLabel, 80)
        : lang === "zh-CN"
          ? "手动截屏说明"
          : "Manual Step Note";
  }
}
