import type {BattleReport} from "@gofa/contracts";
import type {LegacyCampaignReport, ReportUnitRow} from "./LegacyCampaignReports.js";

export const liveShipModels = [
 ["fighter","战斗飞船 MK I","fighter",1],["fighterMk2","战斗飞船 MK II","fighter",2],["fighterMk3","战斗飞船 MK III","fighter",3],
 ["interceptor","拦截飞船 MK I","interceptor",1],["interceptorMk2","拦截飞船 MK II","interceptor",2],["interceptorMk3","拦截飞船 MK III","interceptor",3],
 ["bomber","轰炸飞船 MK I","bomber",1],["bomberMk2","轰炸飞船 MK II","bomber",2],["bomberMk3","轰炸飞船 MK III","bomber",3],
 ["freighterMk1","运输飞船 MK I","freighter",1],["freighterMk2","运输飞船 MK II","freighter",2]
] as const;
export function battleSide(report:BattleReport, viewerId:string):LegacyCampaignReport["side"] {
 return report.attackerId===viewerId || report.participants?.some(p=>p.playerId===viewerId&&p.side==="attacker") ? "attacker"
  : report.defenderId===viewerId || report.participants?.some(p=>p.playerId===viewerId&&p.side==="defender") ? "defender" : null;
}
export function battleOutcome(report:BattleReport,side:LegacyCampaignReport["side"]){
 if(report.termination==="shield_interrupted") return "战斗中止。";
 const winner = report.spaceWinner ?? (report.occupied ? "attacker" : null);
 if (!winner || !side) return "战斗结果待确认。";
 return winner===side ? "我们赢得了战斗。" : "我们输掉了战斗。";
}
export function battlePhases(report:BattleReport):string[][] {
 const names={ship:"舰战阶段",bombardment:"轨道轰炸",ground:"地面战斗",occupation:"占领结果"};
 const outcomes:Record<string,string>={attacker:"进攻方赢得制空权",defender:"防守方守住制空权",bombarded:"已实施轨道轰炸","no-bombardment":"未实施轨道轰炸","defense-broken":"防线已突破","defense-held":"防线仍在坚守",occupied:"占领成功","not-occupied":"未能占领",shield_interrupted:"护盾启动，战斗中止"};
 return report.phases.map(p=>[names[p.phase],outcomes[p.outcome]??"战事结果未识别"]);
}
export function liveBattleRows(report:BattleReport,viewerId:string):ReportUnitRow[]{
 const all=report.participants??[],attackers=all.filter(p=>p.side==="attacker"),own=attackers.filter(p=>p.playerId===viewerId);
 const multiplayer=own.length>0&&new Set(attackers.map(p=>p.playerId)).size>1;
 // An empty side in a complete participant snapshot means zero carriers.
 // Entirely missing historical participant data remains unknown.
 const carriers=(fleets:typeof all,after:boolean):number|null=>report.participants === undefined ? null : new Set(fleets.filter(p=>!after || (p.carrierDestroyed !== true && p.terminalAction !== 'destroyed')).map(p=>p.fleetId)).size;
 const known=new Set<string>(liveShipModels.map(m=>m[0]));
 const extra=[...new Set([...Object.keys(report.attackerBefore),...Object.keys(report.attackerAfter),...Object.keys(report.defenderBefore),...Object.keys(report.defenderAfter)])].filter(k=>!known.has(k)&&k!=="carriers"&&k!=="troops");
 const models:ReadonlyArray<readonly [string,string,ReportUnitRow["kind"],number]>=[...liveShipModels,["carriers","航母飞船","carrier",1],["troops","军队","troops",1],...extra.map(k=>[k,`未知舰船（${k}）`,"carrier",3] as const)];
 // The original client has no ordinary combat-ship MK III assets.  Carrier
 // MK III is a valid original model, so only hide the three ordinary hulls.
 const unsupportedMk3 = new Set(["fighterMk3", "interceptorMk3", "bomberMk3"]);
 return models.filter(([model, , , tier]) => tier < 3 || !unsupportedMk3.has(model)).map(([model,name,kind,tier])=>{
  const count=(side:"attacker"|"defender",after:boolean)=>model==="carriers"?carriers(all.filter(p=>p.side===side),after):model==="troops"?report[`${side==="attacker"?"groundAttack":"groundDefense"}${after?"After":"Before"}`]:report[`${side}${after?"After":"Before"}`][model]??0;
  const personal=(after:boolean)=>model==="carriers"?carriers(own,after):own.reduce((sum,p)=>sum+(model==="troops"?p[after?"troopsAfter":"troopsBefore"]:p[after?"shipsAfter":"shipsBefore"][model]??0),0);
  return {model,name,kind,tier,attacker:{before:[count("attacker",false),0],after:[count("attacker",true),0]},defender:{before:[count("defender",false),0],after:[count("defender",true),0]},...(multiplayer?{personalBefore:personal(false),personalAfter:personal(true)}:{})};
 });
}
