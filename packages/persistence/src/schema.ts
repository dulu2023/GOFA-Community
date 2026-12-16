import { sql } from "drizzle-orm";
import type {
  CommanderSkillAllocationResult,
  DevelopmentJobReceipt,
  FrozenDevelopmentOutcome,
  MissionReport,
  RelicProductionReceipt,
  ScanReservationStatus
} from "@gofa/contracts";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import { COMMANDER_MAX_LEVEL, commanderCumulativeXp } from "@gofa/domain";
import { receiptJsonb } from "./receipt-codec.js";
import {
  type AnyPgColumn,
  boolean,
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";

const COMMANDER_MAX_XP = commanderCumulativeXp(COMMANDER_MAX_LEVEL);
// Constraint DDL must contain literals rather than query bind parameters so
// Drizzle snapshots retain the actual bounds for future migration diffs.
const COMMANDER_MAX_LEVEL_SQL = sql.raw(String(COMMANDER_MAX_LEVEL));
const COMMANDER_MAX_XP_SQL = sql.raw(String(COMMANDER_MAX_XP));

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const alliedTechEventConfig = pgTable("allied_tech_event_config", {
  id: text("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  revision: integer("revision").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  check("allied_tech_event_config_id_check", sql`${table.id} = 'allied-tech'`),
  check("allied_tech_event_config_revision_check", sql`${table.revision} > 0`),
  check("allied_tech_event_config_window_check", sql`${table.endsAt} > ${table.startsAt}`)
]);

export const commanderSeasons = pgTable(
  "commander_seasons",
  {
    id: text("id").primaryKey(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    freezesAt: timestamp("freezes_at", { withTimezone: true }).notNull(),
    settlesAt: timestamp("settles_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    ruleVersion: text("rule_version").notNull(),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("commander_seasons_one_active_idx")
      .on(table.status)
      .where(sql`${table.status} = 'active'`),
    check("commander_seasons_window_check", sql`${table.startsAt} < ${table.endsAt}`),
    check(
      "commander_seasons_protocol_window_check",
      sql`${table.startsAt} < ${table.freezesAt} and ${table.freezesAt} < ${table.settlesAt}`
    ),
    check(
      "commander_seasons_duration_check",
      sql`${table.endsAt} = ${table.startsAt} + interval '90 days' or ${table.endsAt} = timestamptz '9999-12-31 00:00:00+00'`
    ),
    check(
      "commander_seasons_status_check",
      sql`${table.status} in ('registration', 'active', 'frozen', 'settling', 'archived')`
    ),
    check("commander_seasons_rule_version_check", sql`char_length(${table.ruleVersion}) > 0`)
  ]
);

export const players = pgTable(
  "players",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    species: text("species").notNull(),
    scanLevel: integer("scan_level").notNull().default(1),
    credits: integer("credits").notNull().default(0),
    experienceProgressPpm: integer("experience_progress_ppm").notNull().default(0),
    totalXpUnits: bigint("total_xp_units", { mode: "number" }).notNull().default(0),
    commanderLevel: integer("commander_level").notNull().default(1),
    unspentCommanderPoints: integer("unspent_commander_points").notNull().default(0),
    commanderSeasonId: text("commander_season_id")
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    commanderStateVersion: integer("commander_state_version").notNull().default(0),
    recoveryVersion: integer("recovery_version").notNull().default(0),
    recoveryAcknowledgedVersion: integer("recovery_acknowledged_version").notNull().default(0),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("players_name_key_unique").on(table.nameKey),
    check("players_credits_check", sql`${table.credits} >= 0`),
    check(
      "players_experience_progress_check",
      sql`${table.experienceProgressPpm} between 0 and 1000000`
    ),
    check("players_total_xp_units_check", sql`${table.totalXpUnits} between 0 and ${COMMANDER_MAX_XP_SQL}`),
    check("players_commander_level_check", sql`${table.commanderLevel} between 1 and ${COMMANDER_MAX_LEVEL_SQL}`),
    check("players_unspent_commander_points_check", sql`${table.unspentCommanderPoints} >= 0`),
    check(
      "players_commander_level_xp_check",
      sql`${table.totalXpUnits} >= public.commander_cumulative_xp_v2(${table.commanderLevel})
        and (${table.commanderLevel} = ${COMMANDER_MAX_LEVEL_SQL} or ${table.totalXpUnits} < public.commander_cumulative_xp_v2(${table.commanderLevel} + 1))`
    ),
    check("players_unspent_commander_points_level_check", sql`${table.unspentCommanderPoints} <= ${table.commanderLevel} - 1`),
    check("players_commander_state_version_check", sql`${table.commanderStateVersion} >= 0`),
    check(
      "players_recovery_version_check",
      sql`${table.recoveryVersion} >= 0
        and ${table.recoveryAcknowledgedVersion} >= 0
        and ${table.recoveryAcknowledgedVersion} <= ${table.recoveryVersion}`
    )
  ]
);

export const redemptionCodeClaims = pgTable(
  "redemption_code_claims",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    rewardCredits: integer("reward_credits").notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({
      name: "redemption_code_claims_player_code_pk",
      columns: [table.playerId, table.code]
    }),
    check("redemption_code_claims_code_check", sql`char_length(${table.code}) between 1 and 64`),
    check("redemption_code_claims_reward_check", sql`${table.rewardCredits} > 0`)
  ]
);

export const playtestPasswordCredentials = pgTable(
  "playtest_password_credentials",
  {
    playerId: text("player_id").primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check(
      "playtest_password_credentials_password_hash_check",
      sql`${table.passwordHash} like '$argon2id$%' and char_length(${table.passwordHash}) between 64 and 255`
    ),
    check(
      "playtest_password_credentials_timestamps_check",
      sql`${table.createdAt} <= ${table.updatedAt}`
    )
  ]
);

export const playtestAuthHandles = pgTable(
  "playtest_auth_handles",
  {
    id: text("id").primaryKey(),
    selector: text("selector").notNull(),
    secretDigest: text("secret_digest").notNull(),
    purpose: text("purpose").notNull(),
    state: text("state").notNull().default("grant"),
    requestFingerprint: text("request_fingerprint"),
    playerId: text("player_id").references(() => players.id, { onDelete: "restrict" }),
    credentialId: text("credential_id")
      .references((): AnyPgColumn => playtestRecoveryCredentials.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true })
  },
  (table) => [
    uniqueIndex("playtest_auth_handles_selector_unique").on(table.selector),
    index("playtest_auth_handles_player_state_idx").on(table.playerId, table.state),
    check(
      "playtest_auth_handles_purpose_check",
      sql`${table.purpose} in ('enrollment', 'recovery', 'password')`
    ),
    check(
      "playtest_auth_handles_state_check",
      sql`${table.state} in ('grant', 'recovery_verified', 'authenticated', 'revoked')`
    ),
    check(
      "playtest_auth_handles_expiry_check",
      sql`${table.createdAt} < ${table.expiresAt}`
    ),
    check(
      "playtest_auth_handles_digest_check",
      sql`char_length(${table.secretDigest}) = 64
        and (${table.requestFingerprint} is null or char_length(${table.requestFingerprint}) = 64)`
    ),
    check(
      "playtest_auth_handles_lifecycle_check",
      sql`(
        ${table.state} = 'grant'
        and ${table.purpose} in ('enrollment', 'recovery')
        and ${table.playerId} is null and ${table.credentialId} is null
        and ${table.authenticatedAt} is null and ${table.revokedAt} is null
      ) or (
        ${table.state} = 'recovery_verified'
        and ${table.purpose} = 'recovery'
        and ${table.playerId} is not null and ${table.credentialId} is not null
        and ${table.authenticatedAt} is null and ${table.revokedAt} is null
      ) or (
        ${table.state} = 'authenticated'
        and ${table.playerId} is not null
        and ((${table.purpose} = 'enrollment' and ${table.credentialId} is null and ${table.requestFingerprint} is not null)
          or (${table.purpose} = 'recovery' and ${table.credentialId} is not null)
          or (${table.purpose} = 'password' and ${table.credentialId} is null and ${table.requestFingerprint} is null))
        and ${table.authenticatedAt} between ${table.createdAt} and ${table.expiresAt}
        and ${table.revokedAt} is null
      ) or (
        ${table.state} = 'revoked' and ${table.revokedAt} is not null
      )`
    )
  ]
);

export const playtestRecoveryCredentials = pgTable(
  "playtest_recovery_credentials",
  {
    id: text("id").primaryKey(),
    selector: text("selector").notNull(),
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    secretHash: text("secret_hash").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("active"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    rotatedFromCredentialId: text("rotated_from_credential_id")
      .references((): AnyPgColumn => playtestRecoveryCredentials.id, { onDelete: "restrict" }),
    consumedByHandleId: text("consumed_by_handle_id")
      .references(() => playtestAuthHandles.id, { onDelete: "restrict" })
  },
  (table) => [
    uniqueIndex("playtest_recovery_credentials_selector_unique").on(table.selector),
    uniqueIndex("playtest_recovery_credentials_player_version_unique")
      .on(table.playerId, table.version),
    uniqueIndex("playtest_recovery_credentials_one_active_per_player")
      .on(table.playerId)
      .where(sql`${table.status} = 'active'`),
    check(
      "playtest_recovery_credentials_status_check",
      sql`${table.status} in ('active', 'consumed')`
    ),
    check(
      "playtest_recovery_credentials_lifecycle_check",
      sql`(${table.status} = 'active' and ${table.consumedAt} is null and ${table.consumedByHandleId} is null)
        or (${table.status} = 'consumed' and ${table.consumedAt} is not null)`
    ),
    check("playtest_recovery_credentials_version_check", sql`${table.version} > 0`),
    check("playtest_recovery_credentials_expiry_check", sql`${table.issuedAt} < ${table.expiresAt}`)
  ]
);

export const playerSeasonStates = pgTable(
  "player_season_states",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("dormant"),
    credentialBalance: integer("credential_balance").notNull().default(0),
    commanderLevel: integer("commander_level").notNull().default(1),
    totalXpUnits: bigint("total_xp_units", { mode: "number" }).notNull().default(0),
    unspentCommanderPoints: integer("unspent_commander_points").notNull().default(0),
    assignedRegionId: text("assigned_region_id"),
    initialPlanetId: text("initial_planet_id"),
    stateVersion: integer("state_version").notNull().default(0)
  },
  (table) => [
    primaryKey({
      name: "player_season_states_player_season_pk",
      columns: [table.playerId, table.seasonId]
    }),
    check(
      "player_season_states_status_check",
      sql`${table.status} in ('dormant', 'enrolled', 'active', 'settled')`
    ),
    check("player_season_states_credential_check", sql`${table.credentialBalance} >= 0`),
    check("player_season_states_total_xp_check", sql`${table.totalXpUnits} between 0 and ${COMMANDER_MAX_XP_SQL}`),
    check("player_season_states_commander_level_check", sql`${table.commanderLevel} between 1 and ${COMMANDER_MAX_LEVEL_SQL}`),
    check("player_season_states_unspent_points_check", sql`${table.unspentCommanderPoints} >= 0`),
    check(
      "player_season_states_level_xp_check",
      sql`${table.totalXpUnits} >= public.commander_cumulative_xp_v2(${table.commanderLevel})
        and (${table.commanderLevel} = ${COMMANDER_MAX_LEVEL_SQL} or ${table.totalXpUnits} < public.commander_cumulative_xp_v2(${table.commanderLevel} + 1))`
    ),
    check(
      "player_season_states_unspent_level_check",
      sql`${table.unspentCommanderPoints} <= ${table.commanderLevel} - 1`
    ),
    check("player_season_states_version_check", sql`${table.stateVersion} >= 0`)
  ]
);

export const expansionLicensePurchaseReceipts = pgTable(
  "expansion_license_purchase_receipts",
  {
    id: text("id").primaryKey(),
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    inputFingerprint: text("input_fingerprint").notNull(),
    kind: text("kind").notNull(),
    seasonId: text("season_id")
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    quoteVersion: text("quote_version").notNull(),
    quoteFingerprint: text("quote_fingerprint").notNull(),
    creditPrice: integer("credit_price").notNull(),
    credentialPrice: integer("credential_price").notNull(),
    creditsSpent: integer("credits_spent").notNull(),
    credentialsSpent: integer("credentials_spent").notNull(),
    maxCreditsToSpend: integer("max_credits_to_spend").notNull(),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("expansion_license_receipts_player_idempotency_unique")
      .on(table.playerId, table.idempotencyKey),
    check("expansion_license_receipts_kind_check", sql`${table.kind} in ('permanent', 'seasonal')`),
    check("expansion_license_receipts_ordinal_check", sql`(${table.kind} = 'permanent' and ${table.ordinal} between 1 and 20) or (${table.kind} = 'seasonal' and ${table.ordinal} between 1 and 10)`),
    check("expansion_license_receipts_input_fingerprint_check", sql`char_length(${table.inputFingerprint}) = 64`),
    check("expansion_license_receipts_quote_fingerprint_check", sql`char_length(${table.quoteFingerprint}) = 64`),
    check("expansion_license_receipts_prices_check", sql`${table.creditPrice} >= 0 and ${table.credentialPrice} >= 0`),
    check("expansion_license_receipts_spend_check", sql`${table.creditsSpent} >= 0 and ${table.credentialsSpent} >= 0 and ${table.maxCreditsToSpend} >= 0`),
    check(
      "expansion_license_receipts_scope_check",
      sql`(${table.kind} = 'permanent' and ${table.seasonId} is null)
        or (${table.kind} = 'seasonal' and ${table.seasonId} is not null)`
    )
  ]
);

export const accountPermanentExpansionLicenses = pgTable(
  "account_permanent_expansion_licenses",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    receiptId: text("receipt_id").notNull(),
    acquiredAt: createdAt()
  },
  (table) => [
    primaryKey({ name: "account_permanent_expansion_licenses_pk", columns: [table.playerId, table.ordinal] }),
    uniqueIndex("account_permanent_expansion_licenses_receipt_unique").on(table.receiptId),
    check("account_permanent_expansion_licenses_ordinal_check", sql`${table.ordinal} between 1 and 20`)
  ]
);

export const seasonalExpansionLicenses = pgTable(
  "seasonal_expansion_licenses",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    receiptId: text("receipt_id").notNull(),
    acquiredAt: createdAt()
  },
  (table) => [
    primaryKey({
      name: "seasonal_expansion_licenses_pk",
      columns: [table.playerId, table.seasonId, table.ordinal]
    }),
    uniqueIndex("seasonal_expansion_licenses_receipt_unique").on(table.receiptId),
    check("seasonal_expansion_licenses_ordinal_check", sql`${table.ordinal} between 1 and 10`)
  ]
);

export const accountFleetCapacityExpansions = pgTable(
  "account_fleet_capacity_expansions",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    ordinal: integer("ordinal").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    inputFingerprint: text("input_fingerprint").notNull(),
    creditPrice: integer("credit_price").notNull(),
    creditsSpent: integer("credits_spent").notNull(),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({
      name: "account_fleet_capacity_expansions_pk",
      columns: [table.playerId, table.kind, table.ordinal]
    }),
    uniqueIndex("account_fleet_capacity_expansions_player_idempotency_unique")
      .on(table.playerId, table.idempotencyKey),
    check("account_fleet_capacity_expansions_kind_check", sql`${table.kind} in ('carrier', 'ship')`),
    check("account_fleet_capacity_expansions_ordinal_check", sql`${table.ordinal} >= 1`),
    check("account_fleet_capacity_expansions_fingerprint_check", sql`char_length(${table.inputFingerprint}) = 64`),
    check("account_fleet_capacity_expansions_price_check", sql`${table.creditPrice} >= 0 and ${table.creditsSpent} >= 0`)
  ]
);

export const seasonSettlements = pgTable(
  "season_settlements",
  {
    settlementId: text("settlement_id").primaryKey(),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    checkpoint: text("checkpoint").notNull(),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("season_settlements_season_unique").on(table.seasonId),
    check("season_settlements_id_check", sql`char_length(${table.settlementId}) > 0`),
    check("season_settlements_checkpoint_check", sql`char_length(${table.checkpoint}) > 0`)
  ]
);

export const commanderXpEvents = pgTable(
  "commander_xp_events",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    eventId: text("event_id").notNull(),
    inputFingerprint: text("input_fingerprint").notNull(),
    xpRuleVersion: text("xp_rule_version").notNull(),
    eventKind: text("event_kind").notNull(),
    repeatKey: text("repeat_key").notNull(),
    baseXp: integer("base_xp").notNull(),
    bandBaseXp: integer("band_base_xp").notNull(),
    eligibleForCatchUp: boolean("eligible_for_catch_up").notNull(),
    awardedXp: integer("awarded_xp").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    awardedAt: timestamp("awarded_at", { withTimezone: true }).notNull()
  },
  (table) => [
    uniqueIndex("commander_xp_events_player_event_unique")
      .on(table.playerId, table.eventId),
    index("commander_xp_events_repeat_history_idx")
      .on(table.playerId, table.seasonId, table.repeatKey, table.awardedAt),
    check("commander_xp_events_event_id_check", sql`char_length(${table.eventId}) > 0`),
    check(
      "commander_xp_events_input_fingerprint_check",
      sql`char_length(${table.inputFingerprint}) = 64`
    ),
    check("commander_xp_events_rule_version_check", sql`char_length(${table.xpRuleVersion}) > 0`),
    check("commander_xp_events_event_kind_check", sql`char_length(${table.eventKind}) > 0`),
    check("commander_xp_events_repeat_key_check", sql`char_length(${table.repeatKey}) > 0`),
    check("commander_xp_events_base_xp_check", sql`${table.baseXp} >= 0`),
    check("commander_xp_events_band_base_xp_check", sql`${table.bandBaseXp} > 0`),
    check("commander_xp_events_awarded_xp_check", sql`${table.awardedXp} >= 0`)
  ]
);

export const commanderSeasonRecords = pgTable(
  "commander_season_records",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    finalLevel: integer("final_level").notNull(),
    finalTotalXpUnits: bigint("final_total_xp_units", { mode: "number" }).notNull(),
    finalStateVersion: integer("final_state_version").notNull(),
    memorialData: jsonb("memorial_data").$type<Record<string, unknown>>().notNull().default({}),
    archivedAt: timestamp("archived_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "commander_season_records_player_season_pk",
      columns: [table.playerId, table.seasonId]
    }),
    check("commander_season_records_level_check", sql`${table.finalLevel} between 1 and ${COMMANDER_MAX_LEVEL_SQL}`),
    check(
      "commander_season_records_total_xp_check",
      sql`${table.finalTotalXpUnits} between 0 and ${COMMANDER_MAX_XP_SQL}`
    ),
    check("commander_season_records_state_version_check", sql`${table.finalStateVersion} >= 0`)
  ]
);

export const commanderSkillAllocations = pgTable(
  "commander_skill_allocations",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    skillKey: text("skill_key").notNull(),
    points: integer("points").notNull()
  },
  (table) => [
    primaryKey({
      name: "commander_skill_allocations_player_season_skill_pk",
      columns: [table.playerId, table.seasonId, table.skillKey]
    }),
    check("commander_skill_allocations_skill_key_check", sql`char_length(${table.skillKey}) > 0`),
    check("commander_skill_allocations_points_check", sql`${table.points} > 0`)
  ]
);

export const commanderSkillAllocationReceipts = pgTable(
  "commander_skill_allocation_receipts",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    inputFingerprint: text("input_fingerprint").notNull(),
    seasonId: text("season_id").notNull(),
    skillKey: text("skill_key").notNull(),
    targetLevel: integer("target_level").notNull(),
    cost: integer("cost").notNull(),
    resultStateVersion: integer("result_state_version").notNull(),
    receipt: jsonb("receipt").$type<CommanderSkillAllocationResult>().notNull(),
    createdAt: createdAt()
  },
  (table) => [
    primaryKey({
      name: "commander_skill_allocation_receipts_player_key_pk",
      columns: [table.playerId, table.idempotencyKey]
    }),
    foreignKey({
      name: "commander_skill_receipts_season_fk",
      columns: [table.seasonId],
      foreignColumns: [commanderSeasons.id]
    }).onDelete("restrict"),
    check(
      "commander_skill_allocation_receipts_fingerprint_check",
      sql`char_length(${table.inputFingerprint}) = 64`
    ),
    check(
      "commander_skill_allocation_receipts_idempotency_key_check",
      sql`char_length(${table.idempotencyKey}) between 8 and 128`
    ),
    check(
      "commander_skill_allocation_receipts_skill_key_check",
      sql`${table.skillKey} in ('metalSpecialist', 'gasSpecialist', 'crystalSpecialist', 'bargaining', 'storageSpecialist', 'smuggler', 'planetaryConstruction', 'engineer', 'governance', 'supremeCommand', 'aquadron', 'cartography', 'sharpShooter')`
    ),
    check(
      "commander_skill_allocation_receipts_level_check",
      sql`${table.targetLevel} between 1 and 10`
    ),
    check("commander_skill_allocation_receipts_cost_check", sql`${table.cost} between 1 and 10`),
    check(
      "commander_skill_allocation_receipts_state_version_check",
      sql`${table.resultStateVersion} > 0`
    )
  ]
);

export const alliances = pgTable("alliances", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  tag: text("tag").notNull().unique(),
  color: text("color").notNull()
});

export const allianceMembers = pgTable("alliance_members", {
  playerId: text("player_id")
    .primaryKey()
    .references(() => players.id, { onDelete: "cascade" }),
  allianceId: text("alliance_id")
    .notNull()
    .references(() => alliances.id, { onDelete: "cascade" })
});

export const allianceGovernance = pgTable('alliance_governance', {
 allianceId:text('alliance_id').primaryKey().references(()=>alliances.id,{onDelete:'cascade'}),
 description:text('description').notNull().default(''),flag:text('flag').notNull().default('star'),
 capacityFloor:integer('capacity_floor').notNull().default(0),legacy:boolean('legacy').notNull().default(false),createdAt:createdAt()
},t=>[check('alliance_governance_capacity_floor_check',sql`${t.capacityFloor}>=0`)]);
export const allianceOffices = pgTable('alliance_offices', {
 playerId:text('player_id').primaryKey().references(()=>allianceMembers.playerId,{onDelete:'cascade'}),
 role:text('role').notNull().default('member'),joinedAt:timestamp('joined_at',{withTimezone:true}).notNull().defaultNow()
},t=>[check('alliance_offices_role_check',sql`${t.role} in ('member','seniorMember','officer','seniorOfficer','leader')`)]);
export const allianceRequests = pgTable('alliance_requests', {
 id:text('id').primaryKey(),kind:text('kind').notNull(),
 allianceId:text('alliance_id').notNull().references(()=>alliances.id,{onDelete:'cascade'}),
 targetAllianceId:text('target_alliance_id').references(()=>alliances.id,{onDelete:'cascade'}),
 playerId:text('player_id').references(()=>players.id,{onDelete:'cascade'}),
 actorId:text('actor_id').notNull().references(()=>players.id),status:text('status').notNull().default('pending'),createdAt:createdAt()
},t=>[index('alliance_requests_pending').on(t.allianceId,t.status),check('alliance_requests_kind_check',sql`${t.kind} in ('application','invitation','friendship','peace')`),check('alliance_requests_status_check',sql`${t.status} in ('pending','accepted','rejected','withdrawn','invalidated')`)]);
export const allianceEvents = pgTable('alliance_events', {
 id:text('id').primaryKey(),allianceId:text('alliance_id').notNull(),actorId:text('actor_id').notNull(),body:text('body').notNull(),createdAt:createdAt()
},t=>[index('alliance_events_timeline').on(t.allianceId,t.createdAt)]);
export const allianceCommandReceipts = pgTable('alliance_command_receipts', {
 actorId:text('actor_id').notNull().references(()=>players.id,{onDelete:'cascade'}),commandId:text('command_id').notNull(),
 fingerprint:text('fingerprint').notNull(),result:jsonb('result').$type<{allianceId:string|null}>().notNull(),createdAt:createdAt()
},t=>[primaryKey({columns:[t.actorId,t.commandId]})]);

export const allianceSeasonParticipants = pgTable(
  "alliance_season_participants",
  {
    allianceId: text("alliance_id").notNull()
      .references(() => alliances.id, { onDelete: "cascade" }),
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    seasonId: text("season_id").notNull()
      .references(() => commanderSeasons.id, { onDelete: "restrict" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "alliance_season_participants_alliance_player_season_pk",
      columns: [table.allianceId, table.playerId, table.seasonId]
    }),
    uniqueIndex("alliance_season_participants_player_season_unique")
      .on(table.playerId, table.seasonId)
  ]
);

export const allianceRelations = pgTable(
  "alliance_relations",
  {
    fromAllianceId: text("from_alliance_id")
      .notNull()
      .references(() => alliances.id, { onDelete: "cascade" }),
    toAllianceId: text("to_alliance_id")
      .notNull()
      .references(() => alliances.id, { onDelete: "cascade" }),
    relation: text("relation").notNull()
  },
  (table) => [primaryKey({ columns: [table.fromAllianceId, table.toAllianceId] })]
);

export const systems = pgTable("systems", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  mapRegion: text("map_region").notNull().default("main"),
  x: doublePrecision("x").notNull(),
  y: doublePrecision("y").notNull()
}, (table) => [
  check("systems_map_region_check", sql`${table.mapRegion} in ('main', 'voidFortress')`),
  index("systems_map_region_idx").on(table.mapRegion, table.id)
]);

export const sectorMetadata = pgTable("sector_metadata", {
  id: text("id").primaryKey(),
  seed: text("seed").notNull(),
  contentVersion: text("content_version").notNull()
});

export const planets = pgTable("planets", {
  id: text("id").primaryKey(),
  systemId: text("system_id")
    .notNull()
    .references(() => systems.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  ownerId: text("owner_id").references(() => players.id, { onDelete: "set null" }),
  ownerAcquiredAt: timestamp("owner_acquired_at", { withTimezone: true }),
  planetType: text("planet_type").notNull(),
  speciesBonusSpecies: text("species_bonus_species").notNull(),
  speciesBonusValue: doublePrecision("species_bonus_value").notNull(),
  slots: integer("slots").notNull(),
  efficiency: integer("efficiency").notNull(),
  abundanceMetal: doublePrecision("abundance_metal").notNull(),
  abundanceGas: doublePrecision("abundance_gas").notNull(),
  abundanceCrystal: doublePrecision("abundance_crystal").notNull(),
  citadelType: text("citadel_type")
});

export const planetBirthSlots = pgTable(
  "planet_birth_slots",
  {
    planetId: text("planet_id").primaryKey()
      .references(() => planets.id, { onDelete: "restrict" }),
    assignedPlayerId: text("assigned_player_id")
      .references(() => players.id, { onDelete: "restrict" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("planet_birth_slots_assigned_player_unique").on(table.assignedPlayerId),
    index("planet_birth_slots_available_idx")
      .on(table.planetId)
      .where(sql`${table.assignedPlayerId} is null`),
    check(
      "planet_birth_slots_assignment_check",
      sql`(${table.assignedPlayerId} is null and ${table.assignedAt} is null)
        or (${table.assignedPlayerId} is not null and ${table.assignedAt} is not null)`
    )
  ]
);

export const planetBookmarks = pgTable('planet_bookmarks', {
  playerId: text('player_id').notNull().references(() => players.id, {onDelete:'cascade'}),
  planetId: text('planet_id').notNull().references(() => planets.id, {onDelete:'cascade'}),
  note: text('note').notNull().default(''),
  bookmarked: boolean('is_bookmarked').notNull().default(true),
  createdAt: createdAt()
}, table => [
  primaryKey({columns:[table.playerId,table.planetId]}),
  check('planet_bookmarks_note_length',sql`char_length(${table.note}) <= 120`)
]);

export const motherships = pgTable(
  "motherships",
  {
    ownerId: text("owner_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    anchoragePlanetId: text("anchorage_planet_id")
      .references(() => planets.id, { onDelete: "set null" }),
    state: text("state").notNull(),
    stateVersion: integer("state_version").notNull().default(0),
    coreLevel: integer("core_level").notNull().default(1),
    harborLevel: integer("harbor_level").notNull().default(1),
    shieldLevel: integer("shield_level").notNull().default(1),
    defenseSupportLevel: integer("defense_support_level").notNull().default(1),
    blueprintResearchLevel: integer("blueprint_research_level").notNull().default(1),
    jumpCooldownEndsAt: timestamp("jump_cooldown_ends_at", { withTimezone: true }),
    harborPosture: text("harbor_posture").notNull().default("sheltered"),
    pendingHarborPosture: text("pending_harbor_posture"),
    harborPostureCompletesAt: timestamp("harbor_posture_completes_at", { withTimezone: true }),
    shieldState: text("shield_state").notNull().default("inactive"),
    shieldActivatesAt: timestamp("shield_activates_at", { withTimezone: true }),
    shieldEndsAt: timestamp("shield_ends_at", { withTimezone: true }),
    shieldCooldownEndsAt: timestamp("shield_cooldown_ends_at", { withTimezone: true }),
    recoveryProtectionEndsAt: timestamp("recovery_protection_ends_at", { withTimezone: true }),
    lastLostAnchorageX: doublePrecision("last_lost_anchorage_x"),
    lastLostAnchorageY: doublePrecision("last_lost_anchorage_y"),
    lastLostAnchorageAt: timestamp("last_lost_anchorage_at", { withTimezone: true }),
    evacuationEventId: text("evacuation_event_id"),
    createdAt: createdAt()
  },
  (table) => [
    check("motherships_state_check", sql`${table.state} in ('anchored', 'jumping', 'evacuating', 'evacuation_wait', 'exiled')`),
    check("motherships_anchorage_state_check", sql`(${table.state} = 'anchored') = (${table.anchoragePlanetId} is not null)`),
    check("motherships_levels_check", sql`${table.coreLevel} between 1 and 20
      and ${table.harborLevel} between 1 and 20
      and ${table.shieldLevel} between 1 and 20
      and ${table.defenseSupportLevel} between 1 and 20
      and ${table.blueprintResearchLevel} between 1 and 20
      and ${table.harborLevel} <= ${table.coreLevel}
      and ${table.shieldLevel} <= ${table.coreLevel}
      and ${table.defenseSupportLevel} <= ${table.coreLevel}
      and ${table.blueprintResearchLevel} <= ${table.coreLevel}`),
    check("motherships_state_version_check", sql`${table.stateVersion} >= 0`),
    check("motherships_harbor_posture_check", sql`${table.harborPosture} in ('sheltered', 'defending')`),
    check("motherships_pending_posture_check", sql`${table.pendingHarborPosture} is null or ${table.pendingHarborPosture} in ('sheltered', 'defending')`),
    check("motherships_shield_state_check", sql`${table.shieldState} in ('inactive', 'preparing', 'active')`)
  ]
);

export const mothershipRefitJobs = pgTable(
  "mothership_refit_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull()
      .references(() => motherships.ownerId, { onDelete: "cascade" }),
    moduleType: text("module_type").notNull(),
    targetLevel: integer("target_level").notNull(),
    status: text("status").notNull(),
    paidResources: jsonb("paid_resources")
      .$type<{ metal: number; gas: number; crystal: number }>().notNull(),
    paidGodstones: jsonb("paid_godstones")
      .$type<{ redGodstone: number; yellowGodstone: number; blueGodstone: number }>().notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    completesAt: timestamp("completes_at", { withTimezone: true }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    xpAwardUnits: integer("xp_award_units").notNull().default(0),
    xpRuleVersion: text("xp_rule_version"),
    xpEventKind: text("xp_event_kind"),
    xpRepeatKey: text("xp_repeat_key"),
    xpBaseXp: integer("xp_base_xp"),
    xpBandBaseXp: integer("xp_band_base_xp"),
    xpEligibleForCatchUp: boolean("xp_eligible_for_catch_up"),
    frozenResult: jsonb("frozen_result").$type<FrozenDevelopmentOutcome>(),
    claimReceipt: jsonb("claim_receipt").$type<DevelopmentJobReceipt>(),
    invalidReason: text("invalid_reason"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    uniqueIndex("mothership_refit_jobs_active_owner_idx")
      .on(table.ownerId)
      .where(sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    index("mothership_refit_jobs_owner_status_idx")
      .on(table.ownerId, table.status, table.completesAt),
    check("mothership_refit_jobs_module_check", sql`${table.moduleType} in ('core', 'harbor', 'shield', 'defenseSupport', 'blueprintResearch')`),
    check("mothership_refit_jobs_target_level_check", sql`${table.targetLevel} between 2 and 20`),
    check("mothership_refit_jobs_status_check", sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated')`),
    check("mothership_refit_jobs_xp_award_units_check", sql`${table.xpAwardUnits} >= 0`),
    check("mothership_refit_jobs_xp_metadata_check", sql`(
      ${table.xpRuleVersion} is null and ${table.xpEventKind} is null and ${table.xpRepeatKey} is null
      and ${table.xpBaseXp} is null and ${table.xpBandBaseXp} is null and ${table.xpEligibleForCatchUp} is null
    ) or (
      ${table.xpRuleVersion} is not null and char_length(${table.xpRuleVersion}) > 0
      and ${table.xpEventKind} is not null and char_length(${table.xpEventKind}) > 0
      and ${table.xpRepeatKey} is not null and char_length(${table.xpRepeatKey}) > 0
      and ${table.xpBaseXp} is not null and ${table.xpBaseXp} >= 0
      and ${table.xpBandBaseXp} is not null and ${table.xpBandBaseXp} >= 0
      and ${table.xpEligibleForCatchUp} is not null
    )`)
  ]
);

export const mothershipBlueprintJobs = pgTable(
  "mothership_blueprint_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull()
      .references(() => motherships.ownerId, { onDelete: "cascade" }),
    blueprintType: text("blueprint_type").notNull(),
    status: text("status").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    completesAt: timestamp("completes_at", { withTimezone: true }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    xpAwardUnits: integer("xp_award_units").notNull().default(0),
    xpRuleVersion: text("xp_rule_version"),
    xpEventKind: text("xp_event_kind"),
    xpRepeatKey: text("xp_repeat_key"),
    xpBaseXp: integer("xp_base_xp"),
    xpBandBaseXp: integer("xp_band_base_xp"),
    xpEligibleForCatchUp: boolean("xp_eligible_for_catch_up"),
    frozenResult: jsonb("frozen_result").$type<FrozenDevelopmentOutcome>(),
    claimReceipt: jsonb("claim_receipt").$type<DevelopmentJobReceipt>(),
    invalidReason: text("invalid_reason"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    index("mothership_blueprint_jobs_owner_status_idx")
      .on(table.ownerId, table.status, table.completesAt),
    uniqueIndex("mothership_blueprint_jobs_active_target_idx")
      .on(table.ownerId, table.blueprintType)
      .where(sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    check("mothership_blueprint_jobs_status_check", sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated')`),
    check("mothership_blueprint_jobs_xp_award_units_check", sql`${table.xpAwardUnits} >= 0`),
    check("mothership_blueprint_jobs_xp_metadata_check", sql`(
      ${table.xpRuleVersion} is null and ${table.xpEventKind} is null and ${table.xpRepeatKey} is null
      and ${table.xpBaseXp} is null and ${table.xpBandBaseXp} is null and ${table.xpEligibleForCatchUp} is null
    ) or (
      ${table.xpRuleVersion} is not null and char_length(${table.xpRuleVersion}) > 0
      and ${table.xpEventKind} is not null and char_length(${table.xpEventKind}) > 0
      and ${table.xpRepeatKey} is not null and char_length(${table.xpRepeatKey}) > 0
      and ${table.xpBaseXp} is not null and ${table.xpBaseXp} >= 0
      and ${table.xpBandBaseXp} is not null and ${table.xpBandBaseXp} >= 0
      and ${table.xpEligibleForCatchUp} is not null
    )`)
  ]
);

export const planetEconomies = pgTable("planet_economies", {
  planetId: text("planet_id")
    .primaryKey()
    .references(() => planets.id, { onDelete: "cascade" }),
  ownerId: text("owner_id")
    .references(() => players.id, { onDelete: "set null" }),
    economyRuleVersion: text("economy_rule_version").notNull().default("slice-economy-1"),
  perHourMetal: integer("per_hour_metal").notNull(),
  perHourGas: integer("per_hour_gas").notNull(),
  perHourCrystal: integer("per_hour_crystal").notNull(),
  inventoryMetal: integer("inventory_metal").notNull(),
  inventoryGas: integer("inventory_gas").notNull(),
  inventoryCrystal: integer("inventory_crystal").notNull(),
  capacityMetal: integer("capacity_metal").notNull()
    .default(slicePlanetBaseRules.baseCapacity.metal),
  capacityGas: integer("capacity_gas").notNull()
    .default(slicePlanetBaseRules.baseCapacity.gas),
  capacityCrystal: integer("capacity_crystal").notNull()
    .default(slicePlanetBaseRules.baseCapacity.crystal),
  remainderMetalMilli: doublePrecision("remainder_metal_milli").notNull().default(0),
  remainderGasMilli: doublePrecision("remainder_gas_milli").notNull().default(0),
  remainderCrystalMilli: doublePrecision("remainder_crystal_milli").notNull().default(0),
  lastAccruedAt: timestamp("last_accrued_at", { withTimezone: true }).notNull().defaultNow(),
  stateVersion: integer("state_version").notNull().default(0)
});

export const planetStructures = pgTable(
  "planet_structures",
  {
    id: text("id").primaryKey(),
    planetId: text("planet_id").notNull()
      .references(() => planets.id, { onDelete: "cascade" }),
    slotIndex: integer("slot_index").notNull(),
    type: text("type").notNull(),
    level: integer("level").notNull(),
    version: integer("version").notNull().default(0),
    ruleVersion: text("rule_version").notNull(),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("planet_structures_planet_slot_unique").on(table.planetId, table.slotIndex),
    index("planet_structures_planet_type_idx").on(table.planetId, table.type),
    uniqueIndex("planet_structures_one_relic_center_per_planet")
      .on(table.planetId)
      .where(sql`${table.type} = 'citadelRelicCenter'`),
    check("planet_structures_slot_check", sql`${table.slotIndex} >= 0`),
    check("planet_structures_level_check", sql`${table.level} between 1 and 20`),
    check("planet_structures_version_check", sql`${table.version} >= 0`),
    check("planet_structures_type_check", sql`${table.type} in ('headquarters', 'metalExtractor', 'gasExtractor', 'crystalExtractor', 'barracks', 'shipyard', 'laboratory', 'scanningArray', 'planetaryDefense', 'storageTradeCenter', 'citadelRelicCenter')`)
  ]
);

export const structureJobs = pgTable(
  "structure_jobs",
  {
    id: text("id").primaryKey(),
    planetId: text("planet_id").notNull()
      .references(() => planets.id, { onDelete: "cascade" }),
    structureId: text("structure_id").notNull(),
    slotIndex: integer("slot_index").notNull(),
    type: text("type").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    oldLevel: integer("old_level").notNull(),
    targetLevel: integer("target_level").notNull(),
    paidCost: jsonb("paid_cost").$type<{ metal: number; gas: number; crystal: number }>().notNull(),
    refund: jsonb("refund").$type<{ metal: number; gas: number; crystal: number }>()
      .notNull().default({ metal: 0, gas: 0, crystal: 0 }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    completesAt: timestamp("completes_at", { withTimezone: true }).notNull(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    xpAwardUnits: integer("xp_award_units").notNull().default(0),
    xpRuleVersion: text("xp_rule_version"),
    xpEventKind: text("xp_event_kind"),
    xpRepeatKey: text("xp_repeat_key"),
    xpBaseXp: integer("xp_base_xp"),
    xpBandBaseXp: integer("xp_band_base_xp"),
    xpEligibleForCatchUp: boolean("xp_eligible_for_catch_up"),
    frozenResult: jsonb("frozen_result").$type<FrozenDevelopmentOutcome>(),
    claimReceipt: jsonb("claim_receipt").$type<DevelopmentJobReceipt>(),
    invalidReason: text("invalid_reason"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    index("structure_jobs_planet_status_idx").on(table.planetId, table.status),
    check("structure_jobs_slot_check", sql`${table.slotIndex} >= 0`),
    check("structure_jobs_kind_check", sql`${table.kind} in ('build', 'upgrade', 'remove')`),
    check("structure_jobs_status_check", sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated')`),
    check("structure_jobs_xp_award_units_check", sql`${table.xpAwardUnits} >= 0`),
    check("structure_jobs_xp_metadata_check", sql`(
      ${table.xpRuleVersion} is null and ${table.xpEventKind} is null and ${table.xpRepeatKey} is null
      and ${table.xpBaseXp} is null and ${table.xpBandBaseXp} is null and ${table.xpEligibleForCatchUp} is null
    ) or (
      ${table.xpRuleVersion} is not null and char_length(${table.xpRuleVersion}) > 0
      and ${table.xpEventKind} is not null and char_length(${table.xpEventKind}) > 0
      and ${table.xpRepeatKey} is not null and char_length(${table.xpRepeatKey}) > 0
      and ${table.xpBaseXp} is not null and ${table.xpBaseXp} >= 0
      and ${table.xpBandBaseXp} is not null and ${table.xpBandBaseXp} >= 0
      and ${table.xpEligibleForCatchUp} is not null
    )`),
    check("structure_jobs_levels_check", sql`${table.oldLevel} >= 0 and ((${table.kind} = 'remove' and ${table.targetLevel} = 0) or (${table.kind} in ('build', 'upgrade') and ${table.targetLevel} between 1 and 20))`)
  ]
);

export const structureFunctionJobs = pgTable(
  "structure_function_jobs",
  {
    id: text("id").primaryKey(),
    planetId: text("planet_id")
      .references(() => planets.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    structureId: text("structure_id"),
    structureType: text("structure_type").notNull(),
    kind: text("kind").notNull(),
    itemKey: text("item_key").notNull(),
    quantity: integer("quantity").notNull(),
    targetLevel: integer("target_level"),
    status: text("status").notNull(),
    paidCost: jsonb("paid_cost").$type<{ metal: number; gas: number; crystal: number }>().notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    completesAt: timestamp("completes_at", { withTimezone: true }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    xpAwardUnits: integer("xp_award_units").notNull().default(0),
    xpRuleVersion: text("xp_rule_version"),
    xpEventKind: text("xp_event_kind"),
    xpRepeatKey: text("xp_repeat_key"),
    xpBaseXp: integer("xp_base_xp"),
    xpBandBaseXp: integer("xp_band_base_xp"),
    xpEligibleForCatchUp: boolean("xp_eligible_for_catch_up"),
    frozenResult: jsonb("frozen_result").$type<FrozenDevelopmentOutcome>(),
    claimReceipt: jsonb("claim_receipt").$type<DevelopmentJobReceipt>(),
    invalidReason: text("invalid_reason"),
    sourcePlanetId: text("source_planet_id"),
    sourceStructureId: text("source_structure_id"),
    sourceStructureLevel: integer("source_structure_level"),
    detachedAt: timestamp("detached_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    index("structure_function_jobs_planet_status_idx")
      .on(table.planetId, table.status, table.completesAt),
    index("structure_function_jobs_actor_status_idx")
      .on(table.actorId, table.status),
    index("structure_function_jobs_planet_terminal_idx")
      .on(table.planetId, table.terminalAt),
    index("structure_function_jobs_planet_recent_idx")
      .on(table.planetId, sql`coalesce(${table.terminalAt}, ${table.claimedAt}, ${table.completesAt}) desc`, sql`${table.id} desc`),
    index("structure_function_jobs_structure_recent_idx")
      .on(table.planetId, table.structureId, sql`coalesce(${table.terminalAt}, ${table.claimedAt}, ${table.completesAt}) desc`, table.id.desc()),
    index("structure_function_jobs_planet_kind_idx")
      .on(table.planetId, table.kind, table.submittedAt.desc(), table.id.desc()),
    uniqueIndex("structure_function_jobs_active_structure_idx")
      .on(table.structureId)
      .where(sql`${table.kind} not in ('quickScan', 'deepScan')
        and ${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    uniqueIndex("structure_function_jobs_active_technology_idx")
      .on(table.planetId, table.itemKey)
      .where(sql`${table.kind} = 'researchTechnology' and ${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    uniqueIndex("structure_function_jobs_active_blueprint_idx")
      .on(table.actorId, table.itemKey)
      .where(sql`${table.kind} = 'researchBlueprint' and ${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    index("structure_function_jobs_actor_production_status_idx")
      .on(table.actorId, table.kind, table.status)
      .where(sql`${table.kind} in ('buildCarrier', 'buildShip')
        and ${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
    index("structure_function_jobs_detached_actor_status_idx")
      .on(table.actorId, table.status, table.readyAt, table.id)
      .where(sql`${table.planetId} is null and ${table.structureId} is null`),
    check("structure_function_jobs_quantity_check", sql`${table.quantity} between 1 and 2_147_483_647`),
    check("structure_function_jobs_target_level_check", sql`${table.targetLevel} is null or ${table.targetLevel} between 1 and 20`),
    check("structure_function_jobs_status_check", sql`${table.status} in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated')`),
    check("structure_function_jobs_xp_award_units_check", sql`${table.xpAwardUnits} >= 0`),
    check("structure_function_jobs_xp_metadata_check", sql`(
      ${table.xpRuleVersion} is null and ${table.xpEventKind} is null and ${table.xpRepeatKey} is null
      and ${table.xpBaseXp} is null and ${table.xpBandBaseXp} is null and ${table.xpEligibleForCatchUp} is null
    ) or (
      ${table.xpRuleVersion} is not null and char_length(${table.xpRuleVersion}) > 0
      and ${table.xpEventKind} is not null and char_length(${table.xpEventKind}) > 0
      and ${table.xpRepeatKey} is not null and char_length(${table.xpRepeatKey}) > 0
      and ${table.xpBaseXp} is not null and ${table.xpBaseXp} >= 0
      and ${table.xpBandBaseXp} is not null and ${table.xpBandBaseXp} >= 0
      and ${table.xpEligibleForCatchUp} is not null
    )`),
    check("structure_function_jobs_attachment_check", sql`
      (${table.planetId} is not null and ${table.structureId} is not null
        and ${table.sourcePlanetId} is null and ${table.sourceStructureId} is null
        and ${table.detachedAt} is null)
      or
      (${table.planetId} is null and ${table.structureId} is null
        and ${table.status} in ('readyToClaim', 'claimed')
        and ${table.kind} in ('quickScan', 'deepScan')
        and ${table.actorId} is not null and ${table.readyAt} is not null
        and ${table.frozenResult} is not null
        and ${table.sourceStructureLevel} is not null and ${table.sourceStructureLevel} > 0
        and ${table.frozenResult}->>'kind' = 'scanDiscovery'
        and ${table.sourcePlanetId} is not null and ${table.sourceStructureId} is not null
        and ${table.frozenResult}->'value'->>'scanningArrayId' = ${table.sourceStructureId}
        and ${table.frozenResult}->'value'->>'scanType' = case ${table.kind}
          when 'quickScan' then 'quick' else 'deep' end
        and (${table.frozenResult}->'value'->>'sourceStructureLevel')::integer = ${table.sourceStructureLevel}
        and coalesce(${table.frozenResult}->'value'->>'seed', '') <> ''
        and ${table.detachedAt} is not null)
    `)
  ]
);

export const planetTechnologies = pgTable(
  "planet_technologies",
  {
    planetId: text("planet_id").notNull()
      .references(() => planets.id, { onDelete: "cascade" }),
    structureId: text("structure_id").notNull()
      .references(() => planetStructures.id, { onDelete: "cascade" }),
    slotIndex: integer("slot_index").notNull().default(0),
    type: text("type").notNull(),
    level: integer("level").notNull(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.planetId, table.type] }),
    uniqueIndex("planet_technologies_structure_slot_unique")
      .on(table.structureId, table.slotIndex),
    check("planet_technologies_level_check", sql`${table.level} between 1 and 20`),
    check("planet_technologies_slot_check", sql`${table.slotIndex} >= 0`),
    check("planet_technologies_type_check", sql`${table.type} in ('metalExtraction', 'gasExtraction', 'crystalExtraction', 'planetaryStorage', 'shipDefense')`)
  ]
);

export const playerBlueprints = pgTable(
  "player_blueprints",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull(),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [primaryKey({ columns: [table.playerId, table.type] })]
);

export const playerBlueprintItems = pgTable(
  "player_blueprint_items",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    count: integer("count").notNull().default(0),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.playerId, table.type] }),
    check("player_blueprint_items_count_check", sql`${table.count} >= 0`)
  ]
);

export const planetBlueprintIntegrations = pgTable(
  "planet_blueprint_integrations",
  {
    planetId: text("planet_id").notNull()
      .references(() => planets.id, { onDelete: "cascade" }),
    blueprintType: text("blueprint_type").notNull(),
    status: text("status").notNull(),
    level: integer("level").notNull().default(1),
    efficiencyBonusPpm: integer("efficiency_bonus_ppm").notNull().default(0),
    certifiedAt: timestamp("certified_at", { withTimezone: true }),
    adaptedAt: timestamp("adapted_at", { withTimezone: true }),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.planetId, table.blueprintType] }),
    check("planet_blueprint_integrations_status_check", sql`${table.status} in ('certifying', 'certified', 'adapting', 'adapted')`),
    check("planet_blueprint_integrations_level_check", sql`${table.level} between 0 and 10`),
    check("planet_blueprint_integrations_efficiency_check", sql`${table.efficiencyBonusPpm} between 0 and 900`)
  ]
);

export const scanMissions = pgTable(
  "scan_missions",
  {
    id: text("id").primaryKey(),
    planetId: text("planet_id")
      .references(() => planets.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    scanningArrayId: text("scanning_array_id")
      .references(() => planetStructures.id, { onDelete: "set null" }),
    scanType: text("scan_type").notNull(),
    missionType: text("mission_type").notNull(),
    status: text("status").notNull(),
    fleetId: text("fleet_id").references(() => fleets.id, { onDelete: "set null" }),
    reward: jsonb("reward").$type<{
      resources: { metal: number; gas: number; crystal: number };
      credits: number;
      godstone: string | null;
      blueprint: string | null;
    }>().notNull(),
    catalog: jsonb("catalog").$type<{
      catalogKey: string;
      displayName: string;
      level: number;
      skullCount: 0 | 1 | 3;
      canonicalDurationMs: number;
      runtimeDurationMs: number;
      combatXp: number;
      missionXp: number;
      credits: number;
      enemyMk1: number;
      enemyMk2: number;
      specialRewardNote: string | null;
    }>(),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull(),
    completesAt: timestamp("completes_at", { withTimezone: true }),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    reservationStatus: text("reservation_status").$type<ScanReservationStatus>()
      .notNull().default("consumed"),
    reservedAt: timestamp("reserved_at", { withTimezone: true }),
    originPlanetId: text("origin_planet_id")
      .references(() => planets.id, { onDelete: "set null" }),
    returnPlanetId: text("return_planet_id")
      .references(() => planets.id, { onDelete: "set null" }),
    outboundAt: timestamp("outbound_at", { withTimezone: true }),
    executingAt: timestamp("executing_at", { withTimezone: true }),
    returningAt: timestamp("returning_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    rewardOutcome: jsonb("reward_outcome").$type<MissionReport["rewardOutcome"]>(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    index("scan_missions_active_scanning_array_idx").on(table.scanningArrayId)
      .where(sql`${table.reservationStatus} in ('reserved', 'consumed') and ${table.acknowledgedAt} is null`),
    index("scan_missions_actor_status_idx").on(table.actorId, table.status),
    index("scan_missions_actor_unack_discovered_idx")
      .on(table.actorId, table.discoveredAt.desc(), table.id.asc())
      .where(sql`${table.acknowledgedAt} is null and ${table.status} in ('discovered', 'outbound', 'executing', 'returning', 'completed', 'failed')`),
    index("scan_missions_expiration_idx")
      .on(table.discoveredAt, table.id)
      .where(sql`(${table.status} = 'discovered' or (${table.status} = 'failed' and ${table.rewardOutcome} is null and ${table.completedAt} is null and ${table.acknowledgedAt} is null))`),
    index("scan_missions_pending_settlement_idx")
      .on(table.completedAt, table.id)
      .where(sql`${table.status} = 'completed' and ${table.acknowledgedAt} is null`),
    index("scan_missions_fleet_active_idx").on(table.fleetId, table.status)
      .where(sql`${table.status} in ('outbound', 'executing', 'returning')`),
    // Revalidation also reads withdrawn missions; the active-only index cannot serve it.
    index("scan_missions_fleet_status_idx").on(table.fleetId, table.status),
    index("scan_missions_planet_reserved_idx")
      .on(table.planetId, table.actorId, table.reservationStatus, table.discoveredAt)
      .where(sql`${table.acknowledgedAt} is null`),
    check("scan_missions_scan_type_check", sql`${table.scanType} in ('quick', 'deep')`),
    check("scan_missions_type_check", sql`${table.missionType} in ('resource', 'pirate', 'special')`),
    check("scan_missions_status_check", sql`${table.status} in ('discovered', 'outbound', 'executing', 'returning', 'completed', 'withdrawn', 'failed')`),
    check("scan_missions_reservation_status_check", sql`${table.reservationStatus} in ('reserved', 'released', 'consumed', 'invalidated')`)
  ]
);

export const playerGodstones = pgTable(
  "player_godstones",
  {
    playerId: text("player_id").notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    count: integer("count").notNull().default(0),
    ruleVersion: text("rule_version").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.playerId, table.type] }),
    check("player_godstones_count_check", sql`${table.count} >= 0`),
    check("player_godstones_type_check", sql`${table.type} in ('redGodstone', 'yellowGodstone', 'blueGodstone')`)
  ]
);

export const planetGarrisons = pgTable("planet_garrisons", {
  planetId: text("planet_id")
    .primaryKey()
    .references(() => planets.id, { onDelete: "cascade" }),
  troops: integer("troops").notNull(),
  carriers: integer("carriers").notNull().default(0),
  spyDrones: integer("spy_drones").notNull().default(0),
  scanLevel: integer("scan_level").notNull().default(1)
});

export const planetGarrisonShips = pgTable(
  "planet_garrison_ships",
  {
    planetId: text("planet_id")
      .notNull()
      .references(() => planetGarrisons.planetId, { onDelete: "cascade" }),
    shipModel: text("ship_model").notNull(),
    count: integer("count").notNull()
  },
  (table) => [primaryKey({ columns: [table.planetId, table.shipModel] })]
);

// No FK by design: HQ claims enqueue while holding a planet lock; worker
// validates identifiers after acquiring fleet locks in its own transaction.
export const abandonedPlanetRetreats = pgTable("abandoned_planet_retreats", {
  fleetId: text("fleet_id").primaryKey(),
  planetId: text("planet_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull()
});

export const fleets = pgTable("fleets", {
  id: text("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).default(sql`clock_timestamp()`),
  ownerId: text("owner_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("航母"),
  avoidCombat: boolean("avoid_combat").notNull().default(false),
  carrierModel: text("carrier_model").notNull(),
  carrierLevel: integer("carrier_level").notNull().default(0),
  carrierGodstoneType: text("carrier_godstone_type"),
  capacity: integer("capacity").notNull(),
  systemId: text("system_id")
    .references(() => systems.id, { onDelete: "restrict" }),
  stationedPlanetId: text("stationed_planet_id").references(() => planets.id, {
    onDelete: "set null"
  }),
  status: text("status").notNull(),
  troops: integer("troops").notNull(),
  cargoSpyDrones: integer("cargo_spy_drones").notNull().default(0),
  cargoMetal: integer("cargo_metal").notNull(),
  cargoGas: integer("cargo_gas").notNull(),
  cargoCrystal: integer("cargo_crystal").notNull(),
  currentTargetId: text("current_target_id").references(() => planets.id, {
    onDelete: "set null"
  }),
  dueAt: timestamp("due_at", { withTimezone: true }),
  harborOwnerId: text("harbor_owner_id")
    .references(() => motherships.ownerId, { onDelete: "set null" }),
  harborBerthCost: integer("harbor_berth_cost"),
  harborRuleVersion: text("harbor_rule_version")
}, (table) => [
  check("fleets_status_check", sql`${table.status} in ('idle', 'traveling', 'docked', 'destroyed')`),
  check("fleets_name_check", sql`char_length(trim(${table.name})) between 1 and 24`),
  check("fleets_carrier_level_check", sql`${table.carrierLevel} between 0 and 20`),
  check(
    "fleets_carrier_godstone_type_check",
    sql`${table.carrierGodstoneType} is null or ${table.carrierGodstoneType} in ('redGodstone', 'yellowGodstone', 'blueGodstone')`
  ),
  check(
    "fleets_harbor_fields_check",
    sql`(${table.harborOwnerId} is null and ${table.harborBerthCost} is null and ${table.harborRuleVersion} is null) or (${table.harborOwnerId} is not null and ${table.harborBerthCost} > 0 and ${table.harborRuleVersion} is not null)`
  ),
  check(
    "fleets_docked_harbor_check",
    sql`(${table.status} = 'docked') = (${table.harborOwnerId} is not null)`
  ),
  index("fleets_owner_status_stationed_idx").on(table.ownerId, table.status, table.stationedPlanetId)
]);

export const fleetGroups = pgTable("fleet_groups", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: createdAt()
}, (table) => [
  index("fleet_groups_owner_idx").on(table.ownerId, table.createdAt, table.id),
  check("fleet_groups_name_check", sql`char_length(trim(${table.name})) between 1 and 24`)
]);

export const fleetGroupMembers = pgTable("fleet_group_members", {
  groupId: text("group_id").notNull()
    .references(() => fleetGroups.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull()
    .references(() => fleets.id, { onDelete: "cascade" }),
  ordinal: integer("ordinal").notNull()
}, (table) => [
  primaryKey({ name: "fleet_group_members_pk", columns: [table.groupId, table.fleetId] }),
  uniqueIndex("fleet_group_members_fleet_unique").on(table.fleetId),
  uniqueIndex("fleet_group_members_ordinal_unique").on(table.groupId, table.ordinal),
  check("fleet_group_members_ordinal_check", sql`${table.ordinal} >= 0`)
]);

export const fleetShips = pgTable(
  "fleet_ships",
  {
    fleetId: text("fleet_id")
      .notNull()
      .references(() => fleets.id, { onDelete: "cascade" }),
    shipModel: text("ship_model").notNull(),
    count: integer("count").notNull()
  },
  (table) => [primaryKey({ columns: [table.fleetId, table.shipModel] })]
);

export const fleetOrders = pgTable(
  "fleet_orders",
  {
    id: text("id").primaryKey(),
    fleetId: text("fleet_id")
      .notNull()
      .references(() => fleets.id, { onDelete: "restrict" }),
    actorId: text("actor_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    kind: text("kind").notNull(),
    originPlanetId: text("origin_planet_id")
      .references(() => planets.id, { onDelete: "restrict" }),
    targetPlanetId: text("target_planet_id")
      .notNull()
      .references(() => planets.id, { onDelete: "restrict" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    battleRuleVersion: text("rule_version").notNull(),
    travelRuleVersion: text("travel_rule_version").notNull(),
    seed: text("seed").notNull()
  },
  (table) => [
    index("fleet_orders_idempotency_prefix_idx")
      .on(table.idempotencyKey.op("text_pattern_ops")),
    index("fleet_orders_active_actor_due_idx")
      .on(table.actorId, table.dueAt, table.id)
      .where(sql`${table.status} in ('scheduled', 'resolving')`),
    index("fleet_orders_active_target_due_idx")
      .on(table.targetPlanetId, table.dueAt, table.id)
      .where(sql`${table.status} in ('scheduled', 'resolving')`),
    index("fleet_orders_fleet_active_idx")
      .on(table.fleetId, table.status)
      .where(sql`${table.status} in ('scheduled', 'resolving')`),
    index("fleet_orders_fleet_kind_idx")
      .on(table.fleetId, table.kind),
    // NPC compatibility queries include traveling/arrived as well as the
    // current active states, which cannot use the narrower partial indexes.
    index("fleet_orders_actor_status_idx").on(table.actorId, table.status),
    index("fleet_orders_void_defense_history_idx")
      .on(table.fleetId, table.submittedAt.desc(), table.id.desc())
      .where(sql`${table.actorId} = 'void-npc-faction' and ${table.kind} = 'transfer' and ${table.status} = 'resolved' and ${table.idempotencyKey} like 'void:defend:%'`),
    index("fleet_orders_void_transfer_response_idx")
      .on(table.targetPlanetId, table.submittedAt, table.originPlanetId)
      .where(sql`${table.actorId} = 'void-npc-faction' and ${table.kind} = 'transfer'`)
  ]
);

export const fleetDispatchBatches = pgTable(
  "fleet_dispatch_batches",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull().references(() => players.id, { onDelete: "restrict" }),
    kind: text("kind").notNull(),
    targetPlanetId: text("target_planet_id").notNull().references(() => planets.id, { onDelete: "restrict" }),
    syncMode: text("sync_mode").notNull(),
    status: text("status").notNull().default("scheduled"),
    orderIds: jsonb("order_ids").$type<string[]>().notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: createdAt()
  },
  (table) => [
    index("fleet_dispatch_batches_order_ids_gin_idx").using("gin", table.orderIds),
    check("fleet_dispatch_batches_kind_check", sql`${table.kind} in ('attack', 'transport', 'transfer', 'station')`),
    check("fleet_dispatch_batches_sync_mode_check", sql`${table.syncMode} in ('slowest','independent')`),
    check("fleet_dispatch_batches_status_check", sql`${table.status} in ('scheduled', 'failed', 'completed')`)
  ]
);

export const fleetDispatchBatchOrders = pgTable(
  "fleet_dispatch_batch_orders",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => fleetDispatchBatches.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => fleetOrders.id, { onDelete: "cascade" })
  },
  (table) => [
    primaryKey({
      name: "fleet_dispatch_batch_orders_pk",
      columns: [table.batchId, table.orderId]
    }),
    uniqueIndex("fleet_dispatch_batch_orders_order_unique").on(table.orderId)
  ]
);

export const fleetOrderLegs = pgTable(
  "fleet_order_legs",
  {
    orderId: text("order_id")
      .notNull()
      .references(() => fleetOrders.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    mode: text("mode").notNull(),
    fromSystemId: text("from_system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "restrict" }),
    toSystemId: text("to_system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "restrict" }),
    viaPlanetId: text("via_planet_id").references(() => planets.id, { onDelete: "set null" }),
    durationMs: integer("duration_ms").notNull(),
    startProgressPpm: integer("start_progress_ppm").notNull().default(0),
    endProgressPpm: integer("end_progress_ppm").notNull().default(1_000_000)
  },
  (table) => [primaryKey({ columns: [table.orderId, table.sequence] })]
);

export const fleetOrderUnits = pgTable(
  "fleet_order_units",
  {
    orderId: text("order_id")
      .notNull()
      .references(() => fleetOrders.id, { onDelete: "cascade" }),
    unitType: text("unit_type").notNull(),
    count: integer("count").notNull()
  },
  (table) => [primaryKey({ columns: [table.orderId, table.unitType] })]
);

export const coordinatedAttacks = pgTable(
  "coordinated_attacks",
  {
    id: text("id").primaryKey(),
    creatorId: text("creator_id").notNull().references(() => players.id, { onDelete: "restrict" }),
    targetPlanetId: text("target_planet_id").notNull().references(() => planets.id, { onDelete: "restrict" }),
    combatAt: timestamp("combat_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("scheduled"),
    version: integer("version").notNull().default(0),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull(),
    createdAt: createdAt()
  },
  (table) => [
    index("coordinated_attacks_target_combat_idx").on(table.targetPlanetId, table.combatAt),
    check("coordinated_attacks_status_check", sql`${table.status} in ('scheduled', 'locked', 'resolving', 'completed', 'cancelled')`),
    check("coordinated_attacks_version_check", sql`${table.version} >= 0`)
  ]
);

export const coordinatedAttackInvites = pgTable(
  "coordinated_attack_invites",
  {
    id: text("id").primaryKey(),
    attackId: text("attack_id").notNull().references(() => coordinatedAttacks.id, { onDelete: "cascade" }),
    inviteePlayerId: text("invitee_player_id").notNull().references(() => players.id, { onDelete: "cascade" }),
    invitedByPlayerId: text("invited_by_player_id").notNull().references(() => players.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("pending"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("coordinated_attack_invites_attack_player_unique").on(table.attackId, table.inviteePlayerId),
    check("coordinated_attack_invites_status_check", sql`${table.status} in ('pending', 'accepted', 'withdrawn')`)
  ]
);

export const coordinatedAttackEntries = pgTable(
  "coordinated_attack_entries",
  {
    id: text("id").primaryKey(),
    attackId: text("attack_id").notNull().references(() => coordinatedAttacks.id, { onDelete: "cascade" }),
    playerId: text("player_id").notNull().references(() => players.id, { onDelete: "restrict" }),
    fleetId: text("fleet_id").notNull().references(() => fleets.id, { onDelete: "restrict" }),
    orderId: text("order_id").references(() => fleetOrders.id, { onDelete: "restrict" }),
    shortestEtaAt: timestamp("shortest_eta_at", { withTimezone: true }).notNull(),
    synchronizedEtaAt: timestamp("synchronized_eta_at", { withTimezone: true }).notNull(),
    routeSnapshot: jsonb("route_snapshot").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("joined"),
    version: integer("version").notNull().default(0),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("coordinated_attack_entries_attack_fleet_unique").on(table.attackId, table.fleetId),
    uniqueIndex("coordinated_attack_entries_active_fleet_unique").on(table.fleetId)
      .where(sql`${table.status} in ('joined', 'locked', 'resolving')`),
    check("coordinated_attack_entries_status_check", sql`${table.status} in ('joined', 'left', 'locked', 'resolving', 'completed', 'rejected')`),
    check("coordinated_attack_entries_version_check", sql`${table.version} >= 0`)
  ]
);

export const battleEngagements = pgTable(
  "battle_engagements",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .unique()
      .references(() => fleetOrders.id, { onDelete: "restrict" }),
    targetPlanetId: text("target_planet_id")
      .notNull()
      .references(() => planets.id, { onDelete: "restrict" }),
    attackerFleetId: text("attacker_fleet_id")
      .notNull()
      .references(() => fleets.id, { onDelete: "restrict" }),
    attackerId: text("attacker_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    defenderId: text("defender_id")
      .references(() => players.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    currentPhase: text("current_phase").notNull(),
    combatAt: timestamp("combat_at", { withTimezone: true }),
    nextPhaseAt: timestamp("next_phase_at", { withTimezone: true }),
    attackerShips: jsonb("attacker_ships").$type<Record<string, number>>().notNull(),
    defenderShips: jsonb("defender_ships").$type<Record<string, number>>().notNull(),
    defenderFleetIds: jsonb("defender_fleet_ids").$type<string[]>().notNull().default([]),
    groundAttack: integer("ground_attack").notNull(),
    groundDefense: integer("ground_defense").notNull(),
    defenderDefensePpm: integer("defender_defense_ppm").notNull().default(10_000),
    version: integer("version").notNull().default(0),
    ruleVersion: text("rule_version").notNull(),
    seed: text("seed").notNull(),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true })
  },
  (table) => [
    uniqueIndex("battle_engagements_active_target_idx")
      .on(table.targetPlanetId)
      .where(sql`${table.status} = 'active'`),
    check("battle_engagements_status_check", sql`${table.status} in ('active', 'resolved', 'interrupted')`),
    check("battle_engagements_phase_check", sql`${table.currentPhase} in ('ship', 'bombardment', 'ground', 'occupation')`),
    check("battle_engagements_counts_check", sql`${table.groundAttack} >= 0 and ${table.groundDefense} >= 0 and ${table.defenderDefensePpm} >= 10000 and ${table.version} >= 0`)
  ]
);

export const battleEngagementParticipants = pgTable(
  "battle_engagement_participants",
  {
    participantId: text("participant_id").primaryKey(),
    engagementId: text("engagement_id")
      .notNull()
      .references(() => battleEngagements.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .references(() => fleetOrders.id, { onDelete: "restrict" }),
    fleetId: text("fleet_id")
      .notNull()
      .references(() => fleets.id, { onDelete: "restrict" }),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    allianceId: text("alliance_id"),
    side: text("side").notNull(),
    arrivalAt: timestamp("arrival_at", { withTimezone: true }).notNull(),
    shipsBefore: jsonb("ships_before").$type<Record<string, number>>().notNull(),
    troopsBefore: integer("troops_before").notNull(),
    shipsAfter: jsonb("ships_after").$type<Record<string, number>>().notNull(),
    troopsAfter: integer("troops_after").notNull(),
    effectiveOutput: integer("effective_output").notNull().default(0),
    terminalAction: text("terminal_action"),
    createdAt: createdAt()
  },
  (table) => [
    uniqueIndex("battle_participants_active_order_idx").on(table.orderId)
      .where(sql`${table.terminalAction} is null`),
    uniqueIndex("battle_participants_engagement_fleet_idx").on(table.engagementId, table.fleetId),
    check("battle_participants_side_check", sql`${table.side} in ('attacker', 'defender')`),
    check("battle_participants_counts_check", sql`${table.troopsBefore} >= 0 and ${table.troopsAfter} >= 0 and ${table.effectiveOutput} >= 0`),
    check("battle_participants_terminal_check", sql`${table.terminalAction} is null or ${table.terminalAction} in ('stationed', 'returning', 'destroyed', 'spent', 'rejected')`)
  ]
);

export const battleEngagementPhases = pgTable(
  "battle_engagement_phases",
  {
    engagementId: text("engagement_id")
      .notNull()
      .references(() => battleEngagements.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    phase: text("phase").notNull(),
    attackerLosses: jsonb("attacker_losses").$type<Record<string, number>>().notNull(),
    defenderLosses: jsonb("defender_losses").$type<Record<string, number>>().notNull(),
    outcome: text("outcome").notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({ columns: [table.engagementId, table.sequence] }),
    check("battle_engagement_phases_sequence_check", sql`${table.sequence} >= 0`),
    check("battle_engagement_phases_phase_check", sql`${table.phase} in ('ship', 'bombardment', 'ground', 'occupation')`)
  ]
);

export const espionageOrders = pgTable(
  "espionage_orders",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    sourcePlanetId: text("source_planet_id")
      .references(() => planets.id, { onDelete: "restrict" }),
    targetPlanetId: text("target_planet_id")
      .notNull()
      .references(() => planets.id, { onDelete: "restrict" }),
    droneCount: integer("drone_count").notNull(),
    attackerScanLevel: integer("attacker_scan_level").notNull(),
    distanceEfficiencyPpm: integer("distance_efficiency_ppm").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ruleVersion: text("rule_version").notNull(),
    seed: text("seed").notNull()
  },
  (table) => [
    check(
      "espionage_orders_distance_efficiency_check",
      sql`${table.distanceEfficiencyPpm} between 2500 and 10000`
    )
  ]
);

export const reports = pgTable("reports", {
  id: text("id").primaryKey(),
  category: text("category").notNull(),
  orderId: text("order_id").notNull(),
  missionId: text("mission_id"),
  ruleVersion: text("rule_version").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt()
}, (table) => [
  uniqueIndex("reports_mission_id_unique").on(table.missionId).where(sql`${table.missionId} is not null`),
  index("reports_inbox_visible_id_idx").on(table.id)
    .where(sql`${table.category} in ('battle','espionage','detected-spy','transport','alliance') or (${table.category} = 'mission' and ${table.payload}->>'status' = 'completed')`),
  index("reports_category_created_idx").on(table.category, table.createdAt.desc(), table.id.desc())
]);

export const reportParticipants = pgTable(
  "report_participants",
  {
    reportId: text("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true })
  },
  (table) => [
    primaryKey({ columns: [table.reportId, table.playerId] }),
    index("report_participants_player_active_idx")
      .on(table.playerId, table.reportId)
      .where(sql`${table.deletedAt} is null`),
    index("report_participants_unread_active_idx")
      .on(table.playerId, table.reportId)
      .where(sql`${table.readAt} is null and ${table.deletedAt} is null`),
    index('report_participants_unread_player_idx').on(table.playerId).where(sql`${table.readAt} is null`)
  ]
);

export const dueJobs = pgTable("due_jobs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  entityId: text("entity_id").notNull(),
  actorId: text("actor_id").references(() => players.id, { onDelete: "restrict" }),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  retryAfter: timestamp("retry_after", { withTimezone: true }),
  status: text("status").notNull(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimReceipt: jsonb("claim_receipt").$type<RelicProductionReceipt>(),
  invalidReason: text("invalid_reason")
}, (table) => [
  // Settlement and replay paths also inspect terminal jobs, so an active-only
  // index cannot cover their entity lookup.
  index("due_jobs_entity_kind_idx").on(table.entityId, table.kind),
  index("due_jobs_active_entity_kind_due_idx").on(table.entityId, table.kind, table.dueAt)
    .where(sql`${table.status} in ('scheduled', 'resolving')`),
  uniqueIndex("due_jobs_active_relic_production_unique").on(table.entityId)
    .where(sql`${table.kind} = 'relic_production' and ${table.status} in ('scheduled', 'resolving', 'readyToClaim')`),
  check("due_jobs_relic_lifecycle_check", sql`${table.kind} <> 'relic_production' or (
    (${table.status} = 'scheduled' and ${table.actorId} is not null and ${table.leaseUntil} is null
      and ${table.readyAt} is null and ${table.claimedAt} is null
      and ${table.claimReceipt} is null and ${table.invalidReason} is null)
    or (${table.status} = 'resolving' and ${table.actorId} is not null and ${table.leaseUntil} is not null
      and ${table.readyAt} is null and ${table.claimedAt} is null
      and ${table.claimReceipt} is null and ${table.invalidReason} is null)
    or (${table.status} = 'readyToClaim' and ${table.actorId} is not null and ${table.leaseUntil} is null
      and ${table.readyAt} is not null and ${table.readyAt} >= ${table.dueAt} and ${table.claimedAt} is null
      and ${table.claimReceipt} is null and ${table.invalidReason} is null)
    or (${table.status} = 'claimed' and ${table.actorId} is not null and ${table.leaseUntil} is null
      and ${table.readyAt} is not null and ${table.readyAt} >= ${table.dueAt}
      and ${table.claimedAt} is not null and ${table.claimedAt} >= ${table.readyAt}
      and ${table.claimReceipt} is not null and ${table.invalidReason} is null)
    or (${table.status} = 'invalidated' and ${table.leaseUntil} is null
      and ${table.claimedAt} is null and ${table.claimReceipt} is null
      and ${table.invalidReason} is not null and char_length(${table.invalidReason}) > 0)
    or (${table.status} = 'failed' and ${table.leaseUntil} is null
      and ${table.claimedAt} is null and ${table.claimReceipt} is null
      and ${table.invalidReason} is not null and char_length(${table.invalidReason}) > 0)
  )`)
]);

export const processedCommands = pgTable("processed_commands", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  actorId: text("actor_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  responseVersion: text("response_version").notNull(),
  response: receiptJsonb("response").notNull(),
  createdAt: createdAt()
});

export const receiptCompactionState = pgTable("receipt_compaction_state", {
  id: text("id").primaryKey(),
  afterKey: text("after_key"),
  nextPassAt: timestamp("next_pass_at", { withTimezone: true }).notNull().defaultNow(),
  lastCompletedAt: timestamp("last_completed_at", { withTimezone: true }),
  scanned: bigint("scanned", { mode: "number" }).notNull().default(0),
  compacted: bigint("compacted", { mode: "number" }).notNull().default(0),
  savedBytes: bigint("saved_bytes", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const outboxEvents = pgTable("outbox_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  entityId: text("entity_id").notNull(),
  eventVersion: text("event_version").notNull(),
  phase: text("phase"),
  requestId: text("request_id"),
  ruleVersion: text("rule_version"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  claimToken: text("claim_token"),
  claimedAt: timestamp("claimed_at", { withTimezone: true })
});

export const playerVoidCrystals = pgTable("player_void_crystals", {
  playerId: text("player_id").primaryKey().references(() => players.id, { onDelete: "cascade" }),
  count: integer("count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const voidCarrierCrystalReconciliations = pgTable(
  "void_carrier_crystal_reconciliations",
  {
    jobId: text("job_id").primaryKey().references(() => structureFunctionJobs.id, { onDelete: "restrict" }),
    playerId: text("player_id").notNull().references(() => players.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    crystalsDeducted: integer("crystals_deducted").notNull(),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("void_carrier_crystal_reconciliations_quantity_check", sql`${table.quantity} > 0`),
    check("void_carrier_crystal_reconciliations_deduction_check", sql`${table.crystalsDeducted} = ${table.quantity} * 25`)
  ]
);

export const voidRewardThresholdReconciliations = pgTable(
  "void_reward_threshold_reconciliations",
  {
    engagementId: text("engagement_id").notNull(),
    playerId: text("player_id").notNull(),
    creditedCrystals: integer("credited_crystals").notNull(),
    correctedCrystals: integer("corrected_crystals").notNull(),
    excessCrystals: integer("excess_crystals").notNull(),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({
      name: "void_reward_threshold_reconciliations_pk",
      columns: [table.engagementId, table.playerId]
    }),
    check(
      "void_reward_threshold_reconciliations_values_check",
      sql`${table.creditedCrystals} >= 0
        and ${table.correctedCrystals} >= 0
        and ${table.excessCrystals} > 0
        and ${table.excessCrystals} = ${table.creditedCrystals} - ${table.correctedCrystals}`
    )
  ]
);

export const voidIdentityReconciliations = pgTable(
  "void_identity_reconciliations",
  {
    entityKind: text("entity_kind").notNull(),
    entityId: text("entity_id").notNull(),
    reservedValue: text("reserved_value").notNull(),
    originalValue: text("original_value").notNull(),
    originalKey: text("original_key"),
    replacementValue: text("replacement_value").notNull(),
    replacementKey: text("replacement_key"),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({
      name: "void_identity_reconciliations_pk",
      columns: [table.entityKind, table.entityId, table.reservedValue]
    }),
    check(
      "void_identity_reconciliations_kind_check",
      sql`${table.entityKind} in ('player-name', 'alliance-name', 'alliance-tag')`
    )
  ]
);

export const voidNpcPlayers = pgTable("void_npc_players", {
  playerId: text("player_id").primaryKey().references(() => players.id, { onDelete: "restrict" }),
  enabled: boolean("enabled").notNull().default(false),
  nextRespawnAt: timestamp("next_respawn_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt()
});

export const playerActivity = pgTable("player_activity", {
  playerId: text("player_id").primaryKey().references(() => players.id, { onDelete: "cascade" }),
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow()
});

export const voidOutposts = pgTable("void_outposts", {
  id: text("id").primaryKey(),
  planetId: text("planet_id").notNull().unique().references(() => planets.id, { onDelete: "restrict" }),
  npcPlayerId: text("npc_player_id").notNull().references(() => voidNpcPlayers.playerId, { onDelete: "restrict" }),
  productionAt: timestamp("production_at", { withTimezone: true }).notNull(),
  decisionAt: timestamp("decision_at", { withTimezone: true }).notNull(),
  profile: text("profile").notNull().default("standard"),
  lostAt: timestamp("lost_at", { withTimezone: true }),
  createdAt: createdAt()
}, (table) => [
  check("void_outposts_profile_check", sql`${table.profile} in ('standard', 'fortress')`),
  index("void_outposts_profile_active_idx").on(table.profile, table.decisionAt)
    .where(sql`${table.lostAt} is null`)
]);

/** One persistent fortress lure operation per NPC; reservations survive restarts. */
export const voidTacticalPlans = pgTable("void_tactical_plans", {
  npcPlayerId: text("npc_player_id").primaryKey().references(() => voidNpcPlayers.playerId, { onDelete: "restrict" }),
  targetPlanetId: text("target_planet_id").notNull().references(() => planets.id, { onDelete: "restrict" }),
  targetOwnerId: text("target_owner_id").notNull().references(() => players.id, { onDelete: "restrict" }),
  phase: text("phase").notNull(),
  baselineCombatShips: integer("baseline_combat_ships").notNull(),
  baselineFleetCount: integer("baseline_fleet_count").notNull(),
  baitOrderIds: jsonb("bait_order_ids").$type<string[]>().notNull(),
  reservedFleetIds: jsonb("reserved_fleet_ids").$type<string[]>().notNull(),
  observeAfter: timestamp("observe_after", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  cooldownUntil: timestamp("cooldown_until", { withTimezone: true }).notNull(),
  lastOutcome: text("last_outcome").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
}, table => [
  check("void_tactical_plans_phase_check", sql`${table.phase} in ('observing','cooldown')`),
  check("void_tactical_plans_counts_check", sql`${table.baselineCombatShips} >= 0 and ${table.baselineFleetCount} >= 0`),
  check("void_tactical_plans_arrays_check", sql`jsonb_typeof(${table.baitOrderIds}) = 'array' and jsonb_typeof(${table.reservedFleetIds}) = 'array'`)
]);

export const voidHostilityEvents = pgTable("void_hostility_events", {
  orderId: text("order_id").primaryKey().references(() => fleetOrders.id, { onDelete: "restrict" }),
  engagementId: text("engagement_id").notNull().references(() => battleEngagements.id, { onDelete: "restrict" }),
  attackerPlayerId: text("attacker_player_id").notNull().references(() => players.id, { onDelete: "restrict" }),
  defenderVoidPlayerId: text("defender_void_player_id").notNull().references(() => voidNpcPlayers.playerId, { onDelete: "restrict" }),
  targetPlanetId: text("target_planet_id").notNull().references(() => planets.id, { onDelete: "restrict" }),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull()
}, (table) => [
  index("void_hostility_events_attacker_occurred_idx")
    .on(table.attackerPlayerId, table.occurredAt)
]);

export const voidFleetOrigins = pgTable("void_fleet_origins", {
  fleetId: text("fleet_id").primaryKey().references(() => fleets.id, { onDelete: "cascade" }),
  outpostId: text("outpost_id").notNull().references(() => voidOutposts.id, { onDelete: "restrict" })
}, table => [index("void_fleet_origins_outpost_idx").on(table.outpostId)]);

export const voidBattleRewardReceipts = pgTable("void_battle_reward_receipts", {
  engagementId: text("engagement_id").notNull().references(() => battleEngagements.id, { onDelete: "restrict" }),
  playerId: text("player_id").notNull().references(() => players.id, { onDelete: "restrict" }),
  combatKills: integer("combat_kills").notNull(),
  crystals: integer("crystals").notNull(),
  awardedAt: timestamp("awarded_at", { withTimezone: true }).notNull()
}, table => [primaryKey({ columns: [table.engagementId, table.playerId] }),
  check("void_battle_reward_receipts_nonnegative", sql`${table.combatKills} >= 0 and (${table.crystals} = floor(${table.combatKills} / 1000.0) or ${table.crystals} = floor(${table.combatKills} / 2000.0))`)]);

export const invites = pgTable("invites", {
  id: text("id").primaryKey(),
  selector: text("selector").notNull().unique(),
  codeHash: text("code_hash").notNull().unique(),
  playerId: text("player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: createdAt()
});
