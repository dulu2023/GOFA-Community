import {and, asc, desc, eq, inArray} from 'drizzle-orm';
import type {Database} from './db.js';
import {planetBlueprintIntegrations, planetStructures, planetTechnologies, structureFunctionJobs} from './schema.js';

type Tx = Parameters<Parameters<Database['orm']['transaction']>[0]>[0];

/** Certification jobs persist after claiming and identify the originating lab.
 * Derive display positions beside ordinary technology without duplicating unlocks.
 * Pending certifications already have integration rows, so they reserve a slot.
 */
export async function readLaboratoryBlueprintSlots(tx: Tx, planetId: string) {
  const [labs, technologies, integrations, jobs] = await Promise.all([
    tx.select().from(planetStructures).where(and(eq(planetStructures.planetId,planetId),eq(planetStructures.type,'laboratory'))).orderBy(asc(planetStructures.slotIndex)),
    tx.select().from(planetTechnologies).where(eq(planetTechnologies.planetId,planetId)),
    tx.select().from(planetBlueprintIntegrations).where(eq(planetBlueprintIntegrations.planetId,planetId)).orderBy(asc(planetBlueprintIntegrations.blueprintType)),
    tx.select().from(structureFunctionJobs).where(and(eq(structureFunctionJobs.planetId,planetId),eq(structureFunctionJobs.kind,'certifyBlueprint'),inArray(structureFunctionJobs.status,['scheduled','resolving','readyToClaim','claimed']))).orderBy(desc(structureFunctionJobs.submittedAt),desc(structureFunctionJobs.id))
  ]);
  const occupied = new Map(labs.map(lab => [lab.id,new Set(technologies.filter(t=>t.structureId===lab.id).map(t=>t.slotIndex))]));
  return integrations.map(integration=>{
    const source=jobs.find(job=>job.itemKey===integration.blueprintType);
    // Imported records without surviving provenance conservatively consume slots.
    const structureId=labs.find(lab=>lab.id===source?.structureId)?.id ?? labs[0]?.id ?? '';
    const used=occupied.get(structureId) ?? new Set<number>();
    let slotIndex=0;
    while(used.has(slotIndex))slotIndex++;
    used.add(slotIndex);occupied.set(structureId,used);
    return {...integration,structureId,slotIndex};
  });
}
