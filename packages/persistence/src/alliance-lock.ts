import {sql} from 'drizzle-orm';
import type {Database} from './db.js';
type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
/** Acquire before command/row locks at the outermost military entry. */
export async function lockAllianceGovernanceShared(tx:Tx){await tx.execute(sql`select pg_advisory_xact_lock_shared(1196379201)`);}
