import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AllianceCenterSchema,
  ALLIANCE_ROLE_LABELS,
  type AllianceAction,
  type AllianceCenter,
  type AllianceRole,
} from "@gofa/contracts";
import { ALLIANCE_ROLES, canManageAllianceMember } from "@gofa/domain";
import type { ApiClient } from "../../api/client.js";
import { LegacyGlyph } from "./LegacyGlyph.js";
import {Circle} from "./LegacyPanelChrome.js";
import "./live-alliance.css";
import {allianceMemberAction,allianceLeadershipTransferCopy} from './alliance-member-action.js';

export function AllianceRound({
  icon,
  label,
  onClick,
  disabled = false,
}: {
  icon: string;
  label: string;
  onClick?(): void;
  disabled?: boolean;
}) {
  return (
    <Circle
      className={`alliance-round${['reject','delete','kick','peace','break-friend'].includes(icon)?' alliance-round--danger':''}`}
      label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <img className="alliance-button-face" src={`/assets/preview-ui/alliance/${icon}-face.png`} alt="" />
    </Circle>
  );
}
export function AllianceHeader({
  title,
  onClose,
  onLink,
  linkDisabled = false,
}: {
  title: string;
  onClose(): void;
  onLink?(): void;
  linkDisabled?: boolean;
}) {
  return (
    <header className="legacy-panel-title alliance-header">
      <span className="legacy-title-icon"><LegacyGlyph kind="social" size={38} /></span>
      <div className="legacy-title-copy"><h2>{title}</h2></div>
      {onLink && (
        <AllianceRound icon="link" label="复制联盟链接" onClick={onLink} disabled={linkDisabled} />
      )}
      <AllianceRound icon="close" label="关闭面板" onClick={onClose} />
    </header>
  );
}
// The two original control slots never exchange duties: war/peace, then pact.
export function AllianceDiplomacyControls({relation,disabled,onAction}:{relation:string;disabled:boolean;onAction(action:'war'|'peace'|'friendship'|'break'):void}){
  const hostile=relation==='hostile',friendly=relation==='friendly';
  return <>
    <AllianceRound icon={hostile?'peace':'war'} label={hostile?'请求休战':'宣战'} disabled={disabled} onClick={()=>onAction(hostile?'peace':'war')}/>
    <AllianceRound icon={friendly?'break-friend':'friend'} label={friendly?'解除不侵犯条约':'提出不侵犯条约'} disabled={disabled} onClick={()=>onAction(friendly?'break':'friendship')}/>
  </>;
}
export function AllianceBand({ children }: { children: ReactNode }) {
  return <h3 className="alliance-band">{children}</h3>;
}
type Alliance = AllianceCenter["alliances"][number];
type Modal =
  | { kind: "edit" | "create" }
  | { kind: "confirm"; title: string; body: string; action: AllianceAction }
  | { kind: "dissolve" }
  | { kind: "message" }
  | { kind: "invite" }
  | { kind: "events" };
const relationLabels = {
  own: "同盟",
  neutral: "中立",
  friendly: "不侵犯",
  hostile: "战争",
};
function AllianceRank({role}:{role:AllianceRole}) {
  // L0302: leader 2+3, senior officer diamond, officer triangle, then 2 / 1.
  const positions = [
    [[30,25]],
    [[20,25],[40,25]],
    [[30,14],[20,32],[40,32]],
    [[30,8],[15,25],[45,25],[30,42]],
    [[20,15],[40,15],[10,33],[30,33],[50,33]],
  ][ALLIANCE_ROLES.indexOf(role)]!;
  return <svg className="alliance-rank" viewBox="0 0 60 50" aria-hidden="true">
    {positions.map(([x,y],i)=><path key={i} fill="currentColor" transform={`translate(${x} ${y})`} d="M0 -10 2.4 -3.2 9.5 -3.1 3.8 1.2 5.9 8.1 0 4 -5.9 8.1 -3.8 1.2 -9.5 -3.1 -2.4 -3.2Z"/>)}
  </svg>;
}
function Flag({ flag }: { flag: string }) {
  if(flag==='china'||flag==='skull')return <span className="alliance-flag alliance-flag--original"><img src={`/assets/preview-ui/alliance/flag-${flag}.svg`} alt={flag==='china'?'中国旗帜':'骷髅旗帜'}/></span>;
  return (
    <span className={`alliance-flag alliance-flag--${flag}`}>
      <LegacyGlyph
        kind={
          flag === "planet"
            ? "planet"
            : flag === "shield"
              ? "citadel"
              : flag === "skull"
                ? "battle"
                : "rank"
        }
        size={30}
      />
    </span>
  );
}
export function LiveAlliancePanel({
  client,
  allianceId,
  onPlayer,
  onAlliance,
  onClose,
  onChanged,
  refreshSignal = 0,
  active = true,
}: {
  client: ApiClient;
  allianceId: string | null;
  onPlayer(id: string): void;
  onAlliance(id: string): void;
  onClose(): void;
  onChanged?(): void;
  refreshSignal?: number;
  active?: boolean;
}) {
  const [s, setS] = useState<AllianceCenter | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [pending, setPending] = useState(false);
  const [tab, setTab] = useState("mine"),
    [search, setSearch] = useState(""),
    [filters, setFilters] = useState(["neutral", "friendly", "hostile"]),
    [modal, setModal] = useState<Modal | null>(null);
  const alive = useRef(true),
    busy = useRef(false);
  const readSequence=useRef(0),dialogRef=useRef<HTMLElement|null>(null);
  const refresh = useCallback(async () => {
    const sequence=++readSequence.current;
    const value = AllianceCenterSchema.parse(
      await client.query("/api/alliance-center", { cache: "no-store" }),
    );
    if (alive.current&&sequence===readSequence.current) setS(value);
    return value;
  }, [client]);
  useEffect(() => {
    alive.current = true;
    if (!active) return () => { alive.current = false; ++readSequence.current; };
    void refresh().catch(() => setError("联盟资料读取失败，请重试"));
    const timer = window.setInterval(() => {
      if (!busy.current) void refresh().catch(() => {});
    }, 15000);
    return () => {
      alive.current = false;
      ++readSequence.current;
      window.clearInterval(timer);
    };
  }, [refresh, active]);
  const previousRefreshSignal=useRef(refreshSignal);
  useEffect(()=>{
    if(!active)return;
    if(previousRefreshSignal.current===refreshSignal)return;
    previousRefreshSignal.current=refreshSignal;
    void refresh().catch(()=>setError("联盟资料读取失败，请重试"));
  },[refreshSignal,refresh,active]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice]);
  useEffect(()=>{if(!modal)return;const previous=document.activeElement as HTMLElement|null;const dialog=dialogRef.current;if(!dialog)return;dialog.querySelector<HTMLElement>('input,textarea,button:not(:disabled)')?.focus();const keyboard=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busy.current){event.preventDefault();setModal(null);}if(event.key!=='Tab')return;const controls=[...dialog.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')];const first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}};dialog.addEventListener('keydown',keyboard);return()=>{dialog.removeEventListener('keydown',keyboard);previous?.focus();};},[modal]);
  useEffect(() => {
    setModal(null);
    setError("");
  }, [allianceId]);
  const mine = s?.alliances.find((a) => a.id === s.myAllianceId),
    selected = s?.alliances.find((a) => a.id === allianceId),
    external = !!selected && selected.id !== s?.myAllianceId;
  const activeTab = mine
    ? (["mine", "members", "requests", "diplomacy"].includes(tab) ? tab : "mine")
    : (["search", "create", "requests"].includes(tab) ? tab : "search");
  const scrollRef=useRef<HTMLDivElement|null>(null),listScroll=useRef(0);
  useLayoutEffect(()=>{if(scrollRef.current)scrollRef.current.scrollTop=external?0:listScroll.current;},[external]);
  const send = async (action: AllianceAction) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const fingerprint=JSON.stringify(action);
      if(!retryCommand.current||retryCommand.current.fingerprint!==fingerprint)retryCommand.current={fingerprint,commandId:crypto.randomUUID()};
      await client.command("/api/alliance-commands", {commandId:retryCommand.current.commandId,action});
      await refresh();
      retryCommand.current=null;
      setModal(null);
      setNotice("操作已确认");
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  };
  const retryCommand=useRef<{fingerprint:string;commandId:string}|null>(null);
  const confirm = (title: string, body: string, action: AllianceAction) =>
    setModal({ kind: "confirm", title, body, action });
  const diplomacy = (
    a: Alliance,
    action: "war" | "peace" | "friendship" | "break",
  ) =>
    mine &&
    confirm(
      {
        war: "宣战",
        peace: "请求休战",
        friendship: "不侵犯条约",
        break: "解除不侵犯条约",
      }[action],
      `对 [${a.tag}] ${a.name} 执行此外交操作？`,
      { kind: "diplomacy", allianceId: mine.id, targetId: a.id, action },
    );
  const info = (a: Alliance,publicView=false) => (
    <>
      <section className="alliance-overview">
        <div>
          <div className="alliance-info-heading"><AllianceBand>联盟信息</AllianceBand>{!publicView&&<AllianceRound icon="info" label="联盟日志" onClick={()=>setModal({kind:'events'})}/>}</div>
          <dl>
            <dt>名称:</dt>
            <dd><span className="alliance-value">{a.name}</span></dd>
            <dt>标签:</dt>
            <dd>[{a.tag}] {publicView&&<Flag flag={a.flag}/>}</dd>
            <dt>成员数量:</dt>
            <dd>
              {a.memberCount}{!publicView&&` / ${a.capacity}`}{" "}
              <LegacyGlyph kind="social" size={30} />
            </dd>
          </dl>
        </div>
        <div className="alliance-overview-right">
          <dl>
            <dt>首领:</dt>
            <dd>
              <span className="alliance-value">{a.leaderName}</span>
              <AllianceRound
                icon="player"
                label="查看首领"
                disabled={!a.leaderId}
                onClick={() => a.leaderId && onPlayer(a.leaderId)}
              />
            </dd>
            {publicView?<><dt></dt><dd></dd><dt>立场</dt><dd>{relationLabels[a.relation]}<span className={`alliance-relation is-${a.relation}`}>{a.relation==='neutral'?'−':<LegacyGlyph kind={a.relation==='friendly'?'social':'battle'} size={24}/>}</span></dd></>:<><dt>高级军官:</dt><dd>{a.seniorOfficers} / 6</dd><dt>旗帜:</dt><dd><Flag flag={a.flag} /></dd></>}
          </dl>
        </div>
      </section>
      <section className="alliance-description">
        <AllianceBand>描述</AllianceBand>
        <p>{a.description}</p>
      </section>
    </>
  );
  const requestText = (r: AllianceCenter["requests"][number]) =>
    r.kind === "application"
      ? `申请日期 ${new Date(r.createdAt).toLocaleDateString("zh-CN")}`
      : r.kind === "invitation"
        ? `于此时间邀请: ${new Date(r.createdAt).toLocaleDateString("zh-CN")}`
        : `${r.outgoing ? "已提出" : "要求"}${r.kind === "friendship" ? "不侵犯条约" : "休战"}`;
  return (
    <section
      className={`legacy-panel-content alliance-original${external?' alliance-public':s&&!mine?' alliance-unjoined':''}`}
      role="dialog"
      aria-modal="true"
      aria-label={external ? "联盟档案" : "联盟"}
    >
      <AllianceHeader
        title={external ? "联盟档案" : "联盟"}
        onClose={onClose}
        linkDisabled={!selected && !mine}
        onLink={() => {
          void navigator.clipboard
            .writeText(
              gameLink('alliance',selected?.id ?? mine?.id ?? ""),
            )
            .then(() => setNotice("联盟链接已复制"))
            .catch(() => setError("无法访问剪贴板"));
        }}
      />
      {s && !external && (
        <nav className="legacy-report-tabs alliance-tabs" aria-label="联盟页面">
          {(mine ? [
            ["mine", "我的联盟"],
            ["members", "成员"],
            ["requests", "要约请求"],
            ["diplomacy", "外交"],
          ] : [["search", "搜索"], ["create", "创建"], ["requests", "要约请求"]]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={activeTab === id ? "is-active" : ""}
              aria-pressed={activeTab === id}
              onClick={() => {
                setTab(id!);
                setSearch("");
              }}
            >
              {label}
              {id === "requests" && s?.requests.some((r) => r.canAccept) && (
                <i aria-label="有待处理请求" />
              )}
            </button>
          ))}
        </nav>
      )}
      {error && (
        <div className="alliance-feedback" role="alert">
          {error}
          <button
            onClick={() =>
              void refresh()
                .then(() => setError(""))
                .catch(() => {})
            }
          >
            重新读取
          </button>
        </div>
      )}
      <div ref={scrollRef} onScroll={event=>{if(!external)listScroll.current=event.currentTarget.scrollTop;}} className={`alliance-scroll${!external && activeTab === 'create' ? ' alliance-scroll--create' : ''}`}>
        {s && !mine && !external && <AllianceCreation pending={pending} hidden={activeTab !== 'create'} onSave={details=>void send({kind:'create',details})}/>}
        {!s ? (
          <p role="status">正在读取联盟资料</p>
        ) : external ? (
          <>
            {info(selected!,true)}
          </>
        ) : activeTab === "create" ? null : activeTab === "mine" && mine ? (
          info(mine)
        ) : activeTab === "search" ? (
          <>
            <div className="alliance-search-bar">
              <input aria-label="搜索联盟" placeholder="联盟名称或缩写" value={search} onChange={e=>setSearch(e.target.value)}/>
              <AllianceRound icon="search" label="搜索联盟目录" onClick={()=>setSearch(search.trim())}/>
            </div>
            {s.alliances.filter(a=>`${a.tag} ${a.name}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(a=><article className="alliance-search-row" key={a.id}>
              <span className="alliance-directory-name">[{a.tag}] {a.name}</span>
              <span className="alliance-search-members">{a.memberCount} / {a.capacity}<LegacyGlyph kind="social" size={28}/></span>
              <AllianceRound icon="social" label={`联盟档案 ${a.name}`} onClick={()=>onAlliance(a.id)}/>
              <AllianceRound icon="accept" label={`申请加入 ${a.name}`} disabled={pending || s.requests.some(r=>r.allianceId===a.id)} onClick={()=>confirm('申请加入',a.name,{kind:'apply',allianceId:a.id})}/>
            </article>)}
            {!s.alliances.some(a=>`${a.tag} ${a.name}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) && <p role="status">没有找到联盟</p>}
          </>
        ) : activeTab === "members" ? (
          <>
            {s.members.length === 0 ? (
              <p>尚无联盟成员</p>
            ) : (
              s.members.map((m) => (
                <article className="alliance-member-row" key={m.playerId}>
                  <span className="alliance-role">
                    <AllianceRank role={m.role}/>
                    <span>{ALLIANCE_ROLE_LABELS[m.role]}</span>
                  </span>
                  <span className="alliance-member-name">{m.name}</span>
                  <AllianceRound
                    icon="player"
                    label={`查看 ${m.name}`}
                    onClick={() => onPlayer(m.playerId)}
                  />
                  {(["promote", "demote", "kick"] as const).map((action) => (
                    <AllianceRound
                      key={action}
                      icon={action}
                      label={`${{ promote: "提拔", demote: "降职", kick: "踢除" }[action]} ${m.name}`}
                      disabled={
                        pending ||
                        !s.myRole ||
                        !canManageAllianceMember(
                          s.myRole,
                          m.role,
                          allianceMemberAction(action,m.role),
                          m.playerId === s.viewerId,
                        )
                      }
                      onClick={() =>
                        mine &&
                        confirm(
                          allianceMemberAction(action,m.role)==='transfer'?'移交首领':{
                            promote: "提拔成员",
                            demote: "成员降职",
                            kick: "踢除成员",
                          }[action],
                          allianceMemberAction(action,m.role)==='transfer'?allianceLeadershipTransferCopy(m.name,m.role):m.name,
                          {
                            kind: "member",
                            allianceId: mine.id,
                            playerId: m.playerId,
                            action:allianceMemberAction(action,m.role),
                          },
                        )
                      }
                    />
                  ))}
                </article>
              ))
            )}
          </>
        ) : activeTab === "requests" ? (
          <>
            {!s.requests.length ? (
              <p>没有要约请求</p>
            ) : (
              s.requests.map((r) => (
                <article className="alliance-request-row" key={r.id}>
                  <span>
                    {r.playerId && r.playerId !== s.viewerId
                      ? r.label
                      : `[${s.alliances.find((a) => a.id === (r.outgoing ? (r.targetAllianceId ?? r.allianceId) : r.allianceId))?.tag ?? ""}] ${s.alliances.find((a) => a.id === (r.outgoing ? (r.targetAllianceId ?? r.allianceId) : r.allianceId))?.name ?? r.label}`}
                  </span>
                  <span>{requestText(r)}</span>
                  <AllianceRound
                    icon={r.playerId && r.playerId !== s.viewerId ? "player" : "social"}
                    label="查看请求资料"
                    onClick={() =>
                      r.playerId && r.playerId !== s.viewerId
                        ? onPlayer(r.playerId)
                        : onAlliance(
                            r.targetAllianceId && r.outgoing
                              ? r.targetAllianceId
                              : r.allianceId,
                          )
                    }
                  />
                  <AllianceRound
                    icon="reject"
                    label={r.canWithdraw ? "撤回请求" : "拒绝请求"}
                    disabled={pending || (!r.canReject && !r.canWithdraw)}
                    onClick={() =>
                      confirm(
                        r.canWithdraw ? "撤回请求" : "拒绝请求",
                        r.label,
                        {
                          kind: "request",
                          requestId: r.id,
                          decision: r.canWithdraw ? "withdraw" : "reject",
                        },
                      )
                    }
                  />
                  <AllianceRound
                    icon="accept"
                    label="接受请求"
                    disabled={pending || !r.canAccept}
                    onClick={() =>
                      confirm("接受请求", r.label, {
                        kind: "request",
                        requestId: r.id,
                        decision: "accept",
                      })
                    }
                  />
                </article>
              ))
            )}
          </>
        ) : (
          <>
            <div className="alliance-filters">
              {(["neutral", "friendly", "hostile"] as const).map((relation) => (
                <label key={relation}>
                  <span
                    className={`alliance-relation is-${relation}`}
                    aria-hidden="true"
                  >
                    {relation === "neutral" ? (
                      "−"
                    ) : relation === "friendly" ? (
                      <LegacyGlyph kind="social" size={23} />
                    ) : (
                      <LegacyGlyph kind="battle" size={23} />
                    )}
                  </span>
                  {relationLabels[relation]}
                  <input
                    type="checkbox"
                    checked={filters.includes(relation)}
                    onChange={(e) =>
                      setFilters(
                        e.target.checked
                          ? [...filters, relation]
                          : filters.filter((f) => f !== relation),
                      )
                    }
                  />
                </label>
              ))}
              <input
                aria-label="搜索联盟"
                placeholder="搜索"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <AllianceRound icon="search" label="搜索联盟目录" onClick={()=>setSearch(search.trim())}/>
            </div>
            {s.alliances
              .filter(
                (a) =>
                  a.id !== s.myAllianceId &&
                  filters.includes(a.relation) &&
                  `${a.tag} ${a.name}`
                    .toLocaleLowerCase()
                    .includes(search.toLocaleLowerCase()),
              )
              .map((a) => (
                <article className="alliance-diplomacy-row" key={a.id}>
                  <span
                    className={`alliance-relation is-${a.relation}`}
                    title={relationLabels[a.relation]}
                  >
                    {a.relation === "neutral" ? (
                      "−"
                    ) : (
                      <LegacyGlyph
                        kind={a.relation === "friendly" ? "social" : "battle"}
                        size={24}
                      />
                    )}
                  </span>
                  <AllianceRound
                    icon="social"
                    label={`联盟档案 ${a.name}`}
                    onClick={() => onAlliance(a.id)}
                  />
                  <span className="alliance-directory-name">
                    <span>[{a.tag}]</span> {a.name}
                  </span>
                  <span>
                    {a.memberCount} <LegacyGlyph kind="social" size={29} />
                  </span>
                  <AllianceDiplomacyControls relation={a.relation} disabled={pending||!s.permissions.diplomacy} onAction={action=>diplomacy(a,action)}/>
                </article>
              ))}
          </>
        )}
      </div>
      {s && (
        <footer className="alliance-footer">
          {external ? (
            <>
              <button disabled title="尚未接入举报处理服务">
                <AllianceRoundVisual icon="report" />
                报告
              </button>
              {!mine ? (
                <button
                  disabled={
                    pending ||
                    s.requests.some((r) => r.allianceId === selected!.id)
                  }
                  onClick={() =>
                    confirm("申请加入", selected!.name, {
                      kind: "apply",
                      allianceId: selected!.id,
                    })
                  }
                >
                  申请加入
                  <AllianceRoundVisual icon="accept" />
                </button>
              ) : (
                <div className="alliance-public-diplomacy">
                <span>更改立场</span>
                <AllianceDiplomacyControls relation={selected!.relation} disabled={pending||!s.permissions.diplomacy} onAction={action=>diplomacy(selected!,action)}/>
                </div>
              )}
            </>
          ) : mine && activeTab === "mine" ? (
            <>
              <button
                disabled={!s.permissions.edit}
                onClick={() => setModal({ kind: "edit" })}
              >
                <AllianceRoundVisual icon={s.permissions.edit ? "edit" : "report"} />
                {s.permissions.edit ? "编辑" : "报告"}
              </button>
              {s.myRole === "leader" ? (
                <button onClick={() => setModal({ kind: "dissolve" })}>
                  删除
                  <AllianceRoundVisual icon="delete" />
                </button>
              ) : (
                <button
                  onClick={() =>
                    confirm("离开联盟", `确认离开 ${mine.name}？`, {
                      kind: "leave",
                      allianceId: mine.id,
                    })
                  }
                >
                  离开联盟
                  <AllianceRoundVisual icon="leave" />
                </button>
              )}
            </>
          ) : mine && activeTab === "members" ? (
            <>
              <button
                disabled={!s.permissions.recruit}
                onClick={() => setModal({ kind: "invite" })}
              >
                邀请玩家
                <AllianceRoundVisual icon="player" />
              </button>
              {(s.myRole === 'leader' || s.myRole === 'seniorOfficer') && <button onClick={() => setModal({ kind: "message" })}>
                联盟通信
                <AllianceRoundVisual icon="edit" />
              </button>}
            </>
          ) : null}
        </footer>
      )}
      {notice && !modal && (
        <p
          className="alliance-toast"
          role="status"
          onClick={() => setNotice("")}
        >
          {notice}
        </p>
      )}
      {modal && s && (
        <div className="alliance-modal-backdrop">
          <section
            ref={dialogRef}
            className="alliance-modal"
            role="dialog"
            aria-modal="true"
            aria-label={
              modal.kind === "create"
                ? "创建联盟"
                : modal.kind === "edit"
                  ? "编辑联盟"
                  : "联盟操作"
            }
          >
            <AllianceHeader
              title={
                modal.kind === "create"
                  ? "创建联盟"
                  : modal.kind === "edit"
                    ? "编辑联盟"
                    : modal.kind === "confirm"
                      ? modal.title
                      : modal.kind === "dissolve"
                        ? "删除联盟"
                        : modal.kind === "invite"
                          ? "邀请玩家"
                          : modal.kind === "events"
                            ? "Alliance Changelog"
                            : "联盟通信"
              }
              onClose={() => !pending && setModal(null)}
            />
            {error && <p role="alert">{error}</p>}
            {modal.kind === "create" || modal.kind === "edit" ? (
              <AllianceEditor
                initial={modal.kind === "edit" ? mine : undefined}
                pending={pending}
                onSave={(details) =>
                  void send(
                    modal.kind === "create"
                      ? { kind: "create", details }
                      : { kind: "edit", allianceId: mine!.id, details },
                  )
                }
                onTransfer={
                  s.myRole === "leader" && modal.kind === "edit"
                    ? (playerId) =>
                        confirm(
                          "移交首领",
                          allianceLeadershipTransferCopy(s.members.find(m=>m.playerId===playerId)?.name??playerId,s.members.find(m=>m.playerId===playerId)?.role),
                          {
                            kind: "member",
                            allianceId: mine!.id,
                            playerId,
                            action: "transfer",
                          },
                        )
                    : undefined
                }
                members={s.members.filter((m) => m.playerId !== s.viewerId)}
              />
            ) : modal.kind === "confirm" ? (
              <>
                <p>{modal.body}</p>
                <button
                  className="alliance-submit"
                  disabled={pending}
                  onClick={() => void send(modal.action)}
                >
                  <AllianceRoundVisual icon="accept" />
                  {pending ? "处理中" : "确认"}
                </button>
              </>
            ) : modal.kind === "dissolve" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void send({
                    kind: "dissolve",
                    allianceId: mine!.id,
                    confirmation: String(
                      new FormData(e.currentTarget).get("confirmation"),
                    ),
                  });
                }}
              >
                <p>
                  解散后移除成员及外交关系。玩家资产和历史信息保留。输入完整联盟名称确认：
                  {mine?.name}
                </p>
                <input
                  name="confirmation"
                  aria-label="确认联盟名称"
                  required
                  autoComplete="off"
                />
                <button className="alliance-submit" disabled={pending}>
                  确认删除
                </button>
              </form>
            ) : modal.kind === "message" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void send({
                    kind: "message",
                    allianceId: mine!.id,
                    title: String(data.get("title")),
                    body: String(data.get("body")),
                  });
                }}
              >
                <label>
                  标题
                  <input name="title" required maxLength={120} />
                </label>
                <label>
                  正文
                  <textarea name="body" required maxLength={8000} rows={7} />
                </label>
                <button className="alliance-submit" disabled={pending}>
                  发送给联盟成员
                </button>
              </form>
            ) : modal.kind === "invite" ? (
              <AllianceInvite
                client={client}
                pending={pending}
                onPlayer={onPlayer}
                onInvite={(playerId) =>
                  void send({ kind: "invite", allianceId: mine!.id, playerId })
                }
              />
            ) : (
              <div className="alliance-event-list">
                {s.events.map((e) => (
                  <article key={e.id}>
                    <time>{new Date(e.createdAt).toLocaleString("zh-CN")}</time>
                    <p>{e.body}</p>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
function AlliancePencil(){return <svg className="alliance-pencil" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m17 2 5 5-3 3-5-5 3-3ZM13 6l5 5-10 10-6 1 1-6L13 6Zm-9 11-1 4 4-1-3-3Z"/></svg>;}
function AllianceCreation({pending,hidden,onSave}:{pending:boolean;hidden:boolean;onSave(details:Extract<AllianceAction,{kind:'create'}>['details']):void}) {
  return <form className="alliance-creation" hidden={hidden} aria-label="创建联盟" onSubmit={e=>{
    e.preventDefault();const data=new FormData(e.currentTarget);
    onSave({tag:String(data.get('tag')),name:String(data.get('name')),description:String(data.get('description')),flag:'star'});
  }}>
    <div className="alliance-creation-names">
      <label><input aria-label="联盟缩写" name="tag" placeholder="联盟缩写" required maxLength={3} disabled={pending}/><AlliancePencil/></label>
      <label><input aria-label="联盟名称" name="name" placeholder="联盟名称" required maxLength={40} disabled={pending}/><AlliancePencil/></label>
    </div>
    <label className="alliance-creation-description"><textarea aria-label="联盟简介" name="description" placeholder="联盟简介" maxLength={4000} disabled={pending}/><AlliancePencil/></label>
    <footer className="alliance-creation-footer">
      <span>必要：<span>无等级限制（试玩）</span></span><span>费用 <span>免费（试玩）</span></span>
      <button type="submit" disabled={pending}>{pending?'处理中':'确认'}<AllianceRoundVisual icon="accept"/></button>
    </footer>
  </form>;
}
function AllianceRoundVisual({ icon }: { icon: string }) {
  return (
    <span className={`legacy-circle legacy-circle--decorative alliance-round-visual${['reject','kick'].includes(icon)?' alliance-round--danger':''}`} aria-hidden="true">
      <img className="alliance-button-face" src={`/assets/preview-ui/alliance/${icon}-face.png`} alt=""/>
    </span>
  );
}
function AllianceEditor({
  initial,
  pending,
  onSave,
  onTransfer,
  members,
}: {
  initial?: Alliance;
  pending: boolean;
  onSave(details: Extract<AllianceAction, { kind: "create" }>["details"]): void;
  onTransfer?: (id: string) => void;
  members: AllianceCenter["members"];
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        onSave({
          name: String(data.get("name")),
          tag: String(data.get("tag")),
          description: String(data.get("description")),
          flag: String(data.get("flag")) as "star",
        });
      }}
    >
      <label>
        名称:
        <input
          name="name"
          required
          maxLength={40}
          defaultValue={initial?.name}
        />
      </label>
      <label>
        标签:
        <input name="tag" required maxLength={3} defaultValue={initial?.tag} />
      </label>
      <label>
        旗帜:
        <select name="flag" defaultValue={initial?.flag ?? "star"}>
          <option value="star">星辰</option>
          <option value="planet">行星</option>
          <option value="shield">守护</option>
          <option value="china">中国</option>
          <option value="skull">战斗</option>
        </select>
      </label>
      <label>
        描述:
        <textarea
          name="description"
          maxLength={4000}
          rows={5}
          defaultValue={initial?.description}
        />
      </label>
      {onTransfer && (
        <label>
          移交首领:
          <select
            aria-label="选择新首领"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) onTransfer(e.target.value);
            }}
          >
            <option value="">选择成员</option>
            {members.map((m) => (
              <option key={m.playerId} value={m.playerId}>
                {m.name} · {ALLIANCE_ROLE_LABELS[m.role]}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="alliance-submit" disabled={pending}>
        <AllianceRoundVisual icon="accept" />
        {pending ? "处理中" : "确认"}
      </button>
    </form>
  );
}
function AllianceInvite({
  client,
  pending,
  onPlayer,
  onInvite,
}: {
  client: ApiClient;
  pending: boolean;
  onPlayer(id: string): void;
  onInvite(id: string): void;
}) {
  const [search, setSearch] = useState(""),
    [players, setPlayers] = useState<
      { id: string; name: string; allianceId: string | null }[]
    >([]),
    [error, setError] = useState("");
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void client
            .query<{ players: typeof players }>(
              `/api/alliance-player-search?q=${encodeURIComponent(search)}`,
            )
            .then((v) => {
              setPlayers(v.players);
              setError(v.players.length ? "" : "没有找到玩家");
            })
            .catch(() => setError("搜索失败"));
        }}
      >
        <label>
          玩家名称
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            required
            maxLength={80}
          />
        </label>
        <button className="alliance-submit">搜索</button>
      </form>
      {error && <p role="status">{error}</p>}
      {players.map((p) => (
        <div className="alliance-invite-row" key={p.id}>
          <span>
            {p.name}
            {p.allianceId ? " · 已有联盟" : ""}
          </span>
          <AllianceRound
            icon="player"
            label={`查看 ${p.name}`}
            onClick={() => onPlayer(p.id)}
          />
          <AllianceRound
            icon="accept"
            label={`邀请 ${p.name}`}
            disabled={pending || !!p.allianceId}
            onClick={() => onInvite(p.id)}
          />
        </div>
      ))}
    </>
  );
}
import {gameLink} from '@gofa/contracts';
