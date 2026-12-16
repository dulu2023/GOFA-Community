import {
  BlueprintTypeSchema,
  MissionFleetCandidatesResponseSchema,
  ResourceTradeRequestSchema,
  FreighterTransferRequestSchema,
  PlanetTechnologyTypeSchema,
  RelicProductionClaimRequestSchema,
  ScanMissionCommandRequestSchema,
  ScanMissionSchema,
  ScanMissionsLiveResponseSchema,
  ScanMissionsPageQuerySchema,
  ScanMissionsPageResponseSchema,
  ScanMissionsResponseSchema,
  ScanMissionStartRequestSchema,
  StructureCommandRequestSchema,
  StructureFunctionCommandRequestSchema,
  StructureFunctionJobCommandRequestSchema
} from "@gofa/contracts";
import { sliceAccelerationRules } from "@gofa/content/acceleration-rules";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import type { Database } from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import { startCommandAudit, type AuditLogger } from "../observability.js";
import type { ReadRequestCoalescer } from "../read-request-coalescer.js";
import {
  acceleratePlanetStructureUpgrade,
  cancelPlanetStructureBuild,
  accelerateStructureFunctionJob,
  cancelStructureFunctionJob,
  claimStructureFunctionJob,
  createStructureFunctionJob,
  createPlanetStructure,
  claimPlanetStructureJob,
  claimRelicProduction,
  controlRelicProduction,
  claimDetachedReadyScanJob,
  claimScanMission,
  DevelopmentJobClaimError,
  dropScanMission,
  FleetCommandError,
  FleetFreighterCommandError,
  ScanMissionCommandError,
  ScanMissionReadError,
  listMissionFleetCandidates,
  listScanMissions,
  listScanMissionsPage,
  readScanMission,
  readScanMissionsLive,
  startScanMission,
  withdrawScanMission,
  transferFleetFreighters,
  PlanetStructureCommandError,
  readPlanetBase,
  readPlayerReadyScanJobs,
  removePlanetBlueprintIntegration,
  removePlanetTechnology,
  removePlanetStructure,
  StructureFunctionCommandError,
  tradePlanetResources,
  upgradePlanetStructure,
  getBuildingDefinition,
  configuredPlanetBaseRuleVersion as resolvePlanetBaseRuleVersion,
  configuredStructureFunctionRuleVersion as resolveStructureFunctionRuleVersion,
  idempotencyKeyFromBody
} from "../application/planet-structure-service.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  auditLogger: AuditLogger;
  readRequestCoalescer: ReadRequestCoalescer;
};

const IdempotencyRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

const messages: Readonly<Record<string, string>> = {
  PLANET_NOT_FOUND: "星球不存在",
  PLANET_NOT_OWNED: "你不拥有该星球",
  LEVEL_CAP_REACHED: "建筑已经达到最高 20 级",
  HQ_LEVEL_REQUIRED: "需要先升级总部",
  SLOT_UNAVAILABLE: "没有可用格位",
  DUPLICATE_STRUCTURE: "每颗星球只能建造一座总部或遗迹中心",
  CITADEL_REQUIRED: "神石设施仅限堡垒星球",
  CITADEL_COLOR_MISMATCH: "堡垒只能挖掘与星球同色的神石",
  INVALID_QUANTITY: "数量不符合要求",
  RELIC_PRODUCTION_AUTOMATIC: "遗迹中心会自动生产对应颜色的神石",
  STRUCTURE_NOT_FOUND: "建筑不存在",
  STRUCTURE_BUSY: "该建筑正在执行任务",
  SCAN_RESULT_UNCLAIMED: "扫描已完成，请先在扫描页面确认领取扫描结果，再拆除阵列；已发现的任务会保留",
  HEADQUARTERS_IMMUTABLE: "总部不能拆除",
  LAST_OWNED_PLANET: "最后一颗己方星球不能拆除总部",
  PLANET_OWNERSHIP_BUSY: "其他己方星球正在结算，请稍后重试",
  INSUFFICIENT_RESOURCES: "资源不足",
  CARRIER_CAPACITY_EXCEEDED: "航母总量已达到上限，请先提升等级、技能或使用航母上限扩充器",
  SHIP_CAPACITY_EXCEEDED: "飞船总量已达到上限，请先提升等级、技能或使用飞船上限扩充器",
  INSUFFICIENT_VOID_CRYSTALS: "Void 水晶不足，请以当前报价为准",
  PRODUCTION_QUOTE_CHANGED: "生产活动报价已变化，请刷新建筑页面后重试",
  CLIENT_REFRESH_REQUIRED: "客户端版本过旧，请刷新页面后重试",
  IDEMPOTENCY_CONFLICT: "操作编号已用于其他命令",
  FUNCTION_NOT_SUPPORTED: "该建筑不支持此功能",
  STRUCTURE_FUNCTION_BUSY: "该建筑正在执行功能任务",
  STRUCTURE_LEVEL_REQUIRED: "建筑等级不足",
  BLUEPRINT_REQUIRED: "需要先研究蓝图",
  TECHNOLOGY_LEVEL_CAP: "该科技已达到实验室当前科技上限",
  BLUEPRINT_ALREADY_RESEARCHED: "该蓝图已经研究完成",
  BLUEPRINT_ITEM_REQUIRED: "指挥官库存中没有对应蓝图",
  TECHNOLOGY_SLOT_OCCUPIED: "该实验室技术槽已经被占用",
  TECHNOLOGY_SLOTS_FULL: "该实验室技术槽已满",
  TECHNOLOGY_ASSIGNED_TO_OTHER_LAB: "该科技属于另一座实验室",
  BLUEPRINT_RESEARCH_MOVED_TO_MOTHERSHIP: "蓝图研究已迁移至母舰",
  SCAN_MISSION_ALREADY_PRESENT: "该扫描阵列任务达到上限",
  INSUFFICIENT_SPY_DRONES: "间谍无人机不足",
  TECHNOLOGY_NOT_FOUND: "行星科技不存在",
  TECHNOLOGY_BUSY: "该科技正在研究中",
  BLUEPRINT_INTEGRATION_NOT_FOUND: "该星球尚未研究此蓝图",
  BLUEPRINT_INTEGRATION_BUSY: "该蓝图正在研究或等待确认",
  MISSION_NOT_FOUND: "扫描任务不存在",
  MISSION_NOT_DISPATCHABLE: "扫描任务当前不能派遣",
  MISSION_FLEET_NOT_OWNED: "该舰队不属于你",
  MISSION_FLEET_NOT_IDLE: "该舰队当前不能执行任务",
  MISSION_FLEET_ORIGIN_CHANGED: "舰队不在任务来源星球",
  MISSION_PLANET_LOST: "任务来源星球已经失去",
  MISSION_IN_PROGRESS: "执行中的扫描任务不能放弃",
  MISSION_NOT_DROPPABLE: "扫描任务当前不能放弃",
  MISSION_NOT_WITHDRAWABLE: "扫描任务当前不能撤回",
  MISSION_FLEET_UNAVAILABLE: "扫描任务舰队不可用",
  MISSION_RETURN_UNAVAILABLE: "扫描任务无法返航",
  FLEET_LOADOUT_VERSION_STALE: "舰队配置已更新，请重新读取后再确认派遣",
  FREIGHTER_FLEET_NOT_IDLE: "航行中的舰队不能调整运输舰",
  FREIGHTER_FLEET_ORIGIN_CHANGED: "舰队不在该星球",
  FREIGHTER_HANGAR_UNAVAILABLE: "星球机库中的运输舰不足",
  FREIGHTER_FLEET_UNAVAILABLE: "舰队中的运输舰不足",
  STRUCTURE_FUNCTION_JOB_NOT_FOUND: "功能任务不存在",
  STRUCTURE_FUNCTION_NOT_CANCELLABLE: "该功能任务不能取消",
  STRUCTURE_FUNCTION_NOT_ACCELERATABLE: "该功能任务不能加速",
  STRUCTURE_UPGRADE_JOB_NOT_FOUND: "建筑升级任务不存在",
  STRUCTURE_UPGRADE_NOT_ACCELERATABLE: "该建筑升级任务不能加速",
  STRUCTURE_BUILD_JOB_NOT_FOUND: "建筑建造任务不存在",
  STRUCTURE_BUILD_NOT_CANCELLABLE: "该建筑建造任务不能取消",
  PLAYER_NOT_FOUND: "玩家不存在",
  INSUFFICIENT_CREDITS: "信用点不足",
  TRADE_CENTER_REQUIRED: "需要贸易中心",
  TRADE_QUOTE_STALE: "贸易报价已更新，请刷新页面后重试",
  RESOURCE_CAPACITY_EXCEEDED: "目标资源仓储容量不足",
  RELIC_PRODUCTION_INVALIDATED: "遗迹产出周期已经失效",
  RELIC_PRODUCTION_RETRY: "遗迹产出状态正在变化，请重试",
  RELIC_PRODUCTION_NOT_CONTROLLABLE: "挖掘任务已到期或正在结算，请刷新后确认完成",
  RELIC_PRODUCTION_SOURCE_INVALID: "堡垒或星球归属已变化，无法操作此任务"
};

type CommandFailure = PlanetStructureCommandError | StructureFunctionCommandError
  | ScanMissionCommandError | FleetCommandError | FleetFreighterCommandError;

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

function sendFailure(reply: FastifyReply, cause: CommandFailure) {
  return reply.code(cause.statusCode).send({
    code: cause.code,
    message: messages[cause.code] ?? "建筑命令无法执行"
  });
}

export function registerPlanetStructureRoutes(
  app: FastifyInstance,
  options: RouteOptions
): void {
  const configuredPlanetBaseRuleVersion = resolvePlanetBaseRuleVersion();
  const configuredStructureFunctionRuleVersion = resolveStructureFunctionRuleVersion();
  app.get<{ Params: { planetId: string };Querystring:{includeRequirements?:string} }>(
    "/api/planets/:planetId/base",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      try {
        const includeRequirements = request.query.includeRequirements === "1";
        const includeBlueprintLevels = request.headers["x-gofa-blueprint-levels"] === "1";
        const includeLabSlots = request.headers["x-gofa-lab-slots"] === "1";
        const includeTradeRate = request.headers["x-gofa-trade-rate"] === "2";
        const includeProductionEvent = request.headers["x-gofa-production-event"] === "1";
        reply.header("Cache-Control", "no-store");
        reply.header("Vary", "x-gofa-trade-rate, x-gofa-lab-slots, x-gofa-blueprint-levels, x-gofa-production-event");
        return await options.readRequestCoalescer.run(
          JSON.stringify([
            "planet-base",
            actorId,
            request.params.planetId,
            includeRequirements,
            includeBlueprintLevels,
            includeLabSlots,
            includeTradeRate,
            includeProductionEvent
          ]),
          async () => {
            const current = await readPlanetBase(
              options.db,
              actorId,
              request.params.planetId,
              options.now(),
              includeRequirements
            );
            const withProductionEvent = includeProductionEvent ? current : {
              ...current,
              functionOptions: current.functionOptions.map((option) => {
                if (!option.batchQuote) return option;
                const {productionEventPpm: _productionEventPpm, ...batchQuote} = option.batchQuote;
                return {...option, batchQuote};
              })
            };
            // Old cached web bundles reject extra keys inside blueprintIntegrations.
            // Keep their reads working while new clients opt into persistent slots.
            const withLevels = includeBlueprintLevels ? withProductionEvent : {
              ...withProductionEvent,
              ...(withProductionEvent.blueprintIntegrations ? {blueprintIntegrations: withProductionEvent.blueprintIntegrations.map(({level: _level, ...integration}) => integration)} : {}),
              functionOptions: withProductionEvent.functionOptions.map(({blueprintLevel: _level, nextBlueprintLevel: _next, ...option}) => option)
            };
            const snapshot = includeLabSlots ? withLevels : {
              ...withLevels,
              ...(withLevels.blueprintIntegrations ? {blueprintIntegrations: withLevels.blueprintIntegrations.map(
                ({structureId: _structureId, slotIndex: _slotIndex, ...integration}) => integration
              )} : {})
            };
            // Cached older clients use a strict modifiers schema. Only opt-in clients
            // receive the new exact rate; old writes are rejected before any debit.
            if (includeTradeRate) return snapshot;
            const withoutRate = ({tradeRate: _rate, ...modifiers}: typeof snapshot.modifiers) => modifiers;
            return {
              ...snapshot,
              modifiers: withoutRate(snapshot.modifiers),
              ...(snapshot.structureDetails ? {structureDetails: snapshot.structureDetails.map(detail => ({
                ...detail, nextModifiers: detail.nextModifiers ? withoutRate(detail.nextModifiers) : null
              }))} : {})
            };
          }
        );
      } catch (cause) {
        if (cause instanceof PlanetStructureCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.get("/api/development-jobs/ready-scans", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    try {
      return reply.send(await readPlayerReadyScanJobs(options.db, actorId));
    } catch (cause) {
      if (cause instanceof DevelopmentJobClaimError) {
        return reply.code(409).send({
          code: cause.code,
          message: messages[cause.code] ?? cause.code
        });
      }
      throw cause;
    }
  });

  app.post<{ Params: { jobId: string } }>(
    "/api/development-jobs/:jobId/claim",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = IdempotencyRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "领取扫描任务命令格式错误" });
      }
      try {
        return reply.send(await claimDetachedReadyScanJob(options.db, {
          actorId,
          jobId: request.params.jobId,
          claimedAt: options.now(),
          idempotencyKey: parsed.data.idempotencyKey
        }));
      } catch (cause) {
        if (cause instanceof DevelopmentJobClaimError) {
          return reply.code(409).send({ code: cause.code, message: messages[cause.code] ?? cause.code });
        }
        throw cause;
      }
    }
  );

  app.post<{ Params: { planetId: string } }>(
    "/api/planets/:planetId/structures",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = StructureCommandRequestSchema.safeParse(request.body);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "planet-structure.build",
        entityId: request.params.planetId,
        idempotencyKey: idempotencyKeyFromBody(request.body),
        ruleVersion: configuredPlanetBaseRuleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "建筑命令格式错误" });
      }
      try {
        getBuildingDefinition(parsed.data.type);
        const result = await createPlanetStructure(options.db, {
          actorId,
          planetId: request.params.planetId,
          request: parsed.data,
          submittedAt: options.now(),
          ruleVersion: configuredPlanetBaseRuleVersion
        });
        audit.finish("accepted");
        return reply.code(201).send(result);
      } catch (cause) {
        if (cause instanceof PlanetStructureCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return sendFailure(reply, cause);
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.post<{ Params: { planetId: string; structureId: string } }>(
    "/api/planets/:planetId/structures/:structureId/upgrade",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = IdempotencyRequestSchema.safeParse(request.body);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "planet-structure.upgrade",
        entityId: request.params.structureId,
        idempotencyKey: idempotencyKeyFromBody(request.body),
        ruleVersion: configuredPlanetBaseRuleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "升级命令格式错误" });
      }
      try {
        const result = await upgradePlanetStructure(options.db, {
          actorId,
          planetId: request.params.planetId,
          structureId: request.params.structureId,
          idempotencyKey: parsed.data.idempotencyKey,
          submittedAt: options.now()
        });
        audit.finish("accepted", { ruleVersion: result.job.ruleVersion });
        return reply.code(201).send(result);
      } catch (cause) {
        if (cause instanceof PlanetStructureCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return sendFailure(reply, cause);
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.delete<{ Params: { planetId: string; structureId: string } }>(
    "/api/planets/:planetId/structures/:structureId",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = IdempotencyRequestSchema.safeParse(request.body);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "planet-structure.remove",
        entityId: request.params.structureId,
        idempotencyKey: idempotencyKeyFromBody(request.body),
        ruleVersion: slicePlanetBaseRules.ruleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "拆除命令格式错误" });
      }
      try {
        const result = await removePlanetStructure(options.db, {
          actorId,
          planetId: request.params.planetId,
          structureId: request.params.structureId,
          idempotencyKey: parsed.data.idempotencyKey,
          submittedAt: options.now()
        });
        audit.finish("accepted", "job" in result ? { ruleVersion: result.job.ruleVersion } : undefined);
        return reply.send(result);
      } catch (cause) {
        if (cause instanceof PlanetStructureCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return sendFailure(reply, cause);
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.post<{ Params: { planetId: string; structureId: string } }>(
    "/api/planets/:planetId/structures/:structureId/functions",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = StructureFunctionCommandRequestSchema.safeParse(request.body);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "planet-structure.function.create",
        entityId: request.params.structureId,
        idempotencyKey: idempotencyKeyFromBody(request.body),
        ruleVersion: configuredStructureFunctionRuleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "功能命令格式错误" });
      }
      if (parsed.data.kind === "adaptBlueprint" && request.headers["x-gofa-blueprint-levels"] !== "1") {
        audit.finish("rejected:CLIENT_REFRESH_REQUIRED");
        return reply.code(409).send({code:"CLIENT_REFRESH_REQUIRED",message:"蓝图已更新为等级研究，请刷新页面查看最新费用后再操作。"});
      }
      if ((parsed.data.kind === "buildShip" || parsed.data.kind === "buildCarrier")
        && (request.headers["x-gofa-production-event"] !== "1"
          || parsed.data.expectedProductionEventPpm === undefined)) {
        audit.finish("rejected:CLIENT_REFRESH_REQUIRED");
        return reply.code(409).send({code:"CLIENT_REFRESH_REQUIRED",message:messages.CLIENT_REFRESH_REQUIRED});
      }
      try {
        const result = await createStructureFunctionJob(options.db, {
          actorId,
          planetId: request.params.planetId,
          structureId: request.params.structureId,
          request: parsed.data,
          submittedAt: options.now(),
          ruleVersion: configuredStructureFunctionRuleVersion
        });
        audit.finish("accepted");
        return reply.code(201).send(result);
      } catch (cause) {
        if (cause instanceof StructureFunctionCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return sendFailure(reply, cause);
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  const accelerateStructureUpgrade = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = IdempotencyRequestSchema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "planet-structure.upgrade.accelerate",
      entityId: params.jobId,
      idempotencyKey: idempotencyKeyFromBody(request.body),
      ruleVersion: sliceAccelerationRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "建筑加速命令格式错误" });
    }
    try {
      const result = await acceleratePlanetStructureUpgrade(options.db, {
        actorId,
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        acceleratedAt: options.now()
      });
      audit.finish("accepted");
      return reply.send(result);
    } catch (cause) {
      if (cause instanceof PlanetStructureCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return sendFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  };

  const accelerateFunction = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string; planetId?: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = StructureFunctionJobCommandRequestSchema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "planet-structure.function.accelerate",
      entityId: params.jobId,
      idempotencyKey: idempotencyKeyFromBody(request.body),
      ruleVersion: sliceAccelerationRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "加速命令格式错误" });
    }
    try {
      const result = await accelerateStructureFunctionJob(options.db, {
        actorId,
        ...(params.planetId ? { planetId: params.planetId } : {}),
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        acceleratedAt: options.now()
      });
      audit.finish("accepted");
      return reply.send(result);
    } catch (cause) {
      if (cause instanceof StructureFunctionCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return sendFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  };

  const cancelStructureBuild = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = IdempotencyRequestSchema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "planet-structure.build.cancel",
      entityId: params.jobId,
      idempotencyKey: idempotencyKeyFromBody(request.body),
      ruleVersion: slicePlanetBaseRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "取消建造命令格式错误" });
    }
    try {
      const result = await cancelPlanetStructureBuild(options.db, {
        actorId,
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        cancelledAt: options.now()
      });
      audit.finish("accepted");
      return reply.send(result);
    } catch (cause) {
      if (cause instanceof PlanetStructureCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return sendFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  };

  const claimStructureJob = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = IdempotencyRequestSchema.safeParse(request.body);
    if (!actorId) return reply;
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "领取建筑任务命令格式错误" });
    }
    try {
      return reply.send(await claimPlanetStructureJob(options.db, {
        actorId,
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        claimedAt: options.now()
      }));
    } catch (cause) {
      if (cause instanceof PlanetStructureCommandError) return sendFailure(reply, cause);
      if (cause instanceof DevelopmentJobClaimError) {
        return reply.code(409).send({
          code: cause.code,
          message: messages[cause.code] ?? "建筑任务当前不能领取"
        });
      }
      throw cause;
    }
  };

  const claimFunction = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = IdempotencyRequestSchema.safeParse(request.body);
    if (!actorId) return reply;
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "领取功能任务命令格式错误" });
    }
    try {
      return reply.send(await claimStructureFunctionJob(options.db, {
        actorId,
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        claimedAt: options.now()
      }));
    } catch (cause) {
      if (cause instanceof StructureFunctionCommandError) return sendFailure(reply, cause);
      if (cause instanceof DevelopmentJobClaimError) {
        return reply.code(409).send({
          code: cause.code,
          message: messages[cause.code] ?? "功能任务当前不能领取"
        });
      }
      throw cause;
    }
  };

  const controlRelic = (action:'cancel'|'accelerate') => async (request:FastifyRequest,reply:FastifyReply) => {
    const {jobId}=request.params as {jobId:string};
    const actorId=await requirePlayerId(request,reply,options);
    if(!actorId)return reply;
    const parsed=StructureFunctionJobCommandRequestSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({code:'INVALID_REQUEST',message:'挖掘命令格式错误'});
    const audit=startCommandAudit(options.auditLogger,{requestId:String(request.id),actorId,commandType:`relic-production.${action}`,entityId:jobId,idempotencyKey:parsed.data.idempotencyKey,ruleVersion:configuredStructureFunctionRuleVersion});
    try{
      const result=await controlRelicProduction(options.db,{actorId,jobId,action,idempotencyKey:parsed.data.idempotencyKey,now:options.now});
      audit.finish('accepted');return reply.send(result);
    }catch(cause){
      if(cause instanceof DevelopmentJobClaimError){audit.finish(`rejected:${cause.code}`);return reply.code(409).send({code:cause.code,message:messages[cause.code]??'当前挖掘任务不可操作'});}
      audit.finish('failed:unknown');throw cause;
    }
  };

  const claimRelic = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = RelicProductionClaimRequestSchema.safeParse(request.body);
    if (!actorId) return reply;
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "领取遗迹产出命令格式错误" });
    }
    try {
      return reply.send(await claimRelicProduction(options.db, {
        actorId,
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        claimedAt: options.now()
      }));
    } catch (cause) {
      if (cause instanceof DevelopmentJobClaimError) {
        return reply.code(409).send({
          code: cause.code,
          message: messages[cause.code] ?? "遗迹产出当前不能领取"
        });
      }
      throw cause;
    }
  };

  const cancelFunction = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { jobId: string; planetId?: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = StructureFunctionJobCommandRequestSchema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "planet-structure.function.cancel",
      entityId: params.jobId,
      idempotencyKey: idempotencyKeyFromBody(request.body),
      ruleVersion: configuredStructureFunctionRuleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "取消命令格式错误" });
    }
    try {
      const result = await cancelStructureFunctionJob(options.db, {
        actorId,
        ...(params.planetId ? { planetId: params.planetId } : {}),
        jobId: params.jobId,
        idempotencyKey: parsed.data.idempotencyKey,
        cancelledAt: options.now()
      });
      audit.finish("accepted");
      return reply.send(result);
    } catch (cause) {
      if (cause instanceof StructureFunctionCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return sendFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  };

  const trade = async (request: FastifyRequest, reply: FastifyReply) => {
    const { planetId } = request.params as { planetId: string };
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = ResourceTradeRequestSchema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "planet-resource.trade",
      entityId: planetId,
      idempotencyKey: idempotencyKeyFromBody(request.body),
      ruleVersion: configuredStructureFunctionRuleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "资源交易命令格式错误" });
    }
    try {
      const result = await tradePlanetResources(options.db, {
        actorId,
        planetId,
        request: parsed.data,
        submittedAt: options.now()
      });
      audit.finish("accepted");
      return reply.send(result);
    } catch (cause) {
      if (cause instanceof StructureFunctionCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return sendFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  };

  app.delete<{ Params: { planetId: string; technologyType: string } }>(
    "/api/planets/:planetId/technologies/:technologyType",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const body = ScanMissionCommandRequestSchema.safeParse(request.body);
      const technology = PlanetTechnologyTypeSchema.safeParse(request.params.technologyType);
      if (!actorId) return reply;
      if (!body.success || !technology.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "科技移除命令格式错误" });
      }
      try {
        return reply.send(await removePlanetTechnology(options.db, {
          actorId,
          planetId: request.params.planetId,
          technologyType: technology.data,
          idempotencyKey: body.data.idempotencyKey,
          removedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof StructureFunctionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.delete<{ Params: { planetId: string; blueprintType: string } }>(
    "/api/planets/:planetId/blueprints/:blueprintType",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const body = IdempotencyRequestSchema.safeParse(request.body);
      const blueprint = BlueprintTypeSchema.safeParse(request.params.blueprintType);
      if (!actorId) return reply;
      if (!body.success || !blueprint.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "蓝图删除命令格式错误" });
      }
      try {
        return reply.send(await removePlanetBlueprintIntegration(options.db, {
          actorId,
          planetId: request.params.planetId,
          blueprintType: blueprint.data,
          idempotencyKey: body.data.idempotencyKey,
          removedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof StructureFunctionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.post<{ Params: { planetId: string; fleetId: string } }>(
    "/api/planets/:planetId/fleets/:fleetId/freighters",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = FreighterTransferRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "运输舰编组命令格式错误" });
      }
      try {
        return reply.send(await transferFleetFreighters(options.db, {
          actorId,
          planetId: request.params.planetId,
          fleetId: request.params.fleetId,
          request: parsed.data,
          submittedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof FleetFreighterCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.get("/api/scan-missions", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    return reply.send(await options.readRequestCoalescer.run(
      JSON.stringify(["scan-missions", actorId]),
      async () => ScanMissionsResponseSchema.parse({
        missions: await listScanMissions(options.db, { actorId, now: options.now() })
      })
    ));
  });

  app.get("/api/scan-missions/live", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    return reply.send(await options.readRequestCoalescer.run(
      JSON.stringify(["scan-missions", actorId, "live"]),
      async () => ScanMissionsLiveResponseSchema.parse(
        await readScanMissionsLive(options.db, { actorId, now: options.now() })
      )
    ));
  });

  app.get<{ Querystring: { cursor?: string; limit?: string } }>(
    "/api/scan-missions/v2",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const parsed = ScanMissionsPageQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "扫描任务分页参数无效" });
      }
      try {
        return reply.send(await options.readRequestCoalescer.run(
          JSON.stringify(["scan-missions", actorId, "v2", parsed.data.limit, parsed.data.cursor ?? null]),
          async () => ScanMissionsPageResponseSchema.parse(await listScanMissionsPage(options.db, {
            actorId,
            now: options.now(),
            limit: parsed.data.limit,
            ...(parsed.data.cursor ? { cursor: parsed.data.cursor } : {})
          }))
        ));
      } catch (cause) {
        if (cause instanceof ScanMissionReadError) {
          return reply.code(cause.statusCode).send({
            code: cause.code,
            message: cause.code === "INVALID_CURSOR" ? "扫描任务分页游标无效" : "扫描任务分页大小无效"
          });
        }
        throw cause;
      }
    }
  );

  app.get<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const mission = await options.readRequestCoalescer.run(
        JSON.stringify(["scan-missions", actorId, "detail", request.params.missionId]),
        async () => {
          const visibleMission = await readScanMission(options.db, {
            actorId,
            missionId: request.params.missionId,
            now: options.now()
          });
          return visibleMission ? ScanMissionSchema.parse(visibleMission) : null;
        }
      );
      if (!mission) {
        return reply.code(404).send({ code: "MISSION_NOT_FOUND", message: messages.MISSION_NOT_FOUND });
      }
      return reply.send(mission);
    }
  );

  app.post<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId/claim",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = ScanMissionCommandRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "扫描任务确认命令格式错误" });
      }
      try {
        return reply.send(await claimScanMission(options.db, {
          actorId,
          missionId: request.params.missionId,
          idempotencyKey: parsed.data.idempotencyKey,
          claimedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof ScanMissionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.post<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId/start",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = ScanMissionStartRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "扫描任务派遣命令格式错误" });
      }
      try {
        return reply.send(await startScanMission(options.db, {
          actorId,
          missionId: request.params.missionId,
          fleetId: parsed.data.fleetId,
          composition: parsed.data.composition,
          speedPercent: parsed.data.speedPercent,
          expectedLoadoutStateVersion: parsed.data.expectedLoadoutStateVersion,
          expectedLoadoutRevision: parsed.data.expectedLoadoutRevision,
          idempotencyKey: parsed.data.idempotencyKey,
          submittedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof ScanMissionCommandError || cause instanceof FleetCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.get<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId/candidates",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      try {
        return reply.send(MissionFleetCandidatesResponseSchema.parse({
          missionId: request.params.missionId,
          candidates: await listMissionFleetCandidates(options.db, {
            actorId,
            missionId: request.params.missionId,
            now: options.now()
          })
        }));
      } catch (cause) {
        if (cause instanceof ScanMissionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.post<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId/withdraw",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = ScanMissionCommandRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "扫描任务撤回命令格式错误" });
      }
      try {
        return reply.send(await withdrawScanMission(options.db, {
          actorId,
          missionId: request.params.missionId,
          idempotencyKey: parsed.data.idempotencyKey,
          withdrawnAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof ScanMissionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.delete<{ Params: { missionId: string } }>(
    "/api/scan-missions/:missionId",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const parsed = ScanMissionCommandRequestSchema.safeParse(request.body);
      if (!actorId) return reply;
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "扫描任务放弃命令格式错误" });
      }
      try {
        return reply.send(await dropScanMission(options.db, {
          actorId,
          missionId: request.params.missionId,
          idempotencyKey: parsed.data.idempotencyKey,
          droppedAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof ScanMissionCommandError) return sendFailure(reply, cause);
        throw cause;
      }
    }
  );

  app.post("/api/structure-jobs/:jobId/accelerate", accelerateStructureUpgrade);
  app.post("/api/structure-jobs/:jobId/cancel", cancelStructureBuild);
  app.post("/api/structure-jobs/:jobId/claim", claimStructureJob);
  app.post("/api/structure-function-jobs/:jobId/accelerate", accelerateFunction);
  app.post("/api/structure-function-jobs/:jobId/cancel", cancelFunction);
  app.post("/api/structure-function-jobs/:jobId/claim", claimFunction);
  app.post("/api/relic-production/:jobId/claim", claimRelic);
  app.post("/api/relic-production/:jobId/cancel", controlRelic('cancel'));
  app.post("/api/relic-production/:jobId/accelerate", controlRelic('accelerate'));
  app.post("/api/planets/:planetId/function-jobs/:jobId/accelerate", accelerateFunction);
  app.delete("/api/planets/:planetId/function-jobs/:jobId", cancelFunction);
  app.post("/api/planets/:planetId/trade", trade);
  app.post("/api/planets/:planetId/trades", trade);
}
