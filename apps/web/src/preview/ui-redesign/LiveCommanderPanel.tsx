import {useEffect, useState, type ComponentProps, type ReactNode} from "react";
import {Pencil, Plus, Check, Link as LinkIcon} from "lucide-react";
import {ExpansionLicensePurchaseResultSchema,FleetCapacityExpansionPurchaseResultSchema,PlanetBaseSnapshotSchema,AlliancePlayerSchema,ALLIANCE_ROLE_LABELS, type BlueprintType, type FleetCapacityKind, type MothershipPrivateSnapshot, type SeasonEconomySnapshot} from "@gofa/contracts";
import {carrierNaturalCapacityAtLevel,commanderCumulativeXp, commanderLevelProgressPpm, commanderXpForNextLevel, planetCapacityAtLevel,shipNaturalCapacityAtLevel} from "@gofa/domain";
import {CommanderSkillPanel, COMMANDER_SKILLS, commanderSkillDescription, type CommanderViewModel} from "../../features/social/CommanderSkillPanel.js";
import {usePublicSocialRead} from "../../features/social/usePublicSocialRead.js";
import {LegacyGlyph, type LegacyGlyphKind} from "./LegacyGlyph.js";
import {ORIGINAL_COMMANDER_ACHIEVEMENTS} from "./commander-original-data.js";
import "./live-commander.css";

type Props = Omit<ComponentProps<typeof CommanderSkillPanel>, "render"|"onMothership"> & {
  assets?: {citadels:number; ships:number|null; carriers:number};
  inventoryPlanetId?:string;
  collection?:Pick<MothershipPrivateSnapshot,"blueprintItems"|"blueprints"|"voidCrystals">;
};
const n=(value:number|null|undefined)=>value==null?"":value.toLocaleString("en-US");
const parseBase=(payload:unknown)=>PlanetBaseSnapshotSchema.parse(payload);
const parseAlliancePlayer=(payload:unknown)=>AlliancePlayerSchema.parse(payload);
const stones=[{key:"redGodstone",name:"神石——红色",color:"#ff202d"},{key:"blueGodstone",name:"神石——蓝色",color:"#09baff"},{key:"yellowGodstone",name:"神石——黄色",color:"#ffeb19"}] as const;
const blueprintItems=[
  {type:"fighterMk2Blueprint",name:"二型战斗机蓝图"},
  {type:"bomberMk2Blueprint",name:"二型轰炸机蓝图"},
  {type:"interceptorMk2Blueprint",name:"二型拦截机蓝图"},
  {type:"freighterMk2Blueprint",name:"二型运输舰蓝图"},
  {type:"carrierMk2Blueprint",name:"二型航母蓝图"},
  {type:"carrierMk3Blueprint",name:"三型航母蓝图"}
] as const satisfies readonly {type:BlueprintType;name:string}[];
const items=[
  {key:"planet",name:"上限扩充器——星球",description:"将我们当前的系外星球上限增加 1。",glyph:"planet"},
  {key:"carrier",name:"上限扩充器——航母飞船",description:"将我们当前的航母飞船上限增加 1。",glyph:"carrier"},
  {key:"ships",name:"上限扩充器——飞船",description:"将我们当前的飞船上限增加 150。",glyph:"carrier"},
  {key:"cluster",name:"上限扩充器——集群",description:"提高可以创建的航母飞船集群数量。",glyph:"fleetGroup"},
  {key:"void",name:"Void 水晶",description:"在一个星球的船舰厂开启 Void 航母飞船的生产。",glyph:"crystal"}
] as const;

export function LiveCommanderPanel(props:Props){
  return <CommanderSkillPanel {...props} render={state=><CommanderView {...props} state={state}/>}/>;
}
function Round({label,children,onClick,disabled=false,asset}:{label:string;children?:ReactNode;onClick?():void;disabled?:boolean;asset?:string}){
  const profileArt:Record<string,string>={"指挥官链接":"profile-link","修改指挥官名称":"profile-edit","种族信息":"profile-info","查看联盟":"profile-alliance"};
  const original=profileArt[label];
  return <button type="button" className={`legacy-circle commander-round${asset||original?" commander-round--asset":""}`} aria-label={label} title={disabled?`${label}（暂未开放）`:label} disabled={disabled} onClick={onClick}>
    {original?<img src={`/assets/preview-ui/commander/${original}.png`} alt=""/>:asset?<img src={`/assets/preview-ui/carrier-controls/${asset}.svg`} alt=""/>:children}
  </button>;
}
function Band({children}:{children:ReactNode}){return <h3 className="commander-band">{children}</h3>;}
function Track({value,label,unknown=false}:{value:number;label:string;unknown?:boolean}){
  return <span className={`commander-track${unknown?" is-unknown":""}`} role={unknown?undefined:"progressbar"} aria-label={label} aria-valuemin={unknown?undefined:0} aria-valuemax={unknown?undefined:100} aria-valuenow={unknown?undefined:Math.round(value)}><i style={{width:`${Math.max(0,Math.min(100,value))}%`}}/></span>;
}

export function CommanderView({state:s,assets,inventoryPlanetId,collection,...props}:Props&{state:CommanderViewModel}){
  const [expanded,setExpanded]=useState<string|null>(null);
  const [notice,setNotice]=useState("");
  const [economyView,setEconomyView]=useState<SeasonEconomySnapshot|null>(s.economy);
  useEffect(()=>setEconomyView(s.economy),[s.economy]);
  const allianceProfile=usePublicSocialRead({client:props.client,path:`/api/alliance-player/${encodeURIComponent(props.playerId)}`,parse:parseAlliancePlayer,errorCopy:"联盟职位读取失败"});
  const inventory=usePublicSocialRead({client:props.client,path:s.tab==="items"&&inventoryPlanetId?`/api/planets/${encodeURIComponent(inventoryPlanetId)}/base`:null,parse:parseBase,errorCopy:"物品库存读取失败"});
  const godstones=inventory.snapshot?.planet.ownerId===props.playerId?inventory.snapshot.godstones:null;
  const name=s.profile?.player.commanderName??props.commanderName??"";
  return <section className="legacy-panel-content commander-original" role="dialog" aria-modal="true" aria-label="指挥官">
    <header className="commander-header"><LegacyGlyph kind="rank" size={42}/><h2>指挥官</h2><div>
      <Round label="指挥官链接" onClick={()=>void copyGameLink('player',props.playerId)}><LinkIcon/></Round><Round label="关闭面板" onClick={props.onClose} asset="close"/>
    </div></header>
    <nav className="commander-tabs" aria-label="指挥官页面">{([['profile','资料'],['skills','技能'],['items','物品'],['achievements','成就']] as const).map(([tab,label])=><button type="button" key={tab} className={s.tab===tab?"is-active":""} aria-current={s.tab===tab?"page":undefined} onClick={()=>{s.setTab(tab);setExpanded(null);setNotice("");}}>{label}</button>)}</nav>
    <div className="commander-scroll" key={s.tab}>
      {s.tab==="profile"?<>
        <section className="commander-profile" aria-label="玩家信息">
          <div className="commander-profile-fields"><Band>玩家信息</Band><dl>
            <dt>名称:</dt><dd>{name}<Round label="修改指挥官名称" disabled><Pencil/></Round></dd>
            <dt>等级:</dt><dd aria-label="军衔资料尚未提供"></dd>
            <dt>种族:</dt><dd>{{terran:"TERRAN 族",nivelian:"Nivelian 族",vossk:"Vossk 族"}[props.species??""]??props.species}<Round label="种族信息" onClick={()=>setNotice(`当前种族：${{terran:"人类",nivelian:"Nivelian 族",vossk:"Vossk 族"}[props.species??""]??props.species??"—"}`)} asset="info"/></dd>
            <dt>级别:</dt><dd>{n(s.snapshot?.commanderLevel)}</dd>
            <dt>联盟:</dt><dd>{s.profile?.alliance?.name??""}<Round label="查看联盟" disabled={!s.profile?.alliance||!props.onAllianceSelect} onClick={()=>s.profile?.alliance&&props.onAllianceSelect?.(s.profile.alliance.id)}><LegacyGlyph kind="social" size={24}/></Round></dd>
            <dt>位置:</dt><dd>{allianceProfile.snapshot?.role?ALLIANCE_ROLE_LABELS[allianceProfile.snapshot.role]:''}</dd>
          </dl></div>
          <div className="commander-portrait"><img src={props.species==="nivelian"?"/assets/preview-ui/commander/nivelian.png":"/assets/preview-ui/commander/terran-cutout.png"} alt="指挥官头像"/>
            <div className="commander-xp-readout"><span>经验值:</span> {s.snapshot&&props.totalXpUnits!=null?(commanderXpForNextLevel(s.snapshot.commanderLevel)===null?"MAX":`${n(Math.max(0,props.totalXpUnits-commanderCumulativeXp(s.snapshot.commanderLevel)))} / ${n(commanderXpForNextLevel(s.snapshot.commanderLevel))}`):""}</div>
            <Track label="本级指挥官经验" unknown={!s.snapshot} value={s.snapshot?commanderLevelProgressPpm(props.totalXpUnits??0,s.snapshot.commanderLevel)/10000:0}/>
          </div>
        </section>
        <section className="commander-properties" aria-label="财产与自然极限">
          <div className="commander-property-column"><Band>你的财产</Band><dl>
            <dt>堡垒:</dt><dd>{n(assets?.citadels)}</dd>
            <dt>系外星球:</dt><dd>{s.economy?`${n(s.economy.capacity.ownedPlanets)} / ${n(s.economy.capacity.total)}`:""}</dd>
            <dt>航母飞船:</dt><dd>{economyView?.fleetCapacity?<FleetCapacityUsage value={economyView.fleetCapacity.carrier}/>:n(assets?.carriers??s.fleetCount)}</dd>
            <dt>船舶:</dt><dd>{economyView?.fleetCapacity?<FleetCapacityUsage value={economyView.fleetCapacity.ship}/>:assets?.ships == null ? "" : n(assets.ships)}</dd>
          </dl></div>
          <div className="commander-natural-column"><Band>自然极限</Band><div className="commander-natural-rows">
            <NaturalRow label="系外星球" level={s.snapshot?.commanderLevel} natural={s.economy?.capacity.natural} next={s.economy?.capacity.nextUnlockLevel} gain={s.economy?.capacity.nextUnlockLevel?Math.max(0,planetCapacityAtLevel(s.economy.capacity.nextUnlockLevel,0,0).natural-s.economy.capacity.natural):null}/>
            <NaturalRow label="航母飞船" level={s.snapshot?.commanderLevel} natural={economyView?.fleetCapacity?.carrier.natural} next={economyView?.fleetCapacity?.carrier.nextUnlockLevel} gain={economyView?.fleetCapacity?.carrier.nextUnlockAmount} naturalAtLevel={carrierNaturalCapacityAtLevel}/><NaturalRow label="船舶" level={s.snapshot?.commanderLevel} natural={economyView?.fleetCapacity?.ship.natural} next={economyView?.fleetCapacity?.ship.nextUnlockLevel} gain={economyView?.fleetCapacity?.ship.nextUnlockAmount} naturalAtLevel={shipNaturalCapacityAtLevel}/>
          </div></div>
        </section>
        {s.error||s.economyError||s.fleetError?<p role="alert">{s.error||s.economyError||s.fleetError}</p>:null}
      </>:s.tab==="skills"?<>
        {s.snapshot?<><section className="commander-skills-summary"><Band>技能点管理</Band><div><p>下一个技能点:<br/>可用技能点: <b>{s.snapshot.unspentCommanderPoints}</b></p><div><span>{s.snapshot.nextCommanderPointLevel===null?"已达上限":`级别 ${s.snapshot.nextCommanderPointLevel}`}</span><Track label="下一技能点" value={s.snapshot.nextCommanderPointLevel?s.snapshot.commanderLevel/s.snapshot.nextCommanderPointLevel*100:100}/></div></div></section>
          {COMMANDER_SKILLS.map(skill=>{const value=s.snapshot!.skills[skill.key];const level=value?.level??0;const glyph=({metalSpecialist:"metal",gasSpecialist:"gas",crystalSpecialist:"crystal",bargaining:"credit",storageSpecialist:"cargo",smuggler:"carrier",planetaryConstruction:"hq",engineer:"upgrade"} as Record<string,LegacyGlyphKind>)[skill.key];return <article className="commander-skill" key={skill.key}>
            <Round label={`查看${skill.label}效果`} asset="info" onClick={()=>setExpanded(expanded===skill.key?null:skill.key)}/><strong>{skill.label}:</strong><span className="commander-skill-icon">{skill.art?<img width="32" height="32" src={`/assets/preview-ui/commander-skills/${skill.art}.png`} alt=""/>:<LegacyGlyph kind={glyph!} size={24}/>}</span><div className="commander-skill-meter"><span>{skill.unavailable?"暂未开放":`${level}/10`}</span><Track label={`${skill.label}等级`} value={level*10}/></div><b className="commander-skill-cost">{skill.unavailable?"":n(value?.nextLevelCost)}</b><Round label={`提升${skill.label}`} disabled={s.pendingSkill!==null||!value||value.available===false||!!skill.unavailable||level===10} onClick={()=>void s.allocate(skill.key)}>{level===10?<Check/>:<Plus/>}</Round>
            {expanded===skill.key?<p className="commander-skill-description">{skill.art?commanderSkillDescription(skill,level):`${skill.effect} ${level*skill.percentPerLevel}%${value?.nextLevelCost!==null?` → ${(level+1)*skill.percentPerLevel}%`:""}`}</p>:null}
          </article>;})}</>:<p role={s.error?"alert":"status"}>{s.error||"正在读取技能资料"}</p>}
      </>:s.tab==="items"?<section className="commander-items" aria-label="指挥官物品">
        <ItemRow title="双倍经验值加速" description="将你行动中获得的经验值加倍。" glyph="rank" art="experience" quantity={null}/>
        {stones.map(stone=><ItemRow key={stone.key} title={stone.name} description="用于航母飞船的神石升级。" glyph="citadel" color={stone.color} art={stone.key.replace('Godstone','-godstone')} quantity={godstones?godstones[stone.key]:null}/>)}
        {items.map(item=>{
          const capacityKind:FleetCapacityKind|null=item.key==="carrier"?"carrier":item.key==="ships"?"ship":null;
          const capacity=capacityKind?economyView?.fleetCapacity?.[capacityKind]:null;
          const updateEconomy=(next:SeasonEconomySnapshot)=>{setEconomyView(next);props.onCreditsChange?.(next.balances.credits);};
          return <ItemRow key={item.key} title={item.name} description={item.description} glyph={item.glyph} art={item.key}
            quantity={capacity?.purchasedExpansions??(item.key==="void"?collection?.voidCrystals??null:null)}
            detail={item.key==="planet"&&economyView?`已生效：永久 ${economyView.capacity.permanentActive} · 本赛季 ${economyView.capacity.seasonalActive}`:capacity?`已扩容 +${n(capacity.purchasedBonus)} · 当前上限 ${n(capacity.total)}`:item.key==="void"?"全账号共享；每艘消耗 50 颗，需要 20 级船舰厂。":undefined}
            action={item.key==="planet"&&economyView?<PlanetExpansionPurchase client={props.client} economy={economyView} onEconomy={updateEconomy} onMessage={setNotice}/>:capacityKind&&economyView?.fleetCapacity?<FleetCapacityExpansionPurchase kind={capacityKind} client={props.client} economy={economyView} onEconomy={updateEconomy} onMessage={setNotice}/>:undefined}/>;
        })}
        {blueprintItems.map(blueprint=><ItemRow key={blueprint.type} title={blueprint.name} description="已获得的蓝图可在母舰蓝图研究模块中使用。" glyph="carrier" art="blueprints" quantity={collection?collection.blueprintItems.find(item=>item.type===blueprint.type)?.count??0:null} detail={collection?.blueprints.includes(blueprint.type)?"本赛季已研究":undefined}/>)}
        {inventory.error?<p role="alert">{inventory.error}</p>:null}
      </section>:<section className="commander-achievements" aria-label="成就列表">
        <div className="commander-achievements-summary"><span>成就统计尚未开放</span><span>在 Game Center 中查看 <Round label="在 Game Center 中查看" disabled><span className="commander-gamecenter"/></Round></span></div>
        {ORIGINAL_COMMANDER_ACHIEVEMENTS.map((name,index)=><article key={name}><img className="commander-achievement-icon" src={`/assets/preview-ui/commander/achievement-${index}.png`} alt=""/><div><h3>{name}</h3><span className="commander-stars" aria-label="成就星级尚未开放">★★★★★</span><Track label="成就进度尚未开放" value={0} unknown/></div><Round label={`查看成就 ${name}`} asset="next" disabled/></article>)}
      </section>}
    </div>
    {s.toast||notice?<p className="commander-notice" role="status">{s.toast||notice}</p>:null}
  </section>;
}

function NaturalRow({label,level,natural,next,gain,naturalAtLevel=(value)=>planetCapacityAtLevel(value,0,0).natural}:{label:string;level?:number;natural?:number;next?:number|null;gain?:number|null;naturalAtLevel?:(level:number)=>number}){
  if(natural==null)return <div className="commander-natural-row is-unavailable" aria-label={`${label}自然极限`} title="试玩尚未提供此项规则"/>;
  let previous=level??1;
  while(previous>1&&naturalAtLevel(previous-1)===natural)previous--;
  return <div className="commander-natural-row" aria-label={`${label}自然极限`}><b>{n(natural)}</b><div><span>{next===null?"已达上限":next?`级别 ${next}`:"—"}</span><Track label={`${label}下一次自然增长`} value={next&&level?(level-previous)/(next-previous)*100:0} unknown={next==null}/></div><em>{gain!=null?`+${gain}`:"—"}</em></div>;
}
function FleetCapacityUsage({value}:{value:NonNullable<SeasonEconomySnapshot["fleetCapacity"]>[FleetCapacityKind]}){
  return <>{n(value.committed)} / {n(value.total)}{value.reserved?` · 排产 ${n(value.reserved)}`:""}{value.overflow?` · 超限 ${n(value.overflow)}`:""}</>;
}
function ItemRow({title,description,glyph,color,art,quantity,detail,action}:{title:string;description:string;glyph:LegacyGlyphKind;color?:string;art?:string;quantity:number|null;detail?:string;action?:ReactNode}){
  return <article className="commander-item"><div><Band>{title}</Band><p>{description}</p><footer><span>数量 <b>{n(quantity)}</b>{detail?<small>{detail}</small>:null}</span><span className="commander-item-unavailable">{quantity===null&&!detail?"暂未开放":""}</span>{action}</footer></div><div className={`commander-item-art${art?" commander-item-art--original":""}`} style={{color}}>{art?<img src={`/assets/preview-ui/commander/item-${art}.png`} alt=""/>:<LegacyGlyph kind={glyph} size={80}/>}</div></article>;
}

function PlanetExpansionPurchase({client,economy,onEconomy,onMessage}:{client:Props["client"];economy:SeasonEconomySnapshot;onEconomy(next:SeasonEconomySnapshot):void;onMessage(message:string):void}){
  const [pending,setPending]=useState(false);
  const offer=economy.offers.permanent;
  const soldOut=economy.capacity.ownedPermanent>=20;
  const disabled=pending||soldOut||!offer.salesOpen||economy.balances.credits<offer.creditPrice;
  const purchase=async()=>{
    if(disabled)return;
    setPending(true);
    try{
      const result=ExpansionLicensePurchaseResultSchema.parse(await client.command<unknown>("/api/season/expansion-licenses",{
        kind:"permanent",credentialsToUse:0,quoteVersion:offer.quoteVersion,quoteFingerprint:offer.quoteFingerprint,
        maxCreditsToSpend:offer.creditPrice,idempotencyKey:globalThis.crypto?.randomUUID?.()??`planet-expansion-${Date.now()}`
      }));
      onEconomy(result.economy); onMessage("星球扩容器已购买");
    }catch(cause){onMessage(cause instanceof Error?cause.message:"星球扩容器购买失败");}
    finally{setPending(false);}
  };
  return <button type="button" className="commander-item-purchase" disabled={disabled} onClick={()=>void purchase()}>{soldOut?"已达上限":pending?"购买中":"购买 · 1999 信用点"}</button>;
}

function FleetCapacityExpansionPurchase({kind,client,economy,onEconomy,onMessage}:{kind:FleetCapacityKind;client:Props["client"];economy:SeasonEconomySnapshot;onEconomy(next:SeasonEconomySnapshot):void;onMessage(message:string):void}){
  const [pending,setPending]=useState(false);
  const fleetCapacity=economy.fleetCapacity;
  if(!fleetCapacity)return null;
  const track=fleetCapacity[kind];
  const offer=fleetCapacity.offers[kind];
  const soldOut=offer.soldOut||track.purchasedExpansions>=track.maximumPurchasableExpansions;
  const disabled=pending||soldOut||!offer.salesOpen||economy.balances.credits<offer.creditPrice;
  const purchase=async()=>{
    if(disabled)return;
    setPending(true);
    try{
      const result=FleetCapacityExpansionPurchaseResultSchema.parse(await client.command<unknown>("/api/season/fleet-capacity-expansions",{
        kind,quoteVersion:offer.quoteVersion,quoteFingerprint:offer.quoteFingerprint,
        maxCreditsToSpend:offer.creditPrice,idempotencyKey:globalThis.crypto?.randomUUID?.()??`fleet-capacity-${kind}-${Date.now()}`
      }));
      onEconomy(result.economy); onMessage(`${kind==="carrier"?"航母":"飞船"}扩容器已购买`);
    }catch(cause){onMessage(cause instanceof Error?cause.message:"舰队扩容器购买失败");}
    finally{setPending(false);}
  };
  return <button type="button" className="commander-item-purchase" disabled={disabled} onClick={()=>void purchase()}>{soldOut?"已达上限":pending?"购买中":`购买 · ${offer.creditPrice} 信用点`}</button>;
}
import {copyGameLink} from './GameText.js';
