import { randomUUID } from "node:crypto";
import { argon2id, hash } from "argon2";
import type { Database } from "./db.js";
import { invites } from "./schema.js";

const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

export function inviteSelectorFromCode(code: string): string | null {
  const separator = code.indexOf(".");
  if (separator < 0) return null;
  const selector = code.slice(0, separator);
  const secret = code.slice(separator + 1);
  if (!SELECTOR_PATTERN.test(selector) || secret.length < 8) return null;
  return selector;
}

export async function provisionInvite(
  database: Database,
  input: { code: string; playerId: string; id?: string }
): Promise<boolean> {
  const selector = inviteSelectorFromCode(input.code);
  if (!selector) {
    throw new Error("Invite code must use <selector>.<secret> with an 8+ character secret");
  }

  const inserted = await database.orm
    .insert(invites)
    .values({
      id: input.id ?? randomUUID(),
      selector,
      codeHash: await hash(input.code, { type: argon2id }),
      playerId: input.playerId
    })
    .onConflictDoNothing({ target: invites.selector })
    .returning({ id: invites.id });

  return inserted.length === 1;
}
