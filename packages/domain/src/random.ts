export type RandomSource = {
  next(): number;
  integer(min: number, max: number): number;
  pick<T>(values: readonly T[]): T;
};

export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function createRandom(seed: string): RandomSource {
  let state = hashString(seed);
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };

  return {
    next,
    integer(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError("Random integer bounds must be ordered integers");
      }
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(values) {
      if (values.length === 0) throw new RangeError("Cannot pick from an empty list");
      return values[Math.floor(next() * values.length)]!;
    }
  };
}
