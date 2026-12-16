import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from "react";
import {usePlayerActivity} from './usePlayerActivity.js';
import {useLiveScanMissions} from './useLiveScanMissions.js';
import {usePlanetBookmarks} from './usePlanetBookmarks.js';
import {LiveBookmarkPanel} from './LiveBookmarkPanel.js';
import {LiveRankingPanel} from './LiveRankingPanel.js';
import {LiveSettingsPanel} from './LiveSettingsPanel.js';
import {readDeviceOptions} from './device-options.js';
import {CreditRedemptionDialog} from './CreditRedemptionDialog.js';
import {useReportReadState} from './useReportReadState.js';
import {useHudAttention} from './useHudAttention.js';
import {LivePlanetIntelligence} from "./LivePlanetIntelligence.js";
import {OriginalCommanderPortrait,OriginalExperienceTrack} from "./OriginalCommanderHud.js";
import {useOriginalExperience} from "./useOriginalExperience.js";
import {OriginalExperienceFeedback} from './OriginalExperienceFeedback.js';
import {planetBodyArt} from './planet-art.js';
import {Ship,Wrench} from "lucide-react";
import {SessionBoundary,type AuthenticatedExperienceProps} from "../../features/session/SessionBoundary.js";
import {useSectorRuntime} from "../../app/useSectorRuntime.js";
import {useFleetRuntime} from "../../app/useFleetRuntime.js";
import {GameBootLoader} from "../../components/GameBootLoader.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {OriginalTaskShortcut} from './OriginalTaskShortcut.js';
import {Title} from "./LegacyPanelChrome.js";
import {LivePlanetList} from "./LivePlanetList.js";
import {LegacyStarMap, type StarMapMode} from "./LegacyStarMap.js";
import {LegacySystemScene} from "./LegacySystemScene.js";
import {LiveFleetPanel} from "./LiveFleetPanel.js";
import {PlanetResourceHud} from "./LegacyBuildingPanel.js";
import {LiveBuildingPanel} from "./LiveBuildingPanel.js";
import {usePlanetBase} from "../../features/planet-base/usePlanetBase.js";
import {LiveInformationPanel} from "./LiveInformationPanel.js";
import {isFullscreenLivePanel} from './live-panel-layout.js';
import {LiveScanPanel} from "./LiveScanPanel.js";
import {LiveMothershipPanel} from "./LiveMothershipPanel.js";
import {DIPLOMACY_LABEL_COLORS, VOID_LABEL_COLOR} from "./diplomacy-presentation.js";
import {useMothership} from "../../features/mothership/useMothership.js";
import {LiveMovementPanel} from "./LiveMovementPanel.js";
import {LiveDispatchPanel} from "./LiveDispatchPanel.js";
import {LiveEspionagePanel} from "./LiveEspionagePanel.js";
import {LiveAlliancePanel,LiveCommanderPanel,LivePlayerPanel} from "./LiveSocialPanels.js";
import type {DispatchKind} from "./useLiveDispatch.js";
import {useMovementNow} from "../../features/fleet-movement/useMovementNow.js";
import {advanceLiveRefreshGenerations,bindLiveRefresh,type LiveRefreshGenerations} from "./live-refresh.js";
import {liveMapSystems,livePlanets,carrierName,commanderShipCount,planetAppearance} from "./live-ui-data.js";
import {projectLiveInventory} from "../../features/planet/live-economy.js";
import {mapOwnerLabel,useMapOwnerLabels} from "./useMapOwnerLabels.js";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import "../../styles/hud.css";
import "./ui-redesign.css";
import "./legacy-panels.css";
import "./legacy-list-panels.css";
import "./legacy-carrier-screens.css";
import "./live-ui.css";

type Panel="starlist"|"fleet"|"reports"|"alliance"|"commander"|"planet"|"scan"|"mothership"|"movement"|"dispatch"|"espionage"|"player"|"bookmarks"|"rankings"|"settings"|"chat";
const nav=[{panel:"starlist",label:"星球列表",glyph:"planet"},{panel:"fleet",label:"舰队",glyph:"carrier"},{panel:"reports",label:"报告",glyph:"mail"},{panel:"alliance",label:"联盟",glyph:"social"},{panel:'bookmarks',label:"收藏夹",glyph:"bookmark"},{panel:'rankings',label:"排行榜",glyph:"alliance"},{panel:'settings',label:"设置",glyph:"settings"}] as const;
const fleetScrollStorageKey=(playerId:string)=>`gofa:live:fleet-scroll:${playerId}`;
function readFleetScroll(playerId:string){
 try {const value=Number(sessionStorage.getItem(fleetScrollStorageKey(playerId)));return Number.isFinite(value)&&value>=0?value:0;} catch {return 0;}
}
function writeFleetScroll(playerId:string,scrollTop:number){
 try {sessionStorage.setItem(fleetScrollStorageKey(playerId),String(Math.max(0,scrollTop)));} catch { /* Storage can be unavailable in restricted browser modes. */ }
}

export function LiveUiApp(){return <SessionBoundary>{props=><LiveUiExperience {...props}/>}</SessionBoundary>;}

// The accepted 54549 UI owns the presentation. Existing controllers supply only
// authenticated reads, server clocks, refreshes and commands; no old game views.
export function LiveUiExperience({client,session,connectivity,refreshSession,logout}:AuthenticatedExperienceProps){
 usePlayerActivity(client,session.player.id);
 const xp=useOriginalExperience(session.player);
 const [panel,setPanel]=useState<Panel|null>(null);
 const listScrollPositions=useRef({starlist:0,fleet:readFleetScroll(session.player.id)});
 const listScrollOwner=useRef(session.player.id);
 if(listScrollOwner.current!==session.player.id){listScrollOwner.current=session.player.id;listScrollPositions.current={starlist:0,fleet:readFleetScroll(session.player.id)};}
 const rememberFleetScroll=useCallback((scrollTop:number)=>{listScrollPositions.current.fleet=scrollTop;writeFleetScroll(session.player.id,scrollTop);},[session.player.id]);
 const [topbarHistory,setTopbarHistory]=useState<{panel:Panel;allianceTarget:string|null;playerTarget:string|null;allianceParent:{target:string|null}|null;profileFromAlliance:boolean;profileFromReports:boolean}[]>([]);
 const [deviceOptions,setDeviceOptions]=useState(readDeviceOptions);
 useEffect(()=>{const update=()=>setDeviceOptions(readDeviceOptions());window.addEventListener('gofa-device-options',update);window.addEventListener('storage',update);return()=>{window.removeEventListener('gofa-device-options',update);window.removeEventListener('storage',update);};},[]);
 const [redeemOpen,setRedeemOpen]=useState(false);
 const [profileFromAlliance,setProfileFromAlliance]=useState(false);
 const [profileFromReports,setProfileFromReports]=useState(false);
 const [view,setView]=useState<"starmap"|"galaxy"|"planet">("starmap");
 const [systemId,setSystemId]=useState<string|null>(null);
 const [mapFocusSystemId,setMapFocusSystemId]=useState<string|null>(null);
 const [mapMode,setMapMode]=useState<StarMapMode>("diplomacy");
 const [planetId,setPlanetId]=useState<string|null>(null);
 const bookmarks=usePlanetBookmarks(client,panel==='bookmarks'||panel==='starlist'||planetId!==null);
 const markers=usePlanetMarkers(client),socialAttention=useSocialAttention(client);
 const [markPlanet,setMarkPlanet]=useState<{id:string;name:string}|null>(null);
 const [composeRequest,setComposeRequest]=useState<{to:string;nonce:number}|undefined>();
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const connection=useSyncExternalStore(connectivity.subscribe,connectivity.getSnapshot);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),6000);return()=>clearTimeout(timer);},[notice]);
 const [refreshGenerations,setRefreshGenerations]=useState<LiveRefreshGenerations>({fleet:0,scan:0,report:0});
 const advanceRefresh=useCallback((target:keyof LiveRefreshGenerations)=>setRefreshGenerations(state=>advanceLiveRefreshGenerations(state,target)),[]);
 const {fleet:fleetGeneration,scan:scanGeneration,report:reportGeneration}=refreshGenerations;
 const {active:scanMissions,dispatchableCount:pendingTasks,error:scanStateError}=useLiveScanMissions(client,session.player.id,scanGeneration);
 const reportReads=useReportReadState(client,session.player.id,reportGeneration);
 const [movementIds,setMovementIds]=useState<string[]>([]);
 const [dispatchKind,setDispatchKind]=useState<DispatchKind>("transport");
 const [allianceTarget,setAllianceTarget]=useState<string|null>(()=>new URLSearchParams(location.search).get('alliance')),[playerTarget,setPlayerTarget]=useState<string|null>(null);
 const [allianceGeneration,setAllianceGeneration]=useState(0);
 const [allianceParent,setAllianceParent]=useState<{target:string|null}|null>(null);
 useEffect(()=>{if(new URLSearchParams(location.search).get('alliance'))setPanel('alliance');},[]);
 const clockNow=useCallback(()=>client.clock.now(),[client]);
 const movementNow=useMovementNow(clockNow);
 const space=useSectorRuntime(session.player.id,{client,onError:setError,selectedSystemId:systemId,selectedPlanetId:planetId,showPlanetOverview:panel==="starlist"||view==="planet",includePlanetForces:true});
 const liveRefreshViewRef=useRef({sector:space.sector,systemId});
 liveRefreshViewRef.current={sector:space.sector,systemId};
 // HUD attention has its own bounded poll. Remote report/planet events should
 // not turn every notification into another full attention read.
 const attention=useHudAttention(client,session.player.id,0);
 const settled=useCallback(()=>{void space.refreshPlanetOverview();space.setSectorRefresh(v=>v+1);space.setSystemRefresh(v=>v+1);space.setPlanetRefresh(v=>({generation:v.generation+1,planetId}));},[space.refreshPlanetOverview,space.setSectorRefresh,space.setSystemRefresh,space.setPlanetRefresh,planetId]);
 const fleets=useFleetRuntime(session.player.id,{client,onSettled:settled});
 const missionPhases=scanMissions.map(m=>`${m.id}:${m.status}:${m.fleetId}:${m.completesAt}`).join('|');
 useEffect(()=>{
  // A scan phase can settle without a websocket event or an active movement.
  void fleets.refreshFleetRosterOnce();void fleets.refreshMovementOnce();void reportReads.refresh();
 },[missionPhases,fleets.refreshFleetRosterOnce,fleets.refreshMovementOnce,reportReads.refresh]);
 const mothership=useMothership(client,true,session.player.id);
 const mothershipAnchor=mothership.snapshot?.ownerId===session.player.id&&mothership.snapshot.location.kind==="anchored"?mothership.snapshot.location.anchoragePlanetId:null;
 const refreshAfterCommand=useCallback(()=>{void fleets.refreshFleetRosterOnce();void fleets.refreshMovementOnce();settled();void refreshSession().catch(()=>setError("会话刷新失败"));advanceRefresh("fleet");},[fleets.refreshFleetRosterOnce,fleets.refreshMovementOnce,settled,refreshSession,advanceRefresh]);
  useEffect(()=>bindLiveRefresh(connectivity,{
   invalidate:(...domains)=>client.invalidateDomains(...domains),
   invalidateDispatch:()=>client.invalidateDispatchReads(),
   fleets:entityIds=>{
    advanceRefresh("fleet");
    void fleets.refreshFleetRosterForEvents(entityIds).then(refreshMovement=>{
     if(refreshMovement)void fleets.refreshMovementOnce();
    });
   },
  scans:()=>advanceRefresh("scan"),
  sector:()=>space.setSectorRefresh(v=>v+1),
  system:()=>space.setSystemRefresh(v=>v+1),
  planet:id=>{
   space.setPlanetRefresh(v=>({generation:v.generation+1,planetId:id}));
   const current=liveRefreshViewRef.current;
   if(id!==null&&current.systemId&&current.sector?.systems.find(system=>system.id===current.systemId)?.planets.some(planet=>planet.id===id))space.setSystemRefresh(v=>v+1);
  },
  reports:()=>{advanceRefresh("report");},mothership:()=>{void mothership.refresh();}
 }),[connectivity,client,advanceRefresh,fleets.refreshFleetRosterForEvents,fleets.refreshMovementOnce,space.setSectorRefresh,space.setSystemRefresh,space.setPlanetRefresh,mothership.refresh]);
 const currentSector=useMemo(()=>{
  if(!space.sector)return null;
  const authoritativeSystem=space.systemViewAuthoritative&&space.systemView?.system.id===systemId&&space.systemView.viewer.playerId===session.player.id?space.systemView.system:null;
  const authoritativePlanet=space.planetViewAuthoritative&&space.planetView?.planet.id===planetId?space.planetView.planet:null;
  return {...space.sector,systems:space.sector.systems.map(source=>{
   const system=source.id===authoritativeSystem?.id?authoritativeSystem:source;
   return authoritativePlanet&&system.id===authoritativePlanet.systemId?{...system,planets:system.planets.map(p=>p.id===authoritativePlanet.id?authoritativePlanet:p)}:system;
  })};
 },[space.sector,space.systemView,space.systemViewAuthoritative,space.planetView,space.planetViewAuthoritative,systemId,planetId,session.player.id]);
 const planets=useMemo(()=>{
  if(!currentSector)return [];
  const rows=livePlanets(currentSector,session.player.id,session.player.name,fleets.allFleets,session.player.species);
  const identities=space.systemViewAuthoritative&&space.systemView?.viewer.playerId===session.player.id?space.systemView.planetIdentities:[];
   return rows.map(planet=>{
   const identity=identities.find(i=>i.planetId===planet.id);
   const stats=space.planetViewAuthoritative&&space.planetView?.planet.id===planet.id?space.planetView.statistics:undefined;
   return {...planet,...(stats&&planet.liveStats?{fleets:stats.ownFleets??planet.fleets,liveStats:{...planet.liveStats,headquartersLevel:stats.headquartersLevel,alliedFleets:stats.alliedFleets}}:{}),mothershipAnchor:planet.id===mothershipAnchor,...(identity?{owner:identity.owner?mapOwnerLabel(identity.owner.commanderName,identity.owner.alliance?.tag):"",npcFaction:identity.owner?.npcFaction,inactive:identity.owner?.inactive,affiliation:identity.owner?.affiliation??"neutral" as const}:{})};
  });
 },[currentSector,session.player.id,session.player.name,session.player.species,fleets.allFleets,space.systemView,space.systemViewAuthoritative,space.planetView,space.planetViewAuthoritative,mothershipAnchor]);
 const mapGeometry=useMemo(()=>currentSector&&space.galaxyMap?liveMapSystems(currentSector,space.galaxyMap):[],[currentSector,space.galaxyMap]);
 const publicOwnerLabels=useMapOwnerLabels(client,session.player.id,mapGeometry,allianceGeneration);
 const mapSystems=useMemo(()=>{
  const labels=new Map(publicOwnerLabels);
  if(space.systemViewAuthoritative&&space.systemView?.viewer.playerId===session.player.id){
   for(const identity of space.systemView.planetIdentities){
    if(identity.owner)labels.set(identity.owner.playerId,mapOwnerLabel(identity.owner.commanderName,identity.owner.alliance?.tag));
   }
  }
  const ownAlliance=space.galaxyMap?.alliances.find(a=>a.id===space.galaxyMap?.viewer.allianceId);
  labels.set(session.player.id,mapOwnerLabel(session.player.name,ownAlliance?.tag));
  const anchorageSystemId=currentSector?.systems.find(s=>s.planets.some(p=>p.id===mothershipAnchor))?.id;
  return mapGeometry.map(system=>({...system,owner:system.ownerId?labels.get(system.ownerId)??"":"",mothershipAnchor:system.id===anchorageSystemId}));
 },[mapGeometry,publicOwnerLabels,space.systemView,space.systemViewAuthoritative,space.galaxyMap,session.player.id,session.player.name,currentSector,mothershipAnchor]);
 const threatenedSystemIds=useMemo(()=>{
  const targets=new Set(fleets.fleetMovements.incoming.map(movement=>movement.targetPlanetId));
  return new Set((currentSector?.systems??[]).filter(system=>system.planets.some(planet=>targets.has(planet.id))).map(system=>system.id));
 },[currentSector,fleets.fleetMovements.incoming]);
 const system=currentSector?.systems.find(s=>s.id===systemId);
 const systemController=mapSystems.find(s=>s.id===systemId);
 const systemPlanets=useMemo(()=>planets.filter(p=>system?.planets.some(entry=>entry.id===p.id)),[planets,system]);
 const focused=systemPlanets.find(p=>p.id===planetId)??null;
 // Start the authoritative building read as soon as an owned planet is
 // focused/entered. The building panel can then render immediately instead
 // of making its first visible state wait on the network round trip.
 const prefetchedBuildingBase=usePlanetBase(client,focused?.own?focused.id:null,space.planetRefresh,true);
 const focusedView=space.planetViewAuthoritative&&space.planetView?.planet.id===planetId?space.planetView:null;
 const focusedOwner=space.systemViewAuthoritative&&space.systemView?.system.id===systemId&&space.systemView.viewer.playerId===session.player.id?space.systemView.planetIdentities.find(p=>p.planetId===planetId)?.owner?.playerId:null;
 const retainAlliance=profileFromAlliance&&(panel==="player"||panel==="commander");
 const retainReports=panel!=='reports'&&(profileFromReports&&(panel==="player"||panel==="commander")||topbarHistory.some(entry=>entry.panel==='reports'));
 const close=()=>{if(topbarHistory.length){const previous=topbarHistory.at(-1)!;setPanel(previous.panel);setAllianceTarget(previous.allianceTarget);setPlayerTarget(previous.playerTarget);setAllianceParent(previous.allianceParent);setProfileFromAlliance(previous.profileFromAlliance);setProfileFromReports(previous.profileFromReports);setTopbarHistory(value=>value.slice(0,-1));return;}if(panel==='alliance'&&allianceParent){setAllianceTarget(allianceParent.target);setAllianceParent(null);return;}setPanel(retainAlliance?"alliance":retainReports?"reports":null);setProfileFromAlliance(false);setProfileFromReports(false);};
 const navigateToPlanet=(id:string)=>{
  const targetSystem=space.sector?.systems.find(s=>s.planets.some(p=>p.id===id));
  if(!targetSystem){setNotice('星球不存在或尚未载入，请刷新星图后重试');return;}
  setSystemId(targetSystem.id);setPlanetId(id);setView("galaxy");setPanel(null);setTopbarHistory([]);
 };
 const focus=(planet:PreviewPlanet,enter=false)=>{
  const target=space.sector?.systems.find(s=>s.planets.some(p=>p.id===planet.id));
  if(!target)return;
  setSystemId(target.id);setPlanetId(planet.id);setView(enter&&planet.own?"planet":"galaxy");setPanel(null);setTopbarHistory([]);
 };
 const back=()=>{if(panel){close();return;}if(view==="planet"){setView("galaxy");return;}if(planetId){setPlanetId(null);return;}setMapFocusSystemId(systemId);setView("starmap");setSystemId(null);};
 const open=(next:Panel)=>{setTopbarHistory([]);setProfileFromAlliance(false);setProfileFromReports(false);setAllianceParent(null);if(next==="alliance")setAllianceTarget(null);setPanel(previous=>previous===next?null:next);};
 const openMovement=useCallback((ids:string[])=>{
   const first=fleets.fleetMovements.ownMovements.find(m=>m.orderId===ids[0]);
   const same=ids.length===1&&first?.batchId?fleets.fleetMovements.ownMovements.filter(m=>m.batchId===first.batchId&&m.originPlanetId===first.originPlanetId&&m.targetPlanetId===first.targetPlanetId&&m.submittedAt===first.submittedAt&&m.dueAt===first.dueAt&&m.kind===first.kind).map(m=>m.orderId):ids;
   setMovementIds(same);setPanel("movement");
 },[fleets.fleetMovements.ownMovements]);
 const mapFleetNames=useMemo(()=>new Map(fleets.allFleets.map(f=>[f.id,carrierName(f)])),[fleets.allFleets]);
 const enterMapSystem=useCallback((_:string,id?:string)=>{if(id){setSystemId(id);setPlanetId(null);setView("galaxy");}},[]);
 const rememberTopbar=()=>{if(panel&&(panel==='rankings'||panel==='settings'||panel==='chat'||panel==='reports'||topbarHistory.length))setTopbarHistory(value=>[...value,{panel,allianceTarget,playerTarget,allianceParent,profileFromAlliance,profileFromReports}]);};
 const openAlliance=(id:string)=>{rememberTopbar();setProfileFromAlliance(false);setAllianceParent(panel==='alliance'?{target:allianceTarget}:null);setAllianceTarget(id);setPanel("alliance");};
 const openPlayer=(id:string)=>{rememberTopbar();setProfileFromAlliance(panel==="alliance");setProfileFromReports(panel==="reports");setPlayerTarget(id);setPanel(id===session.player.id?"commander":"player");};
 useEffect(()=>{
  const link=(event:Event)=>{const parsed=GameLinkSchema.safeParse((event as CustomEvent).detail);if(!parsed.success)return;const target=parsed.data;
   if(target.kind==='planet'){navigateToPlanet(target.id);return;}
   if(target.kind==='player')openPlayer(target.id);else openAlliance(target.id);
  };
  const notice=(event:Event)=>{const value=(event as CustomEvent).detail;if(typeof value==='string')setNotice(value);};
  const compose=(event:Event)=>{const id=(event as CustomEvent).detail;if(typeof id!=='string')return;setComposeRequest({to:gameLink('player',id),nonce:Date.now()});setTopbarHistory([]);setPanel('reports');};
  window.addEventListener('gofa:link',link);window.addEventListener('gofa:notice',notice);window.addEventListener('gofa:compose',compose);
  return()=>{window.removeEventListener('gofa:link',link);window.removeEventListener('gofa:notice',notice);window.removeEventListener('gofa:compose',compose);};
 });
 // The sector/map cache is required for the first paint. Fleet roster and
 // movement reads are panel data and must not turn a slow or unavailable
 // roster endpoint into a blank/disconnected game shell.
 if((!space.sectorReady||!space.galaxyMapReady)&&(!space.sector||!space.galaxyMap))return <GameBootLoader label={error||"正在下载银河数据"}/>;
 if(!space.sector||!space.galaxyMap)return <><GameBootLoader label={error||"银河资料加载失败"}/><p className="live-ui-notice" role="alert">银河资料尚未准备完成。<button onClick={()=>{setError("");space.setSectorRefresh(v=>v+1);}}>重试加载</button></p></>;
 const activeError=error||space.planetOverviewError||fleets.fleetOverviewError||fleets.movementError||((panel==='fleet'||panel==='scan')?scanStateError:'')||(panel==='reports'?reportReads.error:'')||(planetId&&panel!=='bookmarks'?bookmarks.error:'');
 const enteredEconomy=space.planetOverview.planets.find(p=>p.planet.id===planetId)?.economy;
 return <main className={`ui-redesign ui-redesign--faithful${deviceOptions.reducedMotion?' ui-redesign--reduced-motion':''}${view==="starmap"?" ui-redesign--starmap":""}${panel||(focused&&view==="galaxy")?" ui-redesign--panel-open":""}${focused&&view==="galaxy"?" ui-redesign--planet-focus":""}${isFullscreenLivePanel(panel)?" ui-redesign--modal":""}`}>
   <header className="ui-redesign__topbar" aria-label="指挥官状态">{view==="galaxy"&&!focused?<div className="ui-redesign__legacy-system">系统： <strong>{system?.name}</strong>{systemController?.owner?<div aria-label="星系所有者">所有者： <span style={{color:systemController.voidPresence?VOID_LABEL_COLOR:DIPLOMACY_LABEL_COLORS[systemController.affiliation]}}>{systemController.owner}</span></div>:null}</div>:null}</header>
  <div className="ui-redesign__original-quickbar" aria-label="原作功能栏">
   {nav.map(item=><button key={item.label} type="button" className="legacy-hud-button" title={item.label} aria-label={item.label} aria-pressed={item.panel!==null&&panel===item.panel} disabled={item.panel===null} onClick={()=>item.panel&&open(item.panel)}><LegacyGlyph kind={item.glyph} size={39}/>{item.panel==='reports'&&(reportReads.unreadIds.size+socialAttention.mailUnread)>0?<><b className="legacy-badge" aria-label="有未读信息">!</b><span className="legacy-unread-count">{reportReads.unreadIds.size+socialAttention.mailUnread}</span></>:null}{item.panel==='alliance'&&attention.allianceRequests?<b className="legacy-badge" aria-label="有待处理联盟请求">!</b>:null}{item.panel==='starlist'&&attention.planetWork?<b className="legacy-badge" aria-label="有已完成的星球工作">!</b>:null}</button>)}
   <div className="ui-redesign__credits" aria-label={`星际货币 ${session.player.credits??0}`}><button type="button" className="legacy-credit-mark" aria-label="信用点兑换码" onClick={()=>setRedeemOpen(true)}><img src="/assets/preview-ui/commander/credit-mark.svg" alt=""/></button><strong>{(session.player.credits??0).toLocaleString("en-US")}</strong></div>

   <div className="legacy-avatars"><button className="live-ui-avatar-button" aria-label={`指挥官 ${session.player.name}`} onClick={()=>open("commander")}><OriginalCommanderPortrait species={session.player.species}/></button><OriginalExperienceTrack totalXpUnits={xp.experience.totalXpUnits} level={xp.experience.commanderLevel}/><OriginalCommanderPortrait advisor/></div>
   <div className="legacy-rank" aria-label={`指挥官等级 ${xp.experience.commanderLevel}`}><span><LegacyGlyph kind="rank" size={43}/></span><OriginalExperienceTrack totalXpUnits={xp.experience.totalXpUnits} level={xp.experience.commanderLevel}/></div>
  </div>
  <section className="ui-redesign__workspace" aria-label="游戏界面">
   <div className={`ui-redesign__scene ui-redesign__scene--${view}`}>
    {view==="starmap"&&space.galaxyMap?<LegacyStarMap systems={mapSystems} markers={markers.marks} onMarker={navigateToPlanet} threatenedSystemIds={threatenedSystemIds} initialFocusSystemId={mapFocusSystemId} initialMode={mapMode} onModeChange={setMapMode} movements={fleets.fleetMovements.ownMovements} now={fleets.fleetMovements.ownMovements.length?movementNow:0} fleetNames={mapFleetNames} onMovement={openMovement} onEnter={enterMapSystem}/>:null}
    {view==="galaxy"&&system?<LegacySystemScene markers={markers.marks} key={system.id} systemId={system.id} systemName={system.name} planets={systemPlanets} focusedPlanet={focused} incoming={fleets.fleetMovements.incoming} obscured={panel!==null} movements={fleets.fleetMovements.ownMovements} now={movementNow} fleetNames={new Map(fleets.allFleets.map(f=>[f.id,carrierName(f)]))} onMovement={id=>openMovement([id])} onOwner={focusedOwner?()=>openPlayer(focusedOwner):undefined} intelligence={focusedView&&!focused?.own?<LivePlanetIntelligence intelligence={focusedView.intelligence}/>:undefined} onBookmark={focused?()=>{void markers.refresh();setMarkPlanet({id:focused.id,name:focused.name});}:undefined} bookmarked={bookmarks.rows.some(row=>row.planetId===focused?.id&&row.bookmarked)||markers.marks.some(row=>row.planetId===focused?.id)} bookmarkPending={bookmarks.pending||bookmarks.loading||Boolean(bookmarks.error)} onFocus={p=>setPlanetId(p.id)} onEnter={p=>focus(p,true)} onClearFocus={()=>setPlanetId(null)} onDispatch={kind=>{if(kind==="espionage")setPanel("espionage");else{setDispatchKind(kind);setPanel("dispatch");}}}/>:null}
    {view==="planet"&&focused?<>
     <div className="ui-redesign__planet ui-redesign__planet--planet original-planet-body" data-planet-art={focused.image}><img src={planetBodyArt(focused.image)} alt="" draggable={false}/></div>
     {panel!=="planet"&&enteredEconomy?<PlanetResourceHud planet={focused} inventory={projectLiveInventory(enteredEconomy,movementNow)} perHour={enteredEconomy.perHour}/>:null}
     {!panel?<button className="legacy-edge-tab legacy-building-tab" aria-label="打开建筑列表" onClick={()=>setPanel("planet")}><Wrench size={30}/></button>:null}
    </>:null}
    <OriginalTaskShortcut count={pendingTasks} onOpen={()=>open('scan')}/>
    <div className="legacy-bottom">{view!=="starmap"?<button type="button" className="legacy-return" aria-label={view==="planet"?"返回星系":focused?"返回星系总览":"返回星图"} onClick={back}><LegacyGlyph kind="back" size={30}/></button>:<span/>}<button className="legacy-color-control" aria-label="母舰控制面板" onClick={()=>open("mothership")}><span className="legacy-control-glyph"><i/><i/><i/><i/></span></button></div>
   </div>
   {/* Retain the member list DOM beneath a profile, including tab and scroll. */}
   {panel==="alliance"||retainAlliance?<div className="legacy-panels legacy-panels--alliance" hidden={retainAlliance} style={retainAlliance?{display:"none"}:undefined}>
    <LiveAlliancePanel active={panel==="alliance"} key={session.player.id} client={client} allianceId={allianceTarget??space.galaxyMap.viewer.allianceId} refreshSignal={allianceGeneration} onPlayer={openPlayer} onAlliance={openAlliance} onChanged={()=>{setAllianceGeneration(v=>v+1);void markers.refresh();space.setSectorRefresh(v=>v+1);space.setSystemRefresh(v=>v+1);void refreshSession().catch(()=>setError("会话刷新失败"));}} onClose={close}/>
   </div>:null}
   {panel==="reports"||retainReports?<div className="legacy-panels legacy-panels--reports" hidden={retainReports} style={retainReports?{display:"none"}:undefined}>
    <LiveInformationPanel active={panel==="reports"} key={session.player.id} composeRequest={composeRequest} onComposeConsumed={()=>setComposeRequest(undefined)} client={client} viewerId={session.player.id} viewerName={session.player.name} planetImages={Object.fromEntries((space.sector?.systems.flatMap(s=>s.planets)??[]).map(p=>[p.id,planetBodyArt(planetAppearance(p)[1])]))} refreshSignal={reportGeneration} unreadIds={reportReads.unreadIds} onRead={reportReads.markRead} onReadStateChange={()=>{void reportReads.refresh();void socialAttention.refresh();}} onPlanetNavigate={navigateToPlanet} onPlayerNavigate={openPlayer} onClose={close}/>
   </div>:null}
   {panel==='rankings'||topbarHistory.some(entry=>entry.panel==='rankings')?<div className="legacy-panels legacy-panels--rankings" hidden={panel!=='rankings'} style={panel!=='rankings'?{display:'none'}:undefined}><LiveRankingPanel client={client} onPlayer={openPlayer} onAlliance={openAlliance} onClose={close}/></div>:null}
   {panel==='settings'||topbarHistory.some(entry=>entry.panel==='settings')?<div className="legacy-panels legacy-panels--settings" hidden={panel!=='settings'} style={panel!=='settings'?{display:'none'}:undefined}><LiveSettingsPanel session={session} onCommander={()=>openPlayer(session.player.id)} onCredits={()=>setRedeemOpen(true)} onLogout={logout??(async()=>{await client.authenticate('/api/logout');await client.transitionSessionIdentity(null);await refreshSession();})} onClose={close}/></div>:null}
   {panel&&panel!=="alliance"&&panel!=="reports"&&panel!=='rankings'&&panel!=='settings'?<div className={panel==="planet"?"live-building-host":`legacy-panels legacy-panels--${panel}`}>
    {panel==='chat'?<LiveGlobalChat client={client} hasAlliance={!!space.galaxyMap.viewer.allianceId} allianceId={space.galaxyMap.viewer.allianceId} onClose={close} onRead={()=>void socialAttention.refresh()}/>:panel==='bookmarks'?<LiveBookmarkPanel bookmarks={bookmarks} markers={markers} viewerName={session.player.name} onPlanet={navigateToPlanet} onClose={close}/>
    :panel==="starlist"?<LivePlanetList planets={planets} overview={space.planetOverview} incoming={fleets.fleetMovements.incoming} now={movementNow} bookmarks={bookmarks} scrollTop={listScrollPositions.current.starlist} onScrollTopChange={scrollTop=>{listScrollPositions.current.starlist=scrollTop;}} onFocus={p=>focus(p)} onSelect={p=>focus(p,true)} onClose={close}/>
    :panel==="fleet"?<LiveFleetPanel client={client} fleets={fleets.allFleets} groups={fleets.fleetGroups} planets={planets} missions={scanMissions} movements={fleets.fleetMovements.ownMovements} now={movementNow} onMovement={id=>openMovement([id])} onPlanet={id=>{const target=planets.find(p=>p.id===id);if(target)focus(target);}} scrollTop={listScrollPositions.current.fleet} onScrollTopChange={rememberFleetScroll} refreshSignal={`${fleetGeneration}:${space.planetRefresh.generation}`} onChanged={()=>{void fleets.refreshFleetRosterOnce();void space.refreshPlanetOverview();}} onClose={close}/>
    :panel==="scan"?<LiveScanPanel client={client} identityKey={session.player.id} planets={planets} refreshSignal={scanGeneration} onFleetChanged={()=>{void fleets.refreshFleetRosterOnce();void fleets.refreshMovementOnce();void space.refreshPlanetOverview();void refreshSession().catch(()=>setError("会话刷新失败"));}} onScanChanged={()=>advanceRefresh("scan")} onDevelopmentClaim={(claim,position)=>{xp.onClaim(claim,position);void refreshSession().catch(()=>setError("会话刷新失败"));void space.refreshPlanetOverview();}} onClose={close}/>
:panel==="planet"&&focused?<LiveBuildingPanel onDevelopmentClaim={xp.onClaim} key={focused.id} client={client} viewerId={session.player.id} credits={session.player.credits??0} planet={focused} refreshSignal={space.planetRefresh} prefetchedBase={focused.own?prefetchedBuildingBase:undefined} onChanged={()=>{void attention.refresh();void space.refreshPlanetOverview();}} onAbandoned={()=>{setPanel(null);setView("galaxy");space.setSectorRefresh(v=>v+1);space.setSystemRefresh(v=>v+1);space.setPlanetRefresh(v=>({generation:v.generation+1,planetId:focused.id}));}} onClose={close} onScan={()=>setPanel("scan")}/>
    :panel==="dispatch"&&focused?<LiveDispatchPanel playerId={session.player.id} missions={scanMissions} movements={fleets.fleetMovements.ownMovements} key={`${focused.id}:${dispatchKind}`} client={client} target={focused} kind={dispatchKind} planets={planets} onNotice={setNotice} onChanged={refreshAfterCommand} onClose={close}/>
    :panel==="espionage"&&focused?<LiveEspionagePanel key={focused.id} client={client} targetId={focused.id} targetName={focused.name} onNotice={setNotice} onChanged={refreshAfterCommand} onClose={close}/>
    :panel==="commander"?<LiveCommanderPanel client={client} playerId={session.player.id} currentSeasonId={session.player.commanderSeasonId} commanderName={session.player.name} species={session.player.species} totalXpUnits={xp.experience.totalXpUnits} assets={{citadels:currentSector!.systems.flatMap(s=>s.planets).filter(p=>p.ownerId===session.player.id&&p.planetType==="citadel").length,carriers:fleets.allFleets.filter(f=>f.ownerId===session.player.id&&f.status!=="destroyed").length,ships:commanderShipCount(space.galaxyMap,fleets.allFleets,session.player.id)}} inventoryPlanetId={mothershipAnchor??planets.find(p=>p.own)?.id} collection={mothership.snapshot?.ownerId===session.player.id?mothership.snapshot:undefined} onSnapshot={()=>{void refreshSession().catch(()=>setError("会话刷新失败"));void space.refreshPlanetOverview();}} onCreditsChange={()=>{void refreshSession().catch(()=>setError("会话刷新失败"));}} onAllianceSelect={openAlliance} onClose={close}/>
    :panel==="player"&&playerTarget?<LivePlayerPanel key={`${session.player.id}:${playerTarget}`} client={client} playerId={playerTarget} onAlliance={openAlliance} onBack={close} planetImages={Object.fromEntries((space.sector?.systems.flatMap(s=>s.planets)??[]).map(p=>[p.id,planetBodyArt(planetAppearance(p)[1])]))} onPlanet={navigateToPlanet} onChanged={refreshAfterCommand} onClose={close}/>
    :panel==="mothership"?<LiveMothershipPanel onDevelopmentClaim={xp.onClaim} client={client} controller={mothership} fleets={fleets.allFleets} planets={planets.filter(p=>p.own)} onChanged={()=>{setNotice("母舰指令已确认");refreshAfterCommand();}} onNavigate={id=>{const target=planets.find(p=>p.id===id);if(target)focus(target);}} onClose={close}/>
    :panel==="movement"?<LiveMovementPanel key={movementIds.join(":")} client={client} movements={fleets.fleetMovements.ownMovements} fleet={fleets.allFleets.find(f=>f.id===fleets.fleetMovements.ownMovements.find(m=>m.orderId===movementIds[0])?.fleetId)} fleetNames={new Map(fleets.allFleets.map(f=>[f.id,carrierName(f)]))} selectedIds={movementIds} planetNames={new Map(planets.map(p=>[p.id,p.name]))} planetImages={new Map(planets.map(p=>[p.id,p.image]))} now={movementNow} onSelect={id=>setMovementIds([id])} refresh={fleets.refreshMovementSnapshot} onChanged={refreshAfterCommand} onScan={()=>setPanel("scan")} onNavigate={id=>{const target=planets.find(p=>p.id===id);if(target)focus(target);}} onClose={close}/>
    :<div className="legacy-panel-content"><Title icon={Ship} title="正在读取资料" onClose={close}/><p className="live-ui-unconnected">目标资料尚未准备完成，请返回重新选择。</p></div>}
   </div>:null}
  </section>
  <OriginalExperienceFeedback event={xp.feedback} level={xp.promotion} onComplete={xp.clearFeedback} onLevelComplete={xp.clearPromotion}/>
  {!panel&&!redeemOpen&&!markPlanet&&!(focused&&view==='galaxy')?<button className="original-chat-entry" aria-label="打开全服聊天" aria-pressed={false} onClick={()=>open('chat')}><img src="/assets/preview-ui/chat/entry.png" alt=""/>{socialAttention.chatUnread>0?<b className="legacy-badge">!</b>:null}</button>:null}
  {markPlanet?<PlanetMarkDialog planet={markPlanet} markers={markers} bookmarks={bookmarks} onClose={()=>setMarkPlanet(null)}/>:null}
  {redeemOpen?<CreditRedemptionDialog key={session.player.id} client={client} onClose={()=>setRedeemOpen(false)} onRedeemed={refreshSession}/>:null}
  {activeError?<p className="live-ui-notice" role="alert">{activeError}<button type="button" onClick={()=>{setError("");if(bookmarks.error)void bookmarks.refresh();space.setSectorRefresh(v=>v+1);void space.refreshPlanetOverview();void fleets.refreshFleetRosterOnce();}}>重试</button></p>:null}
  {notice?<p className="live-command-notice" role="status">{notice}<button aria-label="关闭指令提示" onClick={()=>setNotice("")}>×</button></p>:null}
  {connection!=="online"?<p className="live-connection-notice" role="status">{connection==="connecting"?"正在重新连接":"连接已断开，等待恢复"}</p>:null}
 </main>;
}
import {GameLinkSchema,gameLink} from '@gofa/contracts';
import {useSocialAttention} from './useSocialAttention.js';
import {LiveGlobalChat} from './LiveGlobalChat.js';
import {usePlanetMarkers} from './usePlanetMarkers.js';
import {PlanetMarkDialog} from './PlanetMarkDialog.js';
import './social.css';
