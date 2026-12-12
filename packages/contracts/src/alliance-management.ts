import { z } from "zod";

export const AllianceRoleSchema = z.enum([
  "member",
  "seniorMember",
  "officer",
  "seniorOfficer",
  "leader",
]);
export type AllianceRole = z.infer<typeof AllianceRoleSchema>;
export const ALLIANCE_ROLE_LABELS: Record<AllianceRole, string> = {
  member: "成员",
  seniorMember: "高级成员",
  officer: "军官",
  seniorOfficer: "高级军官",
  leader: "首领",
};
const id = z.string().min(1).max(160);
const clean = z.string().trim().min(1);
export const AllianceDetailsInputSchema = z
  .object({
    name: clean.max(40),
    tag: clean.max(3, '联盟缩写不能超过3个字符').regex(/^[\p{L}\p{N}_'!@~.+-]+$/u),
    description: z.string().max(4000),
    flag: z.enum(["star", "planet", "shield", "china", "skull"]),
  })
  .strict();
export const AllianceActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), details: AllianceDetailsInputSchema }),
  z.object({
    kind: z.literal("edit"),
    allianceId: id,
    details: AllianceDetailsInputSchema,
  }),
  z.object({ kind: z.literal("apply"), allianceId: id }),
  z.object({ kind: z.literal("invite"), allianceId: id, playerId: id }),
  z.object({
    kind: z.literal("request"),
    requestId: id,
    decision: z.enum(["accept", "reject", "withdraw"]),
  }),
  z.object({
    kind: z.literal("member"),
    allianceId: id,
    playerId: id,
    action: z.enum(["promote", "demote", "kick", "transfer"]),
  }),
  z.object({ kind: z.literal("leave"), allianceId: id }),
  z.object({
    kind: z.literal("dissolve"),
    allianceId: id,
    confirmation: clean,
  }),
  z.object({
    kind: z.literal("diplomacy"),
    allianceId: id,
    targetId: id,
    action: z.enum(["war", "peace", "friendship", "break"]),
  }),
  z.object({
    kind: z.literal("message"),
    allianceId: id,
    title: clean.max(120),
    body: clean.max(8000),
  }),
]);
export const AllianceCommandSchema = z
  .object({ commandId: z.string().uuid(), action: AllianceActionSchema })
  .strict();
export type AllianceAction = z.infer<typeof AllianceActionSchema>;
export type AllianceCommand = z.infer<typeof AllianceCommandSchema>;
// Read-only receipt compatibility; never use this to authorize a new mutation.
export const LegacyAllianceDetailsCommandSchema=z.object({commandId:z.string().uuid(),action:z.discriminatedUnion('kind',[
 z.object({kind:z.literal('create'),details:AllianceDetailsInputSchema.extend({tag:clean.max(8).regex(/^[\p{L}\p{N}_'!@~.+-]+$/u)})}),
 z.object({kind:z.literal('edit'),allianceId:id,details:AllianceDetailsInputSchema.extend({tag:clean.max(8).regex(/^[\p{L}\p{N}_'!@~.+-]+$/u)})})
])}).strict();
const permissions = z.object({
  recruit: z.boolean(),
  manage: z.boolean(),
  edit: z.boolean(),
  diplomacy: z.boolean(),
  dissolve: z.boolean(),
});
export const AllianceCenterSchema = z.object({
  viewerId: id,
  myAllianceId: id.nullable(),
  myRole: AllianceRoleSchema.nullable(),
  permissions,
  alliances: z.array(
    z.object({
      id,
      name: z.string(),
      tag: z.string(),
      description: z.string(),
      flag: z.string(),
      leaderId: id.nullable(),
      leaderName: z.string(),
      memberCount: z.number(),
      capacity: z.number(),
      seniorOfficers: z.number(),
      relation: z.enum(["own", "friendly", "neutral", "hostile"]),
      legacy: z.boolean(),
    }),
  ),
  members: z.array(
    z.object({
      playerId: id,
      name: z.string(),
      role: AllianceRoleSchema,
      joinedAt: z.string(),
      level: z.number(),
    }),
  ),
  requests: z.array(
    z.object({
      id,
      kind: z.enum(["application", "invitation", "friendship", "peace"]),
      allianceId: id,
      targetAllianceId: id.nullable(),
      playerId: id.nullable(),
      label: z.string(),
      outgoing: z.boolean(),
      createdAt: z.string(),
      canAccept: z.boolean(),
      canReject: z.boolean(),
      canWithdraw: z.boolean(),
    }),
  ),
  events: z.array(
    z.object({ id, allianceId: id, body: z.string(), createdAt: z.string() }),
  ),
});
export type AllianceCenter = z.infer<typeof AllianceCenterSchema>;
export const AlliancePlayerSchema = z.object({
  player: z.object({
    id,
    name: z.string(),
    npcFaction: z.literal("void").nullable().optional(),
    inactive: z.boolean().optional(),
    species: z.string(),
    level: z.number(),
  }),
  alliance: z.object({ id, name: z.string(), tag: z.string() }).nullable(),
  role: AllianceRoleSchema.nullable(),
  canSeePlanets: z.boolean(),
  planets: z.array(
    z.object({
      id,
      name: z.string(),
      systemId: z.string(),
      planetType: z.string(),
    }),
  ),
});
export type AlliancePlayer = z.infer<typeof AlliancePlayerSchema>;
export const AllianceLogSchema=z.object({id:z.string(),allianceId:z.string(),allianceName:z.string(),body:z.string(),createdAt:z.string()});
export const AllianceLogsSchema=z.object({events:z.array(AllianceLogSchema)});
export const AllianceLogReadSchema=z.object({ids:z.array(z.string().min(1)).max(500)}).strict();
