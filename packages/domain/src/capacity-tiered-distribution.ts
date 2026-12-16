export type CapacityTierItem = Readonly<{
  id: string;
  capacity: number;
}>;

export type CapacityTieredAllocation<Key extends string> = Readonly<{
  targetsById: ReadonlyMap<string, Record<Key, number>>;
  remaining: Record<Key, number>;
}>;

function assertCount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

function emptyCounts<Key extends string>(keys: readonly Key[]): Record<Key, number> {
  return Object.fromEntries(keys.map(key => [key, 0])) as Record<Key, number>;
}

function allocateFairKeyQuotas<Key extends string>(
  keys: readonly Key[],
  remaining: Readonly<Record<Key, number>>,
  slots: number
): Record<Key, number> {
  const quotas = emptyCounts(keys);
  if (slots === 0 || keys.length === 0) return quotas;

  let lower = 0;
  let upper = Math.max(...keys.map(key => remaining[key]));
  while (lower < upper) {
    const candidate = Math.ceil((lower + upper) / 2);
    const used = keys.reduce((sum, key) => sum + Math.min(remaining[key], candidate), 0);
    if (used <= slots) lower = candidate;
    else upper = candidate - 1;
  }
  for (const key of keys) quotas[key] = Math.min(remaining[key], lower);

  let unassigned = slots - keys.reduce((sum, key) => sum + quotas[key], 0);
  for (const key of keys) {
    if (unassigned === 0) break;
    if (quotas[key] < remaining[key]) {
      quotas[key] += 1;
      unassigned -= 1;
    }
  }
  return quotas;
}

/**
 * Assigns aggregate unit counts to descending capacity tiers. A higher tier is
 * exhausted before the next tier is used, while equal-capacity items receive
 * the same composition up to deterministic one-unit remainders.
 */
export function allocateCapacityTieredTotals<Key extends string>(input: Readonly<{
  items: readonly CapacityTierItem[];
  keys: readonly Key[];
  totals: Readonly<Record<Key, number>>;
}>): CapacityTieredAllocation<Key> {
  if (new Set(input.keys).size !== input.keys.length) {
    throw new RangeError("Allocation keys must be unique");
  }

  const ordered = [...input.items].sort((left, right) =>
    right.capacity - left.capacity || left.id.localeCompare(right.id));
  if (new Set(ordered.map(item => item.id)).size !== ordered.length) {
    throw new RangeError("Allocation item ids must be unique");
  }
  for (const item of ordered) assertCount(item.capacity, `Capacity for ${item.id}`);

  const remaining = Object.fromEntries(input.keys.map(key => {
    const count = input.totals[key] ?? 0;
    assertCount(count, `Total for ${key}`);
    return [key, count];
  })) as Record<Key, number>;
  const targetsById = new Map(ordered.map(item => [item.id, emptyCounts(input.keys)]));

  for (let start = 0; start < ordered.length;) {
    const capacity = ordered[start]!.capacity;
    let end = start + 1;
    while (end < ordered.length && ordered[end]!.capacity === capacity) end += 1;
    const tier = ordered.slice(start, end);
    const remainingTotal = input.keys.reduce((sum, key) => sum + remaining[key], 0);
    const tierSlots = Math.min(remainingTotal, capacity * tier.length);
    const quotas = allocateFairKeyQuotas(input.keys, remaining, tierSlots);

    let remainderOffset = 0;
    for (const key of input.keys) {
      const base = Math.floor(quotas[key] / tier.length);
      const extra = quotas[key] % tier.length;
      for (const item of tier) targetsById.get(item.id)![key] = base;
      for (let index = 0; index < extra; index += 1) {
        const item = tier[(remainderOffset + index) % tier.length]!;
        targetsById.get(item.id)![key] += 1;
      }
      remainderOffset = (remainderOffset + extra) % tier.length;
      remaining[key] -= quotas[key];
    }
    start = end;
  }

  return { targetsById, remaining };
}
