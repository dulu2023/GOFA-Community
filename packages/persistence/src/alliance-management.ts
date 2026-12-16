import { randomUUID, createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  AllianceCommandSchema,
  LegacyAllianceDetailsCommandSchema,
  AllianceCenterSchema,
  AllianceRoleSchema,
  ALLIANCE_ROLE_LABELS,
  type AllianceRole,
  type AllianceAction,
} from "@gofa/contracts";
import {
  ALLIANCE_ROLES,
  allianceCapacity,
  alliancePermissions,
  canManageAllianceMember,
} from "@gofa/domain";
import type { Database } from "./db.js";
import {appendGameEvent} from './game-events.js';
import {retreatAfterAllianceDissolution} from './alliance-retreat.js';
import {clearDepartedAllianceInbox} from './alliance-inbox.js';
import {
  alliances,
  allianceMembers,
  allianceGovernance,
  allianceOffices,
  allianceRequests,
  allianceEvents,
  allianceCommandReceipts,
  allianceRelations,
  players,
  reports,
  reportParticipants,
} from "./schema.js";

type Tx = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
export class AllianceError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode = 409,
  ) {
    super(message);
  }
}
const fail = (code: string, message: string, status = 409): never => {
  throw new AllianceError(code, message, status);
};
const key = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
const RESERVED_VOID_ALLIANCE_NAME_KEY = key("~The Voids~");
const RESERVED_VOID_ALLIANCE_TAG_KEY = key("~V~");
async function member(tx: Tx, playerId: string) {
  const [m] = await tx
    .select()
    .from(allianceMembers)
    .where(eq(allianceMembers.playerId, playerId));
  if (!m) return null;
  const [office] = await tx
    .select()
    .from(allianceOffices)
    .where(eq(allianceOffices.playerId, playerId));
  return { ...m, role: AllianceRoleSchema.parse(office?.role ?? "member") };
}
async function requireAlliance(tx: Tx, id: string) {
  const [a] = await tx.select().from(alliances).where(eq(alliances.id, id));
  const [g] = await tx
    .select()
    .from(allianceGovernance)
    .where(eq(allianceGovernance.allianceId, id));
  if (!a || g?.flag === "dissolved")
    fail("ALLIANCE_NOT_FOUND", "联盟不存在或已经解散", 404);
  return a!;
}
async function authorize(
  tx: Tx,
  actorId: string,
  id: string,
  permission?: keyof ReturnType<typeof alliancePermissions>,
) {
  await requireAlliance(tx, id);
  const m = await member(tx, actorId);
  if (
    !m ||
    m.allianceId !== id ||
    (permission && !alliancePermissions(m.role)[permission])
  )
    fail("ALLIANCE_FORBIDDEN", "你没有执行此操作的联盟权限", 403);
  return m!;
}
async function name(tx: Tx, id: string) {
  const [p] = await tx
    .select({ name: players.name })
    .from(players)
    .where(eq(players.id, id));
  if (!p) fail("PLAYER_NOT_FOUND", "玩家不存在", 404);
  return p!.name;
}
async function checkCapacity(tx: Tx, id: string) {
  const rows = await tx
    .select({ role: allianceOffices.role })
    .from(allianceMembers)
    .leftJoin(
      allianceOffices,
      eq(allianceOffices.playerId, allianceMembers.playerId),
    )
    .where(eq(allianceMembers.allianceId, id));
  const [g] = await tx
    .select()
    .from(allianceGovernance)
    .where(eq(allianceGovernance.allianceId, id));
  const senior = rows.filter((r) => r.role === "seniorOfficer").length;
  if (
    senior > 6 ||
    rows.length > allianceCapacity(senior, g?.capacityFloor ?? 49)
  )
    fail("ALLIANCE_CAPACITY", "此操作会超过成员或高级军官容量");
}
async function event(
  tx: Tx,
  id: string,
  actorId: string,
  body: string,
  now: Date,
  extra: string[] = [],
  title = "Alliance Changelog",
  kind: "system" | "leadership" = "system",
) {
  const eventId = randomUUID();
  await tx
    .insert(allianceEvents)
    .values({ id: eventId, allianceId: id, actorId, body, createdAt: now });
  const members = await tx
    .select()
    .from(allianceMembers)
    .where(eq(allianceMembers.allianceId, id));
  const recipients = [
    ...new Set([...members.map((m) => m.playerId), ...extra]),
  ];
  await tx
    .insert(reports)
    .values({
      id: eventId,
      category: "alliance",
      orderId: eventId,
      ruleVersion: "alliance-governance-1",
      payload: {
        id: eventId,
        allianceId: id,
        title,
        body,
        kind,
        createdAt: now.toISOString(),
      },
      createdAt: now,
    });
  if (recipients.length)
    await tx
      .insert(reportParticipants)
      .values(recipients.map((playerId) => ({ reportId: eventId, playerId })));
  await appendGameEvent(tx,{id:`alliance-report:${eventId}`,type:'report.created',entityId:eventId,eventVersion:'alliance-governance-1',payload:{reportId:eventId},createdAt:now});
}
async function join(
  tx: Tx,
  allianceId: string,
  playerId: string,
  actorId: string,
  now: Date,
) {
  if (await member(tx, playerId))
    fail("ALLIANCE_ALREADY_MEMBER", "该玩家已经加入联盟");
  await requireAlliance(tx, allianceId);
  // A rejoin starts a fresh alliance inbox, including older saves that left
  // before departure cleanup existed. Ordinary leadership mail is preserved.
  await clearDepartedAllianceInbox(tx,playerId,allianceId,now);
  await tx.insert(allianceMembers).values({ playerId, allianceId });
  await tx
    .insert(allianceOffices)
    .values({ playerId, role: "member", joinedAt: now });
  await checkCapacity(tx, allianceId);
  await tx
    .update(allianceRequests)
    .set({ status: "invalidated" })
    .where(
      and(
        eq(allianceRequests.playerId, playerId),
        eq(allianceRequests.status, "pending"),
      ),
    );
  await event(
    tx,
    allianceId,
    actorId,
    `${await name(tx, playerId)} 加入了联盟 ${(await requireAlliance(tx, allianceId)).name}。`,
    now,
  );
}
async function setRelation(tx: Tx, a: string, b: string, relation: string) {
  for (const [fromAllianceId, toAllianceId] of [
    [a, b],
    [b, a],
  ] as const)
    await tx
      .insert(allianceRelations)
      .values({ fromAllianceId, toAllianceId, relation })
      .onConflictDoUpdate({
        target: [
          allianceRelations.fromAllianceId,
          allianceRelations.toAllianceId,
        ],
        set: { relation },
      });
  await tx
    .update(allianceRequests)
    .set({ status: "invalidated" })
    .where(
      sql`${allianceRequests.status}='pending' and ((${allianceRequests.allianceId}=${a} and ${allianceRequests.targetAllianceId}=${b}) or (${allianceRequests.allianceId}=${b} and ${allianceRequests.targetAllianceId}=${a}))`,
    );
}
export async function replayLegacyAllianceDetailsCommand(database:Database,actorId:string,raw:unknown){
 const parsed=LegacyAllianceDetailsCommandSchema.safeParse(raw);if(!parsed.success)return null;
 const fingerprint=createHash('sha256').update(JSON.stringify(parsed.data.action)).digest('hex');
 const [receipt]=await database.orm.select().from(allianceCommandReceipts).where(and(eq(allianceCommandReceipts.actorId,actorId),eq(allianceCommandReceipts.commandId,parsed.data.commandId)));
 return receipt?.fingerprint===fingerprint?receipt.result:null;
}
export async function executeAllianceCommand(
  database: Database,
  input: {
    actorId: string;
    commandId: string;
    action: AllianceAction;
    now: Date;
  },
) {
  const parsed = AllianceCommandSchema.safeParse({
    commandId: input.commandId,
    action: input.action,
  });
  if(!parsed.success){
    const receipt=await replayLegacyAllianceDetailsCommand(database,input.actorId,{commandId:input.commandId,action:input.action});
    if(receipt)return receipt;
    return fail('ALLIANCE_INPUT_INVALID','请检查名称、标签及输入内容（联盟缩写最多3个字符）',400);
  }
  const command=parsed.data;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(command.action))
    .digest("hex");
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1196379201)`);
    const [receipt] = await tx
      .select()
      .from(allianceCommandReceipts)
      .where(
        and(
          eq(allianceCommandReceipts.actorId, input.actorId),
          eq(allianceCommandReceipts.commandId, input.commandId),
        ),
      );
    if (receipt) {
      if (receipt.fingerprint !== fingerprint)
        fail("IDEMPOTENCY_CONFLICT", "命令编号已用于其他操作");
      return receipt.result;
    }
    const actorName = await name(tx, input.actorId),
      a = command.action,
      now = input.now;
    let resultId: string | null = "allianceId" in a ? a.allianceId : null;
    if (a.kind === "create" || a.kind === "edit") {
      if (a.kind === "create") {
        if (await member(tx, input.actorId))
          fail("ALLIANCE_ALREADY_MEMBER", "请先离开当前联盟");
      } else await authorize(tx, input.actorId, a.allianceId, "edit");
      if (resultId !== "alliance-void"
        && (key(a.details.name) === RESERVED_VOID_ALLIANCE_NAME_KEY
          || key(a.details.tag) === RESERVED_VOID_ALLIANCE_TAG_KEY)) {
        fail("ALLIANCE_NAME_TAKEN", "联盟名称或标签已被使用");
      }
      const existing = await tx.select().from(alliances);
      if (
        existing.some(
          (v) =>
            v.id !== resultId &&
            (key(v.tag) === key(a.details.tag) ||
              key(v.name) === key(a.details.name)),
        )
      )
        fail("ALLIANCE_NAME_TAKEN", "联盟名称或标签已被使用");
      if (a.kind === "create") {
        resultId = randomUUID();
        await tx
          .insert(alliances)
          .values({
            id: resultId,
            name: a.details.name,
            tag: a.details.tag,
            color: "#9b4cde",
          });
        await tx
          .insert(allianceMembers)
          .values({ allianceId: resultId, playerId: input.actorId });
        await tx
          .insert(allianceOffices)
          .values({ playerId: input.actorId, role: "leader", joinedAt: now });
        await tx
          .insert(allianceGovernance)
          .values({
            allianceId: resultId,
            description: a.details.description,
            flag: a.details.flag,
            createdAt: now,
          });
        await tx
          .update(allianceRequests)
          .set({ status: "invalidated" })
          .where(
            and(
              eq(allianceRequests.playerId, input.actorId),
              eq(allianceRequests.status, "pending"),
            ),
          );
      } else {
        await tx
          .update(alliances)
          .set({ name: a.details.name, tag: a.details.tag })
          .where(eq(alliances.id, a.allianceId));
        await tx
          .insert(allianceGovernance)
          .values({
            allianceId: a.allianceId,
            description: a.details.description,
            flag: a.details.flag,
            legacy: true,
            capacityFloor: 49,
          })
          .onConflictDoUpdate({
            target: allianceGovernance.allianceId,
            set: { description: a.details.description, flag: a.details.flag },
          });
      }
      await event(
        tx,
        resultId!,
        input.actorId,
        `${actorName} ${a.kind === "create" ? "创建了联盟" : "更新了联盟资料"} ${a.details.name}。`,
        now,
      );
    } else if (a.kind === "apply" || a.kind === "invite") {
      const alliance = await requireAlliance(tx, a.allianceId),
        playerId = a.kind === "apply" ? input.actorId : a.playerId;
      if (a.kind === "invite")
        await authorize(tx, input.actorId, a.allianceId, "recruit");
      if (await member(tx, playerId))
        fail("ALLIANCE_ALREADY_MEMBER", "该玩家已经加入联盟");
      const playerName = await name(tx, playerId),
        kind = a.kind === "apply" ? "application" : "invitation";
      const [pending] = await tx
        .select()
        .from(allianceRequests)
        .where(
          and(
            eq(allianceRequests.allianceId, a.allianceId),
            eq(allianceRequests.playerId, playerId),
            eq(allianceRequests.status, "pending"),
          ),
        );
      if (pending) fail("ALLIANCE_REQUEST_EXISTS", "已有待处理的申请或邀请");
      await tx
        .insert(allianceRequests)
        .values({
          id: randomUUID(),
          kind,
          allianceId: a.allianceId,
          playerId,
          actorId: input.actorId,
          createdAt: now,
        });
      await event(
        tx,
        a.allianceId,
        input.actorId,
        a.kind === "apply"
          ? `${playerName} 申请加入 ${alliance.name}。`
          : `${actorName} 邀请 ${playerName} 加入 ${alliance.name}。`,
        now,
        [playerId],
      );
    } else if (a.kind === "request") {
      const [r] = await tx
        .select()
        .from(allianceRequests)
        .where(eq(allianceRequests.id, a.requestId));
      if (!r || r.status !== "pending")
        fail("ALLIANCE_REQUEST_GONE", "请求已处理或失效");
      resultId = r!.allianceId;
      const me = await member(tx, input.actorId),
        permissions = alliancePermissions(me?.role ?? null),
        incomingAlliance = me?.allianceId === r!.targetAllianceId;
      const canRespond =
        r!.kind === "application"
          ? me?.allianceId === r!.allianceId && permissions.recruit
          : r!.kind === "invitation"
            ? r!.playerId === input.actorId
            : incomingAlliance && permissions.diplomacy;
      const canWithdraw =
        r!.kind === "application"
          ? r!.playerId === input.actorId
          : me?.allianceId === r!.allianceId &&
            (r!.kind === "invitation"
              ? permissions.recruit
              : permissions.diplomacy);
      if (a.decision === "withdraw" ? !canWithdraw : !canRespond)
        fail("ALLIANCE_FORBIDDEN", "你不能处理该方向的请求", 403);
      if (a.decision === "accept") {
        if (r!.playerId)
          await join(tx, r!.allianceId, r!.playerId, input.actorId, now);
        else {
          await requireAlliance(tx, r!.allianceId);
          await requireAlliance(tx, r!.targetAllianceId!);
          await setRelation(
            tx,
            r!.allianceId,
            r!.targetAllianceId!,
            r!.kind === "friendship" ? "friendly" : "neutral",
          );
        }
      }
      await tx
        .update(allianceRequests)
        .set({
          status:
            a.decision === "accept"
              ? "accepted"
              : a.decision === "reject"
                ? "rejected"
                : "withdrawn",
        })
        .where(eq(allianceRequests.id, r!.id));
      const body = `${actorName} ${{ accept: "接受", reject: "拒绝", withdraw: "撤回" }[a.decision]}了${{ application: "入盟申请", invitation: "入盟邀请", friendship: "不侵犯条约", peace: "休战请求" }[r!.kind] ?? "请求"}。`;
      await event(
        tx,
        r!.allianceId,
        input.actorId,
        body,
        now,
        r!.playerId ? [r!.playerId] : [],
      );
      if (r!.targetAllianceId)
        await event(tx, r!.targetAllianceId, input.actorId, body, now);
    } else if (a.kind === "member" || a.kind === "leave") {
      const me = await authorize(tx, input.actorId, a.allianceId),
        targetId = a.kind === "leave" ? input.actorId : a.playerId,
        target = await member(tx, targetId);
      if (!target || target.allianceId !== a.allianceId)
        fail("ALLIANCE_MEMBER_GONE", "成员已不属于此联盟");
      if (a.kind === "leave" && me.role === "leader")
        fail("ALLIANCE_LEADER_REQUIRED", "首领请先移交职位，或确认删除联盟");
      if (
        a.kind === "member" &&
        !canManageAllianceMember(
          me.role,
          target!.role,
          a.action,
          targetId === input.actorId,
        )
      )
        fail("ALLIANCE_FORBIDDEN", "不能管理自己、同级或上级成员", 403);
      if (a.kind === "leave" || a.action === "kick") {
        await tx
          .delete(allianceMembers)
          .where(eq(allianceMembers.playerId, targetId));
        await retreatAfterAllianceDissolution(tx, [targetId], now);
      } else if (a.action === "transfer") {
        // A senior officer taking over swaps offices with the current leader:
        // keep the senior-officer slot (and capacity) in the same transaction.
        // Preserve the legacy direct-transfer behavior for lower ranks.
        const formerLeaderRole = target!.role === "seniorOfficer" ? "seniorOfficer" : "member";
        await tx
          .insert(allianceOffices)
          .values({ playerId: input.actorId, role: formerLeaderRole })
          .onConflictDoUpdate({
            target: allianceOffices.playerId,
            set: { role: formerLeaderRole },
          });
        await tx
          .insert(allianceOffices)
          .values({ playerId: targetId, role: "leader" })
          .onConflictDoUpdate({
            target: allianceOffices.playerId,
            set: { role: "leader" },
          });
      } else {
        const role =
          ALLIANCE_ROLES[
            ALLIANCE_ROLES.indexOf(target!.role) +
              (a.action === "promote" ? 1 : -1)
          ]!;
        await tx
          .insert(allianceOffices)
          .values({ playerId: targetId, role })
          .onConflictDoUpdate({
            target: allianceOffices.playerId,
            set: { role },
          });
      }
      await checkCapacity(tx, a.allianceId);
      const action =
        a.kind === "leave"
          ? "离开联盟"
          : {
              kick: "踢除",
              promote: "提拔",
              demote: "降职",
              transfer: "移交首领",
            }[a.action];
      await event(
        tx,
        a.allianceId,
        input.actorId,
        `${actorName}：${action} ${await name(tx, targetId)}。`,
        now,
        [targetId],
      );
      if(a.kind==='leave'||a.action==='kick')await clearDepartedAllianceInbox(tx,targetId,a.allianceId,now);
    } else if (a.kind === "dissolve") {
      await authorize(tx, input.actorId, a.allianceId, "dissolve");
      const alliance = await requireAlliance(tx, a.allianceId);
      if (a.confirmation !== alliance.name)
        fail("ALLIANCE_CONFIRMATION", "请输入完整联盟名称确认删除");
      const formerMembers=await tx.select({playerId:allianceMembers.playerId}).from(allianceMembers).where(eq(allianceMembers.allianceId,a.allianceId));
      await event(
        tx,
        a.allianceId,
        input.actorId,
        `${actorName} 解散了 ${alliance.name}。`,
        now,
      );
      // Keep a historical alliance row for season foreign keys, but remove its live identity.
      await tx
        .delete(allianceMembers)
        .where(eq(allianceMembers.allianceId, a.allianceId));
      await tx
        .delete(allianceRelations)
        .where(
          sql`${allianceRelations.fromAllianceId}=${a.allianceId} or ${allianceRelations.toAllianceId}=${a.allianceId}`,
        );
      await tx
        .update(allianceRequests)
        .set({ status: "invalidated" })
        .where(
          sql`${allianceRequests.allianceId}=${a.allianceId} or ${allianceRequests.targetAllianceId}=${a.allianceId}`,
        );
      await tx
        .update(allianceGovernance)
        .set({ flag: "dissolved" })
        .where(eq(allianceGovernance.allianceId, a.allianceId));
      resultId = null;
      await retreatAfterAllianceDissolution(tx,formerMembers.map(m=>m.playerId),now);
      for(const m of formerMembers)await clearDepartedAllianceInbox(tx,m.playerId,a.allianceId,now);
    } else if (a.kind === "diplomacy") {
      await authorize(tx, input.actorId, a.allianceId, "diplomacy");
      const target = await requireAlliance(tx, a.targetId);
      if (a.allianceId === a.targetId)
        fail("ALLIANCE_SELF_RELATION", "不能对自己的联盟提出外交操作");
      const [r] = await tx
        .select()
        .from(allianceRelations)
        .where(
          and(
            eq(allianceRelations.fromAllianceId, a.allianceId),
            eq(allianceRelations.toAllianceId, a.targetId),
          ),
        );
      if (a.action === "war" || a.action === "break") {
        if (a.action === "break" && r?.relation !== "friendly")
          fail("ALLIANCE_RELATION_CHANGED", "当前不存在不侵犯条约");
        await setRelation(
          tx,
          a.allianceId,
          a.targetId,
          a.action === "war" ? "hostile" : "neutral",
        );
        // Breaking a friendly pact or declaring war can invalidate fleets
        // stationed in the former partner's territory.  Preserve their
        // current actions when joining, but immediately recall only the
        // now-illegal external stationing/relay orders.
        const affected = await tx
          .select({ playerId: allianceMembers.playerId })
          .from(allianceMembers)
          .where(inArray(allianceMembers.allianceId, [a.allianceId, a.targetId]));
        await retreatAfterAllianceDissolution(
          tx,
          affected.map((m) => m.playerId),
          now,
        );
      } else {
        if (
          (a.action === "peace" && r?.relation !== "hostile") ||
          (a.action === "friendship" && r?.relation === "friendly")
        )
          fail("ALLIANCE_RELATION_CHANGED", "当前外交状态不支持此请求");
        const pending = await tx
          .select()
          .from(allianceRequests)
          .where(
            sql`${allianceRequests.status}='pending' and ((${allianceRequests.allianceId}=${a.allianceId} and ${allianceRequests.targetAllianceId}=${a.targetId}) or (${allianceRequests.allianceId}=${a.targetId} and ${allianceRequests.targetAllianceId}=${a.allianceId}))`,
          );
        if (pending.length)
          fail("ALLIANCE_REQUEST_EXISTS", "双方已有待处理的外交请求");
        await tx
          .insert(allianceRequests)
          .values({
            id: randomUUID(),
            kind: a.action === "peace" ? "peace" : "friendship",
            allianceId: a.allianceId,
            targetAllianceId: a.targetId,
            actorId: input.actorId,
            createdAt: now,
          });
      }
      const body = `${actorName} 向 ${target.name} ${{ war: "宣战", break: "解除不侵犯条约", peace: "提出休战", friendship: "提出不侵犯条约" }[a.action]}。`;
      await event(tx, a.allianceId, input.actorId, body, now);
      await event(tx, a.targetId, input.actorId, body, now);
    } else if (a.kind === "message") {
      const sender = await authorize(tx, input.actorId, a.allianceId);
      if (sender.role !== 'leader' && sender.role !== 'seniorOfficer')
        fail('ALLIANCE_FORBIDDEN', '只有首领和高级军官可以发送联盟通信', 403);
      await event(
        tx,
        a.allianceId,
        input.actorId,
        `${actorName}\n${a.body}`,
        now,
        [],
        a.title,
        "leadership",
      );
    }
    const result = { allianceId: resultId };
    await tx
      .insert(allianceCommandReceipts)
      .values({
        actorId: input.actorId,
        commandId: input.commandId,
        fingerprint,
        result,
        createdAt: now,
      });
    return result;
  });
}

export async function readAllianceCenter(database: Database, viewerId: string) {
  return database.orm.transaction(
    async (tx) => {
      const me = await member(tx, viewerId),
        permissions = alliancePermissions(me?.role ?? null);
      const all = await tx
        .select()
        .from(alliances)
        .orderBy(asc(alliances.name));
      const gs = await tx.select().from(allianceGovernance),
        offices = await tx.select().from(allianceOffices);
      const memberships = await tx.select().from(allianceMembers),
        ps = await tx
          .select({
            id: players.id,
            name: players.name,
            level: players.commanderLevel,
          })
          .from(players);
      const relations = me
        ? await tx
            .select()
            .from(allianceRelations)
            .where(eq(allianceRelations.fromAllianceId, me.allianceId))
        : [];
      const visible = all.filter(
        (a) => gs.find((g) => g.allianceId === a.id)?.flag !== "dissolved",
      );
      const requests = await tx
        .select()
        .from(allianceRequests)
        .where(eq(allianceRequests.status, "pending"))
        .orderBy(desc(allianceRequests.createdAt));
      const events = me
        ? await tx
            .select()
            .from(allianceEvents)
            .where(
              and(
                eq(allianceEvents.allianceId, me.allianceId),
                sql`exists(select 1 from report_participants rp where rp.report_id=${allianceEvents.id} and rp.player_id=${viewerId})`,
              ),
            )
            .orderBy(desc(allianceEvents.createdAt))
            .limit(200)
        : [];
      return AllianceCenterSchema.parse({
        viewerId,
        myAllianceId: me?.allianceId ?? null,
        myRole: me?.role ?? null,
        permissions,
        alliances: visible.map((a) => {
          const g = gs.find((g) => g.allianceId === a.id),
            ms = memberships.filter((m) => m.allianceId === a.id),
            leader = ms.find(
              (m) =>
                offices.find((o) => o.playerId === m.playerId)?.role ===
                "leader",
            ),
            senior = ms.filter(
              (m) =>
                offices.find((o) => o.playerId === m.playerId)?.role ===
                "seniorOfficer",
            ).length;
          return {
            ...a,
            description: g?.description ?? "",
            flag: g?.flag ?? "star",
            legacy: g?.legacy ?? true,
            leaderId: leader?.playerId ?? null,
            leaderName: ps.find((p) => p.id === leader?.playerId)?.name ?? "",
            memberCount: ms.length,
            capacity: allianceCapacity(senior, g?.capacityFloor ?? 49),
            seniorOfficers: senior,
            relation:
              a.id === me?.allianceId
                ? "own"
                : (relations.find((r) => r.toAllianceId === a.id)?.relation ??
                  "neutral"),
          };
        }),
        members: memberships
          .filter((m) => m.allianceId === me?.allianceId)
          .map((m) => {
            const o = offices.find((o) => o.playerId === m.playerId),
              p = ps.find((p) => p.id === m.playerId);
            return {
              playerId: m.playerId,
              name: p?.name ?? "",
              level: p?.level ?? 1,
              role: o?.role ?? "member",
              joinedAt: o?.joinedAt.toISOString() ?? "",
            };
          })
          .sort(
            (a, b) =>
              ALLIANCE_ROLES.indexOf(b.role as AllianceRole) -
                ALLIANCE_ROLES.indexOf(a.role as AllianceRole) ||
              a.name.localeCompare(b.name),
          ),
        requests: requests
          .filter(
            (r) =>
              r.playerId === viewerId ||
              ((r.allianceId === me?.allianceId ||
                r.targetAllianceId === me?.allianceId) &&
                (r.playerId ? permissions.recruit : permissions.diplomacy)),
          )
          .map((r) => {
            const outgoing =
              r.kind === "application"
                ? r.playerId === viewerId
                : r.allianceId === me?.allianceId;
            const incoming =
              r.kind === "application"
                ? me?.allianceId === r.allianceId && permissions.recruit
                : r.kind === "invitation"
                  ? r.playerId === viewerId
                  : me?.allianceId === r.targetAllianceId &&
                    permissions.diplomacy;
            return {
              ...r,
              createdAt: r.createdAt.toISOString(),
              outgoing,
              label: r.playerId
                ? (ps.find((p) => p.id === r.playerId)?.name ?? "")
                : (all.find(
                    (a) =>
                      a.id === (outgoing ? r.targetAllianceId : r.allianceId),
                  )?.name ?? ""),
              canAccept: incoming,
              canReject: incoming,
              canWithdraw: outgoing,
            };
          }),
        events: events.map((e) => ({
          ...e,
          createdAt: e.createdAt.toISOString(),
        })),
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
