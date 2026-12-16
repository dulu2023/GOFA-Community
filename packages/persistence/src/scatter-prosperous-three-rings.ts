import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stableJson } from "@gofa/contracts";
import { createRandom } from "@gofa/domain";
import { asc, eq, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import { PROSPEROUS_THREE_RINGS_PREFIX, PROSPEROUS_THREE_RINGS_SYSTEMS, PROSPEROUS_THREE_RINGS_VERSION } from "./add-prosperous-three-rings.js";
import { planets, sectorMetadata, systems } from "./schema.js";

export const SCATTERED_RINGS_VERSION = "prosperous-three-scattered-v1";
const CONNECTION_DISTANCE = 350;
type SystemRow = typeof systems.$inferSelect;
type Tx = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
const isRing = (id: string) => id.startsWith(PROSPEROUS_THREE_RINGS_PREFIX);
const distance = (a: SystemRow, b: SystemRow) => Math.hypot(a.x - b.x, a.y - b.y);

function scatteredPositions(oldSystems: SystemRow[], pinned: Set<string>): Map<string, { x: number; y: number }> {
  const random = createRandom("gofa:prosperous-three-scattered-v1");
  const fixed = oldSystems.filter(s => !isRing(s.id) || pinned.has(s.id));
  const voidSystems = fixed.filter(s => s.mapRegion === "voidFortress");
  const grid = new Map<string, Array<{ x: number; y: number }>>();
  const key = (x: number, y: number) => `${x}:${y}`;
  const put = (p: { x: number; y: number }) => {
    const k = key(Math.floor(p.x / 130), Math.floor(p.y / 130));
    const bucket = grid.get(k) ?? []; bucket.push(p); grid.set(k, bucket);
  };
  fixed.forEach(put);
  const points = new Map<string, { x: number; y: number }>();
  for (const system of oldSystems.filter(s => isRing(s.id) && !pinned.has(s.id))) {
    let accepted = false;
    for (let attempt = 0; attempt < 200_000; attempt += 1) {
      const angle = random.next() * Math.PI * 2;
      // A thick, area-uniform belt restores the irregular Voronoi territories.
      // Mild lobes break a perfect circular outside boundary without moving
      // the old map or approaching the Void fortress region.
      const outer = 5_350 + 20 * Math.sin(angle * 7 + 0.4) + 10 * Math.cos(angle * 11);
      const radius = Math.sqrt(4_770 ** 2 + random.next() * (outer ** 2 - 4_770 ** 2));
      const point = { x: Math.round(Math.cos(angle) * radius * 1_000) / 1_000,
        y: Math.round(Math.sin(angle) * radius * 1_000) / 1_000 };
      if (voidSystems.some(s => Math.hypot(s.x - point.x, s.y - point.y) < 500)) continue;
      const gx = Math.floor(point.x / 130), gy = Math.floor(point.y / 130);
      let conflict = false;
      for (let dx = -1; dx <= 1 && !conflict; dx += 1) {
        for (let dy = -1; dy <= 1 && !conflict; dy += 1) {
          conflict = (grid.get(key(gx + dx, gy + dy)) ?? [])
            .some(s => Math.hypot(s.x - point.x, s.y - point.y) < 130);
        }
      }
      if (conflict) continue;
      put(point); points.set(system.id, point); accepted = true; break;
    }
    if (!accepted) throw new Error(`SCATTERED_RINGS_LAYOUT_EXHAUSTED:${system.id}`);
  }
  return points;
}

async function protectedSystems(tx: Tx): Promise<string[]> {
  // Preserve occupied worlds, travel endpoints and intermediate legs. Read only
  // active order legs via the order PK to avoid scanning historical leg storage.
  const rows = await tx.execute<{ id: string }>(sql`
    with used as (
      select system_id as id from planets where owner_id is not null or owner_acquired_at is not null
      union select p.system_id from planet_economies e join planets p on p.id=e.planet_id
        where e.state_version <> 0 or e.owner_id is not null
      union select p.system_id from planet_structures b join planets p on p.id=b.planet_id
      union select p.system_id from structure_jobs j join planets p on p.id=j.planet_id
      union select p.system_id from structure_function_jobs j join planets p on p.id=j.planet_id
      union select p.system_id from planet_birth_slots b join planets p on p.id=b.planet_id
      union select system_id from fleets
      union select p.system_id from fleets f join planets p on p.id=f.stationed_planet_id or p.id=f.current_target_id
      union select p.system_id from fleet_orders o join planets p on p.id=o.origin_planet_id or p.id=o.target_planet_id
        where o.status in ('scheduled','resolving','traveling','arrived')
      union select l.from_system_id from fleet_orders o join fleet_order_legs l on l.order_id=o.id
        where o.status in ('scheduled','resolving','traveling','arrived')
      union select l.to_system_id from fleet_orders o join fleet_order_legs l on l.order_id=o.id
        where o.status in ('scheduled','resolving','traveling','arrived')
      union select p.system_id from motherships m join planets p on p.id=m.anchorage_planet_id
      union select p.system_id from scan_missions m join planets p
        on p.id=m.planet_id or p.id=m.origin_planet_id or p.id=m.return_planet_id
        where m.status in ('discovered','outbound','executing','returning')
      union select p.system_id from espionage_orders e join planets p
        on p.id=e.source_planet_id or p.id=e.target_planet_id
        where e.status in ('scheduled','resolving')
      union select p.system_id from coordinated_attacks a join planets p on p.id=a.target_planet_id
      union select p.system_id from fleet_dispatch_batches b join planets p on p.id=b.target_planet_id
    ) select distinct id from used where id like 'prosperous-three-v1-%' order by id
  `);
  return rows.map(row => row.id);
}

function planScatter(oldSystems: SystemRow[], protectedIds: string[]) {
  if (oldSystems.filter(s => s.mapRegion === "main").length !== 2_381
    || oldSystems.filter(s => s.mapRegion === "voidFortress").length !== 7
    || oldSystems.filter(s => isRing(s.id)).length !== PROSPEROUS_THREE_RINGS_SYSTEMS) {
    throw new Error("SCATTERED_RINGS_SOURCE_COUNT_MISMATCH");
  }
  const pinned = new Set(protectedIds);
  const positions = scatteredPositions(oldSystems, pinned);
  const updated = oldSystems.map(system => {
    if (!isRing(system.id) || pinned.has(system.id)) return system;
    return { ...system, ...positions.get(system.id)! };
  });
  const main = updated.filter(s => s.mapRegion === "main");
  const ring = main.filter(s => isRing(s.id));
  let minimumSeparation = Infinity;
  for (const system of ring) {
    for (const other of updated) {
      if (system.id !== other.id) minimumSeparation = Math.min(minimumSeparation, distance(system, other));
    }
  }
  if (minimumSeparation < 130) throw new Error("SCATTERED_RINGS_GEOMETRY_CONFLICT");
  // Connectivity is the existing transition-belt contract: links at <=350.
  const visited = new Set([main[0]!.id]);
  const queue = [main[0]!];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    for (const other of main) {
      if (!visited.has(other.id) && distance(queue[cursor]!, other) <= CONNECTION_DISTANCE) {
        visited.add(other.id); queue.push(other);
      }
    }
  }
  if (visited.size !== main.length) throw new Error(`SCATTERED_RINGS_HAS_DISCONNECTED_SYSTEMS:${main.length - visited.size}`);
  const existing = main.filter(s => !isRing(s.id));
  const minimumVoidDistance = Math.min(...ring.map(s => Math.min(...updated.filter(o => o.mapRegion === "voidFortress").map(o => distance(s, o)))));
  if (minimumVoidDistance < 500) throw new Error("SCATTERED_RINGS_VOID_GAP_CONFLICT");
  const changes = updated.filter((s, i) => s.x !== oldSystems[i]!.x || s.y !== oldSystems[i]!.y);
  const geometryHash = createHash("sha256").update(stableJson({ oldSystems, protectedIds, changes })).digest("hex");
  return { changes, geometryHash, summary: { changedSystemCount: changes.length, protectedSystemIds: protectedIds,
    mainSystemCount: main.length, connectedMainSystems: visited.size, connectionDistance: CONNECTION_DISTANCE,
    minimumSeparation, minimumVoidDistance,
    minimumNewRadius: Math.min(...ring.map(s => Math.hypot(s.x, s.y))),
    maximumNewRadius: Math.max(...ring.map(s => Math.hypot(s.x, s.y))),
    maximumNewDistanceToOldMain: Math.max(...ring.map(s => Math.min(...existing.map(o => distance(s, o))))) } };
}

export async function scatterProsperousThreeRings(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '30s'`);
    if (options.apply) {
      // Same compatibility stripes as fleet-travel.ts. Exclusive locks briefly
      // drain existing commands and block new dispatch while checking usage.
      await tx.execute(sql`select pg_advisory_xact_lock(1179402053::integer, stripe)
        from generate_series(0,31) as locks(stripe) order by stripe`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
      await tx.select({ id: planets.id }).from(planets)
        .where(sql`${planets.systemId} like 'prosperous-three-v1-%'`)
        .orderBy(asc(planets.systemId), asc(planets.id)).for("no key update");
    }
    const query = tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    const [metadata] = options.apply ? await query.for("update") : await query;
    if (!metadata?.contentVersion.split("+").includes(PROSPEROUS_THREE_RINGS_VERSION)) throw new Error("SCATTERED_RINGS_REQUIRES_PUBLISHED_RING");
    if (metadata.contentVersion.split("+").includes(SCATTERED_RINGS_VERSION)) return { status: "already-applied" as const };
    const systemQuery = tx.select().from(systems).orderBy(asc(systems.id));
    const oldSystems = options.apply ? await systemQuery.for("no key update") : await systemQuery;
    const plan = planScatter(oldSystems, await protectedSystems(tx));
    // A worker can hold a former ownership snapshot without a fleet stripe.
    // Only pristine, never-developed planets may move, excluding such fallback
    // return destinations even after an owner abandons them.
    if (plan.changes.length > 0) {
      const [history] = await tx.execute<{ invalid: number }>(sql`
        select count(*)::integer as invalid from planets p
        left join planet_economies e on e.planet_id=p.id
        where p.system_id in (${sql.join(plan.changes.map(s => sql`${s.id}`), sql`, `)})
          and (e.planet_id is null or e.state_version <> 0 or e.owner_id is not null
            or p.owner_id is not null or p.owner_acquired_at is not null)
      `);
      if (history?.invalid !== 0) throw new Error("SCATTERED_RINGS_MOVED_PLANETS_NOT_PRISTINE");
    }
    const planHash = createHash("sha256").update(stableJson({ metadata, geometryHash: plan.geometryHash })).digest("hex");
    if (options.apply) {
      if (options.expectedPlanHash !== planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      if (plan.changes.length > 0) {
        const values = sql.join(plan.changes.map(s => sql`(${s.id}::text, ${s.x}::double precision, ${s.y}::double precision)`), sql`, `);
        await tx.execute(sql`update systems s set x=v.x, y=v.y from (values ${values}) as v(id,x,y) where s.id=v.id`);
      }
      await tx.update(sectorMetadata).set({ contentVersion: `${metadata.contentVersion}+${SCATTERED_RINGS_VERSION}` })
        .where(eq(sectorMetadata.id, "active"));
    }
    return { status: options.apply ? "applied" as const : "planned" as const, planHash, ...plan.summary };
    // Apply reads fresh committed state after waiting for fleet locks. Dry-run
    // uses a consistent read-only snapshot without taking gameplay locks.
  }, { isolationLevel: options.apply ? "read committed" : "repeatable read", accessMode: options.apply ? "read write" : "read only" });
}

async function main() {
  const [mode, expectedPlanHash, ...extra] = process.argv.slice(2);
  if (extra.length || (mode !== "--dry-run" && mode !== "--apply")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedPlanHash ?? ""))
    || (mode === "--dry-run" && expectedPlanHash)) throw new Error("Usage: scatter-prosperous-three-rings.ts --dry-run | --apply <reviewed-plan-hash>");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL, { max: 1 });
  try { console.log(JSON.stringify(await scatterProsperousThreeRings(db, { apply: mode === "--apply", expectedPlanHash }), null, 2)); }
  finally { await db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
