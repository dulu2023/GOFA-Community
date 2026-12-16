import { readFile } from 'node:fs/promises';
import { tickVoidProduction, takeVoidDecision, executeVoidDecision, FleetCommandError, type Database } from '@gofa/persistence';
import { isVoidMilitaryQuietTime } from '@gofa/domain';
import { decideVoidAction } from './void-ai.js';

/** Optional external secret file. Never emit its contents or provider errors. */
export async function loadVoidConfiguration(env:NodeJS.ProcessEnv=process.env) {
  if(env.GOFA_OFFLINE_DESKTOP==='1'){
    env.VOID_AI_ENABLED='false';
    return;
  }
  if(env.VOID_NPC_ENABLED!=='true'||!env.VOID_AI_CONFIG_FILE)return;
  try{
    const text=await readFile(env.VOID_AI_CONFIG_FILE,'utf8');
    for(const line of text.split(/\r?\n/)){
      const match=/^(VOID_AI_(?:BASE_URL|MODEL|API_KEY))=(.*)$/.exec(line.trim());
      if(match)env[match[1]!]=match[2]!.trim().replace(/^(["'])(.*)\1$/,'$2');
    }
  }catch{
    env.VOID_AI_ENABLED='false';
    // No file path/provider/credential details in errors; rules fallback still works.
    process.stderr.write('{"type":"void.ai_config_unavailable","fallback":true}\n');
  }
}

export async function runVoidCycle(
  db:Database,
  now:Date,
  signal:AbortSignal,
  log:(value:Record<string,unknown>)=>void,
  executionClock:()=>Date=()=>new Date(),
  heldFortressTargets:Map<string,number>=new Map()
) {
  if(process.env.VOID_NPC_ENABLED!=='true'||signal.aborted)return;
  const cycleStartedAt=performance.now();
  const production=await tickVoidProduction(db,now);
  const productionDurationMs=Math.max(0,performance.now()-cycleStartedAt);
  const logCycle=(value:Record<string,unknown>)=>log({...value,productionDurationMs,
    cycleDurationMs:Math.max(0,performance.now()-cycleStartedAt)});
  const proposal=await takeVoidDecision(db,now,production.mainPopulation);
  if(!proposal){
    const quietTime=isVoidMilitaryQuietTime(now);
    logCycle({type:'void.cycle',produced:production.produced,trimmed:production.trimmed,repatriated:production.repatriated,
      orders:0,candidateCount:0,quietTime,
      mainPopulation:production.mainPopulation,
      execution:quietTime?'quiet-time':'no-decision'});
    return;
  }
  // Fortress retaliation shares its available force across sources. Try
  // unassessed lost planets first; once all failed, retry the oldest failure.
  // A fixed TTL could expire before the full set gets a turn and starve it.
  let candidates=proposal.candidates.filter(candidate=>candidate.tactic==='strike'||(candidate.kind!=='retaliate'&&candidate.tactic!=='probe')
    ||!candidate.targetPlanetId||!heldFortressTargets.has(candidate.targetPlanetId));
  if(!candidates.length){
    candidates=[...proposal.candidates].sort((a,b)=>
      (heldFortressTargets.get(a.targetPlanetId!)??0)-(heldFortressTargets.get(b.targetPlanetId!)??0)
      ||a.id.localeCompare(b.id)).slice(0,1);
  }
  const selection=await decideVoidAction({decisionId:proposal.decisionId,ownSummary:proposal.ownSummary,
    candidates:candidates.map(c=>({id:c.id,kind:c.kind==='attackInactive'?'attack':c.kind,numeric:{
      distance:c.distance??0,
      fortressTarget:c.fortressTarget?1:0,crossRegion:c.crossRegion?1:0,
      targetFleetCount:c.targetFleetCount??0,
      sourceFleetCount:c.sourceFleetCount??0,
      ...(c.tactic?{tacticStage:c.tactic==='probe'?1:c.tactic==='retarget'?3:2,targetCombatShips:c.targetCombatShips??0}:{}),
      ...c.reportNumeric
    }})),
    fallbackActionId:candidates.some(candidate=>candidate.id===proposal.fallbackActionId)
      ?proposal.fallbackActionId:candidates[0]!.id},{signal});
  if(signal.aborted)return;
  const selected=proposal.candidates.find(candidate=>candidate.id===selection.actionId);
  const decisionLog={
    decisionId:proposal.decisionId, profile:proposal.profile,difficultyTier:proposal.difficultyTier,
    combatCap:proposal.combatCap,mainPopulation:production.mainPopulation,
    candidateCount:candidates.length,skippedHeldTargets:proposal.candidates.length-candidates.length,quietTime:false,
    candidates:candidates.map(candidate=>({
      id:candidate.id, kind:candidate.kind, targetPlanetId:candidate.targetPlanetId??null,
      distance:candidate.distance??null,tactic:candidate.tactic??null
    })),
    selectedActionId:selection.actionId, selectedKind:selected?.kind??null,
    selectedTargetPlanetId:selected?.targetPlanetId??null,
    source:selection.source, reason:selection.reasonCode
  };
  try {
    const executionNow=executionClock();
    const result=await executeVoidDecision(db,proposal,selection.actionId,executionNow);
    if(selected?.targetPlanetId
      &&(selected.kind==='retaliate'||selected.tactic==='probe'||selected.tactic==='retarget'||selected.tactic==='strike')
      &&(result.tactic==='abort'||['insufficient-space-force','insufficient-ready-fleets','insufficient-probe-fleets'].includes(result.holdReason??''))){
      heldFortressTargets.set(selected.targetPlanetId,executionNow.getTime());
    }else if(result.orders>0&&selected?.targetPlanetId){
      heldFortressTargets.delete(selected.targetPlanetId);
    }
    logCycle({type:'void.cycle', produced:production.produced,trimmed:production.trimmed,repatriated:production.repatriated,
      orders:result.orders, ...decisionLog,
      execution:result.orders>0?'orders-created':result.tactic==='observe'?'observing-target'
        :result.tactic==='abort'?'trying-another-target':selected?.kind==='wait'?'wait'
        :result.holdReason==='no-target-benefit'?'no-target-benefit':result.holdReason?'gathering-force':'rejected',
      ...(result.holdReason?{holdReason:result.holdReason}:{}),
      ...(result.assessment?{assessment:result.assessment}:{}),
      ...(result.tactic?{tactic:result.tactic}:{})});
  } catch (error) {
    const errorCode=error instanceof FleetCommandError&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
      ?error.code:'VOID_EXECUTION_FAILED';
    logCycle({type:'void.cycle', produced:production.produced,trimmed:production.trimmed,repatriated:production.repatriated,
      orders:0, ...decisionLog, execution:'error',errorCode});
    throw new Error('VOID_DECISION_EXECUTION_FAILED');
  }
}

/** Separate loop: a provider outage must never block due-job settlement or heartbeat. */
export function startVoidLoop(db:Database,log:(value:Record<string,unknown>)=>void) {
  const controller=new AbortController();
  let active:Promise<void>|undefined;
  const heldFortressTargets=new Map<string,number>();
  const run=()=>{
    if(active||controller.signal.aborted||process.env.VOID_NPC_ENABLED!=='true')return;
    const cycleStartedAt=performance.now();
    active=runVoidCycle(db,new Date(),controller.signal,log,undefined,heldFortressTargets).catch(()=>log({type:'void.cycle_error',result:'retry-next-cycle',
      cycleDurationMs:Math.max(0,performance.now()-cycleStartedAt)})).finally(()=>{active=undefined;});
  };
  const timer=setInterval(run,60_000);timer.unref();run();
  return async()=>{clearInterval(timer);controller.abort();await active;};
}
