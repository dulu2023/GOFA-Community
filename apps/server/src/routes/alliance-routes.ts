import { AllianceCommandSchema, AlliancePlayerSchema,AllianceLogsSchema,AllianceLogReadSchema } from "@gofa/contracts";
import {
  executeAllianceCommand,
  readAllianceCenter,
  AllianceError,
  allianceMembers,
  allianceOffices,
  alliances,
  allianceGovernance,
  players,
  planets,
  reports,reportParticipants,
  allianceInboxVisibleTo,
  replayLegacyAllianceDetailsCommand,
  type Database,
} from "@gofa/persistence";
import { eq, and, sql, ilike, asc,desc,inArray,isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import {readPublicPlayerActivity} from "../player-activity.js";
import {listAllianceConversations,readAllianceConversation,sendAllianceConversation,markAllianceConversationRead,dissolveAllianceConversation,readHudAttention} from '@gofa/persistence';

export function registerAllianceRoutes(
  app: FastifyInstance,
  options: {
    db: Database;
    authMode: AuthMode;
    nodeEnv: string;
    now: () => Date;
  },
) {
  app.get('/api/hud-attention',async(request,reply)=>{reply.header('Cache-Control','no-store');const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});return readHudAttention(options.db,viewer);});
  app.post<{Params:{id:string}}>('/api/alliance-conversations/:id/dissolve',async(request,reply)=>{const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});try{return await dissolveAllianceConversation(options.db,viewer,request.params.id,options.now());}catch(e){if(e instanceof AllianceError)return reply.code(e.statusCode).send({code:e.code,message:e.message});throw e;}});
  app.get('/api/alliance-conversations',async(request,reply)=>{const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});return {conversations:await listAllianceConversations(options.db,viewer)};});
  app.get<{Params:{id:string}}>('/api/alliance-conversations/:id',async(request,reply)=>{const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});try{return await readAllianceConversation(options.db,viewer,request.params.id);}catch(e){if(e instanceof AllianceError)return reply.code(e.statusCode).send({code:e.code,message:e.message});throw e;}});
  app.post('/api/alliance-conversations',async(request,reply)=>{const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});try{return await sendAllianceConversation(options.db,viewer,request.body,options.now());}catch(e){if(e instanceof AllianceError)return reply.code(e.statusCode).send({code:e.code,message:e.message});throw e;}});
  app.post<{Params:{id:string}}>('/api/alliance-conversations/:id/read',async(request,reply)=>{const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED'});const body=request.body as {sequence?:number};try{return await markAllianceConversationRead(options.db,viewer,request.params.id,Number(body?.sequence??0));}catch(e){if(e instanceof AllianceError)return reply.code(e.statusCode).send({code:e.code,message:e.message});throw e;}});
  app.get('/api/alliance-logs',async(request,reply)=>{
    const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
    const rows=await options.db.orm.select({id:reports.id,payload:reports.payload,createdAt:reports.createdAt,allianceName:alliances.name}).from(reportParticipants).innerJoin(reports,eq(reports.id,reportParticipants.reportId)).leftJoin(alliances,sql`${alliances.id}=${reports.payload}->>'allianceId'`).where(and(isNull(reportParticipants.deletedAt),allianceInboxVisibleTo(viewer),eq(reportParticipants.playerId,viewer),eq(reports.category,'alliance'),sql`${reports.payload}->>'title'='Alliance Changelog' and ${reports.payload}->>'kind'='system'`)).orderBy(desc(reports.createdAt),desc(reports.id)).limit(500);
    reply.header('cache-control','no-store');return AllianceLogsSchema.parse({events:rows.map(r=>({id:r.id,allianceId:r.payload.allianceId,allianceName:r.allianceName??'',body:r.payload.body,createdAt:r.createdAt.toISOString()}))});
  });
  app.post('/api/alliance-log-read',async(request,reply)=>{
    const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
    const body=AllianceLogReadSchema.safeParse(request.body);if(!body.success)return reply.code(400).send({code:'INVALID_INPUT',message:'无效的日志编号'});
    if(body.data.ids.length)await options.db.orm.update(reportParticipants).set({readAt:options.now()}).where(and(eq(reportParticipants.playerId,viewer),inArray(reportParticipants.reportId,body.data.ids),isNull(reportParticipants.readAt),sql`exists(select 1 from reports r where r.id=${reportParticipants.reportId} and r.category='alliance' and r.payload->>'title'='Alliance Changelog')`));
    return {ok:true};
  });
  app.get<{ Querystring: { q?: string } }>(
    "/api/alliance-player-search",
    async (request, reply) => {
      const viewer = await resolvePlayerId(request, options);
      if (!viewer)
        return reply
          .code(401)
          .send({ code: "AUTH_REQUIRED", message: "需要登录" });
      const query = request.query.q?.trim().slice(0, 80);
      if (!query) return { players: [] };
      const found = await options.db.orm
        .select({
          id: players.id,
          name: players.name,
          allianceId: allianceMembers.allianceId,
        })
        .from(players)
        .leftJoin(allianceMembers, eq(allianceMembers.playerId, players.id))
        .where(ilike(players.name, `%${query.replace(/[\\%_]/g, "\\$&")}%`))
        .orderBy(asc(players.name), asc(players.id))
        .limit(50);
      reply.header("cache-control", "no-store");
      return { players: found };
    },
  );
  app.get("/api/alliance-center", async (request, reply) => {
    const viewer = await resolvePlayerId(request, options);
    if (!viewer)
      return reply
        .code(401)
        .send({ code: "AUTH_REQUIRED", message: "需要登录" });
    reply.header("cache-control", "no-store");
    return readAllianceCenter(options.db, viewer);
  });
  app.post("/api/alliance-commands", async (request, reply) => {
    const actorId = await resolvePlayerId(request, options);
    if (!actorId)
      return reply
        .code(401)
        .send({ code: "AUTH_REQUIRED", message: "需要登录" });
    const body = AllianceCommandSchema.safeParse(request.body);
    if (!body.success) {
      const receipt=await replayLegacyAllianceDetailsCommand(options.db,actorId,request.body);
      if(receipt)return receipt;
      return reply
        .code(400)
        .send({
          code: "ALLIANCE_INPUT_INVALID",
          message: "请检查名称、标签及输入内容（联盟缩写最多3个字符）",
        });
    }
    try {
      return await executeAllianceCommand(options.db, {
        actorId,
        ...body.data,
        now: options.now(),
      });
    } catch (error) {
      if (error instanceof AllianceError)
        return reply
          .code(error.statusCode)
          .send({ code: error.code, message: error.message });
      throw error;
    }
  });
  app.get<{ Params: { playerId: string } }>(
    "/api/alliance-player/:playerId",
    async (request, reply) => {
      const viewer = await resolvePlayerId(request, options);
      if (!viewer)
        return reply
          .code(401)
          .send({ code: "AUTH_REQUIRED", message: "需要登录" });
      return options.db.orm.transaction(
        async (tx) => {
          const [p] = await tx
            .select({
              id: players.id,
              name: players.name,
              species: players.species,
              level: players.commanderLevel,
            })
            .from(players)
            .where(eq(players.id, request.params.playerId));
          if (!p)
            return reply
              .code(404)
              .send({ code: "PLAYER_NOT_FOUND", message: "玩家不存在" });
          const memberships = await tx
            .select()
            .from(allianceMembers)
            .where(sql`${allianceMembers.playerId} in (${viewer},${p.id})`);
          const mine = memberships.find((m) => m.playerId === viewer),
            theirs = memberships.find((m) => m.playerId === p.id);
          const [a] = theirs
            ? await tx
                .select()
                .from(alliances)
                .where(eq(alliances.id, theirs.allianceId))
            : [];
          const [role] = await tx
            .select()
            .from(allianceOffices)
            .where(eq(allianceOffices.playerId, p.id));
          const canSeePlanets =
            viewer === p.id ||
            (!!mine && mine.allianceId === theirs?.allianceId);
          const owned = canSeePlanets
            ? await tx
                .select({
                  id: planets.id,
                  name: planets.name,
                  systemId: planets.systemId,
                  planetType: planets.planetType,
                })
                .from(planets)
                .where(eq(planets.ownerId, p.id))
            : [];
          reply.header("cache-control", "no-store");
          return AlliancePlayerSchema.parse({
            // The public alliance-profile contract calls this display field
            // `level`; the projection above aliases persistence commanderLevel
            // to that name. Keep it explicit for NPC and human profiles.
            player: { ...p, level: p.level, ...(await readPublicPlayerActivity({orm:tx},[p.id],options.now())).get(p.id) },
            alliance: a ? { id: a.id, name: a.name, tag: a.tag } : null,
            role: a ? (role?.role ?? "member") : null,
            canSeePlanets,
            planets: owned,
          });
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
  );
}
