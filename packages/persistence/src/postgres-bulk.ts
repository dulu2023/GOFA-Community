import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * PostgreSQL rejects a statement with more than 65,535 bind parameters.
 * Keep a margin for fixed statement parameters and driver-added values.
 */
export const POSTGRES_SAFE_BIND_PARAMETER_BUDGET = 60_000;

export function chunksByBindBudget<T>(
  items: readonly T[],
  parametersPerItem: number,
  maximumItems = Number.POSITIVE_INFINITY
): T[][] {
  if (!Number.isInteger(parametersPerItem) || parametersPerItem < 1) {
    throw new RangeError("parametersPerItem must be a positive integer");
  }
  const size = Math.max(1, Math.min(
    maximumItems,
    Math.floor(POSTGRES_SAFE_BIND_PARAMETER_BUDGET / parametersPerItem)
  ));
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

/** Bind an arbitrary number of text values as one PostgreSQL array parameter. */
export function textArrayIncludes(column: SQLWrapper, values: readonly string[]): SQL {
  return values.length === 0
    ? sql`false`
    : sql`${column} = any(${sql.param([...values])}::text[])`;
}

/** Test a JSONB string array against one PostgreSQL text-array parameter. */
export function jsonbTextArrayOverlaps(column: SQLWrapper, values: readonly string[]): SQL {
  return values.length === 0
    ? sql`false`
    : sql`${column} ?| ${sql.param([...values])}::text[]`;
}

export function textArrayParameter(values: readonly string[]) {
  return sql.param([...values]);
}
