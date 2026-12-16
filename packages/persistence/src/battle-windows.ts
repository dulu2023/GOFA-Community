import {battleWindowAt} from '@gofa/domain';
import {and,eq,gte,or,ne} from 'drizzle-orm';
import type {DatabaseTransaction} from './fleet-travel.js';
import {battleEngagements} from './schema.js';
import {FleetCommandError} from './fleet-command-error.js';

/** Caller holds the dispatch target planet row lock. A command delayed on
 * locks must not reopen a cohort whose ship phase has already closed. */
export async function assertAttackWindowOpen(tx:DatabaseTransaction,targetId:string,arrivalAt:Date,kind='attack'){
  const [closed]=await tx.select({id:battleEngagements.id}).from(battleEngagements).where(and(
    eq(battleEngagements.targetPlanetId,targetId),
    gte(battleEngagements.combatAt,kind==='attack'?new Date(battleWindowAt(arrivalAt.getTime())):arrivalAt),
    kind==='attack'?or(ne(battleEngagements.status,'active'),ne(battleEngagements.currentPhase,'ship')):undefined
  )).limit(1);
  if(closed)throw new FleetCommandError(409,'BATTLE_WINDOW_CLOSED','该预计战斗批次已经结算，请重新派遣');
}
