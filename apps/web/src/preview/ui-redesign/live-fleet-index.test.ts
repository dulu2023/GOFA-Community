import { expect, it } from "vitest";
import { fleet, planet } from "../../../../../packages/domain/src/test-fixtures.js";
import { liveFleetRows, livePlanets, scanPickerFleetRows } from "./live-ui-data.js";
import type { ScanMissionLiveItem, SectorSnapshot } from "@gofa/contracts";

it("counts only the viewer's surviving fleets at the exact station, including an empty ID", () => {
  const sector: SectorSnapshot = { seed:"s", contentVersion:"v", systems:[
    { id:"s", name:"Home", kind:"public", x:0, y:0, planets:[planet({id:""}), planet({id:"p"})] }
  ] };
  const fleets = [fleet({stationedPlanetId:""}), fleet({stationedPlanetId:null}),
    fleet({stationedPlanetId:"p",status:"destroyed"}), fleet({stationedPlanetId:"p",ownerId:"b"})];
  expect(livePlanets(sector,"a","A",fleets,"terran").map(row=>row.fleets)).toEqual([1,0]);
});

it("batches visible scan fleets without losing order, missing candidates or false overrides", () => {
  const a=fleet({id:"a",avoidCombat:true,status:"traveling"}), b=fleet({id:"b",avoidCombat:true});
  const gone=fleet({id:"gone",status:"destroyed"});
  const roster=new Map([a,b,gone].map(f=>[f.id,f]));
  const ids=["b","missing","a","gone"];
  const avoidance=new Map([["a",false]]);
  const now=Date.parse("2026-01-01T00:00:00Z");
  const first:ScanMissionLiveItem={id:"first",fleetId:"a",planetId:"p",status:"executing",completesAt:new Date(now+60000).toISOString()};
  const missions:ScanMissionLiveItem[]=[{...first,id:"out",status:"outbound"},first,
    {...first,id:"second",completesAt:new Date(now+120000).toISOString()}];
  const rows=scanPickerFleetRows(ids,roster,avoidance,[],now,missions);
  expect([...rows.keys()]).toEqual(["b","a"]);
  expect(rows.get("missing")).toBeUndefined();
  expect(rows.get("a")).toEqual(liveFleetRows([{...a,avoidCombat:false}],[],[],now,[first])[0]);
  expect(rows.get("b")?.avoiding).toBe(true);
  expect(a.avoidCombat).toBe(true);
});
