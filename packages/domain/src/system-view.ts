import type {
  Alliance,
  DiplomaticRelation,
  StarSystem,
  SystemPlanetIdentity,
  SystemViewSnapshot,
  ViewerAffiliation
} from "@gofa/contracts";

export type SystemViewProjectionInput = {
  viewerId: string;
  system: StarSystem;
  players: ReadonlyArray<{ id: string; commanderName: string; npcFaction?:"void"|null; inactive?:boolean }>;
  memberships: ReadonlyArray<{ playerId: string; allianceId: string }>;
  alliances: readonly Alliance[];
  relations: ReadonlyArray<{
    fromAllianceId: string;
    toAllianceId: string;
    relation: Exclude<DiplomaticRelation, "own">;
  }>;
};

export function projectSystemView(input: SystemViewProjectionInput): SystemViewSnapshot {
  const membershipByPlayer = new Map(input.memberships.map((row) => [row.playerId, row.allianceId]));
  const allianceById = new Map(input.alliances.map((alliance) => [alliance.id, alliance]));
  const playerById = new Map(input.players.map((player) => [player.id, player]));
  const viewerAllianceId = membershipByPlayer.get(input.viewerId) ?? null;

  return {
    viewer: { playerId: input.viewerId, allianceId: viewerAllianceId },
    system: input.system,
    planetIdentities: input.system.planets.map((planet) => ({
      planetId: planet.id,
      owner: planet.ownerId === null
        ? null
        : projectOwner(
            planet.ownerId,
            input.viewerId,
            viewerAllianceId,
            playerById,
            membershipByPlayer,
            allianceById,
            input.relations
          )
    }))
  };
}

function projectOwner(
  ownerId: string,
  viewerId: string,
  viewerAllianceId: string | null,
  playerById: ReadonlyMap<string, SystemViewProjectionInput["players"][number]>,
  membershipByPlayer: ReadonlyMap<string, string>,
  allianceById: ReadonlyMap<string, Alliance>,
  relations: SystemViewProjectionInput["relations"]
): SystemPlanetIdentity["owner"] {
  const player = playerById.get(ownerId);
  if (!player) {
    throw new Error(`Missing player for occupied planet: ${ownerId}`);
  }

  const ownerAllianceId = membershipByPlayer.get(ownerId) ?? null;
  const ownerAlliance = ownerAllianceId === null ? null : allianceById.get(ownerAllianceId) ?? null;
  const relation = determineRelation(
    ownerId,
    viewerId,
    ownerAllianceId,
    viewerAllianceId,
    allianceById,
    relations
  );

  return {
    playerId: ownerId,
    commanderName: player.commanderName,
    ...(player.npcFaction !== undefined ? {npcFaction:player.npcFaction} : {}),
    ...(player.inactive !== undefined ? {inactive:player.inactive} : {}),
    alliance: ownerAlliance,
    relation,
    affiliation: determineOwnerAffiliation(
      ownerId,
      viewerId,
      ownerAllianceId,
      viewerAllianceId,
      relation
    )
  };
}

export function determineOwnerAffiliation(
  ownerId: string,
  viewerId: string,
  ownerAllianceId: string | null,
  viewerAllianceId: string | null,
  relation: DiplomaticRelation
): ViewerAffiliation {
  if (ownerId === viewerId) return "self";
  if (
    relation === "friendly" &&
    ownerAllianceId !== null &&
    viewerAllianceId !== null &&
    ownerAllianceId === viewerAllianceId
  ) {
    return "sameAlliance";
  }
  if (relation === "friendly") return "diplomaticFriend";
  if (relation === "hostile") return "hostile";
  return "neutral";
}

function determineRelation(
  ownerId: string,
  viewerId: string,
  ownerAllianceId: string | null,
  viewerAllianceId: string | null,
  allianceById: ReadonlyMap<string, Alliance>,
  relations: SystemViewProjectionInput["relations"]
): DiplomaticRelation {
  if (ownerId === viewerId) return "own";
  if (
    ownerAllianceId === null ||
    viewerAllianceId === null ||
    !allianceById.has(ownerAllianceId) ||
    !allianceById.has(viewerAllianceId)
  ) {
    return "neutral";
  }
  if (ownerAllianceId === viewerAllianceId) return "friendly";

  return relations.find(
    (relation) =>
      relation.fromAllianceId === viewerAllianceId && relation.toAllianceId === ownerAllianceId
  )?.relation ?? "neutral";
}
