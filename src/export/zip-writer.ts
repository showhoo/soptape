/**
 * Pure-TypeScript Zero-Dependency PKZIP Builder & Reader (`src/export/zip-writer.ts`).
 *
 * - Precomputed 256-entry IEEE 802.3 CRC32 lookup table
 * - Standard Web `CompressionStream("deflate-raw")` & `DecompressionStream("deflate-raw")`
 *   (supported natively in Node 22+, Firefox 113+, and Chromium 103+)
 * - UTF-8 General Purpose Bit Flag (`bit 11 = 0x0800`) for full CJK & Unicode filename fidelity
 * - Smart STORE (method 0) for pre-compressed PNG/WebP images and DEFLATE (method 8) for XML/MD/JSON
 * - Hardened reader enforcing Zip-Slip rejection (`..`, leading `/`, `\`, control chars, drive `:`)
 *   and streaming decompression caps (`maxEntries = 300`, `maxTotalUncompressedBytes = 150 MB`).
 */

export const DEFAULT_MAX_ZIP_ENTRIES = 300;
export const DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;

export interface ReadZipOptions {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
}

const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const tableIdx = (c ^ (bytes[i] ?? 0)) & 0xff;
    c = (CRC32_TABLE[tableIdx] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export function encodeUtf8(text: string): Uint8Array {
  return utf8Encoder.encode(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

async function runByteTransformStream(
  input: Uint8Array,
  stream: CompressionStream | DecompressionStream,
  maxOutputBytes?: number,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  // Write and close in parallel with reading so large buffers never backpressure-deadlock!
  const writePromise = (async () => {
    try {
      await writer.write(input as unknown as BufferSource);
      await writer.close();
    } catch {
      // Stream may have been cancelled early on maxOutputBytes exceeded
    }
  })();

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (typeof maxOutputBytes === "number" && total > maxOutputBytes) {
        try {
          await reader.cancel("ZIP uncompressed size cap exceeded");
        } catch {
          // ignore
        }
        throw new Error("ZIP archive exceeds maximum allowed uncompressed size");
      }
      chunks.push(value);
    }
  }
  await writePromise;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  return runByteTransformStream(input, new CompressionStream("deflate-raw"));
}

export async function inflateRaw(input: Uint8Array, maxOutputBytes?: number): Promise<Uint8Array> {
  return runByteTransformStream(
    input,
    new DecompressionStream("deflate-raw"),
    maxOutputBytes,
  );
}

export interface ZipEntryInput {
  path: string;
  data: Uint8Array | string;
  /** Force STORE (method 0) without deflate compression. Auto-enabled for .png/.webp/.jpg. */
  store?: boolean;
  mtime?: Date;
}

const PRECOMPRESSED_EXT_RE = /\.(?:png|webp|jpg|jpeg|gif|zip|xpi)$/i;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const UTF8_FLAG = 0x0800;
const SIG_LOCAL_FILE = 0x04034b50;
const SIG_CENTRAL_DIR = 0x02014b50;
const SIG_EOCD = 0x06054b50;

function dateToDos(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Strictly validates an untrusted ZIP entry path against Zip-Slip traversal
 * (`..`, `.`, leading `/`, backslashes `\`, Windows drive `:`, or control chars).
 */
export function validateSafeZipEntryPath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath.startsWith("/") ||
    rawPath.includes("\\") ||
    rawPath.includes(":") ||
    CONTROL_CHAR_RE.test(rawPath)
  ) {
    throw new Error(`Unsafe ZIP entry path: ${rawPath}`);
  }
  const segments = rawPath.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Unsafe ZIP entry path: ${rawPath}`);
  }
  return rawPath;
}

function normalizeZipPathForWrite(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return validateSafeZipEntryPath(normalized);
}

export async function buildZip(entries: readonly ZipEntryInput[]): Promise<Uint8Array> {
  if (entries.length > 65535) {
    throw new Error("ZIP archive exceeds 65535-entry PKZIP limit");
  }

  interface PreparedEntry {
    nameBytes: Uint8Array;
    rawSize: number;
    compBytes: Uint8Array;
    method: number;
    crc: number;
    dosTime: number;
    dosDate: number;
    localOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let localSectionBytes = 0;
  let centralDirBytes = 0;

  for (const item of entries) {
    const safePath = normalizeZipPathForWrite(item.path);
    const nameBytes = encodeUtf8(safePath);
    if (nameBytes.byteLength > 65535) {
      throw new Error("ZIP entry path exceeds 65535 bytes");
    }
    const rawBytes = typeof item.data === "string" ? encodeUtf8(item.data) : item.data;
    const entryCrc = crc32(rawBytes);
    const { dosTime, dosDate } = dateToDos(item.mtime ?? new Date());

    const shouldStore =
      item.store === true ||
      PRECOMPRESSED_EXT_RE.test(safePath) ||
      rawBytes.byteLength < 64;

    let method = 0;
    let compBytes = rawBytes;
    if (!shouldStore) {
      const deflated = await deflateRaw(rawBytes);
      if (deflated.byteLength < rawBytes.byteLength) {
        method = 8;
        compBytes = deflated;
      }
    }

    prepared.push({
      nameBytes,
      rawSize: rawBytes.byteLength,
      compBytes,
      method,
      crc: entryCrc,
      dosTime,
      dosDate,
      localOffset: localSectionBytes,
    });

    localSectionBytes += 30 + nameBytes.byteLength + compBytes.byteLength;
    centralDirBytes += 46 + nameBytes.byteLength;
  }

  const totalSize = localSectionBytes + centralDirBytes + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let cursor = 0;

  // 1. Local File Headers + Payloads
  for (const e of prepared) {
    view.setUint32(cursor, SIG_LOCAL_FILE, true);
    view.setUint16(cursor + 4, 20, true); // Version needed: 2.0
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, e.method, true);
    view.setUint16(cursor + 10, e.dosTime, true);
    view.setUint16(cursor + 12, e.dosDate, true);
    view.setUint32(cursor + 14, e.crc, true);
    view.setUint32(cursor + 18, e.compBytes.byteLength, true);
    view.setUint32(cursor + 22, e.rawSize, true);
    view.setUint16(cursor + 26, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true); // Extra field length
    cursor += 30;

    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;

    out.set(e.compBytes, cursor);
    cursor += e.compBytes.byteLength;
  }

  const centralDirStart = cursor;

  // 2. Central Directory Headers
  for (const e of prepared) {
    view.setUint32(cursor, SIG_CENTRAL_DIR, true);
    view.setUint16(cursor + 4, 20, true); // Version made by
    view.setUint16(cursor + 6, 20, true); // Version needed: 2.0
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, e.method, true);
    view.setUint16(cursor + 12, e.dosTime, true);
    view.setUint16(cursor + 14, e.dosDate, true);
    view.setUint32(cursor + 16, e.crc, true);
    view.setUint32(cursor + 20, e.compBytes.byteLength, true);
    view.setUint32(cursor + 24, e.rawSize, true);
    view.setUint16(cursor + 28, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true); // Extra len
    view.setUint16(cursor + 32, 0, true); // Comment len
    view.setUint16(cursor + 34, 0, true); // Disk number
    view.setUint16(cursor + 36, 0, true); // Internal attrs
    view.setUint32(cursor + 38, 0, true); // External attrs
    view.setUint32(cursor + 42, e.localOffset, true);
    cursor += 46;

    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;
  }

  // 3. End of Central Directory Record (EOCD)
  view.setUint32(cursor, SIG_EOCD, true);
  view.setUint16(cursor + 4, 0, true); // Disk number
  view.setUint16(cursor + 6, 0, true); // Central dir start disk
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralDirBytes, true);
  view.setUint32(cursor + 16, centralDirStart, true);
  view.setUint16(cursor + 20, 0, true); // Comment length

  return out;
}

/**
 * Pure-TS PKZIP reader with CRC32 verification, Zip-Slip path traversal rejection,
 * and strict entry count / streaming uncompressed size caps.
 * Powers `.soptape.zip` offline project import and binary format unit tests.
 */
export async function readZipEntries(
  zipBytes: Uint8Array,
  optionsOrMaxBytes?: number | ReadZipOptions,
): Promise<Map<string, Uint8Array>> {
  const maxEntries =
    typeof optionsOrMaxBytes === "object" && typeof optionsOrMaxBytes.maxEntries === "number"
      ? optionsOrMaxBytes.maxEntries
      : DEFAULT_MAX_ZIP_ENTRIES;

  const maxTotalUncompressedBytes =
    typeof optionsOrMaxBytes === "number"
      ? optionsOrMaxBytes
      : typeof optionsOrMaxBytes === "object" &&
          typeof optionsOrMaxBytes.maxTotalUncompressedBytes === "number"
        ? optionsOrMaxBytes.maxTotalUncompressedBytes
        : DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES;

  if (zipBytes.byteLength < 22) {
    throw new Error("Invalid ZIP archive: smaller than 22-byte EOCD header");
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate EOCD scanning backward from end (max 64KB comment), verifying exact EOCD comment length & CD bounds
  let eocdOffset = -1;
  const minSearch = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minSearch; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      const commentLen = view.getUint16(i + 20, true);
      const cdSize = view.getUint32(i + 12, true);
      const cdOffset = view.getUint32(i + 16, true);
      if (
        i + 22 + commentLen === zipBytes.byteLength &&
        cdOffset <= i &&
        cdOffset + cdSize <= i
      ) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD signature not found");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (entryCount > maxEntries) {
    throw new Error(`ZIP archive exceeds maximum allowed entry count (${entryCount} > ${maxEntries})`);
  }
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const result = new Map<string, Uint8Array>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < entryCount; idx++) {
    if (cursor + 46 > zipBytes.byteLength || view.getUint32(cursor, true) !== SIG_CENTRAL_DIR) {
      throw new Error(`Corrupt Central Directory entry at index ${idx}`);
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & 0x0001) !== 0) {
      throw new Error("Encrypted ZIP entries are not supported");
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > zipBytes.byteLength) {
      throw new Error(`Truncated Central Directory entry at index ${idx}`);
    }

    const rawName = decodeUtf8(zipBytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor = nextCursor;

    // Validate path BEFORE decompressing (even for directory entries, strip single trailing "/" first)
    if (rawName.endsWith("/")) {
      const dirPath = rawName.slice(0, -1);
      if (dirPath) validateSafeZipEntryPath(dirPath);
      continue;
    }
    const safeName = validateSafeZipEntryPath(rawName);

    const remainingBudget = maxTotalUncompressedBytes - totalUncompressed;
    if (uncompSize > remainingBudget) {
      throw new Error("ZIP archive exceeds maximum allowed uncompressed size");
    }

    if (
      localHeaderOffset + 30 > zipBytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== SIG_LOCAL_FILE
    ) {
      throw new Error(`Corrupt Local File Header for ${safeName}`);
    }
    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    if ((localFlags & 0x0001) !== 0) {
      throw new Error("Encrypted ZIP entries are not supported");
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const localNameStart = localHeaderOffset + 30;
    if (localNameStart + localNameLen > zipBytes.byteLength) {
      throw new Error(`Truncated Local File Header filename for ${safeName}`);
    }
    const localRawName = decodeUtf8(
      zipBytes.subarray(localNameStart, localNameStart + localNameLen),
    );
    validateSafeZipEntryPath(localRawName);

    const dataStart = localNameStart + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBytes.byteLength) {
      throw new Error(`Truncated ZIP payload for ${safeName}`);
    }

    const compSlice = zipBytes.subarray(dataStart, dataEnd);
    let rawData: Uint8Array;
    if (method === 0) {
      rawData = new Uint8Array(compSlice);
      if (rawData.byteLength > remainingBudget) {
        throw new Error("ZIP archive exceeds maximum allowed uncompressed size");
      }
    } else if (method === 8) {
      rawData = await inflateRaw(compSlice, remainingBudget);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} on ${safeName}`);
    }

    if (rawData.byteLength !== uncompSize) {
      throw new Error(
        `Size mismatch on ${safeName}: expected ${uncompSize}, got ${rawData.byteLength}`,
      );
    }

    totalUncompressed += rawData.byteLength;

    const actualCrc = crc32(rawData);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `CRC32 mismatch on ${safeName}: expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`,
      );
    }

    result.set(safeName, rawData);
  }

  return result;
}
