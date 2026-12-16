import { stableJson, type StaticSectorSnapshot } from "@gofa/contracts";

export type IntegrityCheckOptions = {
  requireHash?: boolean;
};

function withoutContentHash(value: StaticSectorSnapshot): Omit<StaticSectorSnapshot, "contentHash"> {
  const { contentHash: _contentHash, ...payload } = value;
  void _contentHash;
  return payload;
}

export async function sha256Hex(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("WEB_CRYPTO_UNAVAILABLE");
  const bytes = new TextEncoder().encode(stableJson(value));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyContentHash(
  value: unknown,
  expectedHash: string | undefined,
  options: IntegrityCheckOptions = {}
): Promise<boolean> {
  if (!expectedHash) return options.requireHash !== true;
  return (await sha256Hex(value)) === expectedHash;
}

export function staticSectorHashPayload(snapshot: StaticSectorSnapshot): Omit<StaticSectorSnapshot, "contentHash"> {
  return withoutContentHash(snapshot);
}

export async function verifyStaticSectorIntegrity(
  snapshot: StaticSectorSnapshot,
  options: IntegrityCheckOptions = {}
): Promise<boolean> {
  return verifyContentHash(withoutContentHash(snapshot), snapshot.contentHash, options);
}
