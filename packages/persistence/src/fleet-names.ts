import { randomInt } from "node:crypto";
import { ORIGINAL_CARRIER_NAMES } from "@gofa/content/carrier-names";

function nameKey(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

/**
 * Call while holding the owner's existing command lock, then persist the names
 * in that same transaction. Include destroyed fleets in existingNames so names
 * remain distinguishable across the player's history as well as this batch.
 */
export function allocateFleetNames(
  existingNames: Iterable<string>,
  quantity: number,
  chooseIndex: (upperBound: number) => number = randomInt
): string[] {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError("Fleet name quantity must be a non-negative safe integer");
  }
  const used = new Set(Array.from(existingNames, nameKey));
  const assigned: string[] = [];
  let generation = 1;
  let available: string[] = [];
  while (assigned.length < quantity) {
    if (available.length === 0) {
      // Exhaust the unsuffixed vocabulary before considering the next numbered
      // generation. A bounded candidate list avoids repeated random collisions.
      available = ORIGINAL_CARRIER_NAMES
        .map((name) => generation === 1 ? name : `${name} ${generation}`)
        .filter((name) => !used.has(nameKey(name)));
      generation += 1;
      if (available.length === 0) continue;
    }
    const index = chooseIndex(available.length);
    if (!Number.isInteger(index) || index < 0 || index >= available.length) {
      throw new RangeError("Fleet name index is outside the available vocabulary");
    }
    const [name] = available.splice(index, 1);
    assigned.push(name!);
    used.add(nameKey(name!));
  }
  return assigned;
}
