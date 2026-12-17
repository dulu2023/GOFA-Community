import {expect,it,vi} from "vitest";
import Fastify from "fastify";
import {registerFleetRoutes} from "./fleet-routes.js";
import {FleetDispatchReceiptSchema} from "@gofa/contracts";

const dispatch=vi.hoisted(()=>vi.fn());
vi.mock("../application/fleet-service.js",async original=>({
  ...await original<typeof import("../application/fleet-service.js")>(),
  createFleetDispatchBatch:dispatch
}));

it("returns an opt-in summary, retaining full receipts and identical commands on replay",async()=>{
  const server=Fastify();
  registerFleetRoutes(server,{db:{} as never,authMode:"test",nodeEnv:"test",now:()=>new Date(0),
    auditLogger:vi.fn(),readRequestCoalescer:{} as never});
  const actorId="player";
  const orders=Array.from({length:1000},(_,i)=>({
    id:`o-${i}`,actorId,kind:"transfer",fleetId:`f-${i}`,originPlanetId:"origin",targetPlanetId:"target",
    submittedAt:new Date(0).toISOString(),dueAt:new Date(1000000-i).toISOString(),
    idempotencyKey:`member-${i}`,status:"scheduled",
    travelPlan:{strategy:"local",totalDurationMs:10000,legs:[{mode:"local",fromSystemId:"s",
      toSystemId:"s",viaPlanetId:null,durationMs:10000,startProgress:0,endProgress:1}]}
  }));
  const batch={id:"group",actorId,kind:"transfer",targetPlanetId:"target",status:"scheduled",
    syncMode:"independent",orderIds:orders.map(o=>o.id)};
  const payload={orders,syncMode:batch.syncMode,idempotencyKey:"same-command"};
  const request=(suffix:string)=>server.inject({method:"POST",url:"/api/fleet-order-batches"+suffix,
    headers:{"x-test-player":actorId},payload});
  try {
    dispatch.mockResolvedValueOnce({batch,orders,replayed:false}).mockResolvedValue({batch,orders,replayed:true});
    const compact=await request("?summary=1");
    expect(compact.statusCode).toBe(201);
    expect(compact.json()).toEqual({batchId:batch.id,accepted:orders.length,dueAt:orders[0]!.dueAt});
    const full=await request("");
    expect(full.statusCode).toBe(200);
    expect(full.json()).toEqual({batch,orders});
    expect(FleetDispatchReceiptSchema.parse(full.json())).toEqual(compact.json());
    const replay=await request("?summary=1");
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(compact.json());
    expect(compact.rawPayload.length).toBeLessThan(150);
    expect(dispatch).toHaveBeenCalledTimes(3);
    for(const [,input] of dispatch.mock.calls) expect(input).toMatchObject({actorId,idempotencyKey:payload.idempotencyKey});
  } finally {await server.close();}
});
