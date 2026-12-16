import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { createDatabase, type Database } from './db.js';
import { planets, sectorMetadata } from './schema.js';

export const CITADEL_RATIO_VERSION='live-galaxy-citadels-eighth-v1';
const colors=['red','blue','yellow'] as const;

/** An operator-reviewed conversion of expanded public worlds with no known use.
 * Full prior planet rows are included in the plan for auditing and rollback.
 * No ownership, inventory, structures, names, or coordinates are changed. */
export async function rebalanceCitadels(db:Database,options:{apply?:boolean;expectedPlanHash?:string}={}) {
  return db.orm.transaction(async tx=>{
    await tx.execute(sql`set local lock_timeout='5s'`);
    if(options.apply) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
      // This operation runs during the already-authorized brief maintenance.
      // Table locks cover changing activity as well as planet ownership; no
      // previously reviewed candidate can receive a new order during apply.
      await tx.execute(sql`lock table planets, planet_structures, planet_technologies,
        planet_garrisons, planet_garrison_ships, planet_birth_slots, fleets,
        fleet_orders, fleet_order_legs, scan_missions, espionage_orders,
        structure_jobs, structure_function_jobs, motherships, battle_engagements,
        coordinated_attacks, planet_blueprint_integrations, planet_economies in share row exclusive mode`);
    }
    const [metadata]=await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id,'active'));
    if(!metadata)throw Error('SECTOR_NOT_READY');
    const world=await tx.select().from(planets).orderBy(planets.id);
    const existing=world.filter(p=>p.planetType==='citadel');
    const target=Math.ceil(world.length/8),needed=Math.max(0,target-existing.length);
    const candidates=await tx.execute(sql`select p.id from planets p join systems s on s.id=p.system_id
      where p.owner_id is null and p.owner_acquired_at is null and p.planet_type <> 'citadel' and s.kind='public'
      and p.id like 'expansion-v1-%'
      and not exists(select 1 from planet_birth_slots b where b.planet_id=p.id)
      and not exists(select 1 from planet_structures b where b.planet_id=p.id)
      and not exists(select 1 from planet_technologies b where b.planet_id=p.id)
      and not exists(select 1 from planet_blueprint_integrations b where b.planet_id=p.id)
      and not exists(select 1 from planet_economies e where e.planet_id=p.id and e.owner_id is not null)
      and not exists(select 1 from planet_garrisons b where b.planet_id=p.id and (b.troops>0 or b.spy_drones>0 or b.carriers>0))
      and not exists(select 1 from planet_garrison_ships b where b.planet_id=p.id and b.count>0)
      and not exists(select 1 from fleets f where f.stationed_planet_id=p.id or f.current_target_id=p.id)
      and not exists(select 1 from motherships m where m.anchorage_planet_id=p.id)
      and not exists(select 1 from fleet_orders o where o.origin_planet_id=p.id or o.target_planet_id=p.id)
      and not exists(select 1 from fleet_order_legs l join fleet_orders o on o.id=l.order_id
        where l.via_planet_id=p.id)
      and not exists(select 1 from scan_missions m where m.planet_id=p.id)
      and not exists(select 1 from structure_jobs j where j.planet_id=p.id)
      and not exists(select 1 from structure_function_jobs j where j.planet_id=p.id)
      and not exists(select 1 from espionage_orders o where o.source_planet_id=p.id or o.target_planet_id=p.id)
      and not exists(select 1 from battle_engagements b where b.target_planet_id=p.id and b.status='active')
      and not exists(select 1 from coordinated_attacks a where a.target_planet_id=p.id and a.status in ('scheduled','locked','resolving'))
      order by p.id`);
    const eligible=new Set(candidates.map(p=>p.id as string));
    const pool=world.filter(p=>eligible.has(p.id));
    if(pool.length<needed)throw Error(`INSUFFICIENT_SAFE_PLANETS:${pool.length}/${needed}`);
    const perSystem=new Map<string,number>();
    for(const p of existing)perSystem.set(p.systemId,(perSystem.get(p.systemId)??0)+1);
    const counts=Object.fromEntries(colors.map(c=>[c,existing.filter(p=>p.citadelType===c).length])) as Record<typeof colors[number],number>;
    const changes=[];
    const rank=(id:string)=>createHash('sha256').update(`${metadata.seed}:citadel-eighth:${id}`).digest('hex');
    const ranks=new Map(pool.map(p=>[p.id,rank(p.id)]));
    for(let i=0;i<needed;i++) {
      pool.sort((a,b)=>(perSystem.get(a.systemId)??0)-(perSystem.get(b.systemId)??0)
        ||ranks.get(a.id)!.localeCompare(ranks.get(b.id)!));
      const before=pool.shift()!;
      const color=[...colors].sort((a,b)=>counts[a]-counts[b]||colors.indexOf(a)-colors.indexOf(b))[0]!;
      changes.push({before,after:{planetType:'citadel',citadelType:color,speciesBonusSpecies:'all',speciesBonusValue:0.1}});
      counts[color]++;
      perSystem.set(before.systemId,(perSystem.get(before.systemId)??0)+1);
    }
    const planHash=createHash('sha256').update(JSON.stringify({version:metadata.contentVersion,total:world.length,existing:existing.map(p=>[p.id,p.citadelType]),changes})).digest('hex');
    if(options.apply&&needed) {
      if(options.expectedPlanHash!==planHash)throw Error('PLAN_CHANGED: review a fresh dry run');
      for(const change of changes)await tx.update(planets).set(change.after).where(eq(planets.id,change.before.id));
      await tx.update(sectorMetadata).set({contentVersion:CITADEL_RATIO_VERSION}).where(eq(sectorMetadata.id,'active'));
    }
    return {status:needed?(options.apply?'applied':'planned'):'already-at-target',planHash,totalPlanets:world.length,
      previousCitadels:existing.length,targetCitadels:target,addedCitadels:needed,colors:counts,
      previousVersion:metadata.contentVersion,contentVersion:needed?CITADEL_RATIO_VERSION:metadata.contentVersion,changes};
  },{isolationLevel:'repeatable read'});
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [mode,hash,...extra]=process.argv.slice(2);
  if(extra.length||!['--dry-run','--apply'].includes(mode??'')||(mode==='--apply'&&!/^[a-f0-9]{64}$/.test(hash??''))||(mode==='--dry-run'&&hash))throw Error('Usage: rebalance-citadels.ts --dry-run | --apply <reviewed-plan-hash>');
  const db=createDatabase(process.env.DATABASE_URL!);
  try {console.log(JSON.stringify(await rebalanceCitadels(db,{apply:mode==='--apply',expectedPlanHash:hash}),null,2));}
  finally {await db.close();}
}
