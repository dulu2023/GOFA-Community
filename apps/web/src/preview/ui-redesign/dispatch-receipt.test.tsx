// @vitest-environment jsdom
import {act, cleanup, renderHook, waitFor} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {fleet} from "../../../../../packages/domain/src/test-fixtures.js";
import type {ApiClient} from "../../api/client.js";
import {useLiveDispatch} from "./useLiveDispatch.js";

afterEach(cleanup);

const travelPlan = {
  strategy:"local",
  legs:[{mode:"local",fromSystemId:"s",toSystemId:"s",viaPlanetId:null,durationMs:10000,startProgress:0,endProgress:1}],
  totalDurationMs:10000
};
const orders = ["f","g"].map((fleetId,i) => ({
  id:"order-"+fleetId, fleetId, actorId:"p", kind:"station", originPlanetId:"origin", targetPlanetId:"target",
  submittedAt:"2026-09-11T00:00:00.000Z", dueAt:`2026-09-11T00:0${2-i}:00.000Z`, status:"scheduled",
  travelPlan, idempotencyKey:"accepted-command-"+fleetId
}));
const batch = {id:"batch",actorId:"p",kind:"station",targetPlanetId:"target",syncMode:"independent",
  status:"scheduled",orderIds:orders.map(o=>o.id)};
const ack = {batchId:batch.id,accepted:2,dueAt:orders[0]!.dueAt};

async function setup(){
  const command=vi.fn<(...args: unknown[])=>Promise<unknown>>();
  const client={
    listFleetDispatchCandidates:async()=>orders.map(order=>({
      fleet:fleet({id:order.fleetId,stationedPlanetId:"origin"}),travelPlan,loadoutStateVersion:3
    })),
    query:async()=>[], command
  } as unknown as ApiClient;
  const changed=vi.fn(),done=vi.fn();
  const {result}=renderHook(()=>useLiveDispatch(client,"target","station",changed,done));
  await waitFor(()=>expect(result.current.candidates).toHaveLength(2));
  await act(()=>result.current.choose(["f","g"],true));
  return {command,changed,done,send:()=>act(()=>result.current.send(100,"independent")),result};
}

it.each([["compact",ack],["legacy",{batch,orders}]] as const)(
  "confirms a %s receipt with one POST and the latest arrival", async (_name,receipt)=>{
    const s=await setup();
    s.command.mockResolvedValue(receipt);
    await s.send();
    expect(s.command).toHaveBeenCalledExactlyOnceWith("/api/fleet-order-batches?summary=1",expect.objectContaining({syncMode:"independent"}));
    expect(s.done).toHaveBeenCalledExactlyOnceWith({count:2,dueAt:ack.dueAt});
    expect(s.changed).toHaveBeenCalledOnce();
  }
);

it.each([
  ["count mismatch",{...ack,accepted:3}],
  ["invalid date",{...ack,dueAt:"invalid"}],
  ["missing order",{batch,orders:orders.slice(0,1)}],
  ["wrong order IDs",{batch:{...batch,orderIds:["other","x"]},orders}]
] as const)("keeps the same command for manual retry after %s",async (_name,bad)=>{
  const s=await setup();
  s.command.mockResolvedValueOnce(bad).mockResolvedValueOnce({batch,orders});
  await s.send();
  expect(s.command).toHaveBeenCalledOnce();
  expect(s.result.current.error).toBeTruthy();
  expect(s.changed).not.toHaveBeenCalled();
  expect(s.done).not.toHaveBeenCalled();
  await s.send();
  expect(s.command.mock.calls[1]).toEqual(s.command.mock.calls[0]);
  expect(s.done).toHaveBeenCalledOnce();
});
