/** Keep new commands near each other in receipt indexes. The caller owns
 * this key for the entire retry lifetime, exactly as with random UUID keys. */
export function createCommandKey(): string {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time}-${globalThis.crypto.randomUUID()}`;
}
