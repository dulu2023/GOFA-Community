import { useState, useEffect, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  List,
  Mail,
  Satellite,
  ScanEye,
  UsersRound,
} from "lucide-react";
import { Title, RowArrow, SectionHeading } from "./LegacyPanelChrome.js";
import { LegacyGlyph, type LegacyGlyphKind } from "./LegacyGlyph.js";
import {
  LegacyCampaignDetail,
  LegacyCampaignList,
  legacyCampaignReports,
  UnitBadge,
  type LegacyCampaignReport,
} from "./LegacyCampaignReports.js";
import {
  informationExamples,
  type InformationEntry,
  type InformationFilter,
  type InformationTab,
} from "./information-preview-data.js";
import "./original-information.css";
import {PlanetThumbnail} from './PlanetThumbnail.js';
import {planetBodyArt} from './planet-art.js';

const controls = "/assets/preview-ui/carrier-controls/";
const filterSpecs = {
  inbox: { label: "收件箱", Icon: ArrowDownToLine },
  outbox: { label: "发件箱", Icon: ArrowUpFromLine },
  server: { label: "服务器", Icon: UsersRound },
  alliance: { label: "联盟", Icon: UsersRound },
  protocol: { label: "协议", Icon: List },
  report: { label: "报告", Icon: CircleAlert },
  spy: { label: "间谍活动", Icon: ScanEye },
  task: { label: "任务", Icon: Satellite },
};
const filtersByTab: Record<InformationTab, InformationFilter[]> = {
  信息: ["inbox", "outbox", "server"],
  联盟: ["alliance", "protocol"],
  报告: ["report", "spy", "task"],
  战役: [],
};
const num = (value?: number | string) =>
  value === undefined
    ? "?"
    : typeof value === "number"
      ? value.toLocaleString("en-US")
      : value;
function Symbol({ kind }: { kind: InformationFilter }) {
  return (
    <span className={`original-info-symbol original-info-symbol--${kind}`}>
      <img src={`/assets/preview-ui/information/${kind}.png`} alt="" />
    </span>
  );
}
function Action({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: "delete" | "mail" | "reply" | "forward";
  onClick(): void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`original-info-action original-info-action--${icon}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
    >
      {icon === "delete" ? (
        <img src={`${controls}delete.svg`} alt="" />
      ) : (
        <span className="legacy-circle legacy-circle--decorative">
          <LegacyGlyph kind="mail" size={25} />
        </span>
      )}
      <span>
        {label.startsWith("删除当前") || label.startsWith("删除全部")
          ? "全部删除"
          : label}
      </span>
    </button>
  );
}
function Datum({
  label,
  value,
  icon,
  stone,
}: {
  label: string;
  value: ReactNode;
  icon?: LegacyGlyphKind;
  stone?: "redGodstone" | "yellowGodstone" | "blueGodstone";
}) {
  return (
    <div
      className={`original-info-datum${icon === "rank" ? " original-info-datum--xp" : icon === "credit" ? " original-info-datum--credit" : ""}`}
    >
      {icon === "rank" ? (
        <img
          className="original-info-xp"
          src="/assets/preview-ui/battle/xp.png"
          alt=""
        />
      ) : stone ? (
        <svg
          className="original-info-stone"
          viewBox="0 0 24 28"
          aria-hidden="true"
          style={{
            color: {
              redGodstone: "#ff162b",
              blueGodstone: "#009fec",
              yellowGodstone: "#f2f000",
            }[stone],
          }}
        >
          <path
            fill="currentColor"
            d="m7 1 4 8H3l4-8Zm11 2 5 10h-8l3-10Zm-6 9 6 14H3l9-14Z"
          />
        </svg>
      ) : (
        icon && <LegacyGlyph kind={icon} size={32} />
      )}
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function Planet({ name, image, planetId, onNavigate }: { name: string; image?: string | null; planetId?: string | null; onNavigate?(planetId:string):void }) {
  const content = <>
      <span>位置:</span>
      <i>
        {image !== null && (
          <PlanetThumbnail src={image ? planetBodyArt(image) : planetBodyArt('barren')} />
        )}
      </i>
      <strong>{name}</strong>
    </>;
  return planetId && onNavigate ? <button type="button" className="original-info-planet original-info-planet--link" aria-label={`查看星球 ${name}`} onClick={()=>onNavigate(planetId)}>{content}</button> : <div className="original-info-planet">{content}</div>;
}
function ResourceRows({
  resources,
}: {
  resources: {
    metal?: number | string;
    gas?: number | string;
    crystal?: number | string;
  };
}) {
  return (
    <div className="original-info-resources" aria-label="资源情报">
      {(["metal", "gas", "crystal"] as const).map((key, index) => (
        <Datum
          key={key}
          icon={key}
          label={["金属", "燃气", "水晶"][index]!}
          value={num(resources[key])}
        />
      ))}
    </div>
  );
}
function SpyShipImage({
  unit,
}: {
  unit: Extract<InformationEntry, { kind: "spy" }>["units"][number];
}) {
  if(unit.image)return <img src={unit.image} alt=""/>;
  const image =
    unit.tier === undefined && unit.icon
      ? `${unit.icon}-mk${unit.label.endsWith("III") ? "3" : "2"}.png`
      : unit.tier === 2 && (unit.icon === "fighter" || unit.icon === "bomber")
        ? `${unit.icon}-mk2.png`
        : null;
  return image ? (
    <img src={`/assets/preview-ui/information/${image}`} alt="" />
  ) : (
    <span aria-hidden="true" />
  );
}

function DetailBody({ entry, onPlanetNavigate }: { entry: InformationEntry; onPlanetNavigate?(planetId:string):void }) {
  if (entry.kind === "letter" || entry.kind === "server")
    return (
      <section className="original-info-letter" aria-label="信件正文">
        <GameText text={entry.body}/>
      </section>
    );
  if (entry.kind === "alliance-log")
    return (
      <section className="original-info-log" aria-label="联盟记录">
        {entry.entries.map((event, i) => (
          <article key={i}>
            <time>{event.time}</time>
            <p>{event.body}</p>
          </article>
        ))}
      </section>
    );
  if (entry.kind === "mission")
    return (
      <section aria-label="任务结算详情">
        <div className="original-info-mission-overview">
          <div>
            <Planet name={entry.planet} image={entry.planetImage} planetId={entry.planetId} onNavigate={onPlanetNavigate} />
            <Datum
              label="结果:"
              value={entry.result ?? (entry.success ? "成功" : "失败")}
            />
            <Datum label="状态:" value={entry.status ?? "已完成"} />
          </div>
          {entry.success && entry.image !== null && (
            <img
              className="original-info-mission-image"
              src={
                entry.image ??
                "/assets/preview-ui/information/mission-wreck.png"
              }
              alt="任务插画"
            />
          )}
        </div>
        <p className="original-info-paragraph">{entry.body}</p>
        {entry.rewards.length > 0 && (
          <>
            <SectionHeading>结果</SectionHeading>
            <div className="original-info-rewards">
              {entry.rewards.map((reward) =>
                reward.label === "蓝图" ? (
                  <div className="original-info-datum" key={reward.label}>
                    <img
                      className="original-info-blueprint"
                      src="/assets/preview-ui/information/blueprint.png"
                      alt=""
                    />
                    <span>{reward.label}</span>
                    <strong>{reward.value}</strong>
                  </div>
                ) : (
                  <Datum key={reward.label} {...reward} />
                ),
              )}
            </div>
          </>
        )}
        {entry.overflow ? (
          <p className="original-info-overflow">{entry.overflow}</p>
        ) : null}
      </section>
    );
  if (entry.kind === "transport")
    return (
      <section aria-label="运输详情">
        <p className="original-info-paragraph">
          {entry.outcome === "delivered"
            ? "运输完成，舰队正在返航。"
            : entry.outcome === "permission-lost"
              ? "目标归属或同盟关系已改变，货物未卸载。"
              : "目标星球仓库容量不足，货物未卸载。"}
        </p>
        <Planet name={entry.planet} image={entry.planetImage} planetId={entry.planetId} onNavigate={onPlanetNavigate} />
        <Datum label="运输方:" value={entry.senderName} />
        <SectionHeading>
          {entry.outcome === "delivered" ? "已送达物资" : "未卸载物资"}
        </SectionHeading>
        <ResourceRows resources={entry.cargo} />
        <Datum label="军队" icon="troops" value={num(entry.cargo.troops)} />
        <Datum
          label="间谍无人机"
          icon="spyDrones"
          value={num(entry.cargo.spyDrones)}
        />
      </section>
    );
  if (entry.kind === "spy-alert")
    return (
      <section aria-label="被侦查警报详情">
        <p className="original-info-paragraph">
          {entry.intruder ?? "未知指挥官"}刺探了{entry.planet}星球。
          {entry.intruder ? "我们已识别侦察者。" : "我们未能识别侦察者身份。"}
        </p>
        <Planet name={entry.planet} image={entry.planetImage} planetId={entry.planetId} onNavigate={onPlanetNavigate} />
        <SectionHeading>可能泄露的情报</SectionHeading>
        <p className="original-info-paragraph">
          {entry.leaked.length ? entry.leaked.join("、") : "无"}
        </p>
      </section>
    );
  if (entry.kind === "spy" && entry.blocked)
    return (
      <section aria-label="间谍报告详情">
        <Planet name={entry.planet} image={entry.planetImage} planetId={entry.planetId} onNavigate={onPlanetNavigate} />
        <p className="original-info-paragraph">
          目标受到护盾保护，本次侦察未获取情报。
        </p>
      </section>
    );
  if (entry.kind === "spy")
    return (
      <section aria-label="间谍报告详情">
        <p className="original-info-paragraph">
          我们刺探了{entry.planet}星球，并获得了以下机密信息。
        </p>
        <Planet name={entry.planet} image={entry.planetImage} planetId={entry.planetId} onNavigate={onPlanetNavigate} />
        <p className="original-info-note">
          未能获取的情报以“?”显示。请根据已侦测到的信息评估目标。
        </p>
        <SectionHeading>资源:</SectionHeading>
        <ResourceRows resources={entry.resources} />
        <SectionHeading>单位:</SectionHeading>
        <Datum label="军队" icon="troops" value={num(entry.troops)} />
        <SectionHeading>航母飞船和船舰:</SectionHeading>
        <div className="original-info-ship-totals">
          <Datum
            label="已检测到飞船"
            icon="attackStat"
            value={num(entry.ships)}
          />
          <Datum
            label="侦测到航母飞船"
            icon="carrier"
            value={num(entry.carriers)}
          />
        </div>
        <div className="original-info-ship-list" aria-label="侦测舰船">
          {entry.units.map((unit) => (
            <div key={unit.label}>
              <span>{unit.label}</span>
              <SpyShipImage unit={unit} />
              <strong>{num(unit.count)}</strong>
              {unit.icon === "carrier" ? (
                <LegacyGlyph kind="carrierBadge" size={35} />
              ) : unit.icon ? (
                <UnitBadge kind={unit.icon} tier={unit.tier ?? 2} />
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
        <SectionHeading>行星建筑</SectionHeading>
        <div className="original-info-buildings" aria-label="建筑情报">
          {entry.buildingsUnknown ? (
            <p>?</p>
          ) : entry.buildings.length === 0 ? (
            <p>无建筑</p>
          ) : (
            entry.buildings.map((building,index) => (
              <div key={`${building.name}:${index}`}>
                <span>{building.name}</span>
                {building.glyph ? (
                  <LegacyGlyph kind={building.glyph} size={30} />
                ) : (
                  <span />
                )}
                <strong>级别 {num(building.level)}</strong>
              </div>
            ))
          )}
        </div>
      </section>
    );
  return null;
}

type Draft = { to: string; subject: string; body: string; alliance: boolean };
export type LiveInformationBinding = {
  hasAlliance?: boolean;
  entries: InformationEntry[];
  campaigns: LegacyCampaignReport[];
  detail: InformationEntry | null;
  campaign: LegacyCampaignReport | null;
  loading: boolean;
  error: string;
  onSelect(id: string): void;
  onBack(): void;
  onRetry(): void;
  onPlanetNavigate?(planetId: string): void;
  onPlayerNavigate?(playerId: string): void;
  deleteEntries?(ids:string[]):Promise<void>;
  markEntriesRead?(ids:string[]):Promise<void>;
  sendAllianceMessage?(message: { title: string; body: string }): Promise<void>;
  sendPlayerMessage?(to:string,title:string,body:string):Promise<void>;
  composeRequest?:{to:string;nonce:number};
  onComposeConsumed?():void;
  loadMoreMail?():void;
  conversationView?: ReactNode;
  onNewConversation?():void;
  allianceError?:string;
};
export function OriginalInformationPanel({
  onClose,
  live,
}: {
  onClose(): void;
  live?: LiveInformationBinding;
}) {
  const [requestedTab, setTab] = useState<InformationTab>("信息");
  const hasAlliance = !live || live.hasAlliance !== false;
  const tab = !hasAlliance && requestedTab === '联盟' ? '信息' : requestedTab;
  const [previewEntries, setEntries] = useState(informationExamples);
  const entries = live?.entries ?? previewEntries;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewCampaigns, setCampaigns] = useState(legacyCampaignReports);
  const campaigns = live?.campaigns ?? previewCampaigns;
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [filters, setFilters] = useState<Record<InformationFilter, boolean>>({
    inbox: true,
    outbox: true,
    server: true,
    alliance: true,
    protocol: true,
    report: true,
    spy: true,
    task: true,
  });
  const [deletingIds, setDeletingIds] = useState<string[] | null>(null);
  const [deletePending,setDeletePending]=useState(false),[deleteError,setDeleteError]=useState('');
  const [markReadPending,setMarkReadPending]=useState(false),[markReadError,setMarkReadError]=useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sending, setSending] = useState(false),
    [sendError, setSendError] = useState("");
  useEffect(()=>{if(live?.composeRequest){setDraft({to:live.composeRequest.to,subject:'',body:'',alliance:false});setTab('信息');setSelectedId(null);setCampaignId(null);setSendError('');live.onComposeConsumed?.();}},[live?.composeRequest]);
  const selected = live
    ? live.detail
    : entries.find((entry) => entry.id === selectedId);
  const campaign = live
    ? live.campaign
    : campaigns.find((entry) => entry.id === campaignId);
  const visible = entries.filter(
    (entry) => entry.tab === tab && filters[entry.filter],
  );
  const unreadTabIds = tab === "战役"
    ? campaigns.filter((entry) => entry.unread).map((entry) => entry.id)
    : tab === "报告"
      ? entries.filter((entry) => entry.tab === "报告" && entry.unread).map((entry) => entry.id)
      : [];
  const select = (entry: InformationEntry) => {
    setSelectedId(entry.id.startsWith('conversation:') ? null : entry.id);
    if (live) live.onSelect(entry.id);
    else
      setEntries((previous) =>
        previous.map((item) =>
          item.id === entry.id ? { ...item, unread: false } : item,
        ),
      );
  };
  const backToList = () => {
    setSelectedId(null);
    setCampaignId(null);
    live?.onBack();
  };
  const compose = (mode: "new" | "reply" | "forward") => {
    setSendError("");
    setDraft({
      to:
        live && tab === "联盟"
          ? "我的联盟"
          : mode === "reply"
            ? (selected?.replyTo ?? selected?.sender ?? "")
            : "",
      subject:
        mode === "new"
          ? ""
          : `${mode === "forward" ? "FW" : "RE"}: ${selected?.subject ?? ""}`,
      body:
        mode === "new"
          ? ""
          : `\n\n${selected?.sender} 写道:\n----------------------------------------\n${selected && "body" in selected ? selected.body : ""}`,
      alliance: tab === "联盟",
    });
  };

  // Existing battle components stay intact, including attacker/defender tables.
  if(live?.conversationView)return live.conversationView;
  if (
    live &&
    (selectedId || campaignId) &&
    (live.error || (!selected && !campaign))
  )
    return (
      <div className="legacy-panel-content legacy-reports original-information">
        <Title
          icon={Mail}
          title="信息"
          closeLabel="返回信息列表"
          onClose={backToList}
        />
        {live.error ? <p className="original-info-empty" role="alert">{live.error}</p> : <p className="original-info-sr-only" role="status">正在读取报告详情…</p>}
        {live.error && <button onClick={live.onRetry}>重新读取</button>}
      </div>
    );
  if (campaign)
    return (
      <div className="legacy-panel-content legacy-reports legacy-reports--campaign">
        <Title
          icon={Mail}
          title="信息"
          closeLabel="返回战役列表"
          onClose={backToList}
        />
        <LegacyCampaignDetail
          key={campaign.id}
          report={campaign}
          onPlanet={live?.onPlanetNavigate}
          onPlayer={live?.onPlayerNavigate}
          onDelete={
            live
              ? live.deleteEntries
                ? () => {setDeleteError("");setDeletingIds([campaign.id]);}
                : undefined
              : () => {
                  setCampaigns((previous) =>
                    previous.filter((item) => item.id !== campaign.id),
                  );
                  setCampaignId(null);
                }
          }
        />
        {deletingIds ? <div className="original-info-confirm-shade">
          <div className="original-info-confirm" role="dialog" aria-modal="true" aria-label="删除信息确认" onKeyDown={event=>{if(event.key==="Escape"&&!deletePending){event.preventDefault();setDeletingIds(null);}}}>
            <CircleAlert className="original-info-confirm-watermark" size={250} aria-hidden="true" />
            <p>你真的想要删除这份战役报告吗？</p>
            {deleteError ? <p role="alert">{deleteError}</p> : null}
            <footer>
              <button type="button" className="legacy-circle" aria-label="取消删除" disabled={deletePending} autoFocus onClick={()=>setDeletingIds(null)}><span>⊘</span></button>
              <button type="button" className="legacy-circle" aria-label="确认删除" disabled={deletePending} onClick={async()=>{
                if(!live?.deleteEntries)return;
                setDeletePending(true);setDeleteError("");
                try{await live.deleteEntries(deletingIds);setCampaignId(null);setDeletingIds(null);}
                catch(error){setDeleteError(error instanceof Error?error.message:"删除失败，请重试");}
                finally{setDeletePending(false);}
              }}><Check /></button>
            </footer>
          </div>
        </div> : null}
      </div>
    );

  if (draft)
    return (
      <div
        className="legacy-panel-content legacy-reports original-information"
        aria-label="信息中心"
      >
        <Title
          icon={Mail}
          title="信息"
          closeLabel="返回信息列表"
          onClose={() => setDraft(null)}
        />
        <form
          className="original-info-compose"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.to.trim() || !draft.subject.trim() || !draft.body.trim())
              return;
            if (live) {
              if (sending || (draft.alliance ? !live.sendAllianceMessage : !live.sendPlayerMessage))
                return;
              setSending(true);
              setSendError("");
              void (draft.alliance ? live.sendAllianceMessage!({ title: draft.subject, body: draft.body }) : live.sendPlayerMessage!(draft.to,draft.subject,draft.body))
                .then(() => {
                  setSelectedId(null);
                  setDraft(null);
                  live.onBack();
                })
                .catch((e) =>
                  setSendError(e instanceof Error ? e.message : "发送失败"),
                )
                .finally(() => setSending(false));
              return;
            }
            const entry: InformationEntry = {
              id: `preview-letter-${Date.now()}`,
              tab: draft.alliance ? "联盟" : "信息",
              filter: draft.alliance ? "alliance" : "outbox",
              kind: "letter",
              sender: draft.to.trim(),
              subject: draft.subject.trim(),
              body: draft.body,
              time: new Date()
                .toLocaleString("sv-SE")
                .slice(2, 16)
                .replaceAll("-", "/"),
            };
            setEntries((previous) => [entry, ...previous]);
            setFilters((previous) => ({ ...previous, [entry.filter]: true }));
            setTab(entry.tab);
            setSelectedId(null);
            setDraft(null);
          }}
        >
          <label>
            收件人
            <input
              required
              readOnly={!!live&&draft.alliance}
              value={draft.to}
              onChange={(event) =>
                setDraft({ ...draft, to: event.target.value })
              }
            />
          </label>
          <label>
            主题
            <input
              required
              maxLength={120}
              value={draft.subject}
              onChange={(event) =>
                setDraft({ ...draft, subject: event.target.value })
              }
            />
          </label>
          <label className="original-info-compose-body">
            正文
            <textarea
              required
              maxLength={draft.alliance?8000:5000}
              value={draft.body}
              onChange={(event) =>
                setDraft({ ...draft, body: event.target.value })
              }
            />
          </label>
          {sendError && <p role="alert">{sendError}</p>}
          <footer>
            <span>
              {live ? draft.alliance ? "发送给当前联盟成员" : "收件人可填写完整玩家名称或粘贴玩家链接" : "此预览不会向其他玩家发送信件。"}
            </span>
            <button type="submit" disabled={sending}>
              {live ? (sending ? "发送中" : "发送") : "保存到预览发件箱"}
              <span className="legacy-circle legacy-circle--decorative">
                <LegacyGlyph kind="mail" />
              </span>
            </button>
          </footer>
        </form>
      </div>
    );

  return (
    <div
      className={`legacy-panel-content legacy-reports original-information${selected?.kind === "mission" ? " original-information--mission" : ""}`}
      aria-label="信息中心"
    >
      <Title
        icon={Mail}
        title="信息"
        closeLabel={selected ? "返回信息列表" : "关闭面板"}
        onClose={selected ? backToList : onClose}
      />
      {live?.error && (
        <p className="original-info-empty" role="alert">
          {live.error}
          <button onClick={live.onRetry}>重新读取</button>
        </p>
      )}
      {live?.loading && (
        <p className="original-info-sr-only" role="status">
          正在读取信息…
        </p>
      )}
      {tab==='联盟'&&!selected&&live?.allianceError&&<p role="alert">{live.allianceError}<button onClick={live.onRetry}>重新读取</button></p>}
      {selected ? (
        <>
          <div className="original-info-meta">
            <span>
              <Symbol kind={selected.filter} />
              {selected.sender}
            </span>
            <strong>
              {selected.kind === "mission" ? "任务报告" : selected.subject}
            </strong>
            <time>{selected.time}</time>
          </div>
          <div className="original-info-scroll" key={selected.id} tabIndex={0}>
            <DetailBody entry={selected} onPlanetNavigate={live?.onPlanetNavigate} />
          </div>
          <footer className="original-info-footer">
            {selected.kind !== "alliance-log" && (
              <Action
                label="删除"
                icon="delete"
                disabled={!!live&&!live.deleteEntries}
                onClick={() => setDeletingIds([selected.id])}
              />
            )}
            {selected.kind === "letter" && (
              <div className="original-info-letter-actions">
                {selected.filter !== "outbox" && (
                  <Action
                    label="回复"
                    icon="reply"
                    disabled={!!live&&!(tab==='联盟'?live.sendAllianceMessage:live.sendPlayerMessage)}
                    onClick={() => compose("reply")}
                  />
                )}
                <Action
                  label="转发"
                  icon="forward"
                  disabled={!!live&&!(tab==='联盟'?live.sendAllianceMessage:live.sendPlayerMessage)}
                  onClick={() => compose("forward")}
                />
              </div>
            )}
          </footer>
        </>
      ) : (
        <>
          <div className="legacy-report-tabs" style={{gridTemplateColumns:`repeat(${hasAlliance?4:3},minmax(0,1fr))`}}>
            {(["信息", "联盟", "报告", "战役"] as const).filter(item=>item !== '联盟' || hasAlliance).map((item) => (
              <button
                type="button"
                key={item}
                aria-label={item}
                aria-pressed={tab === item}
                className={tab === item ? "is-active" : ""}
                onClick={() => setTab(item)}
              >
                {item}
                {(item === "战役"
                  ? campaigns.some((entry) => entry.unread)
                  : entries.some(
                      (entry) => entry.tab === item && entry.unread,
                    )) && <b aria-hidden="true">!</b>}
              </button>
            ))}
          </div>
          {filtersByTab[tab].length > 0 && (
            <div
              className={`legacy-report-filters original-info-filters${tab === "联盟" ? " original-info-filters--alliance" : ""}`}
            >
              {filtersByTab[tab].map((id) => (
                <button
                  type="button"
                  key={id}
                  className={`legacy-report-filter legacy-report-filter--${id}`}
                  aria-label={filterSpecs[id].label}
                  aria-pressed={filters[id]}
                  onClick={() =>
                    setFilters((previous) => ({
                      ...previous,
                      [id]: !previous[id],
                    }))
                  }
                >
                  <Symbol kind={id} />
                  {filterSpecs[id].label}
                  <span className="legacy-filter-check">
                    {filters[id] ? <Check size={23} /> : <i />}
                  </span>
                </button>
              ))}
            </div>
          )}
          {tab === "战役" ? (
            <LegacyCampaignList
              reports={campaigns}
              onSelect={(entry) => {
                setCampaignId(entry.id);
                if (live) live.onSelect(entry.id);
                else
                  setCampaigns((previous) =>
                    previous.map((item) =>
                      item.id === entry.id ? { ...item, unread: false } : item,
                    ),
                  );
              }}
            />
          ) : (
            <div className={`legacy-report-list original-info-list--${tab==='联盟'?'alliance':tab==='报告'?'reports':'mail'}`} aria-label="信息列表">
              {visible.length === 0 && !live?.loading && (
                <p role="status" className="original-info-empty">
                  暂无信息
                </p>
              )}
              {visible.map((entry, i) => (
                <div key={entry.id}>
                  {tab === "联盟" &&
                    (i === 0 || visible[i - 1]?.filter !== entry.filter) && (
                      <SectionHeading>
                        <img className="original-info-section-icon" src={`/assets/preview-ui/information/${entry.filter==='protocol'?'pinned':'conversation'}.png`} alt=""/>
                        {entry.filter === "protocol" ? "已固定的对话" : "对话"}
                      </SectionHeading>
                    )}
                  <button
                    type="button"
                    className={`legacy-report-row${entry.unread ? " original-info-unread" : " original-info-read"}`}
                    data-read-state={entry.unread?'unread':'read'}
                    aria-label={`打开 ${entry.subject}`}
                    onClick={() => select(entry)}
                  >
                    <Symbol kind={entry.filter} />
                    <strong>{entry.sender}</strong>
                    <span className="legacy-report-subject">
                      {entry.subject}
                    </span>
                    <small>{entry.time}</small>
                    <RowArrow />
                  </button>
                </div>
              ))}
            </div>
          )}
          <footer className="original-info-footer">
            {tab !== "联盟" && (
              <Action
                label={tab === "战役" ? "删除全部战役报告" : "删除当前列表信息"}
                icon="delete"
                disabled={
                  (!!live && !live.deleteEntries) ||
                  (tab === "战役"
                    ? campaigns.length === 0
                    : visible.length === 0)
                }
                onClick={() =>
                  setDeletingIds(
                    tab === "战役"
                      ? campaigns.map((entry) => entry.id)
                      : visible.map((entry) => entry.id),
                  )
                }
              />
            )}
            {(tab === "报告" || tab === "战役") && (
              <Action
                label="一键已读"
                icon="mail"
                disabled={markReadPending || unreadTabIds.length === 0 || (!!live && !live.markEntriesRead)}
                onClick={() => {
                  if(markReadPending||unreadTabIds.length===0)return;
                  setMarkReadPending(true);setMarkReadError("");
                  const action=live?.markEntriesRead
                    ? live.markEntriesRead(unreadTabIds)
                    : Promise.resolve().then(()=>{
                        if(tab==="战役")setCampaigns(previous=>previous.map(entry=>unreadTabIds.includes(entry.id)?{...entry,unread:false}:entry));
                        else setEntries(previous=>previous.map(entry=>unreadTabIds.includes(entry.id)?{...entry,unread:false}:entry));
                      });
                  void action.catch(error=>setMarkReadError(error instanceof Error?error.message:"已读状态保存失败")).finally(()=>setMarkReadPending(false));
                }}
              />
            )}
            {tab==='信息'&&live?.loadMoreMail?<button className="topbar-text-button" onClick={live.loadMoreMail}>更早的邮件</button>:null}
            {(tab === "信息" || tab === "联盟") && (
              <Action
                label={tab === "联盟" ? "新对话" : "新信息"}
                icon="mail"
                disabled={!!live && (tab==='联盟' ? !live.onNewConversation : !live.sendPlayerMessage)}
                onClick={() => tab==='联盟'&&live ? live.onNewConversation?.() : compose("new")}
              />
            )}
          </footer>
          {markReadError ? <p className="original-info-action-error" role="alert">{markReadError}</p> : null}
        </>
      )}
      {deletingIds && (
        <div className="original-info-confirm-shade">
          <div
            className="original-info-confirm"
            role="dialog"
            aria-modal="true"
            aria-label="删除信息确认"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setDeletingIds(null);
              }
              if (event.key === "Tab") {
                const buttons =
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button",
                  );
                const first = buttons[0];
                const last = buttons[buttons.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <CircleAlert
              className="original-info-confirm-watermark"
              size={250}
              aria-hidden="true"
            />
            <p>
              {campaignId
                ? "你真的想要删除这份战役报告吗？"
                : selected
                  ? "你真的想要删除这封邮件吗？"
                : "你真的想要删除列表中的所有邮件吗？"}
            </p>
            {deleteError && <p role="alert">{deleteError}</p>}
            <footer>
              <button
                type="button"
                className="legacy-circle"
                aria-label="取消删除"
                disabled={deletePending}
                autoFocus
                onClick={() => setDeletingIds(null)}
              >
                <span>⊘</span>
              </button>
              <button
                type="button"
                className="legacy-circle"
                aria-label="确认删除"
                disabled={deletePending}
                onClick={async () => {
                  if(live?.deleteEntries){
                    setDeletePending(true);setDeleteError('');
                    try{await live.deleteEntries(deletingIds);setSelectedId(null);setCampaignId(null);setDeletingIds(null);}
                    catch(error){setDeleteError(error instanceof Error?error.message:'删除失败，请重试');}
                    finally{setDeletePending(false);}
                    return;
                  }
                  if (tab === "战役")
                    setCampaigns((previous) =>
                      previous.filter(
                        (entry) => !deletingIds.includes(entry.id),
                      ),
                    );
                  else
                    setEntries((previous) =>
                      previous.filter(
                        (entry) => !deletingIds.includes(entry.id),
                      ),
                    );
                  setSelectedId(null);
                  setDeletingIds(null);
                }}
              >
                <Check />
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
import {GameText} from './GameText.js';
