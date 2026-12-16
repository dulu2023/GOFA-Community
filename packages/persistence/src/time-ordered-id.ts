import { randomBytes } from "node:crypto";

/** RFC 9562 UUIDv7 for new database identities. The generation-time prefix
 * keeps B-tree writes near hot pages; 74 CSPRNG bits preserve uniqueness.
 * Never rewrite existing, deterministic or caller-supplied identities. */
export function createTimeOrderedId(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
