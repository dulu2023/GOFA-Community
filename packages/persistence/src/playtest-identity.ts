import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { argon2id, hash as hashArgon2, verify as verifyArgon2 } from "argon2";
import { and, asc, eq, gt, isNull, lte, ne, sql } from "drizzle-orm";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { slicePlanetBaseV3Rules } from "@gofa/content/planet-base-rules-v3";
import { slicePlanetBaseV4Rules } from "@gofa/content/planet-base-rules-v4";
import { slicePlanetBaseV5Rules } from "@gofa/content/planet-base-rules-v5";
import { carrierHangarCapacity } from "@gofa/domain";
import type { Database } from "./db.js";
import { ensurePlanetEconomy, initializeNewHeadquartersResources } from "./planet-economy.js";
import { allocateFleetNames } from "./fleet-names.js";
import {
  commanderSeasons,
  fleets,
  fleetShips,
  motherships,
  planetGarrisons,
  planetStructures,
  planets,
  players,
  playerSeasonStates,
  playtestAuthHandles,
  playtestPasswordCredentials,
  playtestRecoveryCredentials,
  systems
} from "./schema.js";

export type PlaytestGrantPurpose = "enrollment" | "recovery";
export type PlaytestHandlePurpose = PlaytestGrantPurpose | "password";
export type PlaytestHandleState = "grant" | "recovery_verified" | "authenticated" | "revoked";

type ClockOptions = { now?: Date };

const GRANT_TTL_MS = 10 * 60 * 1000;
const AUTHENTICATED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RECOVERY_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;
const TOKEN_PATTERN = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
let dummyRecoveryHashPromise: Promise<string> | undefined;
let dummyPasswordHashPromise: Promise<string> | undefined;

type PlaytestPlanetBaseRuleVersion =
  | typeof slicePlanetBaseRules.ruleVersion
  | typeof slicePlanetBaseV2Rules.ruleVersion
  | typeof slicePlanetBaseV3Rules.ruleVersion
  | typeof slicePlanetBaseV4Rules.ruleVersion
  | typeof slicePlanetBaseV5Rules.ruleVersion;

export function configuredPlaytestPlanetBaseRuleVersion(): PlaytestPlanetBaseRuleVersion {
  const playtestVersion = process.env.PLAYTEST_RULE_VERSION;
  const baseVersion = process.env.PLANET_BASE_RULE_VERSION;
  if (playtestVersion !== undefined && baseVersion !== undefined && playtestVersion !== baseVersion) {
    throw new Error(
      `Conflicting playtest base rule versions: PLAYTEST_RULE_VERSION=${playtestVersion}, PLANET_BASE_RULE_VERSION=${baseVersion}`
    );
  }
  const value = playtestVersion ?? baseVersion;
  if (value === undefined) return slicePlanetBaseV4Rules.ruleVersion;
  if (value === slicePlanetBaseRules.ruleVersion || value === slicePlanetBaseV2Rules.ruleVersion
    || value === slicePlanetBaseV3Rules.ruleVersion || value === slicePlanetBaseV4Rules.ruleVersion
    || value === slicePlanetBaseV5Rules.ruleVersion) {
    return value;
  }
  throw new Error(`Unsupported playtest planet base rule version: ${value}`);
}

export function normalizePlayerNameKey(name: string): string {
  return name.normalize("NFKC").trim().toLocaleLowerCase("und");
}

const RESERVED_VOID_PLAYER_NAME_KEY = "void #1309";

function secretDigest(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function parseHandleToken(token: string): { selector: string; digest: string } | null {
  const match = TOKEN_PATTERN.exec(token);
  if (!match) return null;
  return { selector: match[1]!, digest: secretDigest(match[2]!) };
}

function digestMatches(actualHex: string, expectedHex: string): boolean {
  const actual = Buffer.from(actualHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === 32 && expected.length === 32 && timingSafeEqual(actual, expected);
}

export type PlaytestIdentityErrorCode =
  | "ENROLLMENT_GRANT_INVALID"
  | "ENROLLMENT_INPUT_INVALID"
  | "ENROLLMENT_ALREADY_USED"
  | "COMMANDER_NAME_TAKEN"
  | "PLAYTEST_FULL"
  | "AUTHENTICATION_FAILED"
  | "PASSWORD_INPUT_INVALID"
  | "PASSWORD_SETUP_FAILED"
  | "RECOVERY_FAILED"
  | "RECOVERY_VERSION_STALE"
  | "RECOVERY_ACKNOWLEDGEMENT_FAILED";

export class PlaytestIdentityError extends Error {
  readonly code: PlaytestIdentityErrorCode;

  constructor(code: PlaytestIdentityErrorCode) {
    super(code);
    this.name = "PlaytestIdentityError";
    this.code = code;
  }
}

function fail(code: PlaytestIdentityErrorCode): never {
  throw new PlaytestIdentityError(code);
}

function constraintName(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const record = current as Record<string, unknown>;
    if (typeof record.constraint_name === "string") return record.constraint_name;
    current = record.cause;
  }
  return undefined;
}

export async function issuePlaytestGrant(
  database: Database,
  purpose: PlaytestGrantPurpose,
  options: ClockOptions = {}
): Promise<string> {
  const now = options.now ?? new Date();
  const selector = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  await database.orm.insert(playtestAuthHandles).values({
    id: randomUUID(),
    selector,
    secretDigest: secretDigest(secret),
    purpose,
    state: "grant",
    createdAt: now,
    expiresAt: new Date(now.getTime() + GRANT_TTL_MS)
  });
  return `${selector}.${secret}`;
}

export type ResolvedPlaytestHandle = {
  state: PlaytestHandleState;
  purpose: PlaytestHandlePurpose;
  player: { id: string; name: string; species: string } | null;
  passwordConfigured: boolean;
  recoveryVersion: number;
  recoveryAcknowledgedVersion: number;
  recoverySetupRequired: boolean;
};

export async function resolvePlaytestHandle(
  database: Database,
  token: string,
  options: ClockOptions = {}
): Promise<ResolvedPlaytestHandle | null> {
  const parsed = parseHandleToken(token);
  if (!parsed) return null;
  const now = options.now ?? new Date();
  const [resolved] = await database.orm.select({
    secretDigest: playtestAuthHandles.secretDigest,
    state: playtestAuthHandles.state,
    purpose: playtestAuthHandles.purpose,
    handlePlayerId: playtestAuthHandles.playerId,
    expiresAt: playtestAuthHandles.expiresAt,
    playerId: players.id,
    playerName: players.name,
    playerSpecies: players.species,
    recoveryVersion: players.recoveryVersion,
    recoveryAcknowledgedVersion: players.recoveryAcknowledgedVersion,
    passwordPlayerId: playtestPasswordCredentials.playerId
  }).from(playtestAuthHandles)
    .leftJoin(players, eq(players.id, playtestAuthHandles.playerId))
    .leftJoin(playtestPasswordCredentials, eq(playtestPasswordCredentials.playerId, players.id))
    .where(eq(playtestAuthHandles.selector, parsed.selector));
  if (!resolved || !digestMatches(resolved.secretDigest, parsed.digest)
    || resolved.state === "revoked" || resolved.expiresAt <= now) {
    return null;
  }
  if (!resolved.handlePlayerId) {
    return {
      state: resolved.state as PlaytestHandleState,
      purpose: resolved.purpose as PlaytestGrantPurpose,
      player: null,
      passwordConfigured: false,
      recoveryVersion: 0,
      recoveryAcknowledgedVersion: 0,
      recoverySetupRequired: true
    };
  }
  if (resolved.playerId === null || resolved.playerName === null || resolved.playerSpecies === null
    || resolved.recoveryVersion === null || resolved.recoveryAcknowledgedVersion === null) {
    return null;
  }
  const passwordConfigured = resolved.passwordPlayerId !== null;
  return {
    state: resolved.state as PlaytestHandleState,
    purpose: resolved.purpose as PlaytestHandlePurpose,
    player: { id: resolved.playerId, name: resolved.playerName, species: resolved.playerSpecies },
    passwordConfigured,
    recoveryVersion: resolved.recoveryVersion,
    recoveryAcknowledgedVersion: resolved.recoveryAcknowledgedVersion,
    recoverySetupRequired: !passwordConfigured
  };
}

export type CreatePlaytestAccountInput = {
  commanderName: string;
  password: string;
  species: "terran" | "nivelian" | "vossk";
};

export type CreatedPlaytestAccount = {
  playerId: string;
  commanderName: string;
  species: CreatePlaytestAccountInput["species"];
  planetId: string;
  fleetId: string;
};

async function accountForPlayer(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  playerId: string
): Promise<CreatedPlaytestAccount> {
  const [player] = await tx.select({
    id: players.id, name: players.name, species: players.species,
    commanderSeasonId: players.commanderSeasonId
  }).from(players).where(eq(players.id, playerId));
  const [seasonState] = player?.commanderSeasonId
    ? await tx.select({ initialPlanetId: playerSeasonStates.initialPlanetId })
        .from(playerSeasonStates)
        .where(and(
          eq(playerSeasonStates.playerId, playerId),
          eq(playerSeasonStates.seasonId, player.commanderSeasonId)
        ))
    : [];
  const [fleet] = await tx.select({ id: fleets.id }).from(fleets)
    .where(eq(fleets.ownerId, playerId)).orderBy(asc(fleets.id)).limit(1);
  if (!player || !seasonState?.initialPlanetId || !fleet) fail("ENROLLMENT_GRANT_INVALID");
  return {
    playerId: player.id,
    commanderName: player.name,
    species: player.species as CreatePlaytestAccountInput["species"],
    planetId: seasonState.initialPlanetId,
    fleetId: fleet.id
  };
}

type PasswordHashOptions = ClockOptions & {
  hashPassword?: (password: string) => Promise<string>;
};

function validPassword(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;
}

async function hashPassword(password: string, options: PasswordHashOptions): Promise<string> {
  return options.hashPassword
    ? options.hashPassword(password)
    : hashArgon2(password, { type: argon2id });
}

export async function createPlaytestAccount(
  database: Database,
  handleToken: string,
  input: CreatePlaytestAccountInput,
  options: PasswordHashOptions = {}
): Promise<CreatedPlaytestAccount> {
  const parsed = parseHandleToken(handleToken);
  const commanderName = input.commanderName.trim();
  if (!parsed || commanderName.length < 1 || commanderName.length > 24
    || !validPassword(input.password)
    || !(["terran", "nivelian", "vossk"] as const).includes(input.species)) {
    fail("ENROLLMENT_INPUT_INVALID");
  }
  const nameKey = normalizePlayerNameKey(commanderName);
  if (nameKey === RESERVED_VOID_PLAYER_NAME_KEY) fail("COMMANDER_NAME_TAKEN");
  const fingerprint = createHash("sha256").update(JSON.stringify({
    commanderName,
    species: input.species
  })).digest("hex");
  const now = options.now ?? new Date();
  const passwordHash = await hashPassword(input.password, options);

  try {
    return await database.orm.transaction(async (tx) => {
      const [handle] = await tx.select().from(playtestAuthHandles)
        .where(eq(playtestAuthHandles.selector, parsed.selector)).for("update");
      if (!handle || !digestMatches(handle.secretDigest, parsed.digest)
        || handle.purpose !== "enrollment" || handle.expiresAt <= now
        || handle.state === "revoked" || handle.state === "recovery_verified") {
        fail("ENROLLMENT_GRANT_INVALID");
      }
      if (handle.state === "authenticated") {
        if (handle.requestFingerprint !== fingerprint || !handle.playerId) {
          fail("ENROLLMENT_ALREADY_USED");
        }
        const [credential] = await tx.select().from(playtestPasswordCredentials)
          .where(eq(playtestPasswordCredentials.playerId, handle.playerId));
        let passwordMatches = false;
        try {
          passwordMatches = Boolean(credential)
            && await verifyArgon2(credential.passwordHash, input.password);
        } catch {
          passwordMatches = false;
        }
        if (!passwordMatches) fail("ENROLLMENT_ALREADY_USED");
        return accountForPlayer(tx, handle.playerId);
      }
      if (handle.state !== "grant") fail("ENROLLMENT_GRANT_INVALID");

      const [activeSeason] = await tx.select({ id: commanderSeasons.id })
        .from(commanderSeasons).where(and(
          eq(commanderSeasons.status, "active"),
          lte(commanderSeasons.startsAt, now),
          gt(commanderSeasons.endsAt, now)
        ));
      if (!activeSeason) fail("ENROLLMENT_GRANT_INVALID");

      const playerId = randomUUID();
      const [player] = await tx.insert(players).values({
        id: playerId,
        name: commanderName,
        nameKey,
        species: input.species,
        credits: 1_000,
        commanderSeasonId: activeSeason.id
      }).returning({ id: players.id });
      if (!player) fail("ENROLLMENT_GRANT_INVALID");
      await tx.insert(playtestPasswordCredentials).values({
        playerId,
        passwordHash,
        createdAt: now,
        updatedAt: now
      });

      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
      const candidatePlanets = await tx.select({
        planetId: planets.id,
        systemId: planets.systemId,
        ownerId: planets.ownerId,
        efficiency: planets.efficiency,
        abundanceMetal: planets.abundanceMetal,
        abundanceGas: planets.abundanceGas,
        abundanceCrystal: planets.abundanceCrystal,
        citadelType: planets.citadelType,
        planetType: planets.planetType
      }).from(planets)
        .innerJoin(systems, eq(systems.id, planets.systemId))
        .where(eq(systems.kind, "public"))
        .orderBy(asc(planets.systemId), asc(planets.id))
        .for("update", { of: planets });
      // Read after acquiring planet locks so a concurrent building mutation
      // cannot leave registration using an earlier, empty-planet snapshot.
      const developedPlanets = new Set((await tx.selectDistinct({ planetId: planetStructures.planetId })
        .from(planetStructures)).map((structure) => structure.planetId));
      const planetsBySystem = new Map<string, typeof candidatePlanets>();
      for (const planet of candidatePlanets) {
        const systemPlanets = planetsBySystem.get(planet.systemId) ?? [];
        systemPlanets.push(planet);
        planetsBySystem.set(planet.systemId, systemPlanets);
      }
      const whollyUnownedSystem = [...planetsBySystem.values()].find((systemPlanets) => (
        systemPlanets.every((planet) => planet.ownerId === null)
        && systemPlanets.some((planet) => planet.citadelType === null && planet.planetType !== "citadel" && !developedPlanets.has(planet.planetId))
      ));
      const slot = whollyUnownedSystem?.find((planet) => (
        planet.citadelType === null && planet.planetType !== "citadel" && !developedPlanets.has(planet.planetId)
      )) ?? candidatePlanets.find((planet) => (
        planet.ownerId === null && planet.citadelType === null && planet.planetType !== "citadel" && !developedPlanets.has(planet.planetId)
      ));
      if (!slot) fail("PLAYTEST_FULL");

      const [claimedPlanet] = await tx.update(planets).set({ ownerId: playerId }).where(and(
        eq(planets.id, slot.planetId),
        isNull(planets.ownerId)
      )).returning({ id: planets.id });
      if (!claimedPlanet) fail("PLAYTEST_FULL");
      await tx.update(playerSeasonStates).set({
        status: "active",
        assignedRegionId: slot.systemId,
        initialPlanetId: slot.planetId
      }).where(and(
        eq(playerSeasonStates.playerId, playerId),
        eq(playerSeasonStates.seasonId, activeSeason.id)
      ));
      await tx.insert(planetStructures).values({
        id: randomUUID(),
        planetId: slot.planetId,
        slotIndex: 0,
        type: "headquarters",
        level: 1,
        ruleVersion: configuredPlaytestPlanetBaseRuleVersion()
      });
      const [assignedPlanet] = await tx.select().from(planets)
        .where(eq(planets.id, slot.planetId));
      if (!assignedPlanet) fail("ENROLLMENT_GRANT_INVALID");
      await ensurePlanetEconomy(tx, { planet: assignedPlanet, ownerId: playerId, now });
      await initializeNewHeadquartersResources(tx, slot.planetId);
      await tx.insert(planetGarrisons).values({
        planetId: slot.planetId,
        troops: 10,
        carriers: 0,
        spyDrones: 0,
        scanLevel: 1
      }).onConflictDoUpdate({
        target: planetGarrisons.planetId,
        set: { troops: 10, carriers: 0, spyDrones: 0, scanLevel: 1 }
      });
      await tx.insert(motherships).values({
        ownerId: playerId,
        anchoragePlanetId: slot.planetId,
        state: "anchored"
      });
      const fleetId = randomUUID();
      await tx.insert(fleets).values({
        id: fleetId,
        ownerId: playerId,
        name: allocateFleetNames([], 1)[0]!,
        carrierModel: "carrierMk1",
        carrierLevel: 0,
        capacity: carrierHangarCapacity("carrierMk1", 0),
        systemId: slot.systemId,
        stationedPlanetId: slot.planetId,
        status: "idle",
        troops: 0,
        cargoMetal: 0,
        cargoGas: 0,
        cargoCrystal: 0
      });
      await tx.insert(fleetShips).values({ fleetId, shipModel: "fighter", count: 10 });
      await tx.update(playtestAuthHandles).set({
        state: "authenticated",
        requestFingerprint: fingerprint,
        playerId,
        authenticatedAt: now,
        expiresAt: new Date(now.getTime() + AUTHENTICATED_TTL_MS)
      }).where(eq(playtestAuthHandles.id, handle.id));
      return { playerId, commanderName, species: input.species, planetId: slot.planetId, fleetId };
    });
  } catch (error) {
    if (constraintName(error) === "players_name_key_unique") fail("COMMANDER_NAME_TAKEN");
    throw error;
  }
}

type PasswordVerificationOptions = ClockOptions & {
  verifyPassword?: (passwordHash: string, password: string) => Promise<boolean>;
};

function dummyPasswordHash(): Promise<string> {
  dummyPasswordHashPromise ??= hashArgon2("invalid-playtest-password", { type: argon2id });
  return dummyPasswordHashPromise;
}

export async function authenticatePlaytestPassword(
  database: Database,
  input: { commanderName: string; password: string },
  options: PasswordVerificationOptions = {}
): Promise<string> {
  const now = options.now ?? new Date();
  const nameKey = normalizePlayerNameKey(input.commanderName);
  const candidate = nameKey.length >= 1 && nameKey.length <= 24
    ? (await database.orm.select({
      playerId: players.id,
      passwordHash: playtestPasswordCredentials.passwordHash
    }).from(players)
      .leftJoin(
        playtestPasswordCredentials,
        eq(playtestPasswordCredentials.playerId, players.id)
      )
      .where(eq(players.nameKey, nameKey)))[0]
    : undefined;
  const passwordHash = candidate?.passwordHash ?? await dummyPasswordHash();
  let verified = false;
  try {
    verified = await (options.verifyPassword ?? verifyArgon2)(passwordHash, input.password);
  } catch {
    verified = false;
  }
  if (!candidate?.passwordHash || !verified) fail("AUTHENTICATION_FAILED");

  const selector = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  await database.orm.insert(playtestAuthHandles).values({
    id: randomUUID(),
    selector,
    secretDigest: secretDigest(secret),
    purpose: "password",
    state: "authenticated",
    playerId: candidate.playerId,
    createdAt: now,
    authenticatedAt: now,
    expiresAt: new Date(now.getTime() + AUTHENTICATED_TTL_MS)
  });
  return `${selector}.${secret}`;
}

export async function establishPlaytestPassword(
  database: Database,
  handleToken: string,
  password: string,
  options: PasswordHashOptions = {}
): Promise<ResolvedPlaytestHandle> {
  if (!validPassword(password)) fail("PASSWORD_INPUT_INVALID");
  const preview = await previewHandle(database, handleToken);
  const now = options.now ?? new Date();
  if (!preview || !preview.handle.playerId || preview.handle.state !== "authenticated"
    || preview.handle.expiresAt <= now) {
    fail("PASSWORD_SETUP_FAILED");
  }
  const passwordHash = await hashPassword(password, options);
  await database.orm.transaction(async (tx) => {
    const [handle] = await tx.select().from(playtestAuthHandles)
      .where(eq(playtestAuthHandles.id, preview.handle.id)).for("update");
    if (!handle || !handle.playerId || handle.state !== "authenticated"
      || handle.expiresAt <= now || !digestMatches(handle.secretDigest, preview.parsed.digest)) {
      fail("PASSWORD_SETUP_FAILED");
    }
    const [existing] = await tx.select().from(playtestPasswordCredentials)
      .where(eq(playtestPasswordCredentials.playerId, handle.playerId)).for("update");
    if (existing && handle.purpose !== "recovery") fail("PASSWORD_SETUP_FAILED");
    await tx.insert(playtestPasswordCredentials).values({
      playerId: handle.playerId,
      passwordHash,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }).onConflictDoUpdate({
      target: playtestPasswordCredentials.playerId,
      set: { passwordHash, updatedAt: now }
    });
  });
  const resolved = await resolvePlaytestHandle(database, handleToken, { now });
  if (!resolved) fail("PASSWORD_SETUP_FAILED");
  return resolved;
}

type RecoveryOptions = ClockOptions & {
  verifyRecoverySecret?: (hash: string, secret: string) => Promise<boolean>;
};

function dummyRecoveryHash(): Promise<string> {
  dummyRecoveryHashPromise ??= hashArgon2("invalid-recovery-secret", { type: argon2id });
  return dummyRecoveryHashPromise;
}

async function previewHandle(database: Database, token: string) {
  const parsed = parseHandleToken(token);
  if (!parsed) return null;
  const [handle] = await database.orm.select().from(playtestAuthHandles)
    .where(eq(playtestAuthHandles.selector, parsed.selector));
  if (!handle || !digestMatches(handle.secretDigest, parsed.digest)) return null;
  return { handle, parsed };
}

export async function revokePlaytestHandle(
  database: Database,
  handleToken: string,
  options: ClockOptions = {}
): Promise<boolean> {
  const preview = await previewHandle(database, handleToken);
  if (!preview) return false;
  if (preview.handle.state !== "revoked") {
    await database.orm.update(playtestAuthHandles).set({
      state: "revoked",
      revokedAt: options.now ?? new Date()
    }).where(eq(playtestAuthHandles.id, preview.handle.id));
  }
  return true;
}

export async function startPlaytestRecovery(
  database: Database,
  handleToken: string,
  recoveryCode: string,
  options: RecoveryOptions = {}
): Promise<ResolvedPlaytestHandle> {
  const now = options.now ?? new Date();
  const recoveryGrant = await previewHandle(database, handleToken);
  if (!recoveryGrant || recoveryGrant.handle.purpose !== "recovery"
    || recoveryGrant.handle.state === "revoked" || recoveryGrant.handle.expiresAt <= now) {
    fail("RECOVERY_FAILED");
  }
  const parsedCode = parseHandleToken(recoveryCode);
  const [candidate] = parsedCode
    ? await database.orm.select().from(playtestRecoveryCredentials)
      .where(eq(playtestRecoveryCredentials.selector, parsedCode.selector))
    : [];
  const hash = candidate?.secretHash ?? await dummyRecoveryHash();
  const secret = parsedCode ? recoveryCode.split(".")[1]! : "invalid-recovery-secret";
  let verified = false;
  try {
    verified = await (options.verifyRecoverySecret ?? verifyArgon2)(hash, secret);
  } catch {
    verified = false;
  }
  if (!parsedCode || !candidate || !verified || candidate.status !== "active"
    || candidate.expiresAt <= now) {
    fail("RECOVERY_FAILED");
  }

  await database.orm.transaction(async (tx) => {
    const [player] = await tx.select().from(players)
      .where(eq(players.id, candidate.playerId)).for("update");
    if (!player) fail("RECOVERY_FAILED");
    const [credential] = await tx.select().from(playtestRecoveryCredentials)
      .where(eq(playtestRecoveryCredentials.id, candidate.id)).for("update");
    const [handle] = await tx.select().from(playtestAuthHandles)
      .where(eq(playtestAuthHandles.id, recoveryGrant.handle.id)).for("update");
    if (!credential || credential.playerId !== player.id || credential.status !== "active"
      || credential.expiresAt <= now || !handle
      || !digestMatches(handle.secretDigest, recoveryGrant.parsed.digest)
      || handle.purpose !== "recovery" || handle.expiresAt <= now) {
      fail("RECOVERY_FAILED");
    }
    if (handle.state === "recovery_verified"
      && handle.playerId === player.id && handle.credentialId === credential.id) {
      return;
    }
    if (handle.state !== "grant") fail("RECOVERY_FAILED");
    await tx.update(playtestAuthHandles).set({
      state: "recovery_verified",
      playerId: player.id,
      credentialId: credential.id
    }).where(eq(playtestAuthHandles.id, handle.id));
  });
  const resolved = await resolvePlaytestHandle(database, handleToken, { now });
  if (!resolved) fail("RECOVERY_FAILED");
  return resolved;
}

export async function completePlaytestRecovery(
  database: Database,
  handleToken: string,
  options: ClockOptions = {}
): Promise<ResolvedPlaytestHandle> {
  const now = options.now ?? new Date();
  const preview = await previewHandle(database, handleToken);
  if (!preview || !preview.handle.playerId || !preview.handle.credentialId
    || preview.handle.purpose !== "recovery") {
    fail("RECOVERY_FAILED");
  }
  await database.orm.transaction(async (tx) => {
    const [player] = await tx.select().from(players)
      .where(eq(players.id, preview.handle.playerId!)).for("update");
    if (!player) fail("RECOVERY_FAILED");
    const [credential] = await tx.select().from(playtestRecoveryCredentials)
      .where(eq(playtestRecoveryCredentials.id, preview.handle.credentialId!)).for("update");
    const handles = await tx.select().from(playtestAuthHandles)
      .where(eq(playtestAuthHandles.playerId, player.id))
      .orderBy(asc(playtestAuthHandles.id)).for("update");
    const handle = handles.find((entry) => entry.id === preview.handle.id);
    if (!handle || !credential || !digestMatches(handle.secretDigest, preview.parsed.digest)
      || handle.expiresAt <= now || credential.playerId !== player.id) {
      fail("RECOVERY_FAILED");
    }
    if (handle.state === "authenticated" && credential.status === "consumed"
      && credential.consumedByHandleId === handle.id) {
      return;
    }
    if (handle.state !== "recovery_verified" || credential.status !== "active"
      || credential.expiresAt <= now || handle.credentialId !== credential.id) {
      fail("RECOVERY_FAILED");
    }
    await tx.update(playtestRecoveryCredentials).set({
      status: "consumed",
      consumedAt: now,
      consumedByHandleId: handle.id
    }).where(eq(playtestRecoveryCredentials.id, credential.id));
    await tx.update(playtestAuthHandles).set({
      state: "revoked",
      revokedAt: now
    }).where(and(
      eq(playtestAuthHandles.playerId, player.id),
      ne(playtestAuthHandles.id, handle.id),
      ne(playtestAuthHandles.state, "revoked")
    ));
    await tx.update(playtestAuthHandles).set({
      state: "authenticated",
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + AUTHENTICATED_TTL_MS)
    }).where(eq(playtestAuthHandles.id, handle.id));
    await tx.delete(playtestPasswordCredentials)
      .where(eq(playtestPasswordCredentials.playerId, player.id));
    await tx.update(players).set({
      recoveryAcknowledgedVersion: Math.min(
        player.recoveryAcknowledgedVersion,
        Math.max(0, player.recoveryVersion - 1)
      )
    }).where(eq(players.id, player.id));
  });
  const resolved = await resolvePlaytestHandle(database, handleToken, { now });
  if (!resolved) fail("RECOVERY_FAILED");
  return resolved;
}

export type RotatedPlaytestRecovery = { recoveryCode: string; version: number };

type RotateRecoveryOptions = ClockOptions & {
  hashRecoverySecret?: (secret: string) => Promise<string>;
};

export async function rotatePlaytestRecovery(
  database: Database,
  handleToken: string,
  expectedRecoveryVersion: number,
  options: RotateRecoveryOptions = {}
): Promise<RotatedPlaytestRecovery> {
  const now = options.now ?? new Date();
  const preview = await previewHandle(database, handleToken);
  if (!preview || !preview.handle.playerId || preview.handle.state !== "authenticated"
    || preview.handle.expiresAt <= now) {
    fail("RECOVERY_FAILED");
  }
  const selector = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const secretHash = await (options.hashRecoverySecret
    ? options.hashRecoverySecret(secret)
    : hashArgon2(secret, { type: argon2id }));

  const version = await database.orm.transaction(async (tx) => {
    const [player] = await tx.select().from(players)
      .where(eq(players.id, preview.handle.playerId!)).for("update");
    if (!player) fail("RECOVERY_FAILED");
    const credentials = await tx.select().from(playtestRecoveryCredentials)
      .where(eq(playtestRecoveryCredentials.playerId, player.id))
      .orderBy(asc(playtestRecoveryCredentials.version)).for("update");
    const handles = await tx.select().from(playtestAuthHandles)
      .where(eq(playtestAuthHandles.playerId, player.id))
      .orderBy(asc(playtestAuthHandles.id)).for("update");
    const handle = handles.find((entry) => entry.id === preview.handle.id);
    if (!handle || !digestMatches(handle.secretDigest, preview.parsed.digest)
      || handle.state !== "authenticated" || handle.expiresAt <= now) {
      fail("RECOVERY_FAILED");
    }
    if (player.recoveryVersion !== expectedRecoveryVersion) fail("RECOVERY_VERSION_STALE");
    const active = credentials.find((entry) => entry.status === "active");
    if (active) {
      await tx.update(playtestRecoveryCredentials).set({
        status: "consumed",
        consumedAt: now,
        consumedByHandleId: handle.id
      }).where(eq(playtestRecoveryCredentials.id, active.id));
    }
    const nextVersion = player.recoveryVersion + 1;
    await tx.insert(playtestRecoveryCredentials).values({
      id: randomUUID(),
      selector,
      playerId: player.id,
      secretHash,
      version: nextVersion,
      status: "active",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + RECOVERY_TTL_MS),
      rotatedFromCredentialId: active?.id ?? null
    });
    await tx.update(players).set({ recoveryVersion: nextVersion })
      .where(eq(players.id, player.id));
    return nextVersion;
  });
  return { recoveryCode: `${selector}.${secret}`, version };
}

export async function acknowledgePlaytestRecovery(
  database: Database,
  handleToken: string,
  version: number,
  options: ClockOptions = {}
): Promise<ResolvedPlaytestHandle> {
  const now = options.now ?? new Date();
  const preview = await previewHandle(database, handleToken);
  if (!preview || !preview.handle.playerId) fail("RECOVERY_ACKNOWLEDGEMENT_FAILED");
  await database.orm.transaction(async (tx) => {
    const [player] = await tx.select().from(players)
      .where(eq(players.id, preview.handle.playerId!)).for("update");
    if (!player) fail("RECOVERY_ACKNOWLEDGEMENT_FAILED");
    const [credential] = await tx.select().from(playtestRecoveryCredentials)
      .where(and(
        eq(playtestRecoveryCredentials.playerId, player.id),
        eq(playtestRecoveryCredentials.version, version)
      )).for("update");
    const handles = await tx.select().from(playtestAuthHandles)
      .where(eq(playtestAuthHandles.playerId, player.id))
      .orderBy(asc(playtestAuthHandles.id)).for("update");
    const handle = handles.find((entry) => entry.id === preview.handle.id);
    if (!handle || !digestMatches(handle.secretDigest, preview.parsed.digest)
      || handle.state !== "authenticated" || handle.expiresAt <= now
      || player.recoveryVersion !== version || !credential
      || credential.status !== "active" || credential.expiresAt <= now) {
      fail("RECOVERY_ACKNOWLEDGEMENT_FAILED");
    }
    await tx.update(players).set({ recoveryAcknowledgedVersion: version })
      .where(eq(players.id, player.id));
  });
  const resolved = await resolvePlaytestHandle(database, handleToken, { now });
  if (!resolved) fail("RECOVERY_ACKNOWLEDGEMENT_FAILED");
  return resolved;
}
