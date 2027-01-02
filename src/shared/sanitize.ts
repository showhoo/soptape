/**
 * URL query/hash token sanitizer, strict HTML/XML entity escapers,
 * filename slugger, and pure-TS Base64 <-> Blob/Uint8Array converters (zero fetch()).
 */

const EXACT_SENSITIVE_PARAM_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "csrf_token",
  "api_key",
  "apikey",
  "key",
  "code",
  "auth_code",
  "secret",
  "client_secret",
  "jwt",
  "session",
  "session_id",
  "sessionid",
  "phpsessid",
  "jsessionid",
  "sig",
  "signature",
  "x-amz-signature",
  "x-amz-security-token",
  "x-amz-credential",
  "auth",
  "authorization",
  "password",
  "passwd",
  "pwd",
  "otp",
  "nonce",
  "ticket",
]);

const SENSITIVE_PARAM_SUFFIXES = [
  "_token",
  "-token",
  "_key",
  "-key",
  "_secret",
  "-secret",
  "_code",
  "-code",
  "_sig",
  "-sig",
  "_auth",
  "-auth",
  "_password",
  "-password",
  "_session",
  "-session",
  "_jwt",
  "-jwt",
];

const SENSITIVE_HASH_PATTERN =
  /(?:token|access_token|id_token|api_key|apikey|key|code|secret|jwt|session|sig|auth|password|passwd|pwd|sk-|ghp_|akia)/i;

export function isSensitiveParamKey(rawKey: string): boolean {
  const k = rawKey.trim().toLowerCase();
  if (!k) return false;
  if (EXACT_SENSITIVE_PARAM_KEYS.has(k)) return true;
  for (const suffix of SENSITIVE_PARAM_SUFFIXES) {
    if (k.endsWith(suffix)) return true;
  }
  return false;
}

/**
 * Strips sensitive URL query parameters (`token`, `access_token`, `api_key`, `key`,
 * `code`, `secret`, `jwt`, `session`, `sig`, `auth`, `password`) -> `[REDACTED]`,
 * removes embedded HTTP basic-auth credentials, and strips sensitive URL hashes.
 */
export function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Fallback regex scrub for partial/relative URLs
    return trimmed.replace(
      /([?&])(token|access_token|refresh_token|api_key|apikey|key|code|secret|jwt|session|sig|auth|password)=([^&#]*)/gi,
      "$1$2=[REDACTED]",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `${parsed.protocol}${parsed.pathname || ""}`;
  }

  // Strip basic auth credentials if present
  parsed.username = "";
  parsed.password = "";

  // Rebuild query string so `[REDACTED]` stays literal and readable
  const entries = Array.from(parsed.searchParams.entries());
  let rebuiltQuery = "";
  if (entries.length > 0) {
    const parts = entries.map(([k, v]) => {
      const encodedKey = encodeURIComponent(k);
      if (isSensitiveParamKey(k)) {
        return `${encodedKey}=[REDACTED]`;
      }
      return `${encodedKey}=${encodeURIComponent(v)}`;
    });
    rebuiltQuery = `?${parts.join("&")}`;
  }

  // Strip hash fragment if it contains sensitive keywords or OAuth-style key=value pairs
  let safeHash = parsed.hash;
  if (safeHash && (SENSITIVE_HASH_PATTERN.test(safeHash) || safeHash.includes("="))) {
    safeHash = "";
  }

  return `${parsed.origin}${parsed.pathname}${rebuiltQuery}${safeHash}`;
}

export function formatHostPath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "http:" || u.protocol === "https:") {
      const cleanPath = u.pathname === "/" ? "" : u.pathname;
      return `${u.host}${cleanPath}` || u.host;
    }
    return u.protocol.replace(/:$/, "");
  } catch {
    return rawUrl.slice(0, 64);
  }
}

/** Strict HTML5 entity escaper for text and double/single-quoted attributes (also strips NUL & illegal C0 controls). */
export function escapeHtml(input: string): string {
  if (!input) return "";
  return stripInvalidXml10Chars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const MAX_VALID_DATE_MS = 8.64e15;

/** Formats a timestamp as ISO-8601, safely falling back to current time on NaN / out-of-range values. */
export function formatSafeIsoTimestamp(ts?: number): string {
  const valid =
    typeof ts === "number" &&
    Number.isFinite(ts) &&
    ts >= 0 &&
    ts <= MAX_VALID_DATE_MS
      ? ts
      : Date.now();
  const d = new Date(valid);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/**
 * Strips characters forbidden by the W3C XML 1.0 (Fifth Edition) `Char` production:
 * - C0 control chars except TAB (\x09), LF (\x0A), CR (\x0D)
 * - Unpaired UTF-16 high/low surrogates (while preserving valid astral emoji surrogate pairs!)
 * - Unicode non-characters \uFFFE and \uFFFF
 */
export function stripInvalidXml10Chars(input: string): string {
  if (!input) return "";
  return String(input)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
}

/**
 * Strict XML 1.0 escaper for OOXML (.docx).
 * Strips illegal XML 1.0 control chars, non-characters, and lone UTF-16 surrogates
 * (preserving valid emoji pairs) before escaping `& < > " '`.
 */
export function escapeXml(input: string): string {
  if (!input) return "";
  return stripInvalidXml10Chars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function slugifyFilename(title: string, fallback = "sop-guide"): string {
  const cleaned = String(title || "")
    .trim()
    // Keep letters (including CJK), numbers, spaces, hyphens, underscores
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64");
    return new Uint8Array(buf);
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) {
    throw new Error("Invalid data URL");
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;,]+)/i.exec(header);
  const mime = mimeMatch?.[1] || "application/octet-stream";
  const isBase64 = /;base64/i.test(header);
  if (isBase64) {
    const bytes = base64ToBytes(body);
    return new Blob([bytes as unknown as BlobPart], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

export async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  const ab = await blob.arrayBuffer();
  return new Uint8Array(ab);
}

export function uint8ArrayToDataUrl(bytes: Uint8Array, mime = "image/png"): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = await blobToUint8Array(blob);
  return uint8ArrayToDataUrl(bytes, blob.type || "image/png");
}
