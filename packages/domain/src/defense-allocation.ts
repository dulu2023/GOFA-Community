export type DefenseSource = {
  id: string;
  units: Readonly<Record<string, number>>;
};

export function allocateSurvivors(
  sources: readonly DefenseSource[],
  aggregateAfter: Readonly<Record<string, number>>
): Map<string, Record<string, number>> {
  const orderedSources = [...sources].sort((left, right) => left.id.localeCompare(right.id));
  const result = new Map(
    orderedSources.map((source) => [source.id, {} as Record<string, number>])
  );

  for (const unitType of Object.keys(aggregateAfter)) {
    const survivors = aggregateAfter[unitType] ?? 0;
    const totalBefore = orderedSources.reduce(
      (total, source) => total + (source.units[unitType] ?? 0),
      0
    );
    if (!Number.isInteger(survivors) || survivors < 0 || survivors > totalBefore) {
      throw new RangeError("Aggregate survivors cannot exceed defense source count");
    }

    const shares = orderedSources.map((source) => {
      const sourceBefore = source.units[unitType] ?? 0;
      const exact = totalBefore === 0 ? 0 : sourceBefore / totalBefore * survivors;
      return {
        id: source.id,
        before: sourceBefore,
        allocated: Math.floor(exact),
        remainder: exact - Math.floor(exact)
      };
    });
    let remaining = survivors - shares.reduce((sum, share) => sum + share.allocated, 0);
    const remainderOrder = [...shares].sort(
      (left, right) => right.remainder - left.remainder || left.id.localeCompare(right.id)
    );
    for (const share of remainderOrder) {
      if (remaining === 0) break;
      if (share.allocated < share.before) {
        share.allocated += 1;
        remaining -= 1;
      }
    }
    if (remaining !== 0) throw new Error("Unable to allocate all defense survivors");

    for (const share of shares) result.get(share.id)![unitType] = share.allocated;
  }
  return result;
}
