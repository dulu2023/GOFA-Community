import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BattleReport } from "@gofa/contracts";
import { LegacyGlyph } from "./LegacyGlyph.js";
import { liveBattleRows, battleOutcome, battlePhases } from "./live-battle-data.js";
import {planetBodyArt} from './planet-art.js';
import "./legacy-campaign-reports.css";

export type LegacyCampaignReport = {
  id: string;
  time: string;
  opponent: string;
  planet: string;
  planetId?: string;
  side: "attacker" | "defender" | null;
  result: "占领" | "赢" | "输" | "中止" | "—";
  unread?: boolean;
  viewerId?: string;
  participants?: BattleReport["participants"];
  live?: BattleReport;
  planetImage?: string | null;
};

// Preview fixtures follow the original campaign-list screenshot. They do not
// supply battle rules or read/write the playtest's reports.
export const legacyCampaignReports: LegacyCampaignReport[] = [];

function SideIcon({ side }: { side: LegacyCampaignReport["side"] }) {
  return <img className="legacy-campaign-side-icon" src={`/assets/preview-ui/battle/${side}.png`} alt="" />;
}

function ReportControl({ icon }: { icon: "profile" | "delete" | "phases" }) {
  return <img className="legacy-campaign-control" src={`/assets/preview-ui/battle/${icon}.svg`} alt="" />;
}

function ActionIcon({ children }: { children: ReactNode }) {
  return <span className="legacy-circle legacy-circle--decorative" aria-hidden="true">{children}</span>;
}

export function LegacyCampaignList({ reports, onSelect }: {
  reports: readonly LegacyCampaignReport[];
  onSelect(report: LegacyCampaignReport): void;
}) {
  return (
    <div className="legacy-campaign-list" aria-label="战役列表">
      {reports.length === 0 ? <p className="legacy-campaign-empty" role="status">暂无战役报告</p> : reports.map((report) => (
        <button type="button" key={report.id} className={`legacy-campaign-row${report.unread ? " is-unread" : ""}`} aria-label={`${report.planet} 战役报告，${report.result}`} onClick={() => onSelect(report)}>
          <time className="legacy-campaign-time">{report.time}</time>
          <span className="legacy-campaign-opponent" title={report.opponent}>{report.opponent}</span>
          <span className="legacy-campaign-location">{report.planet}</span>
          <span className="legacy-campaign-side" aria-label={report.side === "attacker" ? "进攻" : report.side === "defender" ? "防守" : "方向未知"}>{report.side && <SideIcon side={report.side} />}</span>
          <span className={`legacy-campaign-result${report.result === "输" ? " is-defeat" : ""}`}>{report.result}</span>
          <ActionIcon><LegacyGlyph kind="arrow" size={30} /></ActionIcon>
        </button>
      ))}
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="legacy-campaign-section-title">{children}</h3>;
}

type UnitKind = "fighter" | "interceptor" | "bomber" | "freighter" | "carrier" | "troops" | "drone";
export function UnitBadge({ kind, tier = 1 }: { kind: UnitKind; tier?: number }) {
  return <span className="legacy-campaign-unit-badge" aria-hidden="true">
    <svg width="29" height="31" viewBox="0 0 32 34" fill="currentColor" focusable="false">
      <path d="M6 3h20l4 8-3 14-11 7L5 25 2 11 6 3Z" fill="#ff9b00" stroke="#ca6200" strokeWidth="2" />
      {kind === "fighter" ? <path d="m7 15 9-9 9 9-3 3-6-6-6 6-3-3Z" /> : kind === "interceptor" ? <path d="m7 8 5 2 4 10 4-10 5-2-3 17-6 4-6-4L7 8Z" /> : kind === "bomber" ? <path d="m6 13 10-6 10 6-3 9-7 5-7-5-3-9Zm6 3v4h8v-4h-8Z" fillRule="evenodd" /> : kind === "freighter" ? <path d="m5 15 6-5 5 3 5-3 6 5-4 9-7 4-7-4-4-9Zm7 1v5h8v-5h-8Z" fillRule="evenodd" /> : kind === "carrier" ? <path d="m14 5-4 4v11l-3-6-2 11 5 3 4-5h4l4 5 5-3-2-11-3 6V9l-4-4v13h-4V5Z" /> : kind === "troops" ? <path d="m7 7 9 3 9-3-3 10-6 4-6-4-3-10Zm0 13 9 4 9-4-3 7-6 3-6-3-3-7Z" /> : <><circle cx="16" cy="16" r="8" /><path d="M14 4h4v24h-4zM4 14h24v4H4Z" /><circle cx="14" cy="14" r="3" fill="#ff9b00" /></>}
      {tier > 1 && <path d={tier > 2 ? "M10 4h3v4h-3zM15 4h3v4h-3zM20 4h3v4h-3z" : "M12 4h3v4h-3zM18 4h3v4h-3z"} />}
    </svg>
  </span>;
}

// These are preview counts, not a battle simulation. The seven rows visible
// in the 2016 video are only one scroll position, not the whole report.
export type ReportUnitRow = {
  name: string;
  kind: UnitKind;
  tier: number;
  attacker: { before: [number | null, number]; after: [number | null, number] };
  defender: { before: [number | null, number]; after: [number | null, number] };
  model?: string;
  personalBefore?: number | null;
  personalAfter?: number | null;
};

const shipRows: ReadonlyArray<ReportUnitRow> = [
  { name: "战斗飞船 MK I", kind: "fighter", tier: 1, attacker: { before: [40, 40], after: [40, 40] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "战斗飞船 MK II", kind: "fighter", tier: 2, attacker: { before: [106, 0], after: [106, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "拦截飞船 MK I", kind: "interceptor", tier: 1, attacker: { before: [0, 0], after: [0, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "拦截飞船 MK II", kind: "interceptor", tier: 2, attacker: { before: [0, 0], after: [0, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "轰炸飞船 MK I", kind: "bomber", tier: 1, attacker: { before: [0, 0], after: [0, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "轰炸飞船 MK II", kind: "bomber", tier: 2, attacker: { before: [0, 0], after: [0, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "运输飞船 MK I", kind: "freighter", tier: 1, attacker: { before: [0, 0], after: [0, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "运输飞船 MK II", kind: "freighter", tier: 2, attacker: { before: [20, 0], after: [20, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "航母飞船", kind: "carrier", tier: 1, attacker: { before: [12, 0], after: [12, 0] }, defender: { before: [0, 0], after: [0, 0] } },
  { name: "军队", kind: "troops", tier: 1, attacker: { before: [394787, 0], after: [391885, 0] }, defender: { before: [13863, 0], after: [0, 0] } },
];

// Every detail is a separate UI fixture, not a combat calculation or a player
// report. Only the Quyrd4 overview / video table are direct visual references.
// Own contributions use the playtest's per-fleet playerId / shipsBefore /
// shipsAfter snapshots. Multiple fleets belonging to one player are not a
// multiplayer attack. Never treat missing ownership data as personal zeroes.
const sampleStrengths: Record<string, Partial<Record<UnitKind, [number, number, number, number]>>> = {
  quyrd1: { fighter: [80, 62, 28, 0], carrier: [2, 2, 1, 0], troops: [4200, 3900, 700, 0] },
  quyrd6: { fighter: [160, 136, 64, 0], carrier: [4, 4, 2, 0], troops: [8600, 7920, 1600, 0] },
  belarr2: { fighter: [120, 94, 50, 0], carrier: [3, 3, 1, 0] },
  leronn4: { fighter: [250, 212, 72, 0], carrier: [5, 5, 2, 0], troops: [9000, 8410, 1300, 0] },
};

function reportRows(id: string): ReadonlyArray<ReportUnitRow> {
  const sample = sampleStrengths[id];
  if (!sample) return shipRows;
  return shipRows.map(row => {
    const [aBefore, aAfter, dBefore, dAfter] = row.tier === 1 ? sample[row.kind] ?? [0, 0, 0, 0] : [0, 0, 0, 0];
    return { ...row, attacker: { before: [aBefore, 0], after: [aAfter, 0] }, defender: { before: [dBefore, 0], after: [dAfter, 0] } };
  });
}

const shipModel: Partial<Record<UnitKind, string>> = { fighter: "fighter", interceptor: "interceptor", bomber: "bomber", freighter: "freighterMk1" };
function personalCount(row: ReportUnitRow, fleets: NonNullable<BattleReport["participants"]>, when: "before" | "after") {
  return fleets.reduce((total, fleet) => {
    if (row.kind === "carrier") return total + (fleet.carrierModel && (when === "before" || !fleet.carrierDestroyed) ? 1 : 0);
    if (row.kind === "troops") return total + (when === "before" ? fleet.troopsBefore : fleet.troopsAfter);
    const model = row.tier === 1 ? shipModel[row.kind] : `${row.kind}Mk${row.tier}`;
    return total + (model ? (when === "before" ? fleet.shipsBefore : fleet.shipsAfter)[model] ?? 0 : 0);
  }, 0);
}

function UnitCount({ value, personal }: { value: [number | null, number]; personal?: number | null }) {
  return <span className="legacy-campaign-count"><b>{value[0] === null ? "—" : value[0].toLocaleString("en-US")}</b>{personal !== undefined && <small>({personal === null ? "—" : personal.toLocaleString("en-US")})</small>}</span>;
}

export function LegacyCampaignDetail({ report, onDelete, onPlanet, onPlayer }: { report: LegacyCampaignReport; onDelete?(): void; onPlanet?(planetId: string): void; onPlayer?(playerId: string): void }) {
  const [showPhases, setShowPhases] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const overviewScroll = useRef(0);
  const attackingFleets = report.participants?.filter(participant => participant.side === "attacker") ?? [];
  const ownFleets = attackingFleets.filter(participant => participant.playerId === (report.viewerId ?? "max11"));
  const showPersonal = report.side === "attacker" && ownFleets.length > 0 && new Set(attackingFleets.map(fleet => fleet.playerId)).size > 1;
  const rows = report.live ? liveBattleRows(report.live, report.viewerId ?? "") : reportRows(report.id).map(row => attackingFleets.length === 0 ? row : {
    ...row,
    attacker: { before: [personalCount(row, attackingFleets, "before"), 0] as [number, number], after: [personalCount(row, attackingFleets, "after"), 0] as [number, number] },
  });
  const plunder = report.live?.plunder;
  const personalPlunder = plunder
    ? report.viewerId === report.live?.defenderId
      ? Object.fromEntries(Object.entries(plunder.total).map(([key, value]) => [key, -value])) as typeof plunder.total
      : plunder.byPlayer[report.viewerId ?? ""] ?? { metal: 0, gas: 0, crystal: 0 }
    : null;
  const togglePhases = () => {
    if (!showPhases) overviewScroll.current = scroll.current?.scrollTop ?? 0;
    setShowPhases(value => !value);
  };
  useLayoutEffect(() => {
    if (!scroll.current) return;
    scroll.current.scrollTop = showPhases ? 0 : overviewScroll.current;
  }, [showPhases]);
  return <>
    <div className="legacy-campaign-meta">
      <span><img className="legacy-campaign-system-icon" src="/assets/preview-ui/battle/system.png" alt="" />系统</span>
      <strong>战役报告</strong>
      <time>{report.time.slice(2)}</time>
    </div>
    <div key={showPhases ? "phases" : "summary"} ref={node => { scroll.current = node; }} className="legacy-campaign-detail-scroll" aria-label={`${report.planet} 战役详情`} tabIndex={0}>
      {!showPhases ? <section className="legacy-campaign-result-view" aria-label="战役结果">
        <section className="legacy-campaign-overview" aria-label="战役概况">
          <p className="legacy-campaign-outcome">{report.live ? battleOutcome(report.live, report.side) : report.result === "输" ? "我们输掉了太空战及地面战。" : report.result === "占领" ? "我们赢得了太空战及地面战。" : "我们赢得了太空战。"}</p>
          {report.live?.activityModifiers?.some(modifier => modifier.kind === "alliedTechVoidOffense")
            ? <p className="legacy-campaign-event-bonus">盟军科技增援：与 Void 交战的玩家战斗舰船有效兵力 ×2</p>
            : null}
          <div className="legacy-campaign-summary">
            <span className={report.planetId && onPlanet ? "legacy-campaign-planet-link" : undefined} role={report.planetId && onPlanet ? "button" : undefined} tabIndex={report.planetId && onPlanet ? 0 : undefined} onClick={() => report.planetId && onPlanet?.(report.planetId)} onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && report.planetId && onPlanet) { event.preventDefault(); onPlanet(report.planetId); } }}>位置:<i className="legacy-campaign-planet-orbit">{(!report.live || report.planetImage) && <img src={planetBodyArt(report.planetImage??'barren')} alt="" />}</i><strong>{report.planet}</strong></span>
            <span className="legacy-campaign-xp"><img src="/assets/preview-ui/battle/xp.png" alt="" />经验点<strong>{report.live ? report.live.displayContext?.awardedXp.toLocaleString("en-US") ?? "—" : "0"}</strong></span>
            {report.live?.displayContext?.voidCrystalsAwarded !== undefined ? <span className="legacy-campaign-void-reward"><img src="/assets/preview-ui/commander/item-void.png" alt="" />本场获得 Void 水晶 ×{report.live.displayContext.voidCrystalsAwarded.toLocaleString("en-US")}</span> : null}
          </div>
          <SectionTitle>参与者</SectionTitle>
          <div className="legacy-campaign-participants">
            {(["attacker", "defender"] as const).map(side => <div key={side}>
              <h4><SideIcon side={side} />{side === "attacker" ? "攻击者" : "防御者"}{report.side === side ? "（你）" : ""}:</h4>
              {[...new Map((report.participants ?? []).filter(player => player.side === side).map(player => [player.playerId, player.playerName ?? (report.live && player.playerId === report.live.attackerId ? report.live.attackerName : report.live && player.playerId === report.live.defenderId ? report.live.defenderName : null) ?? ""])).entries()].concat((report.participants ?? []).some(player => player.side === side) ? [] : [[report.live ? (side === "attacker" ? report.live.attackerId : report.live.defenderId) ?? "" : side, report.live ? (side === "attacker" ? report.live.attackerName : report.live.defenderName) ?? "" : report.side === side ? "Pilot 7" : report.opponent]]).filter(([,name]) => Boolean(name)).map(([id, name]) => <div className="legacy-campaign-player" key={id}>{onPlayer&&id?<button type="button" className="legacy-campaign-player-link" aria-label={`查看玩家 ${name}`} onClick={()=>onPlayer(id)}><span>{name}</span><ReportControl icon="profile" /></button>:<><span>{name}</span><ReportControl icon="profile" /></>}</div>)}
            </div>)}
          </div>
          {plunder && personalPlunder ? <section className="legacy-campaign-plunder" aria-label="掠夺的资源">
            <SectionTitle>掠夺的资源</SectionTitle>
            <div className="legacy-campaign-loot">
              <b>你:</b><b>全部:</b>
              {(["metal", "gas", "crystal"] as const).flatMap((kind, index) => {
                const label = ["金属", "燃气", "水晶"][index]!;
                const personal = personalPlunder[kind];
                return [
                  <span key={`${kind}-personal`} aria-label={`${label} 你`} className={personal < 0 ? "legacy-campaign-loot--lost" : "legacy-campaign-loot--won"}><LegacyGlyph kind={kind} size={35} />{label}<strong>{personal.toLocaleString("en-US")}</strong></span>,
                  <span key={`${kind}-total`} aria-label={`${label} 全部`}><LegacyGlyph kind={kind} size={35} />{label}<strong>{plunder.total[kind].toLocaleString("en-US")}</strong></span>
                ];
              })}
            </div>
          </section> : null}
        </section>
        <SectionTitle>战役结果</SectionTitle>
        <div className="legacy-campaign-table-scroll" role="region" aria-label="兵力表横向滚动" tabIndex={0}><table className="legacy-campaign-stats" aria-label="双方战前与战后兵力">
          <colgroup><col className="legacy-campaign-unit-column" /><col /><col /><col /><col /></colgroup>
          <thead>
            <tr><th scope="col"><span className="legacy-campaign-sr-only">单位</span></th><th scope="colgroup" colSpan={2}><SideIcon side="attacker" />攻击者{report.side === "attacker" ? "（你）" : ""}</th><th scope="colgroup" colSpan={2}><SideIcon side="defender" />防御者{report.side === "defender" ? "（你）" : ""}</th></tr>
            <tr><th scope="col"><span className="legacy-campaign-sr-only">单位</span></th>{["攻击者", "防御者"].flatMap((side) => ["之前", "之后"].map((time) => <th key={`${side}-${time}`} scope="col"><span className="legacy-campaign-sr-only">{side}</span>{time}:</th>))}</tr>
          </thead>
          <tbody>{rows.map(row => { const { name, kind, tier, attacker, defender } = row; return <tr key={name}>
            <th scope="row"><span>{tier <= 2 ? <img className="legacy-campaign-original-unit" src={`/assets/preview-ui/battle/${kind}-${tier}.png`} alt="" /> : <UnitBadge kind={kind} tier={tier} />}{name}:</span></th>
            <td><UnitCount value={attacker.before} personal={report.live ? row.personalBefore : showPersonal ? personalCount(row, ownFleets, "before") : undefined} /></td><td><UnitCount value={attacker.after} personal={report.live ? row.personalAfter : showPersonal ? personalCount(row, ownFleets, "after") : undefined} /></td><td><UnitCount value={defender.before} /></td><td><UnitCount value={defender.after} /></td>
          </tr>; })}</tbody>
        </table></div>
      </section> : <section className="legacy-campaign-phases" aria-label="战事经过">
        <SectionTitle>战事经过</SectionTitle>
        <ol>{(report.live ? battlePhases(report.live) : [
          ["舰战阶段", "进攻方赢得制空权"],
          ["轨道轰炸", "未实施轨道轰炸"],
          ["地面战斗", report.result === "赢" ? "未发生地面战斗" : "防线已突破"],
          ["占领结果", report.result === "赢" ? "未占领星球" : "星球已被进攻方占领"],
        ]).map(([phase, outcome], i) => <li key={`${phase}-${i}`}><strong>{phase}</strong><span>{outcome}</span></li>)}</ol>
      </section>}
    </div>
    <footer className="legacy-report-actions legacy-campaign-actions">
      <button type="button" aria-label="删除这份战役报告" disabled={!onDelete} onClick={onDelete}><ReportControl icon="delete" />删除</button>
      <button type="button" aria-expanded={showPhases} onClick={togglePhases}>{showPhases ? "收起战事" : "显示战事"}<ReportControl icon="phases" /></button>
    </footer>
  </>;
}
