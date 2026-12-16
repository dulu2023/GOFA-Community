import type { Database } from "@gofa/persistence";
import {battleReportContext,markReportRead,markReportsRead,readReportState,missionReportContext,deleteInboxReports} from '@gofa/persistence';
import { BattleReportSchema,MissionReportSchema, type ReportSummary } from "@gofa/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import { addBattleDisplayNames, listPlayerReports, readPlayerReport } from "../application/report-service.js";
import type { ReadRequestCoalescer } from "../read-request-coalescer.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  readRequestCoalescer: ReadRequestCoalescer;
};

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

export function registerReportRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post<{Body:{ids?:unknown}}>('/api/reports/delete',async(request,reply)=>{
    const playerId=await requirePlayerId(request,reply,options);if(!playerId)return reply;
    const ids=request.body?.ids;
    if(!Array.isArray(ids)||ids.length>1000||!ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=200))return reply.code(400).send({code:'INVALID_INPUT',message:'无效的信息编号'});
    return deleteInboxReports(options.db,playerId,ids);
  });
  app.get('/api/reports/read-state',async(request,reply)=>{
    const playerId=await requirePlayerId(request,reply,options);
    if(!playerId)return reply;
    return options.readRequestCoalescer.run(
      JSON.stringify(["reports-read-state", playerId]),
      async () => readReportState(options.db,playerId)
    );
  });
  app.post<{Body:{ids?:unknown}}>('/api/reports/read',async(request,reply)=>{
    const playerId=await requirePlayerId(request,reply,options);if(!playerId)return reply;
    const ids=request.body?.ids;
    if(!Array.isArray(ids)||ids.length>1000||!ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=200))return reply.code(400).send({code:'INVALID_INPUT',message:'无效的信息编号'});
    return markReportsRead(options.db,playerId,ids);
  });
  app.post<{Params:{reportId:string}}>('/api/reports/:reportId/read',async(request,reply)=>{
    const playerId=await requirePlayerId(request,reply,options);
    if(!playerId)return reply;
    if(!await markReportRead(options.db,playerId,request.params.reportId))return reply.code(404).send({code:'REPORT_NOT_FOUND',message:'Report not found'});
    return {read:true};
  });
  app.get<{ Querystring: { category?: string; limit?: string;includeBattleResult?:string } }>("/api/reports", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    const category = request.query.category ?? "battle";
    if (category !== "battle" && category !== "espionage" && category !== "transport"
      && category !== "mission" && category !== "alliance") {
      return reply.code(400).send({ code: "INVALID_CATEGORY", message: "Invalid report category" });
    }
    const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) {
      return reply.code(400).send({ code: "INVALID_LIMIT", message: "Invalid limit" });
    }
    return listPlayerReports(options.db, {
      playerId,
      category: category satisfies ReportSummary["category"],
      includeBattleResult:request.query.includeBattleResult==='1',
      limit
    });
  });

  app.get<{ Params: { reportId: string };Querystring:{includeMissionContext?:string;includeBattleContext?:string} }>("/api/reports/:reportId", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    const result = await readPlayerReport(options.db, { playerId, reportId: request.params.reportId });
    if (result.kind === "not-found") {
      return reply.code(404).send({ code: "REPORT_NOT_FOUND", message: "Report not found" });
    }
    if (result.kind === "forbidden") {
      return reply.code(403).send({ code: "REPORT_FORBIDDEN", message: "Report is not visible" });
    }
    const report = result.report;
    if(request.query.includeMissionContext==='1'){
      const mission=MissionReportSchema.safeParse(report);
      if(mission.success)return {...mission.data,displayContext:await missionReportContext(options.db,playerId,mission.data)};
    }
    const battle = BattleReportSchema.safeParse(report);
    if(!battle.success)return report;
    // displayContext is a viewer projection and must never leak from a shared
    // payload into the legacy response, even if historical data is malformed.
    const named=await addBattleDisplayNames(options.db,{...battle.data,displayContext:undefined});
    if(request.query.includeBattleContext==='1'){
      return {...named,displayContext:await battleReportContext(options.db,playerId,battle.data)};
    }
    return named;
  });
}
