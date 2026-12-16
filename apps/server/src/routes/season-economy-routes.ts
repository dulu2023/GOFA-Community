import {
  ExpansionLicensePurchaseRequestSchema,
  ExpansionLicensePurchaseResultSchema,
  FleetCapacityExpansionPurchaseRequestSchema,
  FleetCapacityExpansionPurchaseResultSchema,
  RedemptionCodeRequestSchema,
  RedemptionCodeResultSchema,
  SeasonEconomySnapshotSchema
} from "@gofa/contracts";
import { protocolSeason1Rules } from "@gofa/content/protocol-season-rules";
import {
  commanderSeasons,
  ExpansionLicensePersistenceError,
  FleetCapacityPersistenceError,
  getFleetCapacity,
  getPlanetCapacity,
  playerSeasonStates,
  players,
  purchaseExpansionLicense,
  purchaseFleetCapacityExpansion,
  quoteFleetCapacityExpansion,
  quoteExpansionLicense,
  redeemCode,
  RedemptionCodeError,
  type Database
} from "@gofa/persistence";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
};

const DAY_MS = 24 * 60 * 60_000;

const EXPANSION_LICENSE_ERROR_MESSAGES: Record<string, string> = {
  PLAYER_NOT_FOUND: "未找到玩家",
  PLAYER_ID_INVALID: "玩家身份无效",
  ACTIVE_PLAYER_SEASON_NOT_FOUND: "当前没有可用的协议赛季",
  EXPANSION_LICENSE_INPUT_INVALID: "扩容许可购买请求格式错误",
  QUOTE_STALE: "报价已过期，请刷新后重试",
  EXPLORATION_CREDENTIALS_INSUFFICIENT: "开拓凭证不足",
  CREDITS_INSUFFICIENT: "信用点不足",
  SEASONAL_LICENSE_SALES_CLOSED: "当季扩容许可已停止销售",
  EXPANSION_LICENSE_LIMIT_REACHED: "该类扩容许可已达上限",
  IDEMPOTENCY_CONFLICT: "该命令编号已用于其他操作"
};

const FLEET_CAPACITY_ERROR_MESSAGES: Record<string, string> = {
  PLAYER_NOT_FOUND: "未找到玩家",
  PLAYER_ID_INVALID: "玩家身份无效",
  ACTIVE_PLAYER_SEASON_NOT_FOUND: "当前没有可用的协议赛季",
  FLEET_CAPACITY_EXPANSION_INPUT_INVALID: "舰队上限扩容购买请求格式错误",
  QUOTE_STALE: "报价已过期，请刷新后重试",
  MAX_CREDITS_EXCEEDED: "所需信用点超过本次授权上限",
  CREDITS_INSUFFICIENT: "信用点不足",
  FLEET_CAPACITY_EXPANSION_LIMIT_REACHED: "该类舰队上限扩容已达到当前等级上限",
  IDEMPOTENCY_CONFLICT: "该命令编号已用于其他操作"
};

async function requirePlayerId(
  request: FastifyRequest,
  reply: FastifyReply,
  options: RouteOptions
): Promise<string | null> {
  const playerId = await resolvePlayerId(request, options);
  if (!playerId) {
    void reply.code(401).send({ code: "AUTH_REQUIRED", message: "需要登录" });
    return null;
  }
  return playerId;
}

function errorStatus(code: string): number {
  if (code === "PLAYER_NOT_FOUND" || code === "PLAYER_ID_INVALID") return 404;
  if (code === "EXPANSION_LICENSE_INPUT_INVALID") return 400;
  return 409;
}

function sendPersistenceError(reply: FastifyReply, cause: ExpansionLicensePersistenceError) {
  return reply.code(errorStatus(cause.code)).send({
    code: cause.code,
    message: EXPANSION_LICENSE_ERROR_MESSAGES[cause.code] ?? "扩容许可操作失败"
  });
}

function sendFleetCapacityError(reply: FastifyReply, cause: FleetCapacityPersistenceError) {
  const status = cause.code === "PLAYER_NOT_FOUND" || cause.code === "PLAYER_ID_INVALID" ? 404
    : cause.code === "FLEET_CAPACITY_EXPANSION_INPUT_INVALID" ? 400 : 409;
  return reply.code(status).send({
    code: cause.code,
    message: FLEET_CAPACITY_ERROR_MESSAGES[cause.code] ?? "舰队上限扩容操作失败"
  });
}

async function readSeasonEconomySnapshot(options: RouteOptions, playerId: string) {
  const [capacity, fleetCapacity] = await Promise.all([
    getPlanetCapacity(options.db.orm, playerId),
    getFleetCapacity(options.db.orm, playerId)
  ]);
  const [account] = await options.db.orm.select({
    credits: players.credits,
    credentials: playerSeasonStates.credentialBalance,
    status: commanderSeasons.status
  }).from(players)
    .innerJoin(playerSeasonStates, and(
      eq(playerSeasonStates.playerId, players.id),
      eq(playerSeasonStates.seasonId, players.commanderSeasonId)
    ))
    .innerJoin(commanderSeasons, eq(commanderSeasons.id, players.commanderSeasonId))
    .where(eq(players.id, playerId));
  if (!account) throw new ExpansionLicensePersistenceError("ACTIVE_PLAYER_SEASON_NOT_FOUND");

  const seasonalSalesCloseAt = new Date(
    capacity.seasonEndsAt.getTime() - protocolSeason1Rules.seasonalLicenseSalesCloseDays * DAY_MS
  );
  const now = options.now();
  const permanentlyAvailable = account.status === "active";
  const seasonalAvailable = permanentlyAvailable && now < seasonalSalesCloseAt;
  const permanentQuote = quoteExpansionLicense("permanent", 0);
  const seasonalQuote = quoteExpansionLicense("seasonal", 0);
  const carrierQuote = quoteFleetCapacityExpansion("carrier");
  const shipQuote = quoteFleetCapacityExpansion("ship");

  return SeasonEconomySnapshotSchema.parse({
    version: "season-economy-1",
    season: {
      id: capacity.seasonId,
      status: account.status,
      endsAt: capacity.seasonEndsAt.toISOString(),
      seasonalSalesCloseAt: seasonalSalesCloseAt.toISOString()
    },
    balances: {
      credits: account.credits,
      explorationCredentials: account.credentials
    },
    capacity: {
      commanderLevel: capacity.commanderLevel,
      ownedPlanets: capacity.ownedPlanets,
      natural: capacity.natural,
      skillBonus: capacity.skillBonus,
      ownedPermanent: capacity.ownedPermanent,
      permanentActive: capacity.permanentActive,
      ownedSeasonal: capacity.ownedSeasonal,
      seasonalActive: capacity.seasonalActive,
      total: capacity.total,
      nextUnlockLevel: capacity.nextUnlockLevel
    },
    fleetCapacity: {
      ruleVersion: fleetCapacity.ruleVersion,
      commanderLevel: fleetCapacity.commanderLevel,
      carrier: fleetCapacity.carrier,
      ship: fleetCapacity.ship,
      offers: {
        carrier: {
          ...carrierQuote,
          salesOpen: permanentlyAvailable,
          soldOut: fleetCapacity.carrier.purchasedExpansions
            >= fleetCapacity.carrier.maximumPurchasableExpansions
        },
        ship: {
          ...shipQuote,
          salesOpen: permanentlyAvailable,
          soldOut: fleetCapacity.ship.purchasedExpansions
            >= fleetCapacity.ship.maximumPurchasableExpansions
        }
      }
    },
    offers: {
      permanent: {
        kind: "permanent",
        quoteVersion: permanentQuote.quoteVersion,
        quoteFingerprint: permanentQuote.quoteFingerprint,
        creditPrice: permanentQuote.creditPrice,
        credentialPrice: permanentQuote.credentialPrice,
        salesOpen: permanentlyAvailable,
        expiresAt: null
      },
      seasonal: {
        kind: "seasonal",
        quoteVersion: seasonalQuote.quoteVersion,
        quoteFingerprint: seasonalQuote.quoteFingerprint,
        creditPrice: seasonalQuote.creditPrice,
        credentialPrice: seasonalQuote.credentialPrice,
        salesOpen: seasonalAvailable,
        expiresAt: capacity.seasonEndsAt.toISOString()
      }
    }
  });
}

export function registerSeasonEconomyRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get("/api/season/economy", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    try {
      return await readSeasonEconomySnapshot(options, playerId);
    } catch (cause) {
      if (cause instanceof ExpansionLicensePersistenceError) {
        return sendPersistenceError(reply, cause);
      }
      if (cause instanceof FleetCapacityPersistenceError) {
        return sendFleetCapacityError(reply, cause);
      }
      throw cause;
    }
  });

  app.post("/api/season/expansion-licenses", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    const body = ExpansionLicensePurchaseRequestSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        code: "INVALID_REQUEST",
        message: "扩容许可购买请求格式错误"
      });
    }

    try {
      const result = await purchaseExpansionLicense(options.db, {
        playerId,
        ...body.data,
        now: options.now()
      });
      const response = ExpansionLicensePurchaseResultSchema.parse({
        appliedNow: result.appliedNow,
        receipt: result.receipt,
        economy: await readSeasonEconomySnapshot(options, playerId)
      });
      return reply.code(result.appliedNow ? 201 : 200).send(response);
    } catch (cause) {
      if (cause instanceof ExpansionLicensePersistenceError) {
        return sendPersistenceError(reply, cause);
      }
      if (cause instanceof FleetCapacityPersistenceError) {
        return sendFleetCapacityError(reply, cause);
      }
      throw cause;
    }
  });

  app.post("/api/season/fleet-capacity-expansions", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    const body = FleetCapacityExpansionPurchaseRequestSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        code: "INVALID_REQUEST",
        message: "舰队上限扩容购买请求格式错误"
      });
    }
    try {
      const result = await purchaseFleetCapacityExpansion(options.db, {
        playerId,
        ...body.data,
        now: options.now()
      });
      return reply.code(result.appliedNow ? 201 : 200).send(
        FleetCapacityExpansionPurchaseResultSchema.parse({
          appliedNow: result.appliedNow,
          receipt: result.receipt,
          economy: await readSeasonEconomySnapshot(options, playerId)
        })
      );
    } catch (cause) {
      if (cause instanceof FleetCapacityPersistenceError) {
        return sendFleetCapacityError(reply, cause);
      }
      if (cause instanceof ExpansionLicensePersistenceError) {
        return sendPersistenceError(reply, cause);
      }
      throw cause;
    }
  });

  app.post("/api/redemption-codes", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    const body = RedemptionCodeRequestSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "兑换码格式错误" });
    }
    try {
      const result = await redeemCode(options.db, {
        playerId,
        code: body.data.code,
        now: options.now()
      });
      return reply.code(result.appliedNow ? 201 : 200).send(
        RedemptionCodeResultSchema.parse({ version: "redemption-code-result-1", ...result })
      );
    } catch (cause) {
      if (cause instanceof RedemptionCodeError) {
        return reply.code(404).send({
          code: cause.code,
          message: cause.code === "REDEMPTION_CODE_INVALID" ? "兑换码无效" : "未找到玩家"
        });
      }
      throw cause;
    }
  });
}
