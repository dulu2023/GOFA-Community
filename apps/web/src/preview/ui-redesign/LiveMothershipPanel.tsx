import {useEffect,useRef,useState} from "react";
import {Anchor,Shield,Ship,BookOpen} from "lucide-react";
import type {DevelopmentJobClaimEnvelope,Fleet,MothershipModuleType,MothershipPrivateSnapshot} from "@gofa/contracts";
import {mothershipBlueprintDurationPpm,mothershipBlueprintQueueCount,mothershipCapacityForLevel,mothershipDefensePpm,mothershipShieldPreparationMs} from "@gofa/domain";
import type {ApiClient} from "../../api/client.js";
import type {MothershipController} from "../../features/mothership/useMothership.js";
import {Title} from "./LegacyPanelChrome.js";
import {LegacyGlyph,type LegacyGlyphKind} from "./LegacyGlyph.js";
import {MothershipHull} from "./MothershipHull.js";
import {carrierName} from "./live-ui-data.js";
import {durationLabel} from "./LiveScanPanel.js";
import "./live-mothership.css";
import "./original-operation-controls.css";
import type {ClaimPosition} from "../../components/XpClaimFeedback.js";

const modules=[{type:"core",label:"核心",Icon:Anchor},{type:"harbor",label:"安全港",Icon:Ship},{type:"shield",label:"护盾",Icon:Shield},{type:"defenseSupport",label:"防御支援",Icon:Shield},{type:"blueprintResearch",label:"蓝图研究",Icon:BookOpen}] as const;
const moduleGlyphs:Record<MothershipModuleType,LegacyGlyphKind>={core:"hq",harbor:"carrier",shield:"defenseStat",defenseSupport:"battle",blueprintResearch:"lab"};
const blueprints:Record<string,string>={fighterMk2Blueprint:"二型战斗机蓝图",bomberMk2Blueprint:"二型轰炸机蓝图",interceptorMk2Blueprint:"二型拦截机蓝图",freighterMk2Blueprint:"二型运输舰蓝图",carrierMk2Blueprint:"二型航母蓝图",fighterMk3Blueprint:"三型战斗机蓝图",bomberMk3Blueprint:"三型轰炸机蓝图",interceptorMk3Blueprint:"三型拦截机蓝图",carrierMk3Blueprint:"三型航母蓝图"};
function level(s:MothershipPrivateSnapshot,key:MothershipModuleType){return key==="core"?s.coreLevel:key==="harbor"?s.modules.harborLevel:key==="shield"?s.modules.shieldLevel:key==="defenseSupport"?s.modules.defenseSupportLevel:s.modules.blueprintResearchLevel;}
function effect(key:MothershipModuleType,l:number){switch(key){case "core":return `其他模块等级上限 ${l}`;case "harbor":return `安全港容量 ${mothershipCapacityForLevel(l)}`;case "shield":return `护盾准备 ${durationLabel(mothershipShieldPreparationMs(l))}`;case "defenseSupport":return `港内舰队防御 +${(mothershipDefensePpm(l)-1000000)/10000}%`;case "blueprintResearch":return `${mothershipBlueprintQueueCount(l)} 个研究队列，耗时 ${mothershipBlueprintDurationPpm(l)/10000}%`;}}
type Props={onDevelopmentClaim?(claim:DevelopmentJobClaimEnvelope,position?:ClaimPosition):void;client:ApiClient;controller:MothershipController;fleets:readonly Fleet[];planets:readonly {id:string;name:string}[];onChanged():void;onNavigate(id:string):void;onClose():void};

// An explicitly authorized extension: original panel language, existing rules.
export function LiveMothershipPanel({client,controller:c,fleets,planets,onChanged,onNavigate,onClose,onDevelopmentClaim}:Props){
  const [page,setPage]=useState<MothershipModuleType|"overview"|"navigation">("overview");
  const [now,setNow]=useState(()=>client.clock.now());
  const [target,setTarget]=useState("");
  const [localBusy,setBusy]=useState(false);
  const [claimed,setClaimed]=useState<Set<string>>(new Set());
  const serial=useRef(false),active=useRef(true);
  const s=c.snapshot;
  useEffect(()=>{active.current=true;const timer=setInterval(()=>setNow(client.clock.now()),1000);return()=>{active.current=false;clearInterval(timer);};},[client]);
  const remaining=(at:string|null|undefined)=>at?durationLabel(Date.parse(at)-now):"00:00:00";
  const cooling=(at:string|null|undefined)=>!!at&&Date.parse(at)>now;
  const anchorage=s?.location.kind==="anchored"?s.location.anchoragePlanetId:null;
  const options=planets.filter(p=>p.id!==anchorage);
  const destination=options.some(p=>p.id===target)?target:options[0]?.id??"";
  const busy=localBusy||c.busy;
  const run=async(path:string,body?:Record<string,unknown>)=>{
    if(serial.current||c.busy)return;
    serial.current=true;setBusy(true);
    try{const result=await c.command(path,body);if(result&&active.current)onChanged();}
    finally{serial.current=false;if(active.current)setBusy(false);}
  };
  const claim=async(id:string,kind:"refit"|"blueprint",position:ClaimPosition)=>{
    if(serial.current||c.busy||claimed.has(id))return;
    serial.current=true;setBusy(true);
    try{const receipt=await(kind==="refit"?c.claimRefitJob(id):c.claimBlueprintJob(id));if(receipt&&active.current&&c.isDevelopmentClaimCurrent(receipt)){setClaimed(prev=>new Set([...prev,id]));onDevelopmentClaim?.(receipt,position);onChanged();}}
    finally{serial.current=false;if(active.current)setBusy(false);}
  };
  const action=(label:string,path:string,body?:Record<string,unknown>,disabled=false)=><button className="live-mothership-command" disabled={busy||disabled} onClick={()=>void run(path,body)}>{label}<img className="live-mothership-control" src={`/assets/preview-ui/carrier-controls/${path.includes("cancel")||path.endsWith("/stop")?"cancel":path.endsWith("/start")&&label==="升级模块"?"upgrade":"confirm"}.svg`} alt=""/></button>;
  const jobActions=(job:{id:string;status:string;completesAt:string},kind:"refit"|"blueprint")=><div className="live-mothership-job"><span>{job.status==="scheduled"?`剩余 ${remaining(job.completesAt)}`:job.status==="readyToClaim"?"等待确认完成":"正在结算"}</span>{job.status==="scheduled"?<>{action("取消",`/api/mothership/${kind==="refit"?"refit":"blueprints"}/cancel`,{jobId:job.id})}{action("加速",`/api/mothership/${kind==="refit"?"refit":"blueprints"}/accelerate`,{jobId:job.id})}</>:job.status==="readyToClaim"?<button disabled={busy||claimed.has(job.id)} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();void claim(job.id,kind,{x:rect.x+rect.width/2,y:rect.y+rect.height/2});}}>确认完成<img className="live-mothership-control" src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button>:null}</div>;
  const module=modules.find(m=>m.type===page);
  const quote=module?s?.refit.quotes.find(q=>q.moduleType===module.type):null;
  const activeJob=s?.refit.activeJob;
  const visibleModules=modules.filter(m=>m.type!=="blueprintResearch"||s?.blueprintResearch.jobs.length||activeJob?.moduleType==="blueprintResearch");
  return <div className={`legacy-panel-content live-mothership live-operation-detail live-mothership--${page}`} aria-label="母舰控制" aria-busy={busy||c.loading}>
    <Title icon={module?.Icon??Anchor} title={module?module.label:page==="navigation"?"母舰航行":"母舰"} onClose={onClose}/>
    {c.error?<p className="live-operations-error" role="alert">{c.error}<button onClick={()=>void c.refresh()}>重试</button></p>:null}
    <div className={`live-operations-body ${page==="overview"?"live-mothership-overview":""}`}>
    {!s?<p role="status">正在同步母舰资料</p>:page==="overview"?<>
      <section className="live-mothership-overview-scene"><div className="live-mothership-orbits" aria-hidden="true"/><div className="live-mothership-hero"><MothershipHull/><div><strong>母舰</strong><span>核心等级 {s.coreLevel}</span><small>{{anchored:"已锚定",jumping:"跃迁中",evacuating:"紧急撤离中",evacuation_wait:"等待安全锚点",exiled:"流亡状态"}[s.location.kind]}</small></div></div>
      {anchorage?<button className="live-mothership-command" onClick={()=>onNavigate(anchorage)}>{planets.find(p=>p.id===anchorage)?.name??anchorage}<img className="live-mothership-control" src="/assets/preview-ui/carrier-controls/next.svg" alt=""/></button>:null}
      {s.location.kind==="exiled"?<><p>母舰处于流亡状态。确认重建后会分配可用星球。</p>{action("确认重建","/api/mothership/recovery/confirm")}</>:null}
      <dl className="live-mothership-status"><div><dt>安全港</dt><dd>{s.harbor.usedBerthPoints} / {s.harbor.capacityBerthPoints}</dd></div><div><dt>行星护盾</dt><dd>{s.shield.kind==="active"?`已开启 · ${remaining(s.shield.endsAt)}`:s.shield.kind==="preparing"?`准备中 · ${remaining(s.shield.activatesAt)}`:"未开启"}</dd></div>{activeJob?<div><dt>模块改装</dt><dd>{modules.find(m=>m.type===activeJob.moduleType)?.label} · {activeJob.status==="readyToClaim"?"可确认完成":remaining(activeJob.completesAt)}</dd></div>:null}</dl>
      </section><section className="live-mothership-overview-menu"><h3>母舰模块</h3><div className="live-mothership-modules">{visibleModules.map(m=><button className="live-mothership-module" key={m.type} onClick={()=>setPage(m.type)}><LegacyGlyph kind={moduleGlyphs[m.type]} size={32}/><span className="live-mothership-module-copy"><strong>{m.label}</strong><small>等级 {level(s,m.type)}{activeJob?.moduleType===m.type?" · 改装中":""}</small></span><img className="live-mothership-control" src="/assets/preview-ui/carrier-controls/next.svg" alt=""/></button>)}
      <button className="live-mothership-module" onClick={()=>setPage("navigation")}><LegacyGlyph kind="run" size={32}/><span className="live-mothership-module-copy"><strong>航行与保护</strong><small>跃迁、恢复保护</small></span><img className="live-mothership-control" src="/assets/preview-ui/carrier-controls/next.svg" alt=""/></button></div></section>
    </>:page==="navigation"?<>
      <h3>跃迁</h3><p>{s.location.kind==="anchored"?`冷却 ${remaining(s.jumpCooldownEndsAt)}`:"母舰当前无法发起跃迁"}</p>
      <label className="live-mothership-select">跃迁目的地<select aria-label="跃迁目的地" disabled={busy||!anchorage} value={destination} onChange={e=>setTarget(e.target.value)}>{options.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      {action("跃迁母舰","/api/mothership/jump",{destinationPlanetId:destination},!anchorage||!destination||cooling(s.jumpCooldownEndsAt))}
      {cooling(s.recoveryProtectionEndsAt)?<><h3>恢复保护</h3><p>剩余 {remaining(s.recoveryProtectionEndsAt)}</p>{action("结束恢复保护","/api/mothership/recovery/end-protection")}</>:null}
    </>:module?<>
      <div className="live-mothership-hero"><LegacyGlyph kind={moduleGlyphs[module.type]} size={44}/><div><strong>{module.label}</strong><span>等级 {level(s,module.type)}</span><small>{effect(module.type,level(s,module.type))}</small></div></div>
      {quote?<><h3>升级至 {quote.targetLevel} 级</h3><p>{effect(module.type,quote.targetLevel)}</p><dl className="live-operations-facts"><dt>金属</dt><dd>{quote.cost.metal.toLocaleString()}</dd><dt>气体</dt><dd>{quote.cost.gas.toLocaleString()}</dd><dt>水晶</dt><dd>{quote.cost.crystal.toLocaleString()}</dd>{Object.entries(quote.godstones).filter(([,n])=>n>0).map(([k,n])=><div className="live-mothership-cost" key={k}><dt>{{redGodstone:"红色神石",yellowGodstone:"黄色神石",blueGodstone:"蓝色神石"}[k]}</dt><dd>{n}</dd></div>)}<dt>改装时间</dt><dd>{durationLabel(quote.durationMs)}</dd></dl></>:null}
      {activeJob?<><h3>{modules.find(m=>m.type===activeJob.moduleType)?.label}改装至 {activeJob.targetLevel} 级</h3>{jobActions(activeJob,"refit")}</>:quote?action("升级模块","/api/mothership/refit/start",{moduleType:module.type},!anchorage):<p>{level(s,module.type)>=20?"已达到最高等级":"需要先升级核心或取得可用锚点"}</p>}
      {page==="harbor"?<><h3>安全港 {s.harbor.usedBerthPoints} / {s.harbor.capacityBerthPoints}</h3><meter aria-label="安全港泊位" min={0} max={Math.max(1,s.harbor.capacityBerthPoints)} value={s.harbor.usedBerthPoints}/><p className="live-mothership-hint">港内舰队默认参加防守并获得母舰加成；所有星球失守后，港内幸存舰队仍会保留。</p>
        <h3>港湾舰队</h3>{s.harbor.fleets.map(f=><div className="live-mothership-harbor" key={f.id}><span>{fleets.find(row=>row.id===f.id)?carrierName(fleets.find(row=>row.id===f.id)!):f.carrierModel} · {f.berthCost} 泊位</span>{action("出港","/api/mothership/harbor/undock",{fleetId:f.id},!anchorage)}</div>)}{!s.harbor.fleets.length?<p>港湾无舰队</p>:null}<h3>可停靠舰队</h3>{fleets.filter(f=>f.status==="idle"&&f.stationedPlanetId===anchorage).map(f=><div className="live-mothership-harbor" key={f.id}><span>{carrierName(f)}</span>{action("停靠","/api/mothership/harbor/dock",{fleetId:f.id},!anchorage)}</div>)}</>:null}
{page==="shield"?<><h3>行星护盾</h3><p>{s.shield.kind==="preparing"?`准备剩余 ${remaining(s.shield.activatesAt)}`:s.shield.kind==="active"?`持续时间 ${remaining(s.shield.endsAt)}`:`冷却 ${remaining(s.shield.cooldownEndsAt)}`}</p><p className="live-mothership-hint">护盾生效期间，该星球无法派遣或接收舰队，也不能作为跃迁跳板。开启时，驻扎的其他玩家舰队将遣返；其他星球的舰队可正常行动。</p>{s.shield.kind==="inactive"?action("准备护盾","/api/mothership/shield/prepare",undefined,!anchorage||cooling(s.shield.cooldownEndsAt)):s.shield.kind==="preparing"?action("取消护盾准备","/api/mothership/shield/cancel-preparation",undefined,!anchorage):action("关闭护盾","/api/mothership/shield/stop",undefined,!anchorage)}</>:null}
      {page==="blueprintResearch"?<><p>母舰蓝图研究已停用，请在星球实验室研究。旧研究消耗的图纸会退回物品库存。</p><h3>历史研究</h3>{s.blueprintResearch.jobs.map(job=><section key={job.id}><h4>{blueprints[job.blueprintType]??job.blueprintType}</h4>{jobActions(job,"blueprint")}</section>)}</>:null}
    </>:null}
    </div><footer className="original-operation-footer"><button disabled={busy} onClick={page==="overview"?onClose:()=>setPage("overview")}><img src="/assets/preview-ui/carrier-controls/previous.svg" alt=""/>返回</button><button disabled={busy||c.loading} onClick={()=>void c.refresh()}>刷新<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer>
  </div>;
}
