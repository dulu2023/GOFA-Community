import {
  CarrierUpgradeRequestSchema,
  CarrierUpgradeResultSchema,
  FleetLoadoutBatchRequestSchema,
  FleetLoadoutMultiPreviewRequestSchema,
  FleetLoadoutMultiPreviewResultSchema,
  FleetLoadoutMultiRequestSchema,
  FleetLoadoutMultiResultSchema,
  FleetLoadoutSnapshotSchema,
  FleetLoadoutTransferRequestSchema,
  FleetOrderRequestSchema,
  FleetDispatchBatchRequestSchema,
  FleetDispatchBatchAckSchema,
  FleetDispatchBatchSchema,
  FleetOrderSchema,
  FleetRecallRequestSchema,
  FleetDispatchCandidatesSchema,
  FleetGroupMutationRequestSchema,
  FleetGroupSchema,
  FleetGroupMembershipRequestSchema,
  FleetGroupMembershipBatchRequestSchema,
  FleetGroupMembershipResultSchema,
  FleetSchema,
  FleetAvoidCombatRequestSchema,
  FleetRetireRequestSchema,
  FleetRetireReceiptSchema,
  TravelPlanSchema
} from "@gofa/contracts";
import { carrierRules } from "@gofa/content/carrier-rules";
import { travelRules } from "@gofa/content/travel-rules";
import type { Database } from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import { startCommandAudit, type AuditLogger } from "../observability.js";
import type { ReadRequestCoalescer } from "../read-request-coalescer.js";
import {
  applyFleetLoadoutBatch,
  applyFleetLoadoutMultiBatch,
  CarrierUpgradeCommandError,
  createFleetDispatchBatch,
  createFleetOrder,
  deleteFleetGroup,
  retireFleet,
  FleetCommandError,
  FleetLoadoutCommandError,
  FleetLoadoutMultiCommandError,
  listFleetGroups,
  previewFleetTravel,
  readFleetDispatchCandidates,
  readFleetLoadout,
  readFleetLoadouts,
  fleetLoadoutRevisionForSnapshot,
  readPlayerFleetPage,
  readPlayerFleets,
  recallFleetOrder,
  recallFleetDispatchBatch,
  findFleetDispatchBatchForOrder,
  saveFleetGroup,
  setFleetGroupMembership,
  setFleetGroupMemberships,
  transferFleetLoadoutAsset,
  setFleetAvoidCombat,
  readPlayerFleetAvoidance,
  upgradeCarrier
} from "../application/fleet-service.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  auditLogger: AuditLogger;
  readRequestCoalescer: ReadRequestCoalescer;
};

function bodyString(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return "unknown";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function encodeFleetPageCursor(cursor: { createdAt: Date | null; id: string }): string {
  return Buffer.from(JSON.stringify([
    cursor.createdAt?.toISOString() ?? null,
    cursor.id
  ]), "utf8").toString("base64url");
}

function decodeFleetPageCursor(value: string): { createdAt: Date | null; id: string } | null {
  if (value.length < 1 || value.length > 1_024) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2 || typeof decoded[1] !== "string" || decoded[1].length < 1) {
      return null;
    }
    if (decoded[0] === null) return { createdAt: null, id: decoded[1] };
    if (typeof decoded[0] !== "string") return null;
    const createdAt = new Date(decoded[0]);
    return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: decoded[1] };
  } catch {
    return null;
  }
}

async function requirePlayerId(
  request: FastifyRequest,
  reply: FastifyReply,
  options: RouteOptions
): Promise<string | null> {
  const playerId = await resolvePlayerId(request, options);
  if (!playerId) {
    void reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    return null;
  }
  return playerId;
}

export function registerFleetRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post<{Params:{fleetId:string}}>("/api/fleets/:fleetId/retire",async(request,reply)=>{
    const actorId=await requirePlayerId(request,reply,options);
    if(!actorId)return reply;
    const audit=startCommandAudit(options.auditLogger,{requestId:String(request.id),actorId,commandType:'fleet.retire',entityId:request.params.fleetId,idempotencyKey:bodyString(request.body,'idempotencyKey'),ruleVersion:'fleet-retired-1'});
    const parsed=FleetRetireRequestSchema.safeParse(request.body);
    if(!parsed.success){audit.finish('rejected:INVALID_REQUEST');return reply.code(400).send({code:'INVALID_REQUEST',message:'请确认航母和载荷删除清单'});}
    try{
      const result=await retireFleet(options.db,{actorId,fleetId:request.params.fleetId,request:parsed.data,now:options.now()});
      audit.finish('accepted');return FleetRetireReceiptSchema.parse(result);
    }catch(cause){
      if(cause instanceof FleetCommandError){audit.finish(`rejected:${cause.code}`);return reply.code(cause.statusCode).send({code:cause.code,message:cause.message});}
      audit.finish('failed:unknown');throw cause;
    }
  });
  app.get("/api/fleet-avoidance",async(request,reply)=>{
    const actorId=await requirePlayerId(request,reply,options);
    if(!actorId)return reply;
    return options.readRequestCoalescer.run(
      JSON.stringify(["fleet-avoidance", actorId]),
      async () => readPlayerFleetAvoidance(options.db,actorId)
    );
  });
  app.post<{Params:{fleetId:string}}>("/api/fleets/:fleetId/avoid-combat",async(request,reply)=>{
    const actorId=await requirePlayerId(request,reply,options);
    if(!actorId)return reply;
    const parsed=FleetAvoidCombatRequestSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({code:"INVALID_REQUEST",message:"避战配置无效"});
    try{return await setFleetAvoidCombat(options.db,{actorId,fleetId:request.params.fleetId,...parsed.data});}
    catch(cause){
      if(cause instanceof FleetLoadoutCommandError)return reply.code(cause.statusCode).send({code:cause.code,message:cause.message});
      throw cause;
    }
  });
  app.get<{ Querystring: { status?: string; limit?: string } }>("/api/fleets", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const status = request.query.status;
    if (status !== undefined && status !== "idle" && status !== "traveling") {
      return reply.code(400).send({ code: "INVALID_STATUS", message: "Invalid fleet status" });
    }
    const requestedPageSize = headerString(request.headers["x-gofa-fleet-page-size"]);
    if (requestedPageSize !== undefined) {
      const pageSize = Number(requestedPageSize);
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1_000) {
        return reply.code(400).send({ code: "INVALID_PAGE_SIZE", message: "Invalid fleet page size" });
      }
      const encodedCursor = headerString(request.headers["x-gofa-fleet-page-cursor"]);
      const cursor = encodedCursor === undefined ? undefined : decodeFleetPageCursor(encodedCursor);
      if (encodedCursor !== undefined && cursor === null) {
        return reply.code(400).send({ code: "INVALID_CURSOR", message: "Invalid fleet page cursor" });
      }
      return options.readRequestCoalescer.run(
        JSON.stringify(["fleets-page", actorId, status ?? null, pageSize, encodedCursor ?? null]),
        async () => {
          const page = await readPlayerFleetPage(options.db, {
            playerId: actorId,
            status,
            pageSize,
            ...(cursor ? { cursor } : {})
          });
          return {
            items: FleetSchema.array().parse(page.items),
            nextCursor: page.nextCursor ? encodeFleetPageCursor(page.nextCursor) : null
          };
        }
      );
    }
    const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
      return reply.code(400).send({ code: "INVALID_LIMIT", message: "Invalid limit" });
    }
    return options.readRequestCoalescer.run(
      JSON.stringify(["fleets", actorId, status ?? null, limit ?? null]),
      async () => FleetSchema.array().parse(await readPlayerFleets(options.db, {
        playerId: actorId,
        status,
        limit
      }))
    );
  });

  app.get("/api/fleet-groups", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    return options.readRequestCoalescer.run(
      JSON.stringify(["fleet-groups", actorId]),
      async () => FleetGroupSchema.array().parse(await listFleetGroups(options.db, actorId))
    );
  });

  app.put('/api/fleet-group-memberships',async(request,reply)=>{
    const actorId=await requirePlayerId(request,reply,options);if(!actorId)return reply;
    const parsed=FleetGroupMembershipBatchRequestSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({code:'INVALID_REQUEST',message:'舰队群资料无效'});
    try{return FleetGroupMembershipResultSchema.array().parse(await setFleetGroupMemberships(options.db,{actorId,...parsed.data}));}
    catch(cause){if(cause instanceof FleetCommandError)return reply.code(cause.statusCode).send({code:cause.code,message:cause.message});throw cause;}
  });

  app.put<{Params:{fleetId:string}}>("/api/fleets/:fleetId/group",async(request,reply)=>{
    const actorId=await requirePlayerId(request,reply,options);if(!actorId)return reply;
    const parsed=FleetGroupMembershipRequestSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({code:'INVALID_REQUEST',message:'舰队群资料无效'});
    try{return FleetGroupMembershipResultSchema.parse(await setFleetGroupMembership(options.db,{actorId,fleetId:request.params.fleetId,...parsed.data}));}
    catch(cause){if(cause instanceof FleetCommandError)return reply.code(cause.statusCode).send({code:cause.code,message:cause.message});throw cause;}
  });

  app.post("/api/fleet-groups", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const parsed = FleetGroupMutationRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "舰队群资料无效" });
    try {
      return FleetGroupSchema.parse(await saveFleetGroup(options.db, { actorId, ...parsed.data }));
    } catch (cause) {
      if (cause instanceof FleetCommandError) {
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      throw cause;
    }
  });

  app.put<{ Params: { groupId: string } }>("/api/fleet-groups/:groupId", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const parsed = FleetGroupMutationRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "舰队群资料无效" });
    try {
      return FleetGroupSchema.parse(await saveFleetGroup(options.db, {
        actorId, groupId: request.params.groupId, ...parsed.data
      }));
    } catch (cause) {
      if (cause instanceof FleetCommandError) {
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      throw cause;
    }
  });

  app.delete<{ Params: { groupId: string } }>("/api/fleet-groups/:groupId", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    try {
      await deleteFleetGroup(options.db, { actorId, groupId: request.params.groupId });
      return reply.code(204).send();
    } catch (cause) {
      if (cause instanceof FleetCommandError) {
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      throw cause;
    }
  });

  app.get<{ Querystring: { targetPlanetId?: string; kind?: string } }>(
    "/api/fleet-dispatch-candidates",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const { targetPlanetId, kind } = request.query;
      if (!targetPlanetId || !["attack", "transfer", "station", "transport"].includes(kind ?? "")) {
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "Target and order kind are required" });
      }
      return FleetDispatchCandidatesSchema.parse(await readFleetDispatchCandidates(options.db, {
        playerId: actorId,
        targetPlanetId,
        kind: kind as "attack" | "transfer" | "station" | "transport"
      }));
    }
  );

  app.get<{ Params: { fleetId: string } }>(
    "/api/fleets/:fleetId/loadout",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      try {
        return FleetLoadoutSnapshotSchema.parse(await readFleetLoadout(options.db, {
          actorId,
          fleetId: request.params.fleetId,
          readAt: options.now()
        }));
      } catch (cause) {
        if (cause instanceof FleetLoadoutCommandError) {
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        throw cause;
      }
    }
  );

  app.post("/api/fleet-loadouts/preview", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const parsed = FleetLoadoutMultiPreviewRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "请选择要统一装配的航母" });
    }
    try {
      const snapshots = FleetLoadoutSnapshotSchema.array().parse(await readFleetLoadouts(options.db, {
        actorId,
        fleetIds: parsed.data.fleetIds,
        readAt: options.now()
      }));
      return snapshots.map(({ loadoutRevision: _loadoutRevision, ...snapshot }) => snapshot);
    } catch (cause) {
      if (cause instanceof FleetLoadoutCommandError) {
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      throw cause;
    }
  });

  app.post("/api/fleet-loadouts/preview-v2", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const parsed = FleetLoadoutMultiPreviewRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "请选择要统一装配的航母" });
    }
    try {
      const snapshots = await readFleetLoadouts(options.db, {
        actorId,
        fleetIds: parsed.data.fleetIds,
        readAt: options.now()
      });
      return FleetLoadoutMultiPreviewResultSchema.parse({
        version: "fleet-multi-loadout-preview-2",
        snapshots,
        loadoutRevisions: Object.fromEntries(snapshots.map(snapshot => [
          snapshot.fleet.id,
          fleetLoadoutRevisionForSnapshot(snapshot)
        ]))
      });
    } catch (cause) {
      if (cause instanceof FleetLoadoutCommandError) {
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      throw cause;
    }
  });

  app.post("/api/fleet-loadouts/batch", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "fleet.loadout.multi",
      entityId: "multi",
      idempotencyKey: bodyString(request.body, "idempotencyKey"),
      ruleVersion: "fleet-multi-loadout-1"
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    const parsed = FleetLoadoutMultiRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "统一装配参数无效" });
    }
    try {
      const result = await applyFleetLoadoutMultiBatch(options.db, {
        actorId,
        request: parsed.data,
        submittedAt: options.now()
      });
      audit.finish("accepted");
      return FleetLoadoutMultiResultSchema.parse(result);
    } catch (cause) {
      if (cause instanceof FleetLoadoutMultiCommandError) {
        audit.finish("rejected:FLEET_MULTI_LOADOUT_REJECTED");
        return reply.code(cause.statusCode).send({
          code: cause.code,
          message: cause.message,
          issues: cause.issues
        });
      }
      if (cause instanceof FleetLoadoutCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  });

  app.post<{ Params: { fleetId: string } }>(
    "/api/fleets/:fleetId/loadout-batch",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id), actorId: actorId ?? "anonymous", commandType: "fleet.loadout.batch",
        entityId: request.params.fleetId, idempotencyKey: bodyString(request.body, "idempotencyKey"), ruleVersion: "fleet-loadout-1"
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      const parsed = FleetLoadoutBatchRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid fleet loadout batch" });
      }
      try {
        const snapshot = await applyFleetLoadoutBatch(options.db, {
          actorId, fleetId: request.params.fleetId, request: parsed.data, submittedAt: options.now()
        });
        audit.finish("accepted");
        return reply.send(FleetLoadoutSnapshotSchema.parse(snapshot));
      } catch (cause) {
        if (cause instanceof FleetLoadoutCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.post<{ Params: { fleetId: string } }>(
    "/api/fleets/:fleetId/loadout-transfers",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "fleet.loadout.transfer",
        entityId: request.params.fleetId,
        idempotencyKey: bodyString(request.body, "idempotencyKey"),
        ruleVersion: "fleet-loadout-1"
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      const parsed = FleetLoadoutTransferRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid fleet loadout transfer" });
      }
      try {
        const snapshot = await transferFleetLoadoutAsset(options.db, {
          actorId,
          fleetId: request.params.fleetId,
          request: parsed.data,
          submittedAt: options.now()
        });
        audit.finish("accepted");
        return reply.send(FleetLoadoutSnapshotSchema.parse(snapshot));
      } catch (cause) {
        if (cause instanceof FleetLoadoutCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.post<{ Params: { fleetId: string } }>(
    "/api/fleets/:fleetId/carrier-upgrades",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "fleet.carrier.upgrade",
        entityId: request.params.fleetId,
        idempotencyKey: bodyString(request.body, "idempotencyKey"),
        ruleVersion: carrierRules.ruleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      const parsed = CarrierUpgradeRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({
          code: "INVALID_REQUEST",
          message: "Invalid carrier upgrade"
        });
      }
      try {
        const result = await upgradeCarrier(options.db, {
          actorId,
          fleetId: request.params.fleetId,
          request: parsed.data,
          submittedAt: options.now()
        });
        audit.finish("accepted");
        return reply.send(CarrierUpgradeResultSchema.parse(result));
      } catch (cause) {
        if (cause instanceof CarrierUpgradeCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );

  app.get<{ Querystring: { fleetId?: string; targetPlanetId?: string; kind?: string } }>(
    "/api/fleet-route-preview",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const { fleetId, targetPlanetId, kind } = request.query;
      if (!fleetId || !targetPlanetId || ![
        "attack", "transfer", "station", "transport"
      ].includes(kind ?? "")) {
        return reply.code(400).send({
          code: "INVALID_REQUEST",
          message: "Fleet, target, and order kind are required"
        });
      }
      try {
        return TravelPlanSchema.parse(await previewFleetTravel(options.db, {
          actorId,
          fleetId,
          targetPlanetId,
          kind: kind as "attack" | "transfer" | "station" | "transport"
        }));
      } catch (cause) {
        if (cause instanceof FleetCommandError) {
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        throw cause;
      }
    }
  );

  app.post("/api/fleet-orders", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "fleet.dispatch",
      entityId: bodyString(request.body, "fleetId"),
      idempotencyKey: bodyString(request.body, "idempotencyKey"),
      ruleVersion: travelRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    const parsed = FleetOrderRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid fleet order" });
    }

    try {
      const result = await createFleetOrder(options.db, {
        actorId,
        request: parsed.data,
        submittedAt: options.now(),
        onTiming: timing => {
          if (timing.totalMs >= 1000) {
            process.stdout.write(`${JSON.stringify({ type: "fleet.dispatch.single.performance", ...timing })}\n`);
          }
        }
      });
      audit.finish(result.replayed ? "replayed" : "accepted");
      return reply.code(result.replayed ? 200 : 201).send(result.order);
    } catch (cause) {
      if (cause instanceof FleetCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return reply.code(cause.statusCode).send({
          code: cause.code,
          message: cause.message,
          ...cause.details
        });
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  });

  app.post("/api/fleet-order-batches", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "fleet.dispatch.batch",
      entityId: "fleet-batch",
      idempotencyKey: bodyString(request.body, "idempotencyKey"),
      ruleVersion: travelRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    const parsed = FleetDispatchBatchRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: '舰队派遣资料无效，请重新选择舰队后重试' });
    }
    try {
      const result = await createFleetDispatchBatch(options.db, {
        actorId,
        orders: parsed.data.orders,
        syncMode: parsed.data.syncMode,
        idempotencyKey: parsed.data.idempotencyKey,
        submittedAt: options.now(),
        onTiming: timing => {
          if (timing.transactionWorkMs >= 1000) {
            process.stdout.write(`${JSON.stringify({ type: "fleet.dispatch.performance", ...timing })}\n`);
          }
        }
      });
      audit.finish(result.replayed ? "replayed" : "accepted");
      const statusCode = result.replayed ? 200 : 201;
      if ((request.query as { summary?: unknown } | undefined)?.summary === "1") {
        const dueAtMs = result.orders.reduce(
          (maximum, order) => Math.max(maximum, Date.parse(order.dueAt)),
          0
        );
        return reply.code(statusCode).send(FleetDispatchBatchAckSchema.parse({
          batchId: result.batch.id,
          accepted: result.orders.length,
          dueAt: new Date(dueAtMs).toISOString()
        }));
      }
      return reply.code(statusCode).send({
        batch: FleetDispatchBatchSchema.parse(result.batch),
        orders: FleetOrderSchema.array().parse(result.orders)
      });
    } catch (cause) {
      if (cause instanceof FleetCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return reply.code(cause.statusCode).send({
          code: cause.code,
          message: cause.message,
          ...cause.details
        });
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  });

  app.post<{ Params: { orderId: string } }>(
    "/api/fleet-orders/:orderId/recall",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      const audit = startCommandAudit(options.auditLogger, {
        requestId: String(request.id),
        actorId: actorId ?? "anonymous",
        commandType: "fleet.recall",
        entityId: request.params.orderId,
        idempotencyKey: bodyString(request.body, "idempotencyKey"),
        ruleVersion: travelRules.ruleVersion
      });
      if (!actorId) {
        audit.finish("rejected:AUTH_REQUIRED");
        return reply;
      }
      const parsed = FleetRecallRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        audit.finish("rejected:INVALID_REQUEST");
        return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid fleet recall" });
      }

      try {
        const batchId = await findFleetDispatchBatchForOrder(options.db, request.params.orderId);
        if (batchId) {
          const result = await recallFleetDispatchBatch(options.db, {actorId, batchId, idempotencyKey: parsed.data.idempotencyKey, recalledAt: options.now()});
          audit.finish("accepted");
          return reply.code(201).send(FleetOrderSchema.parse(result.orders[0]));
        }
        const result = await recallFleetOrder(options.db, {
          actorId,
          orderId: request.params.orderId,
          idempotencyKey: parsed.data.idempotencyKey,
          recalledAt: options.now()
        });
        audit.finish(result.replayed ? "replayed" : "accepted");
        return reply.code(result.replayed ? 200 : 201).send(result.order);
      } catch (cause) {
        if (cause instanceof FleetCommandError) {
          audit.finish(`rejected:${cause.code}`);
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
        throw cause;
      }
    }
  );
  app.post<{ Params: { batchId: string } }>("/api/fleet-order-batches/:batchId/recall", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    const parsed = FleetRecallRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({code:"INVALID_REQUEST",message:"Invalid fleet batch recall"});
    try { return reply.code(201).send(await recallFleetDispatchBatch(options.db, {actorId, batchId:request.params.batchId, idempotencyKey:parsed.data.idempotencyKey, recalledAt:options.now()})); }
    catch(cause){ if(cause instanceof FleetCommandError)return reply.code(cause.statusCode).send({code:cause.code,message:cause.message}); throw cause; }
  });
}
