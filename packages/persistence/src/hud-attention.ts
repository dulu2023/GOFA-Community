import {sql} from 'drizzle-orm';
import {alliancePermissions} from '@gofa/domain';
import type {AllianceRole} from '@gofa/contracts';
import type {Database} from './db.js';

/** Small read-only summary: no economy accrual, directory download or per-planet reads. */
export async function readHudAttention(db:Database,viewer:string){
 return db.orm.transaction(async tx=>{
  const [membership]=await tx.execute(sql`select m.alliance_id,coalesce(o.role,'member') as role from alliance_members m left join alliance_offices o on o.player_id=m.player_id left join alliance_governance g on g.alliance_id=m.alliance_id where m.player_id=${viewer} and coalesce(g.flag,'')<>'dissolved'`);
  const permissions=alliancePermissions((membership?.role as AllianceRole|undefined)??null);
  const allianceId=(membership?.alliance_id as string|undefined)??null;
  const [row]=await tx.execute(sql`select
   (exists(select 1 from structure_jobs j join planets p on p.id=j.planet_id join processed_commands c on c.idempotency_key=j.idempotency_key where p.owner_id=${viewer} and c.actor_id=${viewer} and j.status='readyToClaim')
    or exists(select 1 from structure_function_jobs j join planets p on p.id=j.planet_id where p.owner_id=${viewer} and j.actor_id=${viewer} and j.status='readyToClaim')
    or exists(select 1 from due_jobs j join planet_structures s on s.id=j.entity_id join planets p on p.id=s.planet_id where p.owner_id=${viewer} and j.actor_id=${viewer} and j.kind='relic_production' and j.status='readyToClaim')) as "planetWork",
   exists(select 1 from alliance_requests r left join alliance_governance g on g.alliance_id=r.alliance_id where r.status='pending' and coalesce(g.flag,'')<>'dissolved' and (
    (r.kind='invitation' and r.player_id=${viewer}) or
    (r.kind='application' and r.alliance_id=${allianceId} and ${permissions.recruit}) or
    (r.kind in ('friendship','peace') and r.target_alliance_id=${allianceId} and ${permissions.diplomacy})
   )) as "allianceRequests"`);
  return {planetWork:row?.planetWork===true,allianceRequests:row?.allianceRequests===true};
 });
}
