import { sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { compressReceiptText, decompressReceiptText, isCompressedReceipt } from "./receipt-codec.js";

export type ReceiptCompactionResult = {
  scanned: number; compacted: number; savedBytes: number; done: boolean; busy: boolean;
};

/** One short transaction; its checkpoint commits atomically with the rewritten rows. */
export async function compactCommandReceiptBatch(db: Database, now: Date, requestedLimit = 25): Promise<ReceiptCompactionResult> {
  const timestamp = now.toISOString();
  const limit = Number.isFinite(requestedLimit) ? Math.max(10, Math.min(250, Math.floor(requestedLimit))) : 25;
  return db.orm.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '100ms'`);
    await tx.execute(sql`set local statement_timeout = '3s'`);
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended('gofa:receipt-compaction:1', 0)) as acquired`
    );
    const empty = { scanned: 0, compacted: 0, savedBytes: 0, done: false, busy: false };
    if (!lock?.acquired) return { ...empty, busy: true };
    await tx.execute(sql`insert into receipt_compaction_state(id, next_pass_at)
      values ('v1', ${timestamp}::timestamptz) on conflict do nothing`);
    const [state] = await tx.execute<{ after_key: string | null; due: boolean }>(sql`
      select after_key, next_pass_at <= ${timestamp}::timestamptz as due from receipt_compaction_state where id = 'v1' for update
    `);
    if (!state?.due) return { ...empty, done: true };
    // Lock before reading response; a timeout rolls back without advancing the cursor.
    // No SKIP LOCKED: it would silently skip receipts for the rest of the pass.
    const selected = await tx.execute<{
      idempotency_key: string; response_version: string; response_text: string; old_bytes: number; cold: boolean;
    }>(sql`
      select idempotency_key, response_version, response::text as response_text,
        pg_column_size(response) as old_bytes, created_at < ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz as cold
      from processed_commands
      where ${state.after_key === null ? sql`true` : sql`idempotency_key > ${state.after_key}`}
      order by idempotency_key limit ${limit} for update
    `);
    // Bound CPU work too, not just row count. Unprocessed keys remain ahead of
    // the committed cursor and are picked up by the next batch.
    let textBytes = 0;
    const rows = [] as typeof selected[number][];
    for (const row of selected) {
      const size = Buffer.byteLength(row.response_text, 'utf8');
      if (rows.length > 0 && textBytes + size > 2 * 1024 * 1024) break;
      rows.push(row); textBytes += size;
    }
    if (rows.length === 0) {
      await tx.execute(sql`update receipt_compaction_state set after_key = null,
        next_pass_at = ${new Date(now.getTime() + 86_400_000).toISOString()}::timestamptz,
        last_completed_at = ${timestamp}::timestamptz, updated_at = ${timestamp}::timestamptz
        where id = 'v1'`);
      return { ...empty, done: true };
    }
    let updates: Array<{ key: string; encoded: string; text: string; oldBytes: number }> = [];
    for (const row of rows) {
      // Incident SQL tools read ops receipts with JSON operators; preserve their representation.
      if (!row.cold || row.idempotency_key.startsWith('ops:') || row.response_version.startsWith('ops-')) continue;
      const value = JSON.parse(row.response_text) as Record<string, unknown>;
      if (isCompressedReceipt(value)) { decompressReceiptText(value); continue; }
      const encoded = compressReceiptText(row.response_text);
      if (encoded !== null) {
        if (decompressReceiptText(JSON.parse(encoded)) !== row.response_text) throw new Error("Receipt compaction mismatch");
        updates.push({ key: row.idempotency_key, encoded, text: row.response_text, oldBytes: row.old_bytes });
      }
    }
    let savedBytes = 0;
    if (updates.length > 0) {
      // Large historic JSONB may already be compressed by TOAST. Require an actual
      // stored-column saving too; text compression ratio alone would grow some rows.
      const sizes = sql.join(updates.map((row) => sql`(${row.key}::text, ${row.encoded}::jsonb, ${row.oldBytes}::int)`), sql`, `);
      const beneficial = await tx.execute<{ id: string }>(sql`
        select id from (values ${sizes}) as v(id, encoded, old_bytes)
        where pg_column_size(encoded) <= old_bytes * 0.85
      `);
      const keys = new Set(beneficial.map((row) => row.id));
      updates = updates.filter((row) => keys.has(row.key));
    }
    if (updates.length > 0) {
      // PostgreSQL verifies JSONB equality too, including numbers outside JS safe-integer range.
      const values = sql.join(updates.map((row) => sql`(${row.key}::text, ${row.encoded}::jsonb, ${row.text}::jsonb)`), sql`, `);
      const changed = await tx.execute<{ idempotency_key: string; new_bytes: number }>(sql`
        update processed_commands p set response = v.encoded
        from (values ${values}) as v(id, encoded, original)
        where p.idempotency_key = v.id and p.response = v.original
        returning p.idempotency_key, pg_column_size(p.response) as new_bytes
      `);
      if (changed.length !== updates.length) throw new Error("Receipt compaction row count mismatch");
      const oldBytes = new Map(updates.map((row) => [row.key, row.oldBytes]));
      savedBytes = changed.reduce((sum, row) => sum + (oldBytes.get(row.idempotency_key) ?? 0) - row.new_bytes, 0);
    }
    await tx.execute(sql`update receipt_compaction_state set after_key = ${rows.at(-1)!.idempotency_key},
      scanned = scanned + ${rows.length}, compacted = compacted + ${updates.length},
      saved_bytes = saved_bytes + ${savedBytes}, updated_at = ${timestamp}::timestamptz where id = 'v1'`);
    return { ...empty, scanned: rows.length, compacted: updates.length, savedBytes };
  });
}

/** Object sizes are allocated DB space, not filesystem usage (which also includes WAL). */
export async function databaseStorageMetrics(db: Database) {
  const [row] = await db.orm.execute<{ database_bytes: string; receipts_bytes: string; outbox_bytes: string }>(sql`
    select pg_database_size(current_database())::text as database_bytes,
      pg_total_relation_size('processed_commands')::text as receipts_bytes,
      pg_total_relation_size('outbox_events')::text as outbox_bytes
  `);
  if (!row) throw new Error("Missing database storage metrics");
  return { databaseBytes: Number(row.database_bytes), receiptsBytes: Number(row.receipts_bytes), outboxBytes: Number(row.outbox_bytes) };
}
