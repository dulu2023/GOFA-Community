import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { customType } from "drizzle-orm/pg-core";

const MARKER = "$gofaReceipt";
const FORMAT = "deflate-raw/1";
const MAX_BYTES = 16 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid stored command receipt");
  }
  return value as Record<string, unknown>;
}

export function isCompressedReceipt(value: Record<string, unknown>): boolean {
  return Object.hasOwn(value, MARKER);
}

/** Returns the exact original JSON text, including PostgreSQL numeric precision. */
export function decompressReceiptText(value: Record<string, unknown>): string {
  if (value[MARKER] !== FORMAT || Object.keys(value).sort().join(",") !== "$gofaReceipt,data,sha256,size"
    || !Number.isSafeInteger(value.size) || (value.size as number) < 2 || (value.size as number) > MAX_BYTES
    || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256)
    || typeof value.data !== "string" || value.data.length > MAX_BYTES * 2
    || value.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value.data)) {
    throw new Error("Unsupported or corrupt command receipt encoding");
  }
  const compressed = Buffer.from(value.data, "base64");
  if (compressed.toString("base64") !== value.data) throw new Error("Invalid receipt base64");
  const bytes = inflateRawSync(compressed, { maxOutputLength: value.size as number });
  if (bytes.length !== value.size || createHash("sha256").update(bytes).digest("hex") !== value.sha256) {
    throw new Error("Command receipt checksum mismatch");
  }
  return bytes.toString("utf8");
}

export function decodeReceipt(value: unknown): Record<string, unknown> {
  const stored = object(typeof value === "string" ? JSON.parse(value) : value);
  return isCompressedReceipt(stored) ? object(JSON.parse(decompressReceiptText(stored))) : stored;
}

/** Backfills pass response::text directly; never round-trip historic numbers through JS. */
export function compressReceiptText(text: string): string | null {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length < 768 || bytes.length > MAX_BYTES) return null;
  const data = deflateRawSync(bytes, { level: 3 }).toString("base64");
  const encoded = JSON.stringify({
    [MARKER]: FORMAT, data, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length
  });
  // Include envelope and base64 costs, not just the compressed binary length.
  return Buffer.byteLength(encoded, "utf8") <= bytes.length * 0.75 ? encoded : null;
}

/** SQL remains JSONB; every ORM reader supports both storage representations. */
export const receiptJsonb = customType<{ data: Record<string, unknown>; driverData: string }>({
  dataType: () => "jsonb",
  fromDriver: decodeReceipt,
  toDriver(value) {
    if (isCompressedReceipt(value)) throw new Error("Reserved command receipt field");
    const text = JSON.stringify(value);
    return process.env.GOFA_RECEIPT_COMPRESSION_WRITE === "true" ? compressReceiptText(text) ?? text : text;
  }
});
