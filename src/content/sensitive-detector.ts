/**
 * Capture-Time Privacy Shield (`sensitive-detector.ts`).
 *
 * 1. Auto-DOM Shield: Detects visible password fields, credit card autocomplete inputs,
 *    `[data-sensitive]`, and secret/token/key named inputs.
 * 2. Optional Visible PII Text Scanner: Walks visible DOM text nodes and uses
 *    `Range.getClientRects()` to locate bounding boxes of emails, Luhn-valid credit cards,
 *    and secret tokens (`sk-*`, `ghp_*`, `AKIA*`, JWTs) normalized to `0..1` viewport coords.
 */
import type { NormalizedRect, RedactionBox, RedactionStyle } from "../storage/schema.js";
import type { ElementLike } from "./semantic-label.js";

const SENSITIVE_AUTOCOMPLETE_RE =
  /(?:^|\s)(?:current-password|new-password|one-time-code|cc-name|cc-given-name|cc-additional-name|cc-family-name|cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type)(?:$|\s)/i;

const SENSITIVE_ATTR_TOKEN_RE =
  /(?:^|[^a-z0-9])(?:password|passwd|pwd|passcode|secret|client[_-]?secret|api[_-]?key|apikey|api[_-]?token|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|bearer|jwt|credit[_-]?card|card[_-]?number|cardnum|cvv|cvc|csc|ssn|social[_-]?security|tax[_-]?id|pin|pin[_-]?code|otp)(?:$|[^a-z0-9])/i;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g;

const SECRET_TOKEN_RE =
  /\b(?:sk-(?:live|test|proj)?-?[A-Za-z0-9_-]{16,}|rk_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

/**
 * Visible HTTP Authorization & API Key header credentials (`Bearer <token>`, `Basic <base64>`,
 * `x-api-key: <token>`). Case-sensitive character classes (NO `/i` flag!) reject plain
 * Titlecase prose like "Bearer Authentication" or "Basic Configuration" by requiring
 * credential entropy (digits, symbols, `=`, or internal mixed case `[a-z][A-Z]`).
 */
const AUTH_CREDENTIAL_RE =
  /\b(?:(?:Bearer|BEARER)\s+(?=[A-Za-z0-9._~+/-]{12,}=*(?:$|[^A-Za-z0-9._~+/-]))(?![A-Z]?[a-z]+\b)[A-Za-z0-9._~+/-]{12,}=*|(?:Basic|BASIC)\s+(?=[A-Za-z0-9+/]{12,}={0,2}(?:$|[^A-Za-z0-9+/=]))(?=[A-Za-z0-9+/=]*(?:[0-9+/=]|[a-z][A-Z]))[A-Za-z0-9+/]{12,}={0,2}|(?:[Xx]-[Aa][Pp][Ii]-[Kk][Ee][Yy]|[Aa][Pp][Ii][_-]?[Kk][Ee][Yy])\s*[:=]\s*["']?(?![A-Z]?[a-z]+["']?(?:$|\s))[A-Za-z0-9._~+/-]{12,}["']?)/g;

const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;

export function passesLuhn(raw: string): boolean {
  const digits = raw.replace(/\D+/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  // Reject trivial all-identical digits like 0000000000000000
  if (/^(\d)\1+$/.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function isSensitiveElement(
  el: ElementLike | null,
): { sensitive: boolean; reason?: string } {
  if (!el) return { sensitive: false };
  const tag = (el.tagName || "").toUpperCase();

  // 1. Explicit data attributes on any element
  for (const attr of ["data-sensitive", "data-private", "data-redact", "data-soptape-redact"]) {
    const val = el.getAttribute(attr);
    if (val !== null && val !== "false" && val !== "0") {
      return { sensitive: true, reason: "data-sensitive" };
    }
  }

  // 2. Password input
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") || "text").trim().toLowerCase();
    if (type === "password") {
      return { sensitive: true, reason: "password" };
    }
    if (type === "hidden" || type === "submit" || type === "button" || type === "reset") {
      return { sensitive: false };
    }
  }

  // 3. Sensitive autocomplete tokens (cc-*, *-password, one-time-code)
  const autocomplete = el.getAttribute("autocomplete") || "";
  if (autocomplete && SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) {
    return { sensitive: true, reason: autocomplete.trim().split(/\s+/).pop() || "autocomplete" };
  }

  // 4. Form control attribute names / labels matching secret / credential / card keywords
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    const probeFields = [
      el.getAttribute("name"),
      el.id || el.getAttribute("id"),
      el.getAttribute("aria-label"),
      el.getAttribute("placeholder"),
    ];
    for (const field of probeFields) {
      if (!field) continue;
      const normalizedField = field.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
      if (SENSITIVE_ATTR_TOKEN_RE.test(normalizedField)) {
        return { sensitive: true, reason: "sensitive-field" };
      }
    }
  }

  return { sensitive: false };
}

export interface PiiTextMatch {
  start: number;
  end: number;
  reason: "email" | "api-token" | "cc-number";
}

export function findSensitivePiiMatches(text: string): PiiTextMatch[] {
  if (!text || text.length < 6) return [];
  const rawMatches: PiiTextMatch[] = [];

  EMAIL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EMAIL_RE.exec(text)) !== null) {
    rawMatches.push({ start: m.index, end: m.index + m[0].length, reason: "email" });
  }

  AUTH_CREDENTIAL_RE.lastIndex = 0;
  while ((m = AUTH_CREDENTIAL_RE.exec(text)) !== null) {
    rawMatches.push({ start: m.index, end: m.index + m[0].length, reason: "api-token" });
  }

  SECRET_TOKEN_RE.lastIndex = 0;
  while ((m = SECRET_TOKEN_RE.exec(text)) !== null) {
    rawMatches.push({ start: m.index, end: m.index + m[0].length, reason: "api-token" });
  }

  CARD_CANDIDATE_RE.lastIndex = 0;
  while ((m = CARD_CANDIDATE_RE.exec(text)) !== null) {
    const candidate = m[0].trim();
    if (passesLuhn(candidate)) {
      rawMatches.push({ start: m.index, end: m.index + m[0].length, reason: "cc-number" });
    }
  }

  if (rawMatches.length <= 1) return rawMatches;

  // Sort by start ascending (longer match first on ties) and merge overlapping spans
  rawMatches.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: PiiTextMatch[] = [];
  for (const item of rawMatches) {
    const prev = merged.at(-1);
    if (prev && item.start < prev.end) {
      if (item.end > prev.end) {
        prev.end = item.end;
      }
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

export function normalizeViewportRect(
  rect: { left: number; top: number; width: number; height: number },
  viewportWidth: number,
  viewportHeight: number,
): NormalizedRect | null {
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(viewportWidth, rect.left + rect.width);
  const bottom = Math.min(viewportHeight, rect.top + rect.height);

  const wPx = right - left;
  const hPx = bottom - top;
  if (wPx <= 2 || hPx <= 2) return null;

  return {
    x: Math.max(0, Math.min(1, left / viewportWidth)),
    y: Math.max(0, Math.min(1, top / viewportHeight)),
    w: Math.max(0.001, Math.min(1 - left / viewportWidth, wPx / viewportWidth)),
    h: Math.max(0.001, Math.min(1 - top / viewportHeight, hPx / viewportHeight)),
  };
}

function rectsSubstantiallyOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
  const inter = ix * iy;
  if (inter <= 0) return false;
  const minArea = Math.min(a.w * a.h, b.w * b.h);
  return minArea > 0 && inter / minArea >= 0.82;
}

function isDomElementVisible(el: Element, win: Window): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 2 || rect.height <= 2) return false;
  if (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= win.innerHeight ||
    rect.left >= win.innerWidth
  ) {
    return false;
  }
  const style = win.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse" ||
    Number.parseFloat(style.opacity || "1") === 0
  ) {
    return false;
  }
  return true;
}

export interface DetectSensitiveOptions {
  autoRedact: boolean;
  piiScan: boolean;
  defaultStyle: RedactionStyle;
  maxTextNodes?: number;
}

export function detectSensitiveRects(
  doc: Document,
  viewportWidth: number,
  viewportHeight: number,
  options: DetectSensitiveOptions,
): RedactionBox[] {
  if (!options.autoRedact) return [];
  const win = doc.defaultView;
  if (!win) return [];

  const results: RedactionBox[] = [];
  const pushBox = (
    norm: NormalizedRect | null,
    source: "auto-dom" | "auto-regex",
    reason: string,
  ) => {
    if (!norm) return;
    for (const existing of results) {
      if (rectsSubstantiallyOverlap(existing.rect, norm)) {
        return;
      }
    }
    results.push({
      id: crypto.randomUUID(),
      rect: norm,
      style: options.defaultStyle,
      source,
      reason,
    });
  };

  // Pass 1: Sensitive DOM inputs & data-sensitive elements
  const selector =
    "input, textarea, select, [data-sensitive], [data-private], [data-redact], [data-soptape-redact], [autocomplete]";
  const candidates = doc.querySelectorAll(selector);
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (!el || el.closest("[data-soptape-ignore]")) continue;
    const check = isSensitiveElement(el);
    if (!check.sensitive) continue;
    if (!isDomElementVisible(el, win)) continue;
    const norm = normalizeViewportRect(el.getBoundingClientRect(), viewportWidth, viewportHeight);
    pushBox(norm, "auto-dom", check.reason ?? "sensitive");
  }

  // Pass 2: Optional visible PII text scanner via TreeWalker + Range.getClientRects()
  if (options.piiScan && doc.body && typeof doc.createTreeWalker === "function") {
    const maxNodes = options.maxTextNodes ?? 1500;
    const skippedTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "TEXTAREA"]);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);

    let visited = 0;
    let node: Node | null = walker.nextNode();
    while (node && visited < maxNodes) {
      visited++;
      const textNode = node as Text;
      const parent = textNode.parentElement;
      if (
        parent &&
        !skippedTags.has(parent.tagName.toUpperCase()) &&
        !parent.closest("[data-soptape-ignore]")
      ) {
        const val = textNode.nodeValue || "";
        if (val.trim().length >= 6) {
          const matches = findSensitivePiiMatches(val);
          if (matches.length > 0 && isDomElementVisible(parent, win)) {
            for (const match of matches) {
              try {
                const range = doc.createRange();
                range.setStart(textNode, match.start);
                range.setEnd(textNode, match.end);
                const clientRects = range.getClientRects();
                for (let rIdx = 0; rIdx < clientRects.length; rIdx++) {
                  const cr = clientRects[rIdx];
                  if (cr) {
                    const norm = normalizeViewportRect(cr, viewportWidth, viewportHeight);
                    pushBox(norm, "auto-regex", match.reason);
                  }
                }
              } catch {
                // Ignore transient DOM range errors
              }
            }
          }
        }
      }
      node = walker.nextNode();
    }
  }

  return results;
}
