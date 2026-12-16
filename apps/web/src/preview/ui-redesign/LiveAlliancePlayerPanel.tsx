import { useState } from "react";
import {Circle} from './LegacyPanelChrome.js';
import './live-player.css';
import {canManageAllianceMember} from '@gofa/domain';
import {allianceMemberAction,allianceLeadershipTransferCopy} from './alliance-member-action.js';
import {PlanetThumbnail} from './PlanetThumbnail.js';
import {planetBodyArt} from './planet-art.js';
import {
  AllianceCenterSchema,
  AlliancePlayerSchema,
  ALLIANCE_ROLE_LABELS,
} from "@gofa/contracts";
import type { ApiClient } from "../../api/client.js";
import { usePublicSocialRead } from "../../features/social/usePublicSocialRead.js";
import {
  AllianceBand,
  AllianceHeader,
  AllianceRound,
} from "./LiveAlliancePanel.js";
import { playerIdentityColor } from "./player-identity-presentation.js";
const parsePlayer = (value: unknown) => AlliancePlayerSchema.parse(value);
const parseCenter = (value: unknown) => AllianceCenterSchema.parse(value);
export function LivePlayerPanel({
  client,
  playerId,
  onAlliance,
  onClose,
  onPlanet,
  onChanged,
  planetImages,
}: {
  client: ApiClient;
  playerId: string;
  onAlliance(id: string): void;
  onBack(): void;
  onClose(): void;
  onPlanet?(id: string): void;
  onChanged?(): void;
  planetImages?:Record<string,string>;
}) {
  const [generation,setGeneration]=useState(0);
  const read = usePublicSocialRead({
      client,
      path: `/api/alliance-player/${encodeURIComponent(playerId)}${generation?`?refresh=${generation}`:''}`,
      parse: parsePlayer,
      errorCopy: "玩家资料读取失败",
    }),
    s = read.snapshot;
  const center = usePublicSocialRead({
    client,
    path: `/api/alliance-center${generation?`?refresh=${generation}`:''}`,
    parse: parseCenter,
    errorCopy: "联盟权限读取失败",
  }).snapshot;
  const [pending, setPending] = useState(false),
    [notice, setNotice] = useState(""),
    [confirm, setConfirm] = useState<string|null>(null),
    [invited, setInvited] = useState(false);
  const [memberAction,setMemberAction]=useState<{kind:'promote'|'demote'|'kick'|'transfer';commandId:string}|null>(null);
  const [memberError,setMemberError]=useState('');
  const sameAlliance=!!s?.alliance&&s.alliance.id===center?.myAllianceId;
  const relation=s?.alliance?center?.alliances.find(a=>a.id===s.alliance?.id)?.relation:null;
  return (
    <section
      className={`legacy-panel-content alliance-original alliance-player${sameAlliance?' alliance-player--same':''}`}
      role="dialog"
      aria-modal="true"
      aria-label="玩家资料"
    >
      <header className="legacy-panel-title alliance-header player-header">
        <span className="legacy-title-icon"><svg viewBox="0 0 48 48" width="38" height="38" aria-hidden="true"><circle cx="24" cy="12" r="8" fill="currentColor"/><path d="M12 44V32a12 12 0 0 1 24 0v12Z" fill="currentColor"/></svg></span>
        <div className="legacy-title-copy"><h2>玩家资料</h2></div>
        <Circle label="玩家资料链接" className="alliance-round" onClick={()=>void copyGameLink('player',playerId)}><img className="alliance-button-face" src="/assets/preview-ui/alliance/link-face.png" alt=""/></Circle>
        <AllianceRound icon="close" label="关闭面板" onClick={onClose}/>
      </header>
      <div className="alliance-scroll">
        {!s ? (
          <p role={read.error ? "alert" : "status"}>
            {read.error || "正在读取玩家资料"}
          </p>
        ) : (
          <>
            <section className="alliance-player-basic">
              <div>
                <AllianceBand>玩家信息</AllianceBand>
                {(() => {
                  const isVoid = s.player.npcFaction === "void";
                  const speciesLabel = isVoid ? "Void 族人" : ({
                    terran: "TERRAN 族",
                    nivelian: "Nivelian 族",
                    vossk: "Vossk 族",
                  } as Record<string, string>)[s.player.species] ?? s.player.species;
                  return <dl>
                  <dt>名称:</dt>
                  <dd>
                    <span style={{color:playerIdentityColor(s.player)}}>{s.player.name}</span>
                  </dd>
                  <dt>等级:</dt>
                  <dd aria-label={isVoid ? "Void 军衔" : "军衔资料尚未提供"}>{isVoid ? "将军" : ""}</dd>
                  <dt>种族:</dt>
                  <dd>
                    {speciesLabel}
                    <AllianceRound icon="info" label="种族信息" onClick={()=>setNotice(`种族：${speciesLabel}`)}/>
                  </dd>
                  <dt>级别:</dt>
                  <dd>{s.player.level}</dd>
                </dl>;
                })()}
              </div>
              <div className={`player-portrait-frame${s.player.npcFaction === "void" ? " player-portrait-frame--void" : ""}`}><img
                className={`alliance-player-portrait${s.player.npcFaction === "void" ? " alliance-player-portrait--void" : ""}`}
                src={
                  s.player.npcFaction === "void"
                    ? "/assets/preview-ui/void/portrait-hologram.png"
                    : s.player.species === "nivelian"
                    ? "/assets/preview-ui/commander/nivelian.png"
                    : "/assets/preview-ui/commander/terran-cutout.png"
                }
                alt={s.player.npcFaction === "void" ? "Void 族人" : "指挥官"}
              /></div>
            </section>
            <section className="alliance-player-membership">
              <AllianceBand>联盟信息</AllianceBand>
              {s.alliance ? (
                <><div className="player-membership-details"><dl>
                  <dt>联盟:</dt>
                  <dd title={s.role?`联盟职务：${ALLIANCE_ROLE_LABELS[s.role]}`:undefined}>
                    {s.alliance.name} [{s.alliance.tag}]
                    <AllianceRound
                      icon="social"
                      label="查看联盟档案"
                      onClick={() => onAlliance(s.alliance!.id)}
                    />
                  </dd>
                </dl>{sameAlliance&&center?.permissions.manage?<div className="player-member-controls"><span>更改等级</span>{(['promote','demote','kick'] as const).map(action=><AllianceRound key={action} icon={action} label={`${{promote:'提拔',demote:'降职',kick:'踢除'}[action]} ${s.player.name}`} disabled={pending||!center.myRole||!s.role||!canManageAllianceMember(center.myRole,s.role,allianceMemberAction(action,s.role),center.viewerId===playerId)} onClick={()=>{setMemberError('');if(s.role)setMemberAction({kind:allianceMemberAction(action,s.role),commandId:crypto.randomUUID()});}}/>)}</div>:null}</div>
                {sameAlliance?<p className="player-relation-note">你们都是同一个联盟的成员。</p>:relation==='friendly'?<p className="player-relation-note">这些联盟为同盟联盟。<img src="/assets/preview-ui/alliance/stance-friendly.svg" alt="友好联盟"/></p>:relation==='hostile'?<p className="player-relation-note">这些联盟处于交战状态。<img src="/assets/preview-ui/alliance/stance-hostile.svg" alt="敌对联盟"/></p>:null}</>
              ) : (
                <div>
                  <span>{s.player.name} 不是联盟成员</span>
                  <span>
                    邀请加入联盟{" "}
                    <AllianceRound
                      icon="invite"
                      label="邀请加入联盟"
                      disabled={
                        !center?.permissions.recruit ||
                        pending ||
                        invited ||
                        center.requests.some(
                          (r) =>
                            r.playerId === playerId &&
                            r.allianceId === center.myAllianceId,
                        )
                      }
                      onClick={() => setConfirm(crypto.randomUUID())}
                    />
                  </span>
                </div>
              )}
            </section>
            <section className="alliance-player-planets">
              <AllianceBand>系外星球{s.canSeePlanets?`: ${s.planets.length}`:''}</AllianceBand>
              {s.canSeePlanets ? (
                <div className="player-planets-list">
                  {s.planets.map(p=>{const type=({oceanic:'ocean',rocky:'rocky',icy:'ice',jungle:'forest',volcanic:'volcanic',desert:'desert'} as Record<string,string>)[p.planetType];const image=planetImages?.[p.id]??(type?planetBodyArt(type):null);return <div key={p.id} className="player-planet-row"><span className="player-planet-art">{image?<PlanetThumbnail src={image}/>:null}</span><strong>{p.name}</strong><AllianceRound icon="info" label={`聚焦星球 ${p.name}`} onClick={()=>onPlanet?.(p.id)} disabled={!onPlanet}/></div>;})}
                </div>
              ) : (
                <p>该星注册仅对由同一个联盟的成员可用。</p>
              )}
            </section>
          </>
        )}
      </div>
      <footer className="alliance-footer player-footer">
        <button disabled title="举报审核功能尚未实现">
          <img
            className="player-action-art"
            src="/assets/preview-ui/player/report.svg"
            alt=""
          />
          报告
        </button>
        <button disabled title="个人聊天屏蔽功能尚未实现">
          在聊天中屏蔽
          <img className="player-action-art" src="/assets/preview-ui/player/block.svg" alt=""/>
        </button>
        <button onClick={()=>window.dispatchEvent(new CustomEvent('gofa:compose',{detail:playerId}))}>
          新信息
          <img className="player-action-art" src="/assets/preview-ui/player/mail.svg" alt=""/>
        </button>
      </footer>
      {notice && (
        <p className="alliance-toast" role="status">
          {notice}
        </p>
      )}
      {confirm && (
        <div className="alliance-modal-backdrop">
          <section
            className="alliance-modal"
            role="dialog"
            aria-label="确认邀请"
          >
            <AllianceHeader
              title="邀请加入联盟"
              onClose={() => !pending && setConfirm(null)}
            />
            <p>邀请 {s?.player.name} 加入你的联盟？</p>
            <button
              className="alliance-submit"
              disabled={pending}
              onClick={() => {
                if (!center?.myAllianceId || pending) return;
                setPending(true);
                void client
                  .command("/api/alliance-commands", {
                    commandId: confirm,
                    action: {
                      kind: "invite",
                      allianceId: center.myAllianceId,
                      playerId,
                    },
                  })
                  .then(() => {
                    setInvited(true);
                    setConfirm(null);
                    setNotice("邀请已发出");
                    onChanged?.();
                  })
                  .catch((e) =>
                    setNotice(e instanceof Error ? e.message : "邀请失败"),
                  )
                  .finally(() => setPending(false));
              }}
            >
              确认
            </button>
          </section>
        </div>
      )}
      {memberAction&&s&&center?.myAllianceId?<div className="alliance-modal-backdrop"><section className="alliance-modal" role="dialog" aria-label="确认成员管理"><AllianceHeader title={memberAction.kind==='transfer'?'移交首领':'更改等级'} onClose={()=>!pending&&setMemberAction(null)}/><p>{memberAction.kind==='transfer'?allianceLeadershipTransferCopy(s.player.name,s.role):`确认${{promote:'提拔',demote:'降职',kick:'踢除'}[memberAction.kind]} ${s.player.name}？`}</p>{memberError?<p role="alert">{memberError}</p>:null}<button className="alliance-submit" disabled={pending} onClick={()=>{if(pending)return;setPending(true);setMemberError('');void client.command('/api/alliance-commands',{commandId:memberAction.commandId,action:{kind:'member',allianceId:center.myAllianceId,playerId,action:memberAction.kind}}).then(()=>{setMemberAction(null);setGeneration(v=>v+1);setNotice('成员信息已更新');onChanged?.();}).catch(e=>setMemberError(e instanceof Error?e.message:'成员操作失败')).finally(()=>setPending(false));}}>确认</button></section></div>:null}
    </section>
  );
}
import {copyGameLink} from './GameText.js';
