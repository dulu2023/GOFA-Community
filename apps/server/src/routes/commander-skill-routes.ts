import {
  CommanderSkillAllocationRequestSchema,
  CommanderSkillAllocationResultSchema,
  CommanderSkillKeySchema
} from "@gofa/contracts";
import {
  allocateCommanderSkill,
  CommanderExperiencePersistenceError,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
};

const COMMANDER_SKILL_ERROR_MESSAGES: Record<string, string> = {
  COMMANDER_SKILL_INPUT_INVALID: "指挥官技能命令格式错误",
  COMMANDER_NOT_FOUND: "未找到指挥官",
  ACTIVE_COMMANDER_SEASON_NOT_FOUND: "当前没有可用的指挥官赛季",
  COMMANDER_SEASON_NOT_ACTIVE: "请求的指挥官赛季已失效",
  COMMANDER_SEASON_RESET_REQUIRED: "指挥官赛季状态需要重置",
  COMMANDER_STATE_STALE: "指挥官状态已更新，请刷新后重试",
  COMMANDER_SKILL_PRICE_CHANGED: "技能升级费用已更新，请刷新页面确认新费用后重试（未扣点）",
  COMMANDER_SKILL_MAXIMUM: "该技能已达到最高等级",
  COMMANDER_SKILL_NOT_AVAILABLE: "该技能规则待确认，暂不开放加点",
  COMMANDER_POINTS_INSUFFICIENT: "指挥官技能点不足",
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
  if (code === "COMMANDER_SKILL_INPUT_INVALID") return 400;
  if (code === "COMMANDER_NOT_FOUND") return 404;
  return 409;
}

export function registerCommanderSkillRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post<{ Params: { skillKey: string } }>(
    "/api/commander/skills/:skillKey/allocate",
    async (request, reply) => {
      const playerId = await requirePlayerId(request, reply, options);
      if (!playerId) return reply;

      const skillKey = CommanderSkillKeySchema.safeParse(request.params.skillKey);
      if (!skillKey.success) {
        return reply.code(400).send({
          code: "COMMANDER_SKILL_INPUT_INVALID",
          message: COMMANDER_SKILL_ERROR_MESSAGES.COMMANDER_SKILL_INPUT_INVALID
        });
      }
      const body = CommanderSkillAllocationRequestSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          code: "INVALID_REQUEST",
          message: "技能加点命令格式错误"
        });
      }

      try {
        const result = CommanderSkillAllocationResultSchema.parse(await allocateCommanderSkill(
          options.db,
          { playerId, skillKey: skillKey.data, ...body.data }
        ));
        return reply.code(result.appliedNow ? 201 : 200).send(result);
      } catch (cause) {
        if (!(cause instanceof CommanderExperiencePersistenceError)) throw cause;
        return reply.code(errorStatus(cause.code)).send({
          code: cause.code,
          message: COMMANDER_SKILL_ERROR_MESSAGES[cause.code] ?? "指挥官技能命令失败",
          ...(cause.required === undefined ? {} : { required: cause.required }),
          ...(cause.available === undefined ? {} : { available: cause.available }),
          ...(cause.missing === undefined ? {} : { missing: cause.missing })
        });
      }
    }
  );
}
