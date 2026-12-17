import { z } from "zod";
export * from './alliance-conversations.js';
export * from './alliance-management.js';

import {
  ASSIGNABLE_FLEET_SHIP_MODELS, BLUEPRINT_TYPES, CARRIER_MODELS, COMMANDER_SKILL_KEYS,
  CONTRACT_COMMANDER_SKILL_RULE_VERSION, CONTRACT_MAX_CARRIER_LEVEL,
  CONTRACT_MAX_COMMANDER_LEVEL, CONTRACT_MAX_COMMANDER_SKILL_LEVEL, CONTRACT_MAX_COMMANDER_XP, CONTRACT_MAX_DISTANCE_EFFICIENCY_PPM,
  CONTRACT_MAX_FUNCTION_QUANTITY, CONTRACT_MAX_MOTHERSHIP_LEVEL, CONTRACT_MAX_STRUCTURE_LEVEL,
  CONTRACT_MIN_DISTANCE_EFFICIENCY_PPM, CONTRACT_MOTHERSHIP_BLUEPRINT_QUEUES,
  CONTRACT_MOTHERSHIP_RULE_VERSION, CONTRACT_RELIC_PRODUCTION_INTERVAL_MS,
  CONTRACT_STRUCTURE_FUNCTION_RULE_VERSIONS, CONTRACT_STRUCTURE_RULE_VERSIONS,
  GODSTONE_TYPES, incomingIntelDisclosure, MOTHERSHIP_MODULE_TYPES, PLANET_TECHNOLOGY_TYPES,
  STRUCTURE_FUNCTION_ITEM_KEYS, STRUCTURE_FUNCTION_KINDS, STRUCTURE_TYPES
} from "./protocol-vocabulary.js";
export * from "./game-events.js";
export * from "./stable-json.js";

const HalfStepAbundance = z
  .number()
  .min(1)
  .max(5)
  .refine((n) => Number.isInteger(n * 2));

export const ResourceSetSchema = z.object({
  metal: z.number(),
  gas: z.number(),
  crystal: z.number()
});

export const DiplomaticRelationSchema = z.enum(["own", "friendly", "neutral", "hostile"]);

export const ViewerAffiliationSchema = z.enum([
  "self",
  "sameAlliance",
  "diplomaticFriend",
  "neutral",
  "hostile"
]);

export const AllianceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  tag: z.string().min(1).max(8),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/)
});

export const DEVELOPMENT_JOB_STATUSES = [
  "scheduled", "resolving", "readyToClaim", "claimed", "cancelled", "invalidated"
] as const;

export const DevelopmentJobStatusSchema = z.enum(DEVELOPMENT_JOB_STATUSES);

export const CommanderSpeciesSchema = z.enum(["terran", "nivelian", "vossk"]);

export const PlayerPublicProfileSchema = z.object({
  version: z.literal("player-profile-1"),
  player: z.object({
    id: z.string().min(1),
    commanderName: z.string().min(1),
    npcFaction: z.literal("void").nullable().optional(),
    inactive: z.boolean().optional(),
    commanderLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL)
  }).strict(),
  alliance: AllianceSchema.nullable()
}).strict();

export const AllianceOverviewSchema = z.object({
  version: z.literal("alliance-overview-1"),
  alliance: AllianceSchema,
  viewer: z.object({ member: z.boolean() }).strict(),
  members: z.array(z.object({
    playerId: z.string().min(1),
    commanderName: z.string().min(1)
  }).strict()),
  relations: z.array(z.object({
    alliance: AllianceSchema,
    relation: z.enum(["friendly", "neutral", "hostile"])
  }).strict())
}).strict();

const GalaxyMapResourceSetSchema = ResourceSetSchema.extend({
  metal: z.number().int().nonnegative(),
  gas: z.number().int().nonnegative(),
  crystal: z.number().int().nonnegative()
});

export const MapRegionSchema = z.enum(["main", "voidFortress"]);

export const GalaxyMapSystemSchema = z.object({
  systemId: z.string().min(1),
  mapRegion: MapRegionSchema.optional(),
  // True when any planet in the system belongs to the explicit Void NPC
  // faction.  This is separate from majority control: one Void planet is
  // enough to tint that system in the diplomacy map.
  voidPresence: z.boolean().optional(),
  controllerAllianceId: z.string().nullable(),
  relation: DiplomaticRelationSchema,
  controlAffinity: ViewerAffiliationSchema.nullable(),
  planetCount: z.number().int().min(1).max(8),
  ownAssets: z.object({
    inventory: GalaxyMapResourceSetSchema,
    spyDrones: z.number().int().nonnegative(),
    marines: z.number().int().nonnegative(),
    ships: z.number().int().nonnegative()
  }),
  colonization: z.object({
    emptyPlanets: z.number().int().nonnegative(),
    citadelPlanets: z.number().int().nonnegative(),
    value: z.number().min(0).max(1).nullable(),
    band: z.enum(["high", "medium", "low", "unavailable"])
  }),
  markers: z.object({ attack: z.boolean(), defend: z.boolean() })
}).superRefine((system, ctx) => {
  if (system.controllerAllianceId !== null && system.controlAffinity === null) {
    ctx.addIssue({
      code: "custom",
      path: ["controlAffinity"],
      message: "Alliance control requires a control affiliation"
    });
  }
  if (
    system.controllerAllianceId === null
    && system.controlAffinity !== null
    && system.controlAffinity !== "self"
    && system.controlAffinity !== "neutral"
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["controlAffinity"],
      message: "Solo control can only be self or neutral"
    });
  }
  if (system.controllerAllianceId === null && system.relation !== "neutral") {
    ctx.addIssue({
      code: "custom",
      path: ["relation"],
      message: "Systems without an alliance controller must use a neutral alliance relation"
    });
  }
});

export const GalaxyMapSnapshotSchema = z.object({
  viewer: z.object({ playerId: z.string().min(1), allianceId: z.string().nullable() }),
  alliances: z.array(AllianceSchema),
  systems: z.array(GalaxyMapSystemSchema)
});

export const CitadelTypeSchema = z.enum(["red", "blue", "yellow"]).nullable();
export const ExposureSchema = z.enum(["none", "anonymous", "attributed"]);

export const AuditEventSchema = z.object({
  requestId: z.string().min(1),
  actorId: z.string().min(1),
  commandType: z.string().min(1),
  entityId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  ruleVersion: z.string().min(1),
  result: z.string().min(1),
  durationMs: z.number().nonnegative()
});

export const PlanetProtectionSchema = z.object({
  activeShieldEndsAt: z.string().datetime().nullable(),
  recoveryProtectionEndsAt: z.string().datetime().nullable()
}).strict();

export const PlanetTypeSchema = z.enum([
  "oceanic", "rocky", "icy", "jungle", "volcanic", "desert", "citadel"
]);

const PlanetStaticFieldsSchema = z.object({
  id: z.string(),
  systemId: z.string(),
  name: z.string(),
  planetType: PlanetTypeSchema,
  speciesBonus: z.object({
    species: z.enum(["terran", "nivelian", "vossk", "all"]),
    value: z.number().nonnegative()
  }),
  slots: z.number().int().min(5).max(12),
  efficiency: z.number().int().min(1).max(10),
  abundance: z.object({
    metal: HalfStepAbundance,
    gas: HalfStepAbundance,
    crystal: HalfStepAbundance
  }),
  citadelType: CitadelTypeSchema
});

function planetStaticInvariant<T extends z.ZodTypeAny>(schema: T) {
  return schema.superRefine((planet, ctx) => {
    if (typeof planet !== "object" || planet === null) return;
    const value = planet as { citadelType?: unknown; planetType?: unknown };
    if (value.citadelType !== null && value.planetType !== "citadel") {
      ctx.addIssue({
        code: "custom",
        path: ["citadelType"],
        message: "Citadel type and planet type must agree"
      });
    }
  });
}

/** Immutable topology/configuration generated from seed + contentVersion. */
export const StaticPlanetSchema = planetStaticInvariant(PlanetStaticFieldsSchema);

/** Compatibility read shape: static fields plus live ownership/protection state. */
export const PlanetSchema = planetStaticInvariant(PlanetStaticFieldsSchema.extend({
  ownerId: z.string().nullable(),
  protection: PlanetProtectionSchema.optional()
}))

export const StarSystemSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(["home", "public"]),
    mapRegion: MapRegionSchema.optional(),
    x: z.number(),
    y: z.number(),
    planets: z.array(PlanetSchema).min(1).max(8)
  })
  .superRefine((system, ctx) => {
    if (system.kind === "home" && system.planets.length !== 3) {
      ctx.addIssue({
        code: "custom",
        path: ["planets"],
        message: "HOME systems require exactly 3 planets"
      });
    }
  });

export const StaticStarSystemSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(["home", "public"]),
    mapRegion: MapRegionSchema.optional(),
    x: z.number(),
    y: z.number(),
    planets: z.array(StaticPlanetSchema).min(1).max(8)
  })
  .superRefine((system, ctx) => {
    if (system.kind === "home" && system.planets.length !== 3) {
      ctx.addIssue({
        code: "custom",
        path: ["planets"],
        message: "HOME systems require exactly 3 planets"
      });
    }
  });

export const SystemPlanetIdentitySchema = z.object({
  planetId: z.string().min(1),
  owner: z.object({
    playerId: z.string().min(1),
    commanderName: z.string().min(1),
    npcFaction: z.literal("void").nullable().optional(),
    inactive: z.boolean().optional(),
    alliance: AllianceSchema.nullable(),
    relation: DiplomaticRelationSchema,
    affiliation: ViewerAffiliationSchema
  }).nullable()
});

export const SystemViewSnapshotSchema = z.object({
  viewer: z.object({ playerId: z.string().min(1), allianceId: z.string().nullable() }),
  system: StarSystemSchema,
  planetIdentities: z.array(SystemPlanetIdentitySchema)
});

export const SectorSnapshotSchema = z.object({
  seed: z.string(),
  contentVersion: z.string(),
  systems: z.array(StarSystemSchema)
});

/** Static map contract; ownership, protection, inventories and queues are dynamic state. */
export const StaticSectorSnapshotSchema = z.object({
  seed: z.string(),
  contentVersion: z.string(),
  systems: z.array(StaticStarSystemSchema),
  /** SHA-256 of the canonical snapshot without this field. */
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional()
});

/** Live state overlay keyed by planet; safe to refresh independently of static map assets. */
export const DynamicPlanetStateSchema = z.object({
  planetId: z.string(),
  ownerId: z.string().nullable(),
  protection: PlanetProtectionSchema.optional()
}).strict();

export const SectorDynamicStateSchema = z.object({
  seed: z.string(),
  contentVersion: z.string(),
  planets: z.array(DynamicPlanetStateSchema)
}).strict();

export const IntelCategorySchema = z.enum([
  "resources",
  "buildings",
  "troops",
  "carriers",
  "ships"
]);

export const GodstoneInventoryBandSchema = z.enum(["none", "1-9", "10-24", "25+"]);

const IntelQuantitySchema = z.union([
  z.number().int().nonnegative(),
  z.string().regex(/^\d+\+$/)
]);

export const IntelResultSchema = z.object({
  resources: z.object({
    metal: IntelQuantitySchema.optional(),
    gas: IntelQuantitySchema.optional(),
    crystal: IntelQuantitySchema.optional()
  }).strict().optional(),
  troops: IntelQuantitySchema.optional(),
  carriers: IntelQuantitySchema.optional(),
  ships: z.record(z.string(), IntelQuantitySchema).optional(),
  buildings: z.record(z.string(), IntelQuantitySchema).optional(),
  // Kept only so historical reports remain readable; new espionage never populates it.
  godstones: z.object({
    redGodstone: GodstoneInventoryBandSchema,
    yellowGodstone: GodstoneInventoryBandSchema,
    blueGodstone: GodstoneInventoryBandSchema
  }).strict().optional()
});

export const PlanetViewSchema = z.object({
  planet: PlanetSchema,
  statistics: z.object({
    headquartersLevel: z.number().int().nonnegative(),
    ownFleets: z.number().int().nonnegative().nullable(),
    alliedFleets: z.number().int().nonnegative().nullable()
  }).optional(),
  economy: z
    .object({
      settledAt: z.string().datetime(),
      perHour: ResourceSetSchema,
      inventory: ResourceSetSchema,
      capacity: ResourceSetSchema
    })
    .strict()
    .nullable(),
  intelligence: IntelResultSchema.nullable(),
  garrison: z.object({
    troops: z.number().int().nonnegative(),
    carriers: z.number().int().nonnegative(),
    spyDrones: z.number().int().nonnegative(),
    scanLevel: z.number().int().nonnegative(),
    ships: z.record(z.string(), z.number().int().nonnegative())
  }).nullable().optional()
});

export const HarborPostureSchema = z.enum(["sheltered", "defending"]);

const MothershipLocationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("anchored"), anchoragePlanetId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("jumping") }).strict(),
  z.object({ kind: z.literal("evacuating") }).strict(),
  z.object({ kind: z.literal("evacuation_wait") }).strict(),
  z.object({ kind: z.literal("exiled") }).strict()
]);

const DockedMothershipFleetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  carrierModel: z.string().min(1),
  berthCost: z.number().int().positive(),
  ships: z.record(z.string(), z.number().int().nonnegative()),
  troops: z.number().int().nonnegative()
}).strict();

const MothershipShieldStateSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("inactive"),
    cooldownEndsAt: z.string().datetime().nullable()
  }).strict(),
  z.object({ kind: z.literal("preparing"), activatesAt: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("active"), endsAt: z.string().datetime() }).strict()
]);

export const MothershipModuleTypeSchema = z.enum(MOTHERSHIP_MODULE_TYPES);
const MothershipResourceSetSchema = z.object({
  metal: z.number().int().nonnegative(),
  gas: z.number().int().nonnegative(),
  crystal: z.number().int().nonnegative()
}).strict();
const MothershipGodstoneSetSchema = z.object({
  redGodstone: z.number().int().nonnegative(),
  yellowGodstone: z.number().int().nonnegative(),
  blueGodstone: z.number().int().nonnegative()
}).strict();
const MothershipBlueprintTypeSchema = z.enum(BLUEPRINT_TYPES);
const MothershipJobStatusSchema = DevelopmentJobStatusSchema;

export const RequirementGapSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("resource"),
    resource: z.enum(["metal", "gas", "crystal"]),
    current: z.number().int().nonnegative(),
    required: z.number().int().positive()
  }).strict(),
  z.object({
    kind: z.literal("level"),
    subject: z.enum(["structure", "technology", "laboratory", "module", "scan"]),
    current: z.number().int().nonnegative(),
    required: z.number().int().positive()
  }).strict(),
  z.object({
    kind: z.literal("blueprint"),
    blueprint: MothershipBlueprintTypeSchema
  }).strict(),
  z.object({
    kind: z.literal("planetType"),
    current: PlanetTypeSchema,
    required: PlanetTypeSchema
  }).strict(),
  z.object({
    kind: z.literal("slot"),
    current: z.number().int().nonnegative(),
    required: z.number().int().positive()
  }).strict(),
  z.object({
    kind: z.literal("spyDrones"),
    current: z.number().int().nonnegative(),
    required: z.number().int().positive()
  }).strict()
]);

export const MothershipUpgradeQuoteSchema = z.object({
  moduleType: MothershipModuleTypeSchema,
  targetLevel: z.number().int().min(2).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
  cost: MothershipResourceSetSchema,
  godstones: MothershipGodstoneSetSchema,
  durationMs: z.number().int().positive(),
  ruleVersion: z.literal(CONTRACT_MOTHERSHIP_RULE_VERSION)
}).strict();

export const MothershipRefitJobSchema = z.object({
  id: z.string().min(1),
  moduleType: MothershipModuleTypeSchema,
  targetLevel: z.number().int().min(2).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
  status: MothershipJobStatusSchema,
  paidResources: MothershipResourceSetSchema,
  paidGodstones: MothershipGodstoneSetSchema,
  submittedAt: z.string().datetime(),
  completesAt: z.string().datetime(),
  terminalAt: z.string().datetime().nullable(),
  ruleVersion: z.literal(CONTRACT_MOTHERSHIP_RULE_VERSION)
}).strict();

export const MothershipBlueprintJobSchema = z.object({
  id: z.string().min(1),
  blueprintType: MothershipBlueprintTypeSchema,
  status: DevelopmentJobStatusSchema,
  submittedAt: z.string().datetime(),
  completesAt: z.string().datetime(),
  terminalAt: z.string().datetime().nullable(),
  ruleVersion: z.string().min(1)
}).strict();

export const MothershipBlueprintOptionSchema = z.object({
  blueprintType: MothershipBlueprintTypeSchema,
  minimumModuleLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
  available: z.boolean(),
  maximumQuantity: z.number().int().nonnegative(),
  requirementGaps: z.array(RequirementGapSchema),
  disabledReason: z.enum([
    "BLUEPRINT_ALREADY_RESEARCHED",
    "BLUEPRINT_ITEM_REQUIRED",
    "BLUEPRINT_MODULE_LEVEL_REQUIRED",
    "BLUEPRINT_QUEUE_FULL",
    "BLUEPRINT_TARGET_ACTIVE"
  ]).nullable(),
  durationMs: z.number().int().positive()
}).strict();

export const MothershipPrivateSnapshotSchema = z.object({
  version: z.literal("mothership-2"),
  stateVersion: z.number().int().nonnegative(),
  serverNow: z.string().datetime(),
  ownerId: z.string().min(1),
  coreLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
  modules: z.object({
    harborLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
    shieldLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
    defenseSupportLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL),
    blueprintResearchLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL)
  }).strict(),
  location: MothershipLocationSchema,
  jumpCooldownEndsAt: z.string().datetime().nullable(),
  harbor: z.object({
    posture: HarborPostureSchema,
    capacityBerthPoints: z.number().int().nonnegative(),
    usedBerthPoints: z.number().int().nonnegative(),
    pendingTransition: z.object({
      targetPosture: HarborPostureSchema,
      completesAt: z.string().datetime()
    }).strict().nullable(),
    fleets: z.array(DockedMothershipFleetSchema)
  }).strict(),
  shield: MothershipShieldStateSchema,
  recoveryProtectionEndsAt: z.string().datetime().nullable(),
  refit: z.object({
    activeJob: MothershipRefitJobSchema.nullable(),
    quotes: z.array(MothershipUpgradeQuoteSchema)
  }).strict(),
  blueprintItems: z.array(z.object({
    type: MothershipBlueprintTypeSchema,
    count: z.number().int().positive()
  }).strict()),
  voidCrystals: z.number().int().optional(),
  blueprints: z.array(MothershipBlueprintTypeSchema),
  blueprintResearch: z.object({
    queueCapacity: z.number().int().min(1).max(3),
    durationPpm: z.number().int().min(525_000).max(1_000_000),
    jobs: z.array(MothershipBlueprintJobSchema),
    options: z.array(MothershipBlueprintOptionSchema)
  }).strict()
}).strict().superRefine((snapshot, ctx) => {
  for (const [module, level] of Object.entries(snapshot.modules)) {
    if (level > snapshot.coreLevel) {
      ctx.addIssue({ code: "custom", path: ["modules", module], message: "Module level cannot exceed core level" });
    }
  }
  const queueCapacity = [...CONTRACT_MOTHERSHIP_BLUEPRINT_QUEUES].reverse()
    .find((stage) => snapshot.modules.blueprintResearchLevel >= stage.minimumLevel)!.count;
  if (snapshot.blueprintResearch.queueCapacity !== queueCapacity) {
    ctx.addIssue({
      code: "custom",
      path: ["blueprintResearch", "queueCapacity"],
      message: "Blueprint queue capacity does not match module level"
    });
  }
  if (snapshot.blueprintResearch.jobs.length > snapshot.blueprintResearch.queueCapacity) {
    ctx.addIssue({
      code: "custom",
      path: ["blueprintResearch", "jobs"],
      message: "Blueprint jobs exceed queue capacity"
    });
  }
});

const MothershipCommandBaseSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(128)
});

export const MothershipJumpRequestSchema = MothershipCommandBaseSchema.extend({
  destinationPlanetId: z.string().min(1)
}).strict();

export const MothershipDockRequestSchema = MothershipCommandBaseSchema.extend({
  fleetId: z.string().min(1)
}).strict();

export const MothershipPostureRequestSchema = MothershipCommandBaseSchema.extend({
  targetPosture: HarborPostureSchema
}).strict();

export const MothershipSimpleCommandRequestSchema = MothershipCommandBaseSchema.strict();

export const MothershipRefitStartRequestSchema = MothershipCommandBaseSchema.extend({
  moduleType: MothershipModuleTypeSchema
}).strict();
export const MothershipRefitCancelRequestSchema = MothershipCommandBaseSchema.extend({
  jobId: z.string().min(1)
}).strict();
export const MothershipRefitAccelerateRequestSchema = MothershipCommandBaseSchema.extend({
  jobId: z.string().min(1)
}).strict();
export const MothershipBlueprintStartRequestSchema = MothershipCommandBaseSchema.extend({
  blueprintType: MothershipBlueprintTypeSchema
}).strict();
export const MothershipBlueprintCancelRequestSchema = MothershipCommandBaseSchema.extend({
  jobId: z.string().min(1)
}).strict();
export const MothershipBlueprintAccelerateRequestSchema = MothershipCommandBaseSchema.extend({
  jobId: z.string().min(1)
}).strict();

const CompositionBandSchema = z.enum(["none", "1-9", "10-24", "25+"]);

export const MothershipSpyIntelSchema = z.object({
  tier: z.number().int().min(1).max(5),
  present: z.boolean(),
  activeProtection: z.enum(["shield", "recovery"]).nullable(),
  coreLevel: z.number().int().positive().optional(),
  moduleTypes: z.array(z.enum([
    "safe-harbor",
    "planetary-shield",
    "defense-support",
    "blueprint-research"
  ])).optional(),
  harborLevel: z.number().int().positive().optional(),
  shieldLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL).optional(),
  defenseSupportLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL).optional(),
  blueprintResearchLevel: z.number().int().min(1).max(CONTRACT_MAX_MOTHERSHIP_LEVEL).optional(),
  berthUsageBand: z.enum(["empty", "low", "medium", "high", "full"]).optional(),
  dockedFleetCountBand: z.enum(["none", "one", "few", "many"]).optional(),
  harborPosture: HarborPostureSchema.optional(),
  approximateFleets: z.array(z.object({
    carrierModel: z.string().min(1),
    ships: z.record(z.string(), CompositionBandSchema),
    troops: CompositionBandSchema
  }).strict()).optional(),
  exactFleets: z.array(z.object({
    id: z.string().min(1),
    carrierModel: z.string().min(1),
    ships: z.record(z.string(), z.number().int().nonnegative()),
    troops: z.number().int().nonnegative()
  }).strict()).optional()
}).strict().superRefine((intel, ctx) => {
  const minimumTier = {
    coreLevel: 2,
    moduleTypes: 2,
    harborLevel: 3,
    shieldLevel: 3,
    defenseSupportLevel: 3,
    blueprintResearchLevel: 3,
    berthUsageBand: 3,
    dockedFleetCountBand: 3,
    harborPosture: 3,
    approximateFleets: 4,
    exactFleets: 5
  } as const;
  for (const [field, tier] of Object.entries(minimumTier)) {
    if (intel.tier < tier && intel[field as keyof typeof minimumTier] !== undefined) {
      ctx.addIssue({ code: "custom", path: [field], message: `${field} requires tier ${tier}` });
    }
  }
});

export const MothershipCommandErrorSchema = z.object({
  code: z.enum([
    "AUTH_REQUIRED",
    "INVALID_REQUEST",
    "MOTHERSHIP_NOT_ANCHORED",
    "MOTHERSHIP_SOURCE_NOT_OWNED",
    "MOTHERSHIP_DESTINATION_SAME",
    "MOTHERSHIP_DESTINATION_NOT_OWNED",
    "MOTHERSHIP_SOURCE_IN_COMBAT",
    "MOTHERSHIP_DESTINATION_IN_COMBAT",
    "MOTHERSHIP_ACTIVE_COMBAT",
    "MOTHERSHIP_JUMP_COOLDOWN",
    "MOTHERSHIP_HARBOR_CAPACITY",
    "MOTHERSHIP_HARBOR_STORAGE_ONLY",
    "MOTHERSHIP_ILLEGAL_FLEET_STATE",
    "MOTHERSHIP_SHIELD_RESTRICTED",
    "MOTHERSHIP_NOT_EXILED",
    "MOTHERSHIP_RECOVERY_OWNED_PLANETS",
    "MOTHERSHIP_RECOVERY_POOL_EMPTY",
    "MOTHERSHIP_STALE_VERSION",
    "MOTHERSHIP_REFIT_BUSY",
    "MOTHERSHIP_REFIT_NOT_FOUND",
    "MOTHERSHIP_REFIT_NOT_CANCELLABLE",
    "MOTHERSHIP_REFIT_NOT_ACCELERATABLE",
    "MOTHERSHIP_MODULE_MAX_LEVEL",
    "MOTHERSHIP_MODULE_EXCEEDS_CORE",
    "INSUFFICIENT_RESOURCES",
    "INSUFFICIENT_GODSTONES",
    "INSUFFICIENT_CREDITS",
    "MOTHERSHIP_BLUEPRINT_QUEUE_FULL",
    "MOTHERSHIP_BLUEPRINT_MODULE_LEVEL_REQUIRED",
    "MOTHERSHIP_BLUEPRINT_ITEM_REQUIRED",
    "MOTHERSHIP_BLUEPRINT_RESEARCH_DISABLED",
    "MOTHERSHIP_BLUEPRINT_ALREADY_RESEARCHED",
    "MOTHERSHIP_BLUEPRINT_TARGET_ACTIVE",
    "MOTHERSHIP_BLUEPRINT_NOT_FOUND",
    "MOTHERSHIP_BLUEPRINT_NOT_CANCELLABLE",
    "MOTHERSHIP_BLUEPRINT_NOT_ACCELERATABLE",
    "IDEMPOTENCY_CONFLICT"
  ]),
  retryable: z.boolean()
}).strict();

const PlanetOverviewResourceSetSchema = z.object({
  metal: z.number().int().nonnegative(),
  gas: z.number().int().nonnegative(),
  crystal: z.number().int().nonnegative()
}).strict();

export const PlanetOverviewSchema = z.object({
  version: z.literal("planet-overview-1"),
  planets: z.array(z.object({
    planet: PlanetSchema,
    spyDrones: z.number().int().nonnegative().optional(),
    troops: z.number().int().nonnegative().optional(),
    ships: z.number().int().nonnegative().optional(),
    workStatus: z.enum(["idle", "inProgress", "readyToClaim"]).optional(),
    economy: z.object({
      settledAt: z.string().datetime(),
      perHour: PlanetOverviewResourceSetSchema,
      inventory: PlanetOverviewResourceSetSchema,
      capacity: PlanetOverviewResourceSetSchema
    }).strict().nullable()
  }).strict())
}).strict();

export const StructureTypeSchema = z.enum(STRUCTURE_TYPES);

const PlanetBaseResourceSetSchema = z.object({
  metal: z.number().int().nonnegative(),
  gas: z.number().int().nonnegative(),
  crystal: z.number().int().nonnegative()
}).strict();

export const PlanetBaseStructureSchema = z.object({
  id: z.string().min(1),
  type: StructureTypeSchema,
  level: z.number().int().min(1).max(CONTRACT_MAX_STRUCTURE_LEVEL),
  slotIndex: z.number().int().nonnegative(),
  ruleVersion: z.union([
    ...CONTRACT_STRUCTURE_RULE_VERSIONS.map((version) => z.literal(version))
  ])
}).strict();

export const PlanetBaseStructureJobSchema = z.object({
  id: z.string().min(1),
  structureId: z.string().min(1),
  type: StructureTypeSchema,
  kind: z.enum(["build", "upgrade", "remove"]),
  slotIndex: z.number().int().nonnegative(),
  status: DevelopmentJobStatusSchema,
  oldLevel: z.number().int().nonnegative(),
  targetLevel: z.number().int().nonnegative(),
  paidCost: PlanetBaseResourceSetSchema,
  refund: PlanetBaseResourceSetSchema,
  submittedAt: z.string().datetime(),
  completesAt: z.string().datetime(),
  readyAt: z.string().datetime().nullable().optional(),
  claimedAt: z.string().datetime().nullable().optional(),
  xpAwardUnits: z.number().int().nonnegative().optional(),
  invalidReason: z.string().min(1).nullable().optional(),
  claimReceipt: z.lazy(() => DevelopmentJobReceiptSchema).nullable().optional(),
  ruleVersion: z.string().min(1)
}).strict();

export const StructureFunctionKindSchema = z.enum(STRUCTURE_FUNCTION_KINDS);
export const StructureFunctionItemKeySchema = z.enum(STRUCTURE_FUNCTION_ITEM_KEYS);
export const PlanetTechnologyTypeSchema = z.enum(PLANET_TECHNOLOGY_TYPES);
export const BlueprintTypeSchema = z.enum(BLUEPRINT_TYPES);
export const GodstoneTypeSchema = z.enum(GODSTONE_TYPES);

export const CommanderExperienceSchema = z.object({
  seasonId: z.string().min(1),
  stateVersion: z.number().int().nonnegative(),
  totalXpUnits: z.number().int().min(0).max(CONTRACT_MAX_COMMANDER_XP),
  commanderLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL),
  unspentCommanderPoints: z.number().int().nonnegative()
}).strict();
export const CommanderExperienceSnapshotSchema = CommanderExperienceSchema;

export const CommanderSkillKeySchema = z.enum(COMMANDER_SKILL_KEYS);
const CommanderSkillLevelSchema = z.object({
  level: z.number().int().min(0).max(CONTRACT_MAX_COMMANDER_SKILL_LEVEL),
  nextLevelCost: z.number().int().positive().nullable(),
  currentMultiplierPpm: z.number().int().positive(),
  nextMultiplierPpm: z.number().int().positive().nullable(),
  capacityBonus: z.number().int().nonnegative().optional(),
  available: z.boolean().optional()
}).strict();
const CommanderSkillModifiersSchema = z.object({
  productionMultiplierPpm: z.object({
    metal: z.number().int().positive(),
    gas: z.number().int().positive(),
    crystal: z.number().int().positive()
  }).strict(),
  bargainingMultiplierPpm: z.number().int().positive(),
  storageMultiplierPpm: z.number().int().positive(),
  cargoTonnageMultiplierPpm: z.number().int().positive(),
  constructionDurationMultiplierPpm: z.number().int().positive(),
  engineeringDurationMultiplierPpm: z.number().int().positive(),
  maximumTradeYieldBasisPoints: z.number().int().positive(),
  planetCapacityBonus: z.number().int().nonnegative().optional(),
  carrierCapacityBonus: z.number().int().nonnegative().optional(),
  shipCapacityBonus: z.number().int().nonnegative().optional(),
  travelSpeedMultiplierPpm: z.number().int().positive().optional()
}).strict();

export const CommanderSkillSnapshotSchema = z.object({
  version: z.literal("commander-skill-snapshot-1"),
  ruleVersion: z.literal(CONTRACT_COMMANDER_SKILL_RULE_VERSION),
  seasonId: z.string().min(1),
  stateVersion: z.number().int().nonnegative(),
  commanderLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL),
  unspentCommanderPoints: z.number().int().nonnegative(),
  nextCommanderPointLevel: z.number().int().min(2).max(CONTRACT_MAX_COMMANDER_LEVEL).nullable(),
  skills: z.object(Object.fromEntries(
    COMMANDER_SKILL_KEYS.slice(0, 8).map((skillKey) => [skillKey, CommanderSkillLevelSchema])
  ) as Record<(typeof COMMANDER_SKILL_KEYS)[0 | 1 | 2 | 3 | 4 | 5 | 6 | 7], typeof CommanderSkillLevelSchema>).extend({
    governance: CommanderSkillLevelSchema.optional(),
    supremeCommand: CommanderSkillLevelSchema.optional(),
    aquadron: CommanderSkillLevelSchema.optional(),
    cartography: CommanderSkillLevelSchema.optional(),
    sharpShooter: CommanderSkillLevelSchema.optional()
  }).strict(),
  modifiers: CommanderSkillModifiersSchema
}).strict();

export const CommanderSkillAllocationRequestSchema = z.object({
  expectedSeasonId: z.string().min(1),
  expectedStateVersion: z.number().int().nonnegative(),
  expectedCost: z.number().int().min(1).max(10).optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const CommanderSkillAllocationResultSchema = z.object({
  appliedNow: z.boolean(),
  seasonId: z.string().min(1),
  skillKey: CommanderSkillKeySchema,
  targetLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_SKILL_LEVEL),
  cost: z.number().int().min(1).max(10),
  snapshot: CommanderSkillSnapshotSchema
}).strict();

export const ExpansionLicenseKindSchema = z.enum(["permanent", "seasonal"]);

export const PlanetCapacitySnapshotSchema = z.object({
  commanderLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL),
  ownedPlanets: z.number().int().nonnegative(),
  natural: z.number().int().nonnegative(),
  skillBonus: z.number().int().nonnegative().optional(),
  ownedPermanent: z.number().int().min(0).max(20),
  permanentActive: z.number().int().min(0).max(20),
  ownedSeasonal: z.number().int().min(0).max(10),
  seasonalActive: z.number().int().min(0).max(10),
  total: z.number().int().positive(),
  nextUnlockLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL).nullable()
}).strict();

export const ExpansionLicenseOfferSchema = z.object({
  kind: ExpansionLicenseKindSchema,
  quoteVersion: z.string().min(1),
  quoteFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  creditPrice: z.number().int().nonnegative(),
  // A credit-only offer (for example the permanent planet expansion license)
  // has no credential denomination. Keep the quote explicit with zero rather
  // than inventing a one-credential conversion rate.
  credentialPrice: z.number().int().nonnegative(),
  salesOpen: z.boolean(),
  expiresAt: z.string().datetime().nullable()
}).strict();

export const FleetCapacityKindSchema = z.enum(["carrier", "ship"]);

export const FleetCapacityTrackSnapshotSchema = z.object({
  natural: z.number().int().positive(),
  skillBonus: z.number().int().nonnegative(),
  purchasedExpansions: z.number().int().nonnegative(),
  purchasedBonus: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  owned: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  committed: z.number().int().nonnegative(),
  overflow: z.number().int().nonnegative(),
  expansionSize: z.number().int().positive(),
  maximumPurchasableExpansions: z.number().int().nonnegative(),
  nextUnlockLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL).nullable(),
  nextUnlockAmount: z.number().int().positive().nullable()
}).strict();

export const FleetCapacityExpansionOfferSchema = z.object({
  kind: FleetCapacityKindSchema,
  quoteVersion: z.literal("fleet-capacity-expansion-1"),
  quoteFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  creditPrice: z.number().int().nonnegative(),
  increment: z.number().int().positive(),
  salesOpen: z.boolean(),
  soldOut: z.boolean()
}).strict();

export const FleetCapacitySnapshotSchema = z.object({
  ruleVersion: z.literal("fleet-capacity-1"),
  commanderLevel: z.number().int().min(1).max(CONTRACT_MAX_COMMANDER_LEVEL),
  carrier: FleetCapacityTrackSnapshotSchema,
  ship: FleetCapacityTrackSnapshotSchema,
  offers: z.object({
    carrier: FleetCapacityExpansionOfferSchema,
    ship: FleetCapacityExpansionOfferSchema
  }).strict()
}).strict();

export const SeasonEconomySnapshotSchema = z.object({
  version: z.literal("season-economy-1"),
  season: z.object({
    id: z.string().min(1),
    status: z.enum(["registration", "active", "frozen", "settling", "archived"]),
    endsAt: z.string().datetime(),
    seasonalSalesCloseAt: z.string().datetime()
  }).strict(),
  balances: z.object({
    credits: z.number().int().nonnegative(),
    explorationCredentials: z.number().int().nonnegative()
  }).strict(),
  capacity: PlanetCapacitySnapshotSchema,
  fleetCapacity: FleetCapacitySnapshotSchema.optional(),
  offers: z.object({
    permanent: ExpansionLicenseOfferSchema,
    seasonal: ExpansionLicenseOfferSchema
  }).strict()
}).strict();

export const ExpansionLicensePurchaseRequestSchema = z.object({
  kind: ExpansionLicenseKindSchema,
  credentialsToUse: z.number().int().nonnegative(),
  quoteVersion: z.string().min(1),
  quoteFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  maxCreditsToSpend: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const ExpansionLicenseReceiptSchema = z.object({
  id: z.string().min(1),
  kind: ExpansionLicenseKindSchema,
  seasonId: z.string().min(1).nullable(),
  ordinal: z.number().int().min(1).max(20),
  creditsSpent: z.number().int().nonnegative(),
  credentialsSpent: z.number().int().nonnegative(),
  acquiredAt: z.string().datetime()
}).strict();

export const ExpansionLicensePurchaseResultSchema = z.object({
  appliedNow: z.boolean(),
  receipt: ExpansionLicenseReceiptSchema,
  economy: SeasonEconomySnapshotSchema
}).strict();

export const FleetCapacityExpansionPurchaseRequestSchema = z.object({
  kind: FleetCapacityKindSchema,
  quoteVersion: z.literal("fleet-capacity-expansion-1"),
  quoteFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  maxCreditsToSpend: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const FleetCapacityExpansionReceiptSchema = z.object({
  id: z.string().min(1),
  kind: FleetCapacityKindSchema,
  ordinal: z.number().int().positive(),
  increment: z.number().int().positive(),
  creditsSpent: z.number().int().nonnegative(),
  acquiredAt: z.string().datetime()
}).strict();

export const FleetCapacityExpansionPurchaseResultSchema = z.object({
  appliedNow: z.boolean(),
  receipt: FleetCapacityExpansionReceiptSchema,
  economy: SeasonEconomySnapshotSchema
}).strict();

export const RedemptionCodeRequestSchema = z.object({
  code: z.string().trim().min(1).max(64)
}).strict();

export const RedemptionCodeResultSchema = z.object({
  version: z.literal("redemption-code-result-1"),
  code: z.string().min(1).max(64),
  appliedNow: z.boolean(),
  rewardCredits: z.number().int().positive(),
  credits: z.number().int().nonnegative()
}).strict();

export const DevelopmentJobReceiptSchema = z.object({
  jobId: z.string().min(1),
  status: z.literal("claimed"),
  claimedAt: z.string().datetime(),
  xpAwardUnits: z.number().int().nonnegative(),
  displayXpAward: z.number().int().nonnegative(),
  commander: CommanderExperienceSchema
}).strict();

export const DevelopmentJobClaimEnvelopeSchema = z.object({
  receipt: DevelopmentJobReceiptSchema,
  appliedNow: z.boolean()
}).strict();

export const ScanMissionClaimEnvelopeSchema = DevelopmentJobClaimEnvelopeSchema;

export const RelicProductionClaimRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const RelicProductionReceiptSchema = DevelopmentJobReceiptSchema.extend({
  outcome: z.object({
    godstone: GodstoneTypeSchema,
    quantity: z.literal(1)
  }).strict()
}).strict();

export const RelicProductionClaimEnvelopeSchema = z.object({
  receipt: RelicProductionReceiptSchema,
  appliedNow: z.boolean()
}).strict();

export const RelicProductionClaimErrorSchema = z.object({
  code: z.enum([
    "IDEMPOTENCY_CONFLICT",
    "DEVELOPMENT_JOB_NOT_FOUND",
    "DEVELOPMENT_JOB_FORBIDDEN",
    "DEVELOPMENT_JOB_RECEIPT_INVALID",
    "JOB_NOT_READY_TO_CLAIM",
    "RELIC_PRODUCTION_INVALIDATED",
    "RELIC_PRODUCTION_RETRY"
  ]),
  message: z.string().min(1)
}).strict();

const FrozenStructureOutcomeSchema = z.object({
  kind: z.literal("structure"),
  value: z.object({
    structureId: z.string().min(1),
    type: StructureTypeSchema,
    slotIndex: z.number().int().nonnegative(),
    oldLevel: z.number().int().nonnegative(),
    targetLevel: z.number().int().nonnegative(),
    refund: PlanetBaseResourceSetSchema
  }).strict()
}).strict();

const FrozenProductionOutcomeSchema = z.object({
  kind: z.literal("production"),
  value: z.object({
    structureId: z.string().min(1),
    itemKey: StructureFunctionItemKeySchema,
    quantity: z.number().int().positive()
  }).strict()
}).strict();

const FrozenResearchOutcomeSchema = z.object({
  kind: z.literal("research"),
  value: z.object({
    structureId: z.string().min(1),
    itemKey: StructureFunctionItemKeySchema,
    targetLevel: z.number().int().positive()
  }).strict()
}).strict();

const FrozenMothershipOutcomeSchema = z.object({
  kind: z.literal("mothership"),
  value: z.object({
    moduleType: MothershipModuleTypeSchema.nullable(),
    blueprintType: MothershipBlueprintTypeSchema.nullable(),
    targetLevel: z.number().int().positive().nullable()
  }).strict().superRefine((value, ctx) => {
    const isModuleRefit = value.moduleType !== null && value.blueprintType === null && value.targetLevel !== null;
    const isBlueprintResearch = value.moduleType === null && value.blueprintType !== null && value.targetLevel === null;
    if (!isModuleRefit && !isBlueprintResearch) {
      ctx.addIssue({ code: "custom", message: "Mothership outcome must be a module refit or blueprint research" });
    }
  })
}).strict();

const FrozenScanDiscoveryOutcomeSchema = z.object({
  kind: z.literal("scanDiscovery"),
  value: z.object({
    scanningArrayId: z.string().min(1),
    scanType: z.enum(["quick", "deep"]),
    seed: z.string().min(1),
    sourceStructureLevel: z.number().int().positive().max(CONTRACT_MAX_STRUCTURE_LEVEL)
  }).strict()
}).strict();

export const FrozenDevelopmentOutcomeSchema = z.discriminatedUnion("kind", [
  FrozenStructureOutcomeSchema,
  FrozenProductionOutcomeSchema,
  FrozenResearchOutcomeSchema,
  FrozenMothershipOutcomeSchema,
  FrozenScanDiscoveryOutcomeSchema
]);

export const DetachedReadyScanJobSchema = z.object({
  id: z.string().min(1),
  sourcePlanetId: z.string().min(1),
  sourceStructureId: z.string().min(1),
  scanType: z.enum(["quick", "deep"]),
  readyAt: z.string().datetime(),
  detachedAt: z.string().datetime(),
  xpAwardUnits: z.number().int().nonnegative(),
  status: z.enum(["readyToClaim", "claimed"]),
  claimReceipt: DevelopmentJobReceiptSchema.nullable()
}).strict();

export const DetachedReadyScanJobsResponseSchema = z.object({
  jobs: z.array(DetachedReadyScanJobSchema)
}).strict();

export const ScanReservationStatusSchema = z.enum(["reserved", "released", "consumed", "invalidated"]);
export const ScanReservationSchema = z.object({
  scanningArrayId: z.string().min(1),
  status: ScanReservationStatusSchema,
  slotCount: z.number().int().positive(),
  reservedAt: z.string().datetime()
}).strict();

export const ExplorationMissionStatusSchema = z.enum([
  "discovered", "outbound", "executing", "returning", "completed", "withdrawn", "failed"
]);

export const ScanMissionCatalogSchema = z.object({
  catalogKey: z.string().min(1),
  displayName: z.string().min(1),
  level: z.number().int().positive(),
  skullCount: z.union([z.literal(0), z.literal(1), z.literal(3)]),
  canonicalDurationMs: z.number().int().positive(),
  runtimeDurationMs: z.number().int().positive(),
  combatXp: z.number().int().nonnegative(),
  missionXp: z.number().int().nonnegative(),
  credits: z.number().int().nonnegative(),
  enemyMk1: z.number().int().nonnegative(),
  enemyMk2: z.number().int().nonnegative(),
  specialRewardNote: z.string().min(1).nullable()
}).strict();

export const BattlePhaseSchema = z.object({
  phase: z.enum(["ship", "bombardment", "ground", "occupation"]),
  attackerLosses: z.record(z.string(), z.number().int().nonnegative()),
  defenderLosses: z.record(z.string(), z.number().int().nonnegative()),
  outcome: z.string()
});

export const MissionReportSchema = z.object({
  missionId: z.string().min(1),
  status: ExplorationMissionStatusSchema,
  updatedAt: z.string().datetime(),
  catalog: ScanMissionCatalogSchema.optional(),
  // Only supplied by the explicitly requested new-UI read projection.
  displayContext: z.object({
    planetId: z.string().nullable(),
    planetName: z.string().nullable(),
    awardedXp: z.number().int().nonnegative().nullable()
  }).strict().optional(),
  combat: z.object({
    ruleVersion: z.string().min(1),
    outcome: z.enum(["attacker", "defender"]),
    attackerBefore: z.record(z.string(), z.number().int().nonnegative()),
    attackerAfter: z.record(z.string(), z.number().int().nonnegative()),
    defenderBefore: z.record(z.string(), z.number().int().nonnegative()),
    defenderAfter: z.record(z.string(), z.number().int().nonnegative()),
    phases: z.array(BattlePhaseSchema)
  }).strict().optional(),
  rewardOutcome: z.object({
    loaded: PlanetBaseResourceSetSchema,
    lost: PlanetBaseResourceSetSchema,
    credits: z.number().int().nonnegative(),
    godstone: GodstoneTypeSchema.nullable(),
    blueprint: BlueprintTypeSchema.nullable()
  }).strict().nullable()
}).strict().superRefine((report, ctx) => {
  const hasReward = report.rewardOutcome !== null;
  if (report.status === "completed" && !hasReward) {
    ctx.addIssue({ code: "custom", path: ["rewardOutcome"], message: "Completed missions require a reward outcome" });
  }
  if (hasReward && report.status !== "returning" && report.status !== "completed" && report.status !== "failed") {
    ctx.addIssue({
      code: "custom",
      path: ["rewardOutcome"],
      message: "Only settled or returning missions may have a reward outcome"
    });
  }
});

export const StructureFunctionJobSchema = z.object({
  id: z.string().min(1),
  structureId: z.string().min(1),
  structureType: StructureTypeSchema,
  kind: StructureFunctionKindSchema,
  itemKey: StructureFunctionItemKeySchema,
  quantity: z.number().int().positive().max(CONTRACT_MAX_FUNCTION_QUANTITY),
  targetLevel: z.number().int().positive().max(CONTRACT_MAX_STRUCTURE_LEVEL).nullable(),
  status: DevelopmentJobStatusSchema,
  paidCost: PlanetBaseResourceSetSchema,
  submittedAt: z.string().datetime(),
  completesAt: z.string().datetime(),
  readyAt: z.string().datetime().nullable().optional(),
  claimedAt: z.string().datetime().nullable().optional(),
  xpAwardUnits: z.number().int().nonnegative().optional(),
  invalidReason: z.string().min(1).nullable().optional(),
  claimReceipt: DevelopmentJobReceiptSchema.nullable().optional(),
  ruleVersion: z.union([
    ...CONTRACT_STRUCTURE_FUNCTION_RULE_VERSIONS.map((version) => z.literal(version))
  ])
}).strict();

export const StructureFunctionOptionSchema = z.object({
  structureId: z.string().min(1),
  voidCrystalCost: z.number().int().nonnegative().optional(),
  // Reconciliation may leave an account in debt; debt blocks further Void
  // carrier purchases but must remain representable on the wire.
  voidCrystalInventory: z.number().int().optional(),
  nextLevelQuote: z.object({cost:PlanetBaseResourceSetSchema,durationMs:z.number().int().positive()}).strict().nullable().optional(),
  productionRequirements: z.object({
    minimumLevel: z.number().int().nonnegative(),
    ruleVersion: z.string().min(1),
    blueprint: z.object({type:BlueprintTypeSchema,satisfied:z.boolean()}).strict().optional()
  }).strict().optional(),
  kind: StructureFunctionKindSchema,
  itemKey: StructureFunctionItemKeySchema,
  available: z.boolean(),
  maximumQuantity: z.number().int().nonnegative(),
  requirementGaps: z.array(RequirementGapSchema),
  disabledReason: z.enum([
    "STRUCTURE_FUNCTION_BUSY",
    "CARRIER_CAPACITY_EXCEEDED",
    "SHIP_CAPACITY_EXCEEDED",
    "INSUFFICIENT_VOID_CRYSTALS",
    "STRUCTURE_LEVEL_REQUIRED",
    "BLUEPRINT_REQUIRED",
    "BLUEPRINT_CERTIFICATION_REQUIRED",
    "BLUEPRINT_CERTIFICATION_ALREADY_COMPLETE",
    "BLUEPRINT_ADAPTATION_REQUIRED",
    "CITADEL_REQUIRED",
    "RELIC_PRODUCTION_AUTOMATIC",
    "CITADEL_COLOR_MISMATCH",
    "TECHNOLOGY_LEVEL_CAP",
    "BLUEPRINT_ALREADY_RESEARCHED",
    "BLUEPRINT_ITEM_REQUIRED",
    "TECHNOLOGY_SLOT_OCCUPIED",
    "TECHNOLOGY_SLOTS_FULL",
    "TECHNOLOGY_ASSIGNED_TO_OTHER_LAB",
    "BLUEPRINT_RESEARCH_MOVED_TO_MOTHERSHIP",
    "SCAN_MISSION_ALREADY_PRESENT"
  ]).nullable(),
  batchQuote: z.object({
    ruleVersion: z.enum(['slice-structure-function-1','slice-structure-function-2','slice-structure-function-3','slice-structure-function-4','slice-structure-function-5']),
    structureLevel: z.number().int().min(1).max(20),
    targetLevel: z.number().int().positive().optional(),
    speciesEfficiencyPpm: z.union([z.literal(10000),z.literal(11000),z.literal(12000)]),
    localEfficiencyPpm: z.number().int().min(0).max(10000),
    engineeringDurationMultiplierPpm: z.number().int().positive(),
    productionEventPpm: z.number().int().min(1).max(10000).optional()
  }).strict().optional(),
  blueprintLevel: z.number().int().nonnegative().max(CONTRACT_MAX_STRUCTURE_LEVEL).optional(),
  nextBlueprintLevel: z.number().int().positive().max(CONTRACT_MAX_STRUCTURE_LEVEL).optional(),
  unitCost: PlanetBaseResourceSetSchema,
  unitDurationMs: z.number().int().positive()
}).strict();

const PlanetBaseForcesSchema = z.object({
  troops: z.number().int().nonnegative(),
  spyDrones: z.number().int().nonnegative(),
  ships: z.record(z.string().min(1), z.number().int().nonnegative()),
  stationedFleets: z.array(z.object({
    id: z.string().min(1),
    ownerId: z.string().min(1),
    ownerName: z.string().min(1),
    name: z.string().min(1).optional(),
    carrierModel: z.string().min(1),
    troops: z.number().int().nonnegative(),
    ships: z.record(z.string().min(1), z.number().int().nonnegative())
  }).strict())
}).strict();

const PlanetBaseTechnologySchema = z.object({
  type: PlanetTechnologyTypeSchema,
  level: z.number().int().positive().max(CONTRACT_MAX_STRUCTURE_LEVEL),
  structureId: z.string().min(1).nullable().default(null),
  slotIndex: z.number().int().nonnegative().default(0)
}).strict();

export const ResourceTradeRateSchema = z.object({
  ruleVersion: z.literal("trade-ratio-2"),
  numerator: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  denominator: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict().refine(rate=>rate.numerator<=rate.denominator);

const PlanetBaseModifiersSchema = z.object({
  productionPpm: z.number().int().min(10_000),
  resourceProductionPpm: PlanetBaseResourceSetSchema.extend({
    metal: z.number().int().min(10_000),
    gas: z.number().int().min(10_000),
    crystal: z.number().int().min(10_000)
  }).default({ metal: 10_000, gas: 10_000, crystal: 10_000 }),
  technologyCapacityBonus: z.number().int().nonnegative(),
  defensePpm: z.number().int().min(10_000),
  scanLevel: z.number().int().nonnegative(),
  headquartersTravelDurationPpm: z.number().int().positive().max(10_000),
  tradeYieldPpm: z.number().int().positive().max(10_000),
  tradeRate: ResourceTradeRateSchema.optional()
}).strict();

export const ScanMissionRewardSchema = z.object({
  resources: PlanetBaseResourceSetSchema,
  credits: z.number().int().nonnegative(),
  godstone: GodstoneTypeSchema.nullable(),
  blueprint: BlueprintTypeSchema.nullable()
}).strict();

export const ScanMissionSchema = z.object({
  id: z.string().min(1),
  planetId: z.string().min(1).nullable(),
  scanType: z.enum(["quick", "deep"]),
  kind: z.enum(["resource", "pirate", "special"]),
  status: z.enum(["discovered", "outbound", "executing", "returning", "completed", "withdrawn", "failed"]),
  retryable: z.boolean().optional(),
  fleetId: z.string().min(1).nullable(),
  reward: ScanMissionRewardSchema,
  catalog: ScanMissionCatalogSchema.optional(),
  discoveredAt: z.string().datetime(),
  completesAt: z.string().datetime().nullable(),
  ruleVersion: z.union([
    ...CONTRACT_STRUCTURE_FUNCTION_RULE_VERSIONS.map((version) => z.literal(version))
  ])
}).strict();

export const ScanMissionsResponseSchema = z.object({
  missions: z.array(ScanMissionSchema)
}).strict();

export const ScanMissionLiveItemSchema = z.object({
  id: z.string().min(1),
  planetId: z.string().min(1).nullable(),
  fleetId: z.string().min(1).nullable(),
  status: z.enum(["outbound", "executing", "returning"]),
  completesAt: z.string().datetime().nullable()
}).strict();

export const ScanMissionsLiveResponseSchema = z.object({
  dispatchableCount: z.number().int().nonnegative(),
  active: z.array(ScanMissionLiveItemSchema),
  nextTransitionAt: z.string().datetime().nullable(),
  revision: z.string().min(1).max(128)
}).strict();

export const ScanMissionsPageQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100)
}).strict();

export const ScanMissionsPageResponseSchema = z.object({
  items: z.array(ScanMissionSchema),
  nextCursor: z.string().min(1).max(512).nullable()
}).strict();

export const MissionFleetCandidateSchema = z.object({
  fleetId: z.string().min(1),
  name: z.string().min(1).optional(),
  carrierModel: z.string().min(1),
  originPlanetId: z.string().min(1),
  originPlanetName: z.string().min(1),
  outboundDurationMs: z.number().int().nonnegative(),
  executionDurationMs: z.number().int().nonnegative(),
  returnDurationMs: z.number().int().nonnegative(),
  totalDurationMs: z.number().int().nonnegative(),
  projectedCargoOverflow: PlanetBaseResourceSetSchema.nullable()
}).strict();

export const MissionFleetCandidatesSchema = z.array(MissionFleetCandidateSchema);

export const MissionFleetCandidatesResponseSchema = z.object({
  missionId: z.string().min(1),
  candidates: MissionFleetCandidatesSchema
}).strict();

export const PlanetBaseBuildOptionSchema = z.object({
  type: StructureTypeSchema,
  available: z.boolean(),
  disabledReason: z.enum([
    "LEVEL_CAP_REACHED",
    "HQ_LEVEL_REQUIRED",
    "SLOT_UNAVAILABLE",
    "DUPLICATE_STRUCTURE",
    "CITADEL_REQUIRED"
  ]).nullable()
}).strict();

export const PlanetBaseSnapshotSchema = z.object({
  version: z.literal("planet-base-2"),
  stateVersion: z.number().int().nonnegative(),
  serverNow: z.string().datetime(),
  planet: PlanetSchema,
  economy: z.object({
    perHour: PlanetBaseResourceSetSchema,
    inventory: PlanetBaseResourceSetSchema,
    capacity: PlanetBaseResourceSetSchema,
    // Optional so cached/legacy snapshots remain valid while clients can
    // select the same economy curve as the server for new snapshots.
    ruleVersion: z.string().min(1).optional()
  }).strict(),
  extractorProduction: z.array(z.object({
    structureId: z.string().min(1),
    resource: z.enum(["metal", "gas", "crystal"]),
    currentPerHour: z.number().int().nonnegative(),
    nextLevelPerHour: z.number().int().nonnegative().nullable(),
    currentPlanetPerHour: z.number().int().nonnegative(),
    nextPlanetPerHour: z.number().int().nonnegative().nullable()
  }).strict()),
  structures: z.array(PlanetBaseStructureSchema),
  jobs: z.array(PlanetBaseStructureJobSchema),
  jobHistory: z.array(PlanetBaseStructureJobSchema).optional(),
  removalQuotes: z.array(z.object({
    structureId: z.string().min(1),
    durationMs: z.number().int().nonnegative(),
    refund: PlanetBaseResourceSetSchema,
    capacityAfterRemoval: PlanetBaseResourceSetSchema,
    inventoryAfterRemoval: PlanetBaseResourceSetSchema,
    lost: PlanetBaseResourceSetSchema,
    ruleVersion: z.string().min(1)
  }).strict()).optional(),
  functionJobs: z.array(StructureFunctionJobSchema),
  functionOptions: z.array(StructureFunctionOptionSchema),
  technologies: z.array(PlanetBaseTechnologySchema),
  blueprints: z.array(BlueprintTypeSchema),
  blueprintIntegrations: z.array(z.object({
    blueprintType: BlueprintTypeSchema,
    structureId: z.string().optional(),
    slotIndex: z.number().int().nonnegative().optional(),
    status: z.enum(["certifying", "certified", "adapting", "adapted"]),
    efficiencyBonusPpm: z.number().int().nonnegative(),
    level: z.number().int().nonnegative().max(CONTRACT_MAX_STRUCTURE_LEVEL).optional()
  }).strict()).optional(),
  blueprintItems: z.array(z.object({
    type: BlueprintTypeSchema,
    count: z.number().int().positive()
  }).strict()).optional(),
  scanMission: ScanMissionSchema.nullable().default(null),
  godstones: z.object({
    redGodstone: z.number().int().nonnegative(),
    yellowGodstone: z.number().int().nonnegative(),
    blueGodstone: z.number().int().nonnegative()
  }).strict(),
  relicProduction: z.object({
    jobId: z.string().min(1),
    godstone: GodstoneTypeSchema,
    status: z.enum(["scheduled", "resolving", "readyToClaim"]),
    dueAt: z.string().datetime(),
    readyAt: z.string().datetime().nullable(),
    intervalMs: z.literal(CONTRACT_RELIC_PRODUCTION_INTERVAL_MS)
  }).strict().nullable(),
  forces: PlanetBaseForcesSchema,
  modifiers: PlanetBaseModifiersSchema,
  structureDetails: z.array(z.object({structureId:z.string().min(1),nextModifiers:PlanetBaseModifiersSchema.nullable()}).strict()).optional(),
  upgradeQuotes:z.array(z.object({structureId:z.string().min(1),targetLevel:z.number().int().min(2).max(20),cost:PlanetBaseResourceSetSchema,durationMs:z.number().int().positive(),ruleVersion:z.string().min(1)}).strict()).optional(),
  slots: z.object({
    total: z.number().int().positive(),
    used: z.number().int().nonnegative(),
    available: z.number().int().nonnegative()
  }).strict(),
  buildOptions: z.array(PlanetBaseBuildOptionSchema)
}).strict().superRefine((snapshot, ctx) => {
  if (snapshot.slots.total !== snapshot.planet.slots) {
    ctx.addIssue({
      code: "custom",
      path: ["slots", "total"],
      message: "Snapshot slot total must match the planet slot count"
    });
  }
  if (snapshot.slots.used + snapshot.slots.available !== snapshot.slots.total) {
    ctx.addIssue({
      code: "custom",
      path: ["slots", "available"],
      message: "Available slots must complete the total slot count"
    });
  }
  const activeBuildJobs = snapshot.jobs
    .map((job, index) => ({ job, index }))
    .filter(({ job }) =>
      job.kind === "build"
        && (job.status === "scheduled" || job.status === "resolving" || job.status === "readyToClaim")
    );
  if (snapshot.structures.length + activeBuildJobs.length !== snapshot.slots.used) {
    ctx.addIssue({
      code: "custom",
      path: ["slots", "used"],
      message: "Used slots must equal structures plus active builds"
    });
  }
  const occupiedSlots = [
    ...snapshot.structures.map((structure, index) => ({
      slotIndex: structure.slotIndex,
      path: ["structures", index, "slotIndex"]
    })),
    ...activeBuildJobs.map(({ job, index }) => ({
      slotIndex: job.slotIndex,
      path: ["jobs", index, "slotIndex"]
    }))
  ];
  const seenSlots = new Set<number>();
  for (const occupied of occupiedSlots) {
    if (occupied.slotIndex >= snapshot.slots.total) {
      ctx.addIssue({
        code: "custom",
        path: occupied.path,
        message: "Occupied slot must be within the planet slot count"
      });
    }
    if (seenSlots.has(occupied.slotIndex)) {
      ctx.addIssue({
        code: "custom",
        path: occupied.path,
        message: "Occupied slots must be unique"
      });
    }
    seenSlots.add(occupied.slotIndex);
  }
});

export const StructureCommandRequestSchema = z.object({
  type: StructureTypeSchema,
  slotIndex: z.number().int().nonnegative().optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const StructureFunctionCommandRequestSchema = z.object({
  kind: StructureFunctionKindSchema,
  itemKey: StructureFunctionItemKeySchema,
  quantity: z.number().int().positive().max(CONTRACT_MAX_FUNCTION_QUANTITY),
  expectedProductionEventPpm: z.union([z.literal(5_000), z.literal(10_000)]).optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const ResourceTradeRequestSchema = z.object({
  soldResource: z.enum(["metal", "gas", "crystal"]),
  boughtResource: z.enum(["metal", "gas", "crystal"]),
  soldAmount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  tradeRate: ResourceTradeRateSchema.optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict().superRefine((trade, ctx) => {
  if (trade.soldResource === trade.boughtResource) {
    ctx.addIssue({
      code: "custom",
      path: ["boughtResource"],
      message: "Bought resource must differ from sold resource"
    });
  }
});

export const StructureFunctionJobCommandRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const FleetCompositionSchema = z.object({
  ships: z.record(z.string(), z.number().int().nonnegative()),
  troops: z.number().int().nonnegative(),
  cargo: z.object({
    metal: z.number().int().nonnegative(),
    gas: z.number().int().nonnegative(),
    crystal: z.number().int().nonnegative()
  })
});

export const ScanFleetCompositionSchema = FleetCompositionSchema.extend({
  spyDrones: z.number().int().nonnegative().optional()
});

export const ScanMissionStartRequestSchema = z.object({
  fleetId: z.string().min(1),
  composition: ScanFleetCompositionSchema.optional(),
  speedPercent: z.number().int().min(1).max(100).optional(),
  expectedLoadoutStateVersion: z.number().int().nonnegative().optional(),
  expectedLoadoutRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const ScanMissionCommandRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const FreighterTransferRequestSchema = z.object({
  model: z.enum(["freighterMk1", "freighterMk2"]),
  quantity: z.number().int().positive().max(CONTRACT_MAX_FUNCTION_QUANTITY),
  direction: z.enum(["embark", "disembark"]),
  expectedStateVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const FleetLoadoutTransferRequestSchema = z.discriminatedUnion("assetKind", [
  z.object({
    assetKind: z.literal("ship"),
    model: z.enum(ASSIGNABLE_FLEET_SHIP_MODELS),
    quantity: z.number().int().positive(),
    direction: z.enum(["embark", "disembark"]),
    expectedStateVersion: z.number().int().nonnegative(),
    idempotencyKey: z.string().min(8).max(128)
  }).strict(),
  z.object({
    assetKind: z.literal("resource"),
    resource: z.enum(["metal", "gas", "crystal"]),
    quantity: z.number().int().positive(),
    direction: z.enum(["embark", "disembark"]),
    expectedStateVersion: z.number().int().nonnegative(),
    idempotencyKey: z.string().min(8).max(128)
  }).strict(),
  z.object({
    assetKind: z.literal("troops"),
    quantity: z.number().int().positive(),
    direction: z.enum(["embark", "disembark"]),
    expectedStateVersion: z.number().int().nonnegative(),
    idempotencyKey: z.string().min(8).max(128)
  }).strict()
]);

export const FleetLoadoutBatchRequestSchema = z.object({
  expectedStateVersion: z.number().int().nonnegative(),
  shipCounts: z.partialRecord(z.enum(ASSIGNABLE_FLEET_SHIP_MODELS), z.number().int().nonnegative()).optional(),
  cargo: z.object({
    metal: z.number().int().nonnegative(),
    gas: z.number().int().nonnegative(),
    crystal: z.number().int().nonnegative()
  }).strict().optional(),
  troops: z.number().int().nonnegative().optional(),
  spyDrones: z.number().int().nonnegative().optional(),
  idempotencyKey: z.string().min(8).max(128)
}).strict().refine(
  (request) => (request.shipCounts !== undefined && Object.keys(request.shipCounts).length > 0)
    || request.cargo !== undefined
    || request.troops !== undefined
    || request.spyDrones !== undefined,
  { message: "At least one fleet loadout target is required" }
);

const FleetLoadoutMultiTargetsSchema = z.object({
  shipCounts: z.partialRecord(z.enum(ASSIGNABLE_FLEET_SHIP_MODELS), z.number().int().nonnegative()).optional(),
  cargo: z.object({
    metal: z.number().int().nonnegative(),
    gas: z.number().int().nonnegative(),
    crystal: z.number().int().nonnegative()
  }).strict().optional(),
  troops: z.number().int().nonnegative().optional(),
  spyDrones: z.number().int().nonnegative().optional(),
  distribution: z.enum(["balanced-total-v1", "capacity-tiered-v1"]).optional()
});

export const FleetLoadoutMultiPreviewRequestSchema = z.object({
  fleetIds: z.array(z.string().min(1)).min(1)
    .refine(fleetIds => new Set(fleetIds).size === fleetIds.length, "Fleet ids must be unique")
}).strict();

export const FleetLoadoutMultiRequestSchema = FleetLoadoutMultiTargetsSchema.extend({
  fleets: z.array(z.object({
    fleetId: z.string().min(1),
    expectedStateVersion: z.number().int().nonnegative(),
    expectedLoadoutRevision: z.string().regex(/^[a-f0-9]{64}$/).optional()
  }).strict()).min(1)
    .refine(entries => new Set(entries.map(entry => entry.fleetId)).size === entries.length, "Fleet ids must be unique"),
  idempotencyKey: z.string().min(8).max(128)
}).strict().refine(
  request => (request.shipCounts !== undefined && Object.keys(request.shipCounts).length > 0)
    || request.cargo !== undefined
    || request.troops !== undefined
    || request.spyDrones !== undefined,
  { message: "At least one fleet loadout target is required" }
);

const EspionageSourceSchema = z.object({
  sourcePlanetId: z.string().min(1),
  sourcePlanetName: z.string().min(1),
  sourceSystemId: z.string().min(1),
  sourceSystemName: z.string().min(1),
  scanLevel: z.number().int().positive(),
  availableDrones: z.number().int().nonnegative(),
  effectiveDistance: z.number().finite().nonnegative(),
  distanceEfficiencyPpm: z.number().int()
    .min(CONTRACT_MIN_DISTANCE_EFFICIENCY_PPM)
    .max(CONTRACT_MAX_DISTANCE_EFFICIENCY_PPM),
  maxDispatchDrones: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict();

export const EspionageSourceSnapshotSchema = z.object({
  version: z.literal("espionage-source-1"),
  sources: z.array(EspionageSourceSchema),
  recommendedSourcePlanetId: z.string().min(1).nullable()
}).strict().superRefine((snapshot, ctx) => {
  if (snapshot.recommendedSourcePlanetId !== null
    && !snapshot.sources.some((source) => source.sourcePlanetId === snapshot.recommendedSourcePlanetId)) {
    ctx.addIssue({
      code: "custom",
      path: ["recommendedSourcePlanetId"],
      message: "Recommended espionage source must be included in sources"
    });
  }
});

export const TravelLegSchema = z.object({
  mode: z.enum(["local", "jump", "cruise"]),
  fromSystemId: z.string().min(1),
  toSystemId: z.string().min(1),
  viaPlanetId: z.string().min(1).nullable(),
  durationMs: z.number().int().nonnegative(),
  startProgress: z.number().finite().min(0).max(1).default(0),
  endProgress: z.number().finite().min(0).max(1).default(1)
}).superRefine((leg, ctx) => {
  if (leg.startProgress > leg.endProgress) {
    ctx.addIssue({
      code: "custom",
      path: ["endProgress"],
      message: "Travel leg end progress must not precede its start"
    });
  }
});

export const TravelPlanSchema = z.object({
  strategy: z.enum(["local", "alliance-jump", "jump-then-cruise"]),
  legs: z.array(TravelLegSchema).min(1),
  totalDurationMs: z.number().int().nonnegative(),
  speedPercent: z.number().int().min(1).max(100).optional()
}).superRefine((plan, ctx) => {
  const total = plan.legs.reduce((sum, leg) => sum + leg.durationMs, 0);
  if (total !== plan.totalDurationMs) {
    ctx.addIssue({
      code: "custom",
      path: ["totalDurationMs"],
      message: "Travel total must equal the sum of its legs"
    });
  }
});

const ExactFleetMovementCompositionSchema = z.object({
  ships: z.record(z.string(), z.number().int().nonnegative()),
  troops: z.number().int().nonnegative()
});

const CoarseFleetMovementCompositionSchema = z.object({
  ships: z.record(z.string(), z.enum(["1-9", "10-24", "25+"])),
  troopsPresent: z.boolean()
});

export const OwnFleetMovementSchema = z.object({
  orderId: z.string().min(1),
  batchId: z.string().min(1).optional(),
  fleetId: z.string().min(1),
  kind: z.enum(["attack", "transfer", "station", "transport", "return", "exploration"]),
  originPlanetId: z.string().min(1).nullable(),
  targetPlanetId: z.string().min(1),
  targetProtection: PlanetProtectionSchema.optional(),
  submittedAt: z.string().datetime(),
  dueAt: z.string().datetime(),
  combatAt: z.string().datetime().optional(),
  travelPlan: TravelPlanSchema,
  composition: ExactFleetMovementCompositionSchema,
  cargo: ResourceSetSchema.extend({ spyDrones: z.number().int().nonnegative().optional() })
});

export const IncomingFleetMovementSchema = z.object({
  orderId: z.string().min(1),
  targetPlanetId: z.string().min(1),
  targetProtection: PlanetProtectionSchema.optional(),
  dueAt: z.string().datetime(),
  combatAt: z.string().datetime().optional(),
  intelLevel: z.number().int().min(1),
  scale: z.enum(["small", "medium", "large"]).optional(),
  dominantShipModel: z.string().optional(),
  coarseComposition: CoarseFleetMovementCompositionSchema.optional(),
  exactComposition: ExactFleetMovementCompositionSchema.optional(),
  attacker: z.object({
    playerId: z.string().min(1),
    commanderName: z.string().min(1),
    alliance: AllianceSchema.nullable()
  }).optional(),
  origin: z.object({
    planetId: z.string().min(1),
    planetName: z.string().min(1),
    systemId: z.string().min(1),
    systemName: z.string().min(1)
  }).optional()
}).strict().superRefine((movement, ctx) => {
  const disclosure = incomingIntelDisclosure(movement.intelLevel);
  const forbidden = [
    [!disclosure.scale && movement.scale !== undefined, "scale"],
    [!disclosure.scale && movement.dominantShipModel !== undefined, "dominantShipModel"],
    [!disclosure.coarse && movement.coarseComposition !== undefined, "coarseComposition"],
    [!disclosure.exact && movement.exactComposition !== undefined, "exactComposition"],
    [!disclosure.attacker && movement.attacker !== undefined, "attacker"],
    [!disclosure.origin && movement.origin !== undefined, "origin"]
  ] as const;
  for (const [blocked, field] of forbidden) {
    if (blocked) {
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: `${field} is not disclosed at incoming intelligence level ${movement.intelLevel}`
      });
    }
  }
});

export const FleetMovementSnapshotSchema = z.object({
  version: z.literal("fleet-movement-1"),
  serverNow: z.string().datetime(),
  ownMovements: z.array(OwnFleetMovementSchema),
  incoming: z.array(IncomingFleetMovementSchema)
});

export const FleetSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  // Stable player-facing name; optional keeps older command/test payloads readable.
  name: z.string().min(1).optional(),
  avoidCombat: z.boolean().optional(),
  carrierModel: z.enum(CARRIER_MODELS),
  carrierLevel: z.number().int().min(0).max(CONTRACT_MAX_CARRIER_LEVEL),
  carrierGodstoneType: z.enum(GODSTONE_TYPES).nullable(),
  capacity: z.number().int().nonnegative(),
  cargoCapacity: z.number().int().nonnegative().default(0),
  systemId: z.string().nullable(),
  stationedPlanetId: z.string().nullable(),
  status: z.enum(["idle", "traveling", "docked", "destroyed"]),
  ships: z.record(z.string(), z.number().int().nonnegative()),
  troops: z.number().int().nonnegative(),
  // Drones are a transportable fleet payload, separate from ship composition.
  spyDrones: z.number().int().nonnegative().optional(),
  cargo: ResourceSetSchema
}).strict();

export const FleetAvoidCombatRequestSchema = z.object({
  avoidCombat: z.boolean(),
  idempotencyKey: z.string().min(1).max(128)
}).strict();

export const FleetRetirementManifestSchema=FleetSchema.pick({
  name:true,carrierModel:true,carrierLevel:true,carrierGodstoneType:true,
  systemId:true,stationedPlanetId:true,ships:true,troops:true,spyDrones:true,cargo:true
});
export const FleetRetireRequestSchema=z.object({
  idempotencyKey:z.string().min(8).max(128),
  confirmed:z.literal(true),
  expected:FleetRetirementManifestSchema
}).strict();
export const FleetRetireReceiptSchema=z.object({
  version:z.literal('fleet-retired-1'),fleetId:z.string().min(1),retiredAt:z.string().datetime(),
  lost:FleetRetirementManifestSchema
}).strict();
export type FleetRetireRequest=z.infer<typeof FleetRetireRequestSchema>;
export const FleetAvoidanceSchema = z.array(z.object({fleetId:z.string(),avoidCombat:z.boolean()}).strict());

const FleetLoadoutEditabilityReasonSchema = z.enum([
  "FLEET_NOT_OWNED",
  "FLEET_NOT_IDLE",
  "FLEET_WRONG_LOCATION",
  "FLEET_DOCKED",
  "FLEET_IN_SYSTEM_SPACE",
  "FLEET_AT_ALLIANCE_PLANET",
  "FLEET_IN_ACTIVE_BATTLE"
]);

export const FleetLoadoutSnapshotSchema = z.object({
  version: z.literal("fleet-loadout-1"),
  stateVersion: z.number().int().nonnegative(),
  loadoutRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  serverNow: z.string().datetime(),
  fleet: FleetSchema,
  godstones: z.object({
    redGodstone: z.number().int().nonnegative(),
    yellowGodstone: z.number().int().nonnegative(),
    blueGodstone: z.number().int().nonnegative()
  }).strict(),
  planet: z.object({
    id: z.string().min(1),
    ownerId: z.string().min(1),
    ships: z.record(z.string(), z.number().int().nonnegative()),
    troops: z.number().int().nonnegative(),
    spyDrones: z.number().int().nonnegative().optional(),
    resources: ResourceSetSchema.extend({
      metal: z.number().int().nonnegative(),
      gas: z.number().int().nonnegative(),
      crystal: z.number().int().nonnegative()
    }).strict(),
    capacity: ResourceSetSchema.extend({
      metal: z.number().int().nonnegative(),
      gas: z.number().int().nonnegative(),
      crystal: z.number().int().nonnegative()
    }).strict()
  }).strict().nullable(),
  hangarLoad: z.number().int().nonnegative(),
  tonnageLoad: z.number().int().nonnegative(),
  combatShipLoad: z.number().int().nonnegative(),
  cargoLoad: z.number().int().nonnegative(),
  editable: z.boolean(),
  editabilityReason: FleetLoadoutEditabilityReasonSchema.nullable()
}).strict().superRefine((snapshot, ctx) => {
  if (snapshot.editable !== (snapshot.editabilityReason === null)) {
    ctx.addIssue({
      code: "custom",
      path: ["editabilityReason"],
      message: "Editable loadouts must not have a read-only reason"
    });
  }
});

export const FleetLoadoutMultiPreviewResultSchema = z.object({
  version: z.literal("fleet-multi-loadout-preview-2"),
  snapshots: z.array(FleetLoadoutSnapshotSchema).min(1),
  loadoutRevisions: z.record(z.string().min(1), z.string().regex(/^[a-f0-9]{64}$/))
}).strict();

export const FleetLoadoutMultiResultSchema = z.object({
  version: z.literal("fleet-multi-loadout-1"),
  snapshots: z.array(FleetLoadoutSnapshotSchema).min(1)
}).strict();

export const FleetLoadoutMultiIssueSchema = z.object({
  fleetId: z.string().min(1),
  code: z.string().min(1),
  message: z.string().min(1)
}).strict();

export const FleetLoadoutMultiErrorSchema = z.object({
  code: z.literal("FLEET_MULTI_LOADOUT_REJECTED"),
  message: z.string().min(1),
  issues: z.array(FleetLoadoutMultiIssueSchema).min(1)
}).strict();

export const FleetDispatchCandidateSchema = z.object({
  fleet: FleetSchema,
  travelPlan: TravelPlanSchema,
  // Optional while older gateways are still in rotation. Current servers
  // include the origin economy version so a batch picker does not need one
  // loadout request per fleet merely to review an unchanged composition.
  loadoutStateVersion: z.number().int().nonnegative().optional()
}).strict();

export const FleetDispatchCandidatesSchema = z.array(FleetDispatchCandidateSchema);

const FleetGroupFleetIdsSchema = z.array(z.string().min(1)).min(1)
  .refine((fleetIds) => new Set(fleetIds).size === fleetIds.length, "Fleet group members must be unique");

export const FleetGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(24),
  fleetIds: FleetGroupFleetIdsSchema
}).strict();

export const FleetGroupMutationRequestSchema = z.object({
  name: z.string().trim().min(1).max(24),
  fleetIds: FleetGroupFleetIdsSchema
}).strict();
export const FleetGroupMembershipRequestSchema = z.object({groupId:z.string().min(1).nullable()}).strict();
export const FleetGroupMembershipResultSchema = z.object({fleetId:z.string().min(1),groupId:z.string().min(1).nullable()}).strict();
export const FleetGroupMembershipBatchRequestSchema = z.object({fleetIds:z.array(z.string().min(1)).min(1).refine(ids=>new Set(ids).size===ids.length),groupId:z.string().min(1).nullable()}).strict();

export const FleetDispatchBatchSchema = z.object({
  id: z.string().min(1),
  actorId: z.string().min(1),
  kind: z.enum(["attack", "transport", "transfer", "station"]),
  targetPlanetId: z.string().min(1),
  syncMode: z.enum(["slowest", "independent"]),
  status: z.enum(["scheduled", "failed", "completed"]),
  orderIds: z.array(z.string().min(1)).min(2)
}).strict();

/** Compact acknowledgement used by the dispatch UI for large batches. */
export const FleetDispatchBatchAckSchema = z.object({
  batchId: z.string().min(1),
  accepted: z.number().int().min(2),
  dueAt: z.string().datetime()
}).strict();

export const CarrierUpgradeRequestSchema = z.object({
  godstoneType: z.enum(GODSTONE_TYPES),
  expectedLevel: z.number().int().min(0).max(CONTRACT_MAX_CARRIER_LEVEL),
  idempotencyKey: z.string().min(1)
}).strict();

export const CarrierUpgradeResultSchema = z.object({
  version: z.literal("carrier-upgrade-1"),
  fleetId: z.string().min(1),
  carrierModel: z.enum(CARRIER_MODELS),
  carrierLevel: z.number().int().min(1).max(CONTRACT_MAX_CARRIER_LEVEL),
  carrierGodstoneType: z.enum(GODSTONE_TYPES),
  capacity: z.number().int().positive()
}).strict();

const CargoRequestSchema = ResourceSetSchema.extend({
  spyDrones: z.number().int().nonnegative().optional()
// Troops are held in the authoritative fleet, not this request. Non-empty
// transport validation must include the locked fleet's embarked troops.
}).refine(
  (cargo) => cargo.metal >= 0 && cargo.gas >= 0 && cargo.crystal >= 0
    && (cargo.spyDrones === undefined || Number.isInteger(cargo.spyDrones) && cargo.spyDrones >= 0),
  "Transport cargo must be non-negative"
);

const FleetOrderRequestBaseSchema = z.object({
  fleetId: z.string().min(1),
  originPlanetId: z.string().min(1).nullable(),
  targetPlanetId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128),
  speedPercent: z.number().int().min(1).max(100).optional()
});

export const FleetOrderRequestSchema = z.discriminatedUnion("kind", [
  FleetOrderRequestBaseSchema.extend({
    kind: z.literal("attack"),
    composition: FleetCompositionSchema,
    expectedLoadoutStateVersion: z.number().int().nonnegative().optional()
  }),
  FleetOrderRequestBaseSchema.extend({ kind: z.literal("transfer") }),
  FleetOrderRequestBaseSchema.extend({ kind: z.literal("station") }),
  FleetOrderRequestBaseSchema.extend({ kind: z.literal("transport"), cargo: CargoRequestSchema })
]);

export const FleetDispatchBatchRequestSchema = z.object({
  orders: z.array(FleetOrderRequestSchema).min(2),
  syncMode: z.enum(["slowest", "independent"]),
  idempotencyKey: z.string().min(8).max(128)
}).strict().superRefine((batch, ctx) => {
  const first = batch.orders[0];
  if (!first) return;
  if (batch.orders.some((order) => order.kind !== first.kind || order.targetPlanetId !== first.targetPlanetId)) {
    ctx.addIssue({ code: "custom", path: ["orders"], message: "Batch orders must share kind and target" });
  }
  if (new Set(batch.orders.map((order) => order.fleetId)).size !== batch.orders.length) {
    ctx.addIssue({ code: "custom", path: ["orders"], message: "Batch fleets must be unique" });
  }
});

export const FleetRecallRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

const OrderStatusSchema = z.enum(["scheduled", "resolving", "resolved", "failed", "recalled"]);

export const FleetOrderSchema = z.object({
  id: z.string(),
  fleetId: z.string(),
  actorId: z.string(),
  kind: z.enum(["attack", "transfer", "station", "transport", "return", "exploration"]),
  originPlanetId: z.string().nullable(),
  targetPlanetId: z.string(),
  submittedAt: z.string().datetime(),
  dueAt: z.string().datetime(),
  combatAt: z.string().datetime().optional(),
  status: OrderStatusSchema,
  travelPlan: TravelPlanSchema,
  idempotencyKey: z.string()
});

/** Match the latest arrival shown for independent and synchronized dispatches. */
export function summarizeFleetDispatch(batchId: string, orders: readonly Pick<FleetOrder, "dueAt">[]): FleetDispatchBatchAck {
  const latest = orders.reduce((max, order) => Math.max(max, Date.parse(order.dueAt)), -Infinity);
  return FleetDispatchBatchAckSchema.parse({
    batchId, accepted: orders.length, dueAt: new Date(latest).toISOString()
  });
}

// Older servers ignore ?summary=1 and return the complete receipt after committing.
// Accept that same response without issuing a second command.
export const FleetDispatchReceiptSchema = z.union([
  FleetDispatchBatchAckSchema,
  z.object({
    batch: FleetDispatchBatchSchema,
    orders: z.array(FleetOrderSchema).min(2)
  }).strict().refine(({ batch, orders }) =>
    batch.orderIds.length === orders.length && orders.every((order, i) => batch.orderIds[i] === order.id)
  ).transform(({ batch, orders }) => summarizeFleetDispatch(batch.id, orders))
]);

export const CoordinatedAttackStatusSchema = z.enum(["scheduled", "locked", "resolving", "completed", "cancelled"]);
export const CoordinatedAttackEntryStatusSchema = z.enum(["joined", "left", "locked", "resolving", "completed", "rejected"]);
export const CreateCoordinatedAttackRequestSchema = z.object({
  targetPlanetId: z.string().min(1),
  combatAt: z.string().datetime(),
  idempotencyKey: z.string().min(8).max(128)
}).strict();
export const CoordinatedAttackInviteRequestSchema = z.object({
  playerId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128)
}).strict();
export const CoordinatedAttackJoinRequestSchema = z.object({
  fleetId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128)
}).strict();
export const CoordinatedAttackMutationRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();
export const CoordinatedAttackEntrySchema = z.object({
  id: z.string(), attackId: z.string(), playerId: z.string(), fleetId: z.string(), orderId: z.string().nullable(),
  shortestEtaAt: z.string().datetime(), synchronizedEtaAt: z.string().datetime(), status: CoordinatedAttackEntryStatusSchema
}).strict();
export const CoordinatedAttackSchema = z.object({
  id: z.string(), creatorId: z.string(), targetPlanetId: z.string(), combatAt: z.string().datetime(),
  status: CoordinatedAttackStatusSchema, version: z.number().int().nonnegative(), entries: z.array(CoordinatedAttackEntrySchema)
}).strict();

export const EspionageOrderSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  kind: z.literal("spy"),
  sourcePlanetId: z.string().min(1).nullable(),
  targetPlanetId: z.string(),
  droneCount: z.number().int().positive(),
  attackerScanLevel: z.number().int().positive(),
  distanceEfficiencyPpm: z.number().int()
    .min(CONTRACT_MIN_DISTANCE_EFFICIENCY_PPM)
    .max(CONTRACT_MAX_DISTANCE_EFFICIENCY_PPM),
  submittedAt: z.string().datetime(),
  dueAt: z.string().datetime(),
  status: OrderStatusSchema,
  idempotencyKey: z.string()
});

export const EspionageOrderRequestSchema = z.object({
  targetPlanetId: z.string().min(1),
  sourcePlanetId: z.string().min(1),
  droneCount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  idempotencyKey: z.string().min(8).max(128)
});

export const ScheduledOrderSchema = z.discriminatedUnion("kind", [
  FleetOrderSchema,
  EspionageOrderSchema
]);

const BattlePlunderResourceSchema = z.object({
  metal: z.number().int().nonnegative(),
  gas: z.number().int().nonnegative(),
  crystal: z.number().int().nonnegative()
}).strict();

const BattlePlunderSchema = z.object({
  total: BattlePlunderResourceSchema,
  byPlayer: z.record(z.string().min(1), BattlePlunderResourceSchema)
}).strict().superRefine((plunder, context) => {
  const keys = ["metal", "gas", "crystal"] as const;
  if (keys.every((key) => plunder.total[key] === 0)) {
    context.addIssue({ code: "custom", path: ["total"], message: "Plunder must transfer resources" });
  }
  for (const key of keys) {
    const attributed = Object.values(plunder.byPlayer)
      .reduce((sum, resources) => sum + resources[key], 0);
    if (attributed !== plunder.total[key]) {
      context.addIssue({ code: "custom", path: ["byPlayer"], message: `Plunder ${key} attribution must equal total` });
    }
  }
});

export const BattleReportSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  attackerId: z.string(),
  attackerName: z.string().min(1).optional(),
  defenderId: z.string().nullable(),
  defenderName: z.string().min(1).nullable().optional(),
  targetPlanetId: z.string(),
  targetPlanetName: z.string(),
  ruleVersion: z.string(),
  seed: z.string(),
  snapshotHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  createdAt: z.string().datetime(),
  attackerBefore: z.record(z.string(), z.number().int().nonnegative()),
  attackerAfter: z.record(z.string(), z.number().int().nonnegative()),
  defenderBefore: z.record(z.string(), z.number().int().nonnegative()),
  defenderAfter: z.record(z.string(), z.number().int().nonnegative()),
  groundAttackBefore: z.number().int().nonnegative(),
  groundAttackAfter: z.number().int().nonnegative(),
  groundDefenseBefore: z.number().int().nonnegative(),
  groundDefenseAfter: z.number().int().nonnegative(),
  spaceWinner: z.enum(["attacker", "defender"]).nullable(),
  plunder: BattlePlunderSchema.optional(),
  activityModifiers: z.array(z.object({
    kind: z.literal("alliedTechVoidOffense"),
    side: z.enum(["attacker", "defender"]),
    combatStrengthPpm: z.literal(2_000_000)
  }).strict()).optional(),
  phases: z.array(BattlePhaseSchema),
  displayContext: z.object({
    awardedXp: z.number().int().nonnegative(),
    voidCrystalsAwarded: z.number().int().nonnegative().optional()
  }).strict().optional(),
  participants: z.array(z.object({
    fleetId: z.string(),
    playerId: z.string(),
    playerName: z.string().min(1).optional(),
    side: z.enum(["attacker", "defender"]),
    shipsBefore: z.record(z.string(), z.number().int().nonnegative()),
    shipsAfter: z.record(z.string(), z.number().int().nonnegative()),
    troopsBefore: z.number().int().nonnegative(),
    troopsAfter: z.number().int().nonnegative(),
    effectiveOutput: z.number().int().nonnegative(),
    carrierModel: z.enum(CARRIER_MODELS).optional(),
    carrierDestroyed: z.boolean().optional(),
    terminalAction: z.enum(["stationed", "returning", "destroyed", "spent", "rejected"]).nullable()
  }).strict()).optional(),
  occupied: z.boolean(),
  termination: z.enum(["completed", "shield_interrupted"]).default("completed")
});

const ReportSummaryBaseSchema = z.object({
  id: z.string(),
  createdAt: z.string().datetime(),
  title: z.string()
});

export const ReportReadStateSchema = z.object({unreadIds:z.array(z.string().min(1))}).strict();

export const ReportSummarySchema = z.union([
  ReportSummaryBaseSchema.extend({
    category: z.literal("battle"),
    opponent: z.string().min(1).optional(),
    side: z.enum(["attacker", "defender"]).optional(),
    viewerResult: z.enum(['occupied','won','lost','interrupted']).nullable().optional(),
    outcome: z.enum(["occupied", "lost", "defended", "repelled", "shield_interrupted"])
  }).strict(),
  ReportSummaryBaseSchema.extend({
    category: z.literal("espionage"),
    direction: z.literal("outgoing"),
    outcome: z.enum(["intel-acquired", "shield_blocked"])
  }).strict(),
  ReportSummaryBaseSchema.extend({
    category: z.literal("espionage"),
    direction: z.literal("incoming"),
    outcome: z.enum(["anonymous", "attributed"])
  }).strict(),
  ReportSummaryBaseSchema.extend({
    category: z.literal("transport"),
    outcome: z.enum(["delivered", "permission-lost", "capacity-blocked"])
  }).strict(),
  ReportSummaryBaseSchema.extend({
    category: z.literal("mission"),
    outcome: ExplorationMissionStatusSchema
  }).strict(),
  ReportSummaryBaseSchema.extend({
    category: z.literal("alliance"),
    outcome: z.enum(["system", "leadership"])
  }).strict()
]);

export const EspionageReportSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  actorId: z.string(),
  targetPlanetId: z.string(),
  targetPlanetName: z.string(),
  targetNpcFaction: z.literal("void").optional(),
  carrierModels: z.partialRecord(z.enum(CARRIER_MODELS),z.number().int().nonnegative()).optional(),
  ruleVersion: z.string(),
  seed: z.string(),
  createdAt: z.string().datetime(),
  intelResult: IntelResultSchema,
  mothership: MothershipSpyIntelSchema.optional(),
  outcome: z.enum(["success", "shield_blocked"]).default("success")
});

export const DetectedSpyEventSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  targetPlanetId: z.string(),
  targetPlanetName: z.string(),
  defenderId: z.string(),
  createdAt: z.string().datetime(),
  exposure: z.enum(["anonymous", "attributed"]),
  intruderCommanderId: z.string().nullable(),
  leakSummary: z.array(IntelCategorySchema)
});

export const TransportReportSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  senderId: z.string(),
  recipientId: z.string().nullable(),
  originPlanetId: z.string(),
  targetPlanetId: z.string(),
  targetPlanetName: z.string(),
  cargo: ResourceSetSchema.extend({
    troops: z.number().int().nonnegative().optional(),
    spyDrones: z.number().int().nonnegative().optional()
  }),
  deliveredCargo: ResourceSetSchema.optional(),
  returnedCargo: ResourceSetSchema.optional(),
  outcome: z.enum(["delivered", "permission-lost", "capacity-blocked"]),
  createdAt: z.string().datetime()
});

export const AllianceLetterSchema = z.object({
  id: z.string(),
  allianceId: z.string(),
  title: z.string(),
  body: z.string(),
  kind: z.enum(["system", "leadership"]),
  createdAt: z.string().datetime()
});

export type Planet = z.infer<typeof PlanetSchema>;
export type StaticPlanet = z.infer<typeof StaticPlanetSchema>;
export type StarSystem = z.infer<typeof StarSystemSchema>;
export type StaticStarSystem = z.infer<typeof StaticStarSystemSchema>;
export type SystemPlanetIdentity = z.infer<typeof SystemPlanetIdentitySchema>;
export type SystemViewSnapshot = z.infer<typeof SystemViewSnapshotSchema>;
export type SectorSnapshot = z.infer<typeof SectorSnapshotSchema>;
export type StaticSectorSnapshot = z.infer<typeof StaticSectorSnapshotSchema>;
export type DynamicPlanetState = z.infer<typeof DynamicPlanetStateSchema>;
export type SectorDynamicState = z.infer<typeof SectorDynamicStateSchema>;
export type PlanetView = z.infer<typeof PlanetViewSchema>;
export type HarborPosture = z.infer<typeof HarborPostureSchema>;
export type MothershipPrivateSnapshot = z.infer<typeof MothershipPrivateSnapshotSchema>;
export type MothershipModuleType = z.infer<typeof MothershipModuleTypeSchema>;
export type MothershipUpgradeQuote = z.infer<typeof MothershipUpgradeQuoteSchema>;
export type MothershipRefitJob = z.infer<typeof MothershipRefitJobSchema>;
export type MothershipBlueprintJob = z.infer<typeof MothershipBlueprintJobSchema>;
export type MothershipRefitStartRequest = z.infer<typeof MothershipRefitStartRequestSchema>;
export type MothershipRefitCancelRequest = z.infer<typeof MothershipRefitCancelRequestSchema>;
export type MothershipRefitAccelerateRequest = z.infer<typeof MothershipRefitAccelerateRequestSchema>;
export type MothershipBlueprintStartRequest = z.infer<typeof MothershipBlueprintStartRequestSchema>;
export type MothershipBlueprintCancelRequest = z.infer<typeof MothershipBlueprintCancelRequestSchema>;
export type MothershipBlueprintAccelerateRequest = z.infer<typeof MothershipBlueprintAccelerateRequestSchema>;
export type MothershipJumpRequest = z.infer<typeof MothershipJumpRequestSchema>;
export type MothershipDockRequest = z.infer<typeof MothershipDockRequestSchema>;
export type MothershipPostureRequest = z.infer<typeof MothershipPostureRequestSchema>;
export type MothershipSimpleCommandRequest = z.infer<typeof MothershipSimpleCommandRequestSchema>;
export type MothershipSpyIntel = z.infer<typeof MothershipSpyIntelSchema>;
export type MothershipCommandError = z.infer<typeof MothershipCommandErrorSchema>;
export type PlanetProtection = z.infer<typeof PlanetProtectionSchema>;
export type PlanetOverview = z.infer<typeof PlanetOverviewSchema>;
export type StructureType = z.infer<typeof StructureTypeSchema>;
export type PlanetBaseStructure = z.infer<typeof PlanetBaseStructureSchema>;
export type PlanetBaseStructureJob = z.infer<typeof PlanetBaseStructureJobSchema>;
export type PlanetBaseBuildOption = z.infer<typeof PlanetBaseBuildOptionSchema>;
export type PlanetBaseSnapshot = z.infer<typeof PlanetBaseSnapshotSchema>;
export type StructureCommandRequest = z.infer<typeof StructureCommandRequestSchema>;
export type StructureFunctionKind = z.infer<typeof StructureFunctionKindSchema>;
export type DevelopmentJobStatus = z.infer<typeof DevelopmentJobStatusSchema>;
export type CommanderExperience = z.infer<typeof CommanderExperienceSchema>;
export type CommanderExperienceSnapshot = z.infer<typeof CommanderExperienceSnapshotSchema>;
export type CommanderSkillSnapshot = z.infer<typeof CommanderSkillSnapshotSchema>;
export type CommanderSkillAllocationRequest = z.infer<typeof CommanderSkillAllocationRequestSchema>;
export type CommanderSkillAllocationResult = z.infer<typeof CommanderSkillAllocationResultSchema>;
export type ExpansionLicenseKind = z.infer<typeof ExpansionLicenseKindSchema>;
export type PlanetCapacitySnapshot = z.infer<typeof PlanetCapacitySnapshotSchema>;
export type ExpansionLicenseOffer = z.infer<typeof ExpansionLicenseOfferSchema>;
export type SeasonEconomySnapshot = z.infer<typeof SeasonEconomySnapshotSchema>;
export type ExpansionLicensePurchaseRequest = z.infer<typeof ExpansionLicensePurchaseRequestSchema>;
export type ExpansionLicensePurchaseResult = z.infer<typeof ExpansionLicensePurchaseResultSchema>;
export type FleetCapacityKind = z.infer<typeof FleetCapacityKindSchema>;
export type FleetCapacityTrackSnapshot = z.infer<typeof FleetCapacityTrackSnapshotSchema>;
export type FleetCapacityExpansionOffer = z.infer<typeof FleetCapacityExpansionOfferSchema>;
export type FleetCapacitySnapshot = z.infer<typeof FleetCapacitySnapshotSchema>;
export type FleetCapacityExpansionPurchaseRequest = z.infer<typeof FleetCapacityExpansionPurchaseRequestSchema>;
export type FleetCapacityExpansionReceipt = z.infer<typeof FleetCapacityExpansionReceiptSchema>;
export type FleetCapacityExpansionPurchaseResult = z.infer<typeof FleetCapacityExpansionPurchaseResultSchema>;
export type DevelopmentJobReceipt = z.infer<typeof DevelopmentJobReceiptSchema>;
export type DevelopmentJobClaimEnvelope = z.infer<typeof DevelopmentJobClaimEnvelopeSchema>;
export type ScanMissionClaimEnvelope = z.infer<typeof ScanMissionClaimEnvelopeSchema>;
export type RelicProductionClaimRequest = z.infer<typeof RelicProductionClaimRequestSchema>;
export type RelicProductionReceipt = z.infer<typeof RelicProductionReceiptSchema>;
export type RelicProductionClaimEnvelope = z.infer<typeof RelicProductionClaimEnvelopeSchema>;
export type RelicProductionClaimError = z.infer<typeof RelicProductionClaimErrorSchema>;
export type DetachedReadyScanJob = z.infer<typeof DetachedReadyScanJobSchema>;
export type DetachedReadyScanJobsResponse = z.infer<typeof DetachedReadyScanJobsResponseSchema>;
export type FrozenDevelopmentOutcome = z.infer<typeof FrozenDevelopmentOutcomeSchema>;
export type RequirementGap = z.infer<typeof RequirementGapSchema>;
export type ScanReservationStatus = z.infer<typeof ScanReservationStatusSchema>;
export type ScanReservation = z.infer<typeof ScanReservationSchema>;
export type ExplorationMissionStatus = z.infer<typeof ExplorationMissionStatusSchema>;
export type MissionReport = z.infer<typeof MissionReportSchema>;
export type StructureFunctionItemKey = z.infer<typeof StructureFunctionItemKeySchema>;
export type StructureFunctionJob = z.infer<typeof StructureFunctionJobSchema>;
export type StructureFunctionOption = z.infer<typeof StructureFunctionOptionSchema>;
export type StructureFunctionCommandRequest = z.infer<typeof StructureFunctionCommandRequestSchema>;
export type StructureFunctionJobCommandRequest = z.infer<typeof StructureFunctionJobCommandRequestSchema>;
export type ScanMission = z.infer<typeof ScanMissionSchema>;
export type ScanMissionsResponse = z.infer<typeof ScanMissionsResponseSchema>;
export type ScanMissionLiveItem = z.infer<typeof ScanMissionLiveItemSchema>;
export type ScanMissionsLiveResponse = z.infer<typeof ScanMissionsLiveResponseSchema>;
export type ScanMissionsPageQuery = z.infer<typeof ScanMissionsPageQuerySchema>;
export type ScanMissionsPageResponse = z.infer<typeof ScanMissionsPageResponseSchema>;
export type MissionFleetCandidate = z.infer<typeof MissionFleetCandidateSchema>;
export type MissionFleetCandidatesResponse = z.infer<typeof MissionFleetCandidatesResponseSchema>;
export type ScanMissionStartRequest = z.infer<typeof ScanMissionStartRequestSchema>;
export type ScanMissionCommandRequest = z.infer<typeof ScanMissionCommandRequestSchema>;
export type FreighterTransferRequest = z.infer<typeof FreighterTransferRequestSchema>;
export type FleetLoadoutTransferRequest = z.infer<typeof FleetLoadoutTransferRequestSchema>;
export type FleetLoadoutBatchRequest = z.infer<typeof FleetLoadoutBatchRequestSchema>;
export type FleetLoadoutMultiPreviewRequest = z.infer<typeof FleetLoadoutMultiPreviewRequestSchema>;
export type FleetLoadoutMultiPreviewResult = z.infer<typeof FleetLoadoutMultiPreviewResultSchema>;
export type FleetLoadoutMultiRequest = z.infer<typeof FleetLoadoutMultiRequestSchema>;
export type ResourceTradeRequest = z.infer<typeof ResourceTradeRequestSchema>;
export type PlanetTechnologyType = z.infer<typeof PlanetTechnologyTypeSchema>;
export type BlueprintType = z.infer<typeof BlueprintTypeSchema>;
export type GodstoneType = z.infer<typeof GodstoneTypeSchema>;
export type EspionageSourceSnapshot = z.infer<typeof EspionageSourceSnapshotSchema>;
export type Fleet = z.infer<typeof FleetSchema>;
export type FleetLoadoutSnapshot = z.infer<typeof FleetLoadoutSnapshotSchema>;
export type FleetLoadoutMultiResult = z.infer<typeof FleetLoadoutMultiResultSchema>;
export type FleetLoadoutMultiIssue = z.infer<typeof FleetLoadoutMultiIssueSchema>;
export type FleetDispatchCandidate = z.infer<typeof FleetDispatchCandidateSchema>;
export type FleetDispatchCandidates = z.infer<typeof FleetDispatchCandidatesSchema>;
export type FleetGroup = z.infer<typeof FleetGroupSchema>;
export type FleetGroupMutationRequest = z.infer<typeof FleetGroupMutationRequestSchema>;
export type FleetDispatchBatchRequest = z.infer<typeof FleetDispatchBatchRequestSchema>;
export type FleetDispatchBatch = z.infer<typeof FleetDispatchBatchSchema>;
export type FleetDispatchBatchAck = z.infer<typeof FleetDispatchBatchAckSchema>;
export type CarrierUpgradeRequest = z.infer<typeof CarrierUpgradeRequestSchema>;
export type CarrierUpgradeResult = z.infer<typeof CarrierUpgradeResultSchema>;
export type TravelLeg = z.infer<typeof TravelLegSchema>;
export type TravelPlan = z.infer<typeof TravelPlanSchema>;
export type FleetMovementSnapshot = z.infer<typeof FleetMovementSnapshotSchema>;
export type OwnFleetMovement = z.infer<typeof OwnFleetMovementSchema>;
export type IncomingFleetMovement = z.infer<typeof IncomingFleetMovementSchema>;
export type FleetComposition = z.infer<typeof FleetCompositionSchema>;
export type ScanFleetComposition = z.infer<typeof ScanFleetCompositionSchema>;
export type FleetOrderRequest = z.infer<typeof FleetOrderRequestSchema>;
export type FleetRecallRequest = z.infer<typeof FleetRecallRequestSchema>;
export type CreateCoordinatedAttackRequest = z.infer<typeof CreateCoordinatedAttackRequestSchema>;
export type CoordinatedAttackInviteRequest = z.infer<typeof CoordinatedAttackInviteRequestSchema>;
export type CoordinatedAttackJoinRequest = z.infer<typeof CoordinatedAttackJoinRequestSchema>;
export type CoordinatedAttackMutationRequest = z.infer<typeof CoordinatedAttackMutationRequestSchema>;
export type CoordinatedAttack = z.infer<typeof CoordinatedAttackSchema>;
export type FleetOrder = z.infer<typeof FleetOrderSchema>;
export type EspionageOrderRequest = z.infer<typeof EspionageOrderRequestSchema>;
export type EspionageOrder = z.infer<typeof EspionageOrderSchema>;
export type BattleReport = z.infer<typeof BattleReportSchema>;
export type BattlePhase = z.infer<typeof BattlePhaseSchema>;
export type ReportSummary = z.infer<typeof ReportSummarySchema>;
export type EspionageReport = z.infer<typeof EspionageReportSchema>;
export type DetectedSpyEvent = z.infer<typeof DetectedSpyEventSchema>;
export type TransportReport = z.infer<typeof TransportReportSchema>;
export type AllianceLetter = z.infer<typeof AllianceLetterSchema>;
export type IntelCategory = z.infer<typeof IntelCategorySchema>;
export type IntelResult = z.infer<typeof IntelResultSchema>;
export type Exposure = z.infer<typeof ExposureSchema>;
export type ResourceSet = z.infer<typeof ResourceSetSchema>;
export type DiplomaticRelation = z.infer<typeof DiplomaticRelationSchema>;
export type ViewerAffiliation = z.infer<typeof ViewerAffiliationSchema>;
export type Alliance = z.infer<typeof AllianceSchema>;
export type CommanderSpecies = z.infer<typeof CommanderSpeciesSchema>;
export type PlayerPublicProfile = z.infer<typeof PlayerPublicProfileSchema>;
export type AllianceOverview = z.infer<typeof AllianceOverviewSchema>;
export type GalaxyMapSystem = z.infer<typeof GalaxyMapSystemSchema>;
export type GalaxyMapSnapshot = z.infer<typeof GalaxyMapSnapshotSchema>;
export type MapRegion = z.infer<typeof MapRegionSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;
export * from './relic-production-controls.js';
export * from './topbar.js';
export * from './social.js';
