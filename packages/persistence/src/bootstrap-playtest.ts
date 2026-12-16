import { and, asc, eq, gt, isNull, lte, ne, or, sql } from "drizzle-orm";
import { sectorConfig } from "@gofa/content";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { slicePlanetBaseV3Rules } from "@gofa/content/planet-base-rules-v3";
import { slicePlanetBaseV4Rules } from "@gofa/content/planet-base-rules-v4";
import { slicePlanetBaseV5Rules } from "@gofa/content/planet-base-rules-v5";
import { sliceStructureFunctionRules } from "@gofa/content/structure-function-rules";
import { sliceStructureFunctionV2Rules } from "@gofa/content/structure-function-rules-v2";
import { sliceStructureFunctionV3Rules } from "@gofa/content/structure-function-rules-v3";
import { sliceStructureFunctionV4Rules } from "@gofa/content/structure-function-rules-v4";
import { sliceStructureFunctionV5Rules } from "@gofa/content/structure-function-rules-v5";
import { generateSector } from "@gofa/domain";
import type { Database } from "./db.js";
import { createDatabase } from "./db.js";
import { reconcilePlanetEconomies } from "./planet-economy.js";
import {
  commanderSeasons,
  planetStructures,
  planetTechnologies,
  planets,
  players,
  sectorMetadata,
  systems
} from "./schema.js";

const PLAYTEST_SEASON_ID = "season-playtest-001";
const PLAYTEST_RULE_VERSION = "season-xp-1";
const PLAYTEST_SECTOR_ID = "active";
const LEGACY_DEMO_PLAYER_ID = "player-delta";
const NEUTRAL_LAB_PLAYER_ID = "player-epsilon";
const NEUTRAL_LAB_PLANET_ID = "system-1-planet-6";
const requestedPlaytestRuleVersion = (() => {
  const playtestVersion = process.env.PLAYTEST_RULE_VERSION;
  const baseVersion = process.env.PLANET_BASE_RULE_VERSION;
  if (playtestVersion !== undefined && baseVersion !== undefined && playtestVersion !== baseVersion) {
    throw new Error(
      `Conflicting playtest base rule versions: PLAYTEST_RULE_VERSION=${playtestVersion}, PLANET_BASE_RULE_VERSION=${baseVersion}`
    );
  }
  return playtestVersion ?? baseVersion;
})();
const PLAYTEST_BASE_RULE_VERSION = requestedPlaytestRuleVersion === undefined
  ? slicePlanetBaseV4Rules.ruleVersion
  : requestedPlaytestRuleVersion === slicePlanetBaseV5Rules.ruleVersion
    ? slicePlanetBaseV5Rules.ruleVersion
  : requestedPlaytestRuleVersion === slicePlanetBaseV4Rules.ruleVersion
    ? slicePlanetBaseV4Rules.ruleVersion
    : requestedPlaytestRuleVersion === slicePlanetBaseV3Rules.ruleVersion
      ? slicePlanetBaseV3Rules.ruleVersion
      : requestedPlaytestRuleVersion === slicePlanetBaseV2Rules.ruleVersion
        ? slicePlanetBaseV2Rules.ruleVersion
        : requestedPlaytestRuleVersion === slicePlanetBaseRules.ruleVersion
          ? slicePlanetBaseRules.ruleVersion
          : (() => { throw new Error(`Unsupported playtest planet base rule version: ${requestedPlaytestRuleVersion}`); })();

function configuredStructureFunctionRuleVersion() {
  const value = process.env.STRUCTURE_FUNCTION_RULE_VERSION;
  if (value === undefined) return sliceStructureFunctionV4Rules.ruleVersion;
  if (value === sliceStructureFunctionV5Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV4Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV3Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV2Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionRules.ruleVersion) return value;
  throw new Error(`Unsupported STRUCTURE_FUNCTION_RULE_VERSION: ${value}`);
}
type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

/**
 * Migration 0008 preserved a compatibility commander for old demo saves.
 * Fresh playtest worlds must not expose that identity or any of its assets.
 * Keep this deliberately ID-based: names and ownership patterns are not safe
 * selectors once real playtest accounts exist.
 */
async function removeLegacyDemoIdentity(tx: Transaction): Promise<void> {
  await tx.execute(sql`delete from planet_birth_slots where assigned_player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`update playtest_recovery_credentials set consumed_by_handle_id = null where consumed_by_handle_id in (select id from playtest_auth_handles where player_id = ${LEGACY_DEMO_PLAYER_ID} or credential_id in (select id from playtest_recovery_credentials where player_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`update playtest_recovery_credentials set rotated_from_credential_id = null where rotated_from_credential_id in (select id from playtest_recovery_credentials where player_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from playtest_auth_handles where player_id = ${LEGACY_DEMO_PLAYER_ID} or credential_id in (select id from playtest_recovery_credentials where player_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from playtest_recovery_credentials where player_id = ${LEGACY_DEMO_PLAYER_ID}`);

  await tx.execute(sql`delete from battle_engagement_participants where player_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}) or order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from battle_engagement_phases where engagement_id in (select id from battle_engagements where attacker_id = ${LEGACY_DEMO_PLAYER_ID} or defender_id = ${LEGACY_DEMO_PLAYER_ID} or attacker_fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}) or order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID})))`);
  await tx.execute(sql`delete from battle_engagements where attacker_id = ${LEGACY_DEMO_PLAYER_ID} or defender_id = ${LEGACY_DEMO_PLAYER_ID} or attacker_fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}) or order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from coordinated_attack_entries where player_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}) or order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from coordinated_attack_invites where invitee_player_id = ${LEGACY_DEMO_PLAYER_ID} or invited_by_player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from coordinated_attacks where creator_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from report_participants where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from reports where order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID})) or mission_id in (select id from scan_missions where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);

  await tx.execute(sql`delete from due_jobs where actor_id = ${LEGACY_DEMO_PLAYER_ID} or entity_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from espionage_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from scan_missions where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from structure_function_jobs where actor_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from fleet_order_legs where order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from fleet_order_units where order_id in (select id from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from fleet_orders where actor_id = ${LEGACY_DEMO_PLAYER_ID} or fleet_id in (select id from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`update fleets set status = 'idle', harbor_owner_id = null, harbor_berth_cost = null, harbor_rule_version = null where harbor_owner_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from fleets where owner_id = ${LEGACY_DEMO_PLAYER_ID}`);

  await tx.execute(sql`delete from mothership_blueprint_jobs where owner_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from mothership_refit_jobs where owner_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from motherships where owner_id = ${LEGACY_DEMO_PLAYER_ID}`);

  await tx.execute(sql`delete from structure_jobs where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from structure_function_jobs where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from planet_technologies where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from planet_structures where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from planet_garrison_ships where planet_id in (select planet_id from planet_garrisons where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID}))`);
  await tx.execute(sql`delete from planet_garrisons where planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`delete from planet_economies where owner_id = ${LEGACY_DEMO_PLAYER_ID} or planet_id in (select id from planets where owner_id = ${LEGACY_DEMO_PLAYER_ID})`);
  await tx.execute(sql`update planets set owner_id = null where owner_id = ${LEGACY_DEMO_PLAYER_ID}`);

  await tx.execute(sql`delete from commander_skill_allocation_receipts where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from player_season_states where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from commander_season_records where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from commander_xp_events where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from commander_skill_allocations where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from alliance_season_participants where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from account_permanent_expansion_licenses where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from seasonal_expansion_licenses where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from expansion_license_purchase_receipts where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from player_blueprints where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from player_blueprint_items where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from player_godstones where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from processed_commands where actor_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from alliance_members where player_id = ${LEGACY_DEMO_PLAYER_ID}`);
  await tx.execute(sql`delete from players where id = ${LEGACY_DEMO_PLAYER_ID}`);
}

function seasonWindow(now: Date): {
  startsAt: Date;
  endsAt: Date;
  freezesAt: Date;
  settlesAt: Date;
} {
  const startsAt = new Date(now);
  const endsAt = new Date(startsAt);
  endsAt.setUTCDate(endsAt.getUTCDate() + 90);
  const freezesAt = new Date(endsAt);
  freezesAt.setUTCDate(freezesAt.getUTCDate() - 1);
  return { startsAt, endsAt, freezesAt, settlesAt: endsAt };
}

async function assertExplicitRuleVersionDatabaseIsEmpty(database: Database): Promise<void> {
  // Rule changes are normally reconciled in place so a restart does not lock
  // an existing playtest world. Fresh-database protection is opt-in for the
  // one-shot initialization/update workflow that needs it.
  if (process.env.PLAYTEST_REQUIRE_FRESH_DATABASE !== "true") return;
  if (process.env.PLAYTEST_RULE_VERSION === undefined
    && process.env.PLANET_BASE_RULE_VERSION === undefined) return;
  const [counts] = await database.client<{ players: string; planets: string; structures: string; economies: string }[]>`
    select
      (select count(*)::text from players where id <> ${LEGACY_DEMO_PLAYER_ID}) as players,
      (select count(*)::text from planets where owner_id is not null and owner_id <> ${LEGACY_DEMO_PLAYER_ID}) as planets,
      (select count(*)::text from planet_structures) as structures,
      (select count(*)::text from planet_economies) as economies
  `;
  if (!counts || Object.values(counts).some((value) => value !== "0")) {
    throw new Error("PLAYTEST_RULE_VERSION may only be used with a fresh database");
  }
}

/** Initializes the public playtest world without creating demo identities or fleets. */
export async function bootstrapPlaytestDatabase(database: Database, now = new Date()): Promise<{
  seasonId: string;
  systems: number;
  planets: number;
}> {
  await assertExplicitRuleVersionDatabaseIsEmpty(database);
  const sector = generateSector({ ...sectorConfig, homeOwnerId: "__playtest_unassigned__" });
  const summary = await database.orm.transaction(async (tx) => {
    await removeLegacyDemoIdentity(tx);
    let [season] = await tx.select({ id: commanderSeasons.id })
      .from(commanderSeasons)
      .where(and(
        eq(commanderSeasons.status, "active"),
        lte(commanderSeasons.startsAt, now),
        gt(commanderSeasons.endsAt, now)
      ))
      .limit(1);
    if (!season) {
      const window = seasonWindow(now);
      [season] = await tx.insert(commanderSeasons).values({
        id: PLAYTEST_SEASON_ID,
        ...window,
        status: "active",
        ruleVersion: PLAYTEST_RULE_VERSION
      }).onConflictDoUpdate({
        target: commanderSeasons.id,
        set: { ...window, status: "active", ruleVersion: PLAYTEST_RULE_VERSION }
      }).returning({ id: commanderSeasons.id });
    }
    if (!season) throw new Error("Unable to initialize active playtest season");

    await tx.insert(sectorMetadata).values({
      id: PLAYTEST_SECTOR_ID,
      seed: sector.seed,
      contentVersion: sector.contentVersion
    }).onConflictDoUpdate({
      target: sectorMetadata.id,
      set: { seed: sector.seed, contentVersion: sector.contentVersion }
    });

    await tx.insert(systems).values(sector.systems.map((system) => ({
      id: system.id,
      name: system.name,
      kind: system.kind,
      x: system.x,
      y: system.y
    }))).onConflictDoNothing();

    const generatedPlanets = sector.systems.flatMap((system) => system.planets);
    await tx.insert(planets).values(generatedPlanets.map((planet) => ({
      id: planet.id,
      systemId: planet.systemId,
      name: planet.name,
      ownerId: null,
      planetType: planet.planetType,
      speciesBonusSpecies: planet.speciesBonus.species,
      speciesBonusValue: planet.speciesBonus.value,
      slots: planet.slots,
      efficiency: planet.efficiency,
      abundanceMetal: planet.abundance.metal,
      abundanceGas: planet.abundance.gas,
      abundanceCrystal: planet.abundance.crystal,
      citadelType: planet.citadelType
    }))).onConflictDoNothing();

    await tx.insert(players).values({
      id: NEUTRAL_LAB_PLAYER_ID,
      name: "Commander Epsilon",
      nameKey: "commander epsilon",
      species: "terran",
      credits: 1_000,
      commanderSeasonId: season.id
    }).onConflictDoNothing();
    const [preferredNeutralLab] = await tx.select({ ownerId: planets.ownerId }).from(planets)
      .where(eq(planets.id, NEUTRAL_LAB_PLANET_ID));
    const [existingNeutralLab] = preferredNeutralLab?.ownerId === NEUTRAL_LAB_PLAYER_ID
      ? [{ id: NEUTRAL_LAB_PLANET_ID }]
      : await tx.select({ id: planets.id }).from(planets).where(and(
          eq(planets.ownerId, NEUTRAL_LAB_PLAYER_ID),
          ne(planets.systemId, "home"),
          isNull(planets.citadelType)
        )).orderBy(asc(planets.id)).limit(1);
    const [fallbackNeutralLab] = existingNeutralLab || preferredNeutralLab?.ownerId === null
      ? []
      : await tx.select({ id: planets.id }).from(planets).where(and(
          isNull(planets.ownerId),
          ne(planets.systemId, "home"),
          isNull(planets.citadelType)
        )).orderBy(asc(planets.id)).limit(1);
    const neutralLabPlanetId = existingNeutralLab?.id
      ?? (preferredNeutralLab?.ownerId === null ? NEUTRAL_LAB_PLANET_ID : fallbackNeutralLab?.id);
    if (neutralLabPlanetId) {
      await tx.update(planets).set({
        name: "NEUTRAL LAB",
        ownerId: NEUTRAL_LAB_PLAYER_ID
      }).where(and(
        eq(planets.id, neutralLabPlanetId),
        or(isNull(planets.ownerId), eq(planets.ownerId, NEUTRAL_LAB_PLAYER_ID))
      ));
    }
    const [neutralLab] = neutralLabPlanetId
      ? await tx.select({ ownerId: planets.ownerId }).from(planets)
          .where(eq(planets.id, neutralLabPlanetId))
      : [];
    if (neutralLab?.ownerId === NEUTRAL_LAB_PLAYER_ID) {
      const laboratoryId = `${neutralLabPlanetId}-laboratory-5`;
      await tx.insert(planetStructures).values([
        { id: `${neutralLabPlanetId}-headquarters-0`, planetId: neutralLabPlanetId, slotIndex: 0, type: "headquarters", level: 8, ruleVersion: PLAYTEST_BASE_RULE_VERSION },
        { id: `${neutralLabPlanetId}-metalExtractor-1`, planetId: neutralLabPlanetId, slotIndex: 1, type: "metalExtractor", level: 7, ruleVersion: PLAYTEST_BASE_RULE_VERSION },
        { id: `${neutralLabPlanetId}-gasExtractor-2`, planetId: neutralLabPlanetId, slotIndex: 2, type: "gasExtractor", level: 6, ruleVersion: PLAYTEST_BASE_RULE_VERSION },
        { id: `${neutralLabPlanetId}-crystalExtractor-3`, planetId: neutralLabPlanetId, slotIndex: 3, type: "crystalExtractor", level: 5, ruleVersion: PLAYTEST_BASE_RULE_VERSION },
        { id: `${neutralLabPlanetId}-shipyard-4`, planetId: neutralLabPlanetId, slotIndex: 4, type: "shipyard", level: 8, ruleVersion: PLAYTEST_BASE_RULE_VERSION },
        { id: laboratoryId, planetId: neutralLabPlanetId, slotIndex: 5, type: "laboratory", level: 10, ruleVersion: PLAYTEST_BASE_RULE_VERSION }
      ]).onConflictDoNothing();
      await tx.insert(planetTechnologies).values([
        { planetId: neutralLabPlanetId, structureId: laboratoryId, slotIndex: 0, type: "metalExtraction", level: 6, ruleVersion: configuredStructureFunctionRuleVersion() },
        { planetId: neutralLabPlanetId, structureId: laboratoryId, slotIndex: 1, type: "shipDefense", level: 5, ruleVersion: configuredStructureFunctionRuleVersion() }
      ]).onConflictDoNothing();
    }

    await tx.execute(sql`delete from planet_birth_slots where assigned_player_id is null`);
    return {
      seasonId: season.id,
      systems: sector.systems.length,
      planets: generatedPlanets.length
    };
  });
  await reconcilePlanetEconomies(database, { preserveInventoryAboveCapacity: false });
  return summary;
}

async function runBootstrap(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const database = createDatabase(databaseUrl);
  try {
    const summary = await bootstrapPlaytestDatabase(database);
    console.log(`${summary.systems} systems, ${summary.planets} planets, season ${summary.seasonId}`);
  } finally {
    await database.close();
  }
}

if (process.argv[1]?.endsWith("bootstrap-playtest.ts")) await runBootstrap();
