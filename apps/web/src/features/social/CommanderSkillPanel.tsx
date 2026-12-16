import {
  CommanderSkillAllocationResultSchema,
  CommanderSkillSnapshotSchema,
  FleetSchema,
  PlayerPublicProfileSchema,
  RedemptionCodeResultSchema,
  SeasonEconomySnapshotSchema,
  type PlayerPublicProfile,
  type SeasonEconomySnapshot,
  type CommanderSkillSnapshot
} from "@gofa/contracts";
import { commanderCumulativeXp, commanderXpForNextLevel, planetCapacityAtLevel } from "@gofa/domain";
import { ArrowLeft, Check, Coins, Info, Orbit, Plus, Rocket, Satellite, Shield, UserRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";
import { CommandToast } from "../../components/CommandToast.js";
import { OriginalPanelHeader, OriginalRoundButton } from "../../components/original-ui/OriginalPanel.js";

export const COMMANDER_SKILLS: ReadonlyArray<{ key: CommanderSkillKey; label: string; effect: string; percentPerLevel: number; unit?: string; unavailable?: string; art?: string }> = [
  { key: "metalSpecialist", label: "金属专家", effect: "金属产量", percentPerLevel: 4 },
  { key: "gasSpecialist", label: "气体专家", effect: "气体产量", percentPerLevel: 4 },
  { key: "crystalSpecialist", label: "晶体专家", effect: "晶体产量", percentPerLevel: 4 },
  { key: "bargaining", label: "议价", effect: "贸易收益", percentPerLevel: 3 },
  { key: "storageSpecialist", label: "仓储专家", effect: "资源仓储上限", percentPerLevel: 4 },
  { key: "smuggler", label: "走私者", effect: "运输吨位", percentPerLevel: 3 },
  { key: "planetaryConstruction", label: "行星建设", effect: "建造耗时", percentPerLevel: -2 },
  { key: "engineer", label: "工程师", effect: "工程耗时", percentPerLevel: -2 },
  { key: "governance", label: "统治力", effect: "星球上限", percentPerLevel: 1, unit: "", art: "governance" },
  { key: "supremeCommand", label: "最高统帅", effect: "航母数量上限", percentPerLevel: 1, unit: "", art: "supremeCommand" },
  { key: "aquadron", label: "飞行中队", effect: "飞船总量上限", percentPerLevel: 150, unit: "", art: "aquadron" },
  { key: "cartography", label: "地图学", effect: "航行速度", percentPerLevel: 1, art: "cartography" },
  { key: "sharpShooter", label: "狙击手技能", effect: "命中率", percentPerLevel: 2, art: "sharpShooter", unavailable: "命中规则待确认，暂不开放加点" }
];

export function commanderSkillDescription(skill: (typeof COMMANDER_SKILLS)[number], level: number) {
  if (skill.unavailable) return `${skill.effect}每级 +${skill.percentPerLevel}${skill.unit ?? "%"}；${skill.unavailable}`;
  const effect = (value: number) => `${value >= 0 ? "+" : ""}${value}${skill.unit ?? "%"}`;
  return `${skill.effect} ${effect(level * skill.percentPerLevel)}${level < 10 ? ` → ${effect((level + 1) * skill.percentPerLevel)}` : ""}`;
}

type CommanderSkillKey = keyof CommanderSkillSnapshot["skills"];
export type CommanderViewModel = {
  snapshot:CommanderSkillSnapshot|null; economy:SeasonEconomySnapshot|null; profile:PlayerPublicProfile|null;
  fleetCount:number|null; error:string; economyError:string; fleetError:string; toast:string|null;
  pendingSkill:CommanderSkillKey|null; allocate(key:CommanderSkillKey):Promise<void>;
  tab:"profile"|"skills"|"items"|"achievements"; setTab(tab:"profile"|"skills"|"items"|"achievements"):void;
  redemptionCode:string; setRedemptionCode(code:string):void; redeem():Promise<void>; redeeming:boolean;
};

function idempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `commander-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SPECIES_COPY: Readonly<Record<string, string>> = {
  terran: "人类",
  nivelian: "尼维利亚人",
  vossk: "沃斯克人"
};

function formatNumber(value: number): string {
  return new Intl.NumberFormat("zh-CN").format(Math.max(0, value));
}

export function CommanderSkillPanel({
  client,
  playerId,
  currentSeasonId,
  commanderName = "当前指挥官",
  species = "未知种族",
  totalXpUnits = 0,
  experienceProgressPpm = 0,
  onSnapshot,
  onCreditsChange,
  onAllianceSelect,
  onMothership,
  onBack,
  onClose,
  render
}: {
  client: ApiClient;
  playerId: string;
  currentSeasonId: string | undefined;
  commanderName?: string;
  species?: string;
  totalXpUnits?: number;
  experienceProgressPpm?: number;
  onSnapshot(snapshot: CommanderSkillSnapshot): void;
  onCreditsChange?(credits: number): void;
  onAllianceSelect?(allianceId: string): void;
  onMothership?(): void;
  onBack?(): void;
  onClose(): void;
  render?(state:CommanderViewModel):import("react").ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<CommanderSkillSnapshot | null>(null);
  const [economy, setEconomy] = useState<SeasonEconomySnapshot | null>(null);
  const [fleetCount, setFleetCount] = useState<number | null>(null);
  const [profile, setProfile] = useState<PlayerPublicProfile | null>(null);
  const [economyError, setEconomyError] = useState("");
  const [fleetError, setFleetError] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [expandedSkill, setExpandedSkill] = useState<CommanderSkillKey | null>(null);
  const [pendingSkill, setPendingSkill] = useState<CommanderSkillKey | null>(null);
  const [redemptionCode, setRedemptionCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [tab, setTab] = useState<"profile" | "skills" | "items" | "achievements">("profile");
  const requestGeneration = useRef(0);
  const latestSnapshotRef = useRef<CommanderSkillSnapshot | null>(null);
  const liveIdentityRef = useRef(playerId);
  const liveSeasonRef = useRef(currentSeasonId);
  const onSnapshotRef = useRef(onSnapshot);
  const mountedRef = useRef(true);
  liveIdentityRef.current = playerId;
  liveSeasonRef.current = currentSeasonId;
  onSnapshotRef.current = onSnapshot;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestGeneration.current += 1; };
  }, []);

  const acceptSnapshot = useCallback((candidate: CommanderSkillSnapshot, generation: number, identity: string) => {
    if (!mountedRef.current || generation !== requestGeneration.current || identity !== liveIdentityRef.current || candidate.seasonId !== liveSeasonRef.current) return false;
    const previous = latestSnapshotRef.current;
    if (previous?.seasonId === candidate.seasonId && candidate.stateVersion <= previous.stateVersion) return false;
    latestSnapshotRef.current = candidate;
    setSnapshot(candidate);
    onSnapshotRef.current(candidate);
    return true;
  }, []);

  useEffect(() => {
    const generation = ++requestGeneration.current;
    latestSnapshotRef.current = null;
    setSnapshot(null);
    setEconomy(null);
    setFleetCount(null);
    setProfile(null);
    setEconomyError("");
    setFleetError("");
    setError("");
    setToast(null);
    setPendingSkill(null);
    setExpandedSkill(null);
    setRedemptionCode("");
    setRedeeming(false);
    if (!currentSeasonId) return;
    const cachedProfile = PlayerPublicProfileSchema.safeParse(client.peekView?.(`/api/players/${encodeURIComponent(playerId)}/profile`));
    if (cachedProfile.success && cachedProfile.data.player.id === playerId) setProfile(cachedProfile.data);
    void client.query<unknown>("/api/commander/skills")
      .then((payload) => CommanderSkillSnapshotSchema.parse(payload))
      .then((candidate) => {
        if (generation !== requestGeneration.current) return;
        acceptSnapshot(candidate, generation, playerId);
      })
      .catch((cause) => {
        if (generation === requestGeneration.current) {
          setError(cause instanceof Error ? cause.message : "技能资料读取失败");
        }
      });
    void client.query<unknown>("/api/season/economy")
      .then((payload) => SeasonEconomySnapshotSchema.parse(payload))
      .then((candidate) => {
        if (generation !== requestGeneration.current || candidate.season.id !== liveSeasonRef.current) return;
        setEconomy(candidate);
        onCreditsChange?.(candidate.balances.credits);
      })
      .catch((cause) => {
        if (generation === requestGeneration.current) {
          setEconomyError(cause instanceof Error ? cause.message : "赛季容量读取失败");
        }
      });
    void client.query<unknown>("/api/fleets")
      .then((payload) => FleetSchema.array().parse(payload))
      .then((fleets) => {
        if (generation !== requestGeneration.current || playerId !== liveIdentityRef.current) return;
        setFleetCount(fleets.length);
      })
      .catch((cause) => {
        if (generation === requestGeneration.current) {
          setFleetError(cause instanceof Error ? cause.message : "舰队资料读取失败");
        }
      });
    void client.query<unknown>(`/api/players/${encodeURIComponent(playerId)}/profile`)
      .then((payload) => PlayerPublicProfileSchema.parse(payload))
      .then((candidate) => {
        if (generation !== requestGeneration.current || candidate.player.id !== liveIdentityRef.current) return;
        setProfile(candidate);
      })
      .catch(() => {
        if (generation === requestGeneration.current) setError("指挥官资料刷新失败，请重新打开资料页核实");
      });
    return () => { if (requestGeneration.current === generation) requestGeneration.current += 1; };
  }, [acceptSnapshot, client, currentSeasonId, playerId]);

  const allocate = useCallback(async (skillKey: CommanderSkillKey) => {
    const current = latestSnapshotRef.current;
    if (!current || pendingSkill || !currentSeasonId || current.seasonId !== currentSeasonId) return;
    const generation = requestGeneration.current;
    const seasonId = currentSeasonId;
    setPendingSkill(skillKey);
    try {
      const payload = await client.command<unknown>(`/api/commander/skills/${skillKey}/allocate`, {
        expectedSeasonId: seasonId,
        expectedStateVersion: current.stateVersion,
        expectedCost: current.skills[skillKey]?.nextLevelCost ?? undefined,
        idempotencyKey: idempotencyKey()
      });
      const result = CommanderSkillAllocationResultSchema.parse(payload);
      acceptSnapshot(result.snapshot, generation, playerId);
      if (["governance", "supremeCommand", "aquadron"].includes(skillKey)
        && generation === requestGeneration.current) {
        const nextEconomy = SeasonEconomySnapshotSchema.parse(await client.query<unknown>("/api/season/economy"));
        if (mountedRef.current && generation === requestGeneration.current && nextEconomy.season.id === liveSeasonRef.current) setEconomy(nextEconomy);
      }
    } catch (cause) {
      if (mountedRef.current && generation === requestGeneration.current) {
        setToast(!(cause instanceof ApiError) ? "技能分配结果暂时无法确认，请重新打开技能页核实" : cause.code === "COMMANDER_POINTS_INSUFFICIENT" && typeof cause.details?.missing === "number"
          ? `${cause.message}，还差 ${cause.details.missing} 点`
          : cause.message);
      }
    } finally {
      if (mountedRef.current && generation === requestGeneration.current) setPendingSkill(null);
    }
  }, [acceptSnapshot, client, currentSeasonId, pendingSkill, playerId]);

  const redeem = useCallback(async () => {
    const code = redemptionCode.trim();
    if (!code || redeeming) return;
    const generation = requestGeneration.current;
    setRedeeming(true);
    try {
      const result = RedemptionCodeResultSchema.parse(
        await client.command<unknown>("/api/redemption-codes", { code })
      );
      if (!mountedRef.current || generation !== requestGeneration.current) return;
      setEconomy((current) => current ? {
        ...current,
        balances: { ...current.balances, credits: result.credits }
      } : current);
      onCreditsChange?.(result.credits);
      setToast(result.appliedNow ? `兑换成功，获得 ${result.rewardCredits} 信用点` : "该兑换码已经领取过");
      setRedemptionCode("");
    } catch (cause) {
      if (mountedRef.current && generation === requestGeneration.current) {
        setToast(cause instanceof ApiError ? cause.message : "兑换失败，请稍后重试");
      }
    } finally {
      if (mountedRef.current && generation === requestGeneration.current) setRedeeming(false);
    }
  }, [client, onCreditsChange, redeeming, redemptionCode]);

  const nextNaturalIncrease = economy?.capacity.nextUnlockLevel === null
    ? 0
    : Math.max(0, planetCapacityAtLevel(economy?.capacity.nextUnlockLevel ?? 1, 0, 0).natural
      - (economy?.capacity.natural ?? 0));

  if(render)return render({snapshot,economy,profile,fleetCount,error,economyError,fleetError,toast,pendingSkill,allocate,tab,setTab,redemptionCode,setRedemptionCode,redeem,redeeming});
  return (
    <section className="commander-skill-panel original-panel" role="dialog" aria-label="指挥官" aria-modal="true">
      <OriginalPanelHeader glyph="rank" title="指挥官" onClose={onClose}>
        {onBack?<OriginalRoundButton label="返回" glyph="back" onClick={onBack}/>:null}
      </OriginalPanelHeader>
      <nav className="commander-skill-panel__tabs" aria-label="指挥官页面">
        <button type="button" className={tab === "profile" ? "is-active" : undefined} aria-current={tab === "profile" ? "page" : undefined} onClick={() => setTab("profile")}>资料</button>
        <button type="button" className={tab === "skills" ? "is-active" : undefined} aria-current={tab === "skills" ? "page" : undefined} onClick={() => setTab("skills")}>技能</button>
        <button type="button" className={tab === "items" ? "is-active" : undefined} aria-current={tab === "items" ? "page" : undefined} onClick={() => setTab("items")}>物品</button>
        <button type="button" className={tab === "achievements" ? "is-active" : undefined} aria-current={tab === "achievements" ? "page" : undefined} onClick={() => setTab("achievements")}>成就</button>
      </nav>
      {!snapshot ? <p className="commander-skill-panel__status" role={error ? "alert" : "status"}>{error || "正在读取技能资料"}</p> : (
        tab === "profile" ? <div className="commander-skill-panel__content commander-skill-panel__profile">
          <section className="commander-profile-hero" aria-label="指挥官资料">
            <dl className="commander-profile-hero__fields">
              <div><dt>名称</dt><dd>{profile?.player.commanderName ?? commanderName}</dd></div>
              <div><dt>级别</dt><dd>等级 {snapshot.commanderLevel}</dd></div>
              <div><dt>种族</dt><dd>{SPECIES_COPY[species] ?? species}</dd></div>
              <div><dt>联盟</dt><dd>{profile?.alliance ? (
                <button type="button" aria-label={`查看联盟 ${profile.alliance.name}`} onClick={() => onAllianceSelect?.(profile.alliance!.id)} disabled={!onAllianceSelect}>
                  <Shield aria-hidden="true" style={{ color: profile.alliance.color }} />
                  [{profile.alliance.tag}] {profile.alliance.name}
                </button>
              ) : "未加入联盟"}</dd></div>
            </dl>
            <div className="commander-profile-hero__visual">
              <span className="commander-profile-hero__portrait"><UserRound aria-hidden="true" /></span>
              <div className="commander-profile-hero__experience">
                <span><b>经验值</b><strong>{formatNumber(totalXpUnits)} / {commanderXpForNextLevel(snapshot.commanderLevel) === null ? "MAX" : formatNumber(commanderCumulativeXp(snapshot.commanderLevel + 1))}</strong></span>
                <span className="commander-profile-hero__experience-track" role="progressbar" aria-label="本级指挥官经验" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(experienceProgressPpm / 10_000)}>
                  <i style={{ width: `${Math.max(0, Math.min(100, experienceProgressPpm / 10_000))}%` }} />
                </span>
                <small>可用技能点 {snapshot.unspentCommanderPoints} · 下一技能点 {snapshot.nextCommanderPointLevel === null ? "已达上限" : `等级 ${snapshot.nextCommanderPointLevel}`}</small>
              </div>
            </div>
          </section>
          <section className="commander-profile-mothership" aria-label="母舰入口">
            <Satellite aria-hidden="true" />
            <div><span>战略中枢</span><h3>母舰</h3><p>管理锚点、安全港、护盾与蓝图研究</p></div>
            <button type="button" onClick={onMothership} disabled={!onMothership}>进入母舰</button>
          </section>
          {economy && fleetCount !== null ? <section className="commander-profile-limits" aria-label="财产与自然极限">
            <div className="commander-profile-limits__column">
              <h3>你的财产</h3>
              <div className="commander-profile-property-row">
                <Orbit aria-hidden="true" />
                <span>系外星球</span>
                <strong>{economy.capacity.ownedPlanets} / {economy.capacity.total}</strong>
              </div>
              <div className="commander-profile-property-row">
                <Rocket aria-hidden="true" />
                <span>舰队 {fleetCount}</span>
                <small>现有编队</small>
              </div>
            </div>
            <div className="commander-profile-limits__column commander-profile-limits__column--natural">
              <h3>自然极限</h3>
              <div className="commander-profile-natural-row">
                <span>系外星球</span>
                <strong>自然上限 {economy.capacity.natural}</strong>
                {economy.capacity.nextUnlockLevel === null ? <small>本赛季已达最高自然上限</small> : <>
                  <span className="commander-profile-natural-row__track" role="progressbar" aria-label="下一次星球自然上限增长" aria-valuemin={0} aria-valuemax={economy.capacity.nextUnlockLevel} aria-valuenow={snapshot.commanderLevel}>
                    <i style={{ width: `${Math.min(100, snapshot.commanderLevel / economy.capacity.nextUnlockLevel * 100)}%` }} />
                  </span>
                  <small>等级 {economy.capacity.nextUnlockLevel}</small>
                  <em>+{nextNaturalIncrease}</em>
                </>}
              </div>
            </div>
          </section> : <p className="commander-skill-panel__economy-status" role={economyError || fleetError ? "alert" : "status"}>{economyError || fleetError || "正在读取财产与自然极限"}</p>}
        </div> : tab === "items" ? <div className="commander-skill-panel__content commander-skill-panel__items">
          {economy ? <>
            <section className="commander-profile-wallet commander-profile-wallet--credits" aria-label="信用点余额">
              <div><Coins aria-hidden="true" /><span>信用点</span><strong>{formatNumber(economy.balances.credits)}</strong><small>当前余额</small></div>
            </section>
            <form className="commander-redemption" onSubmit={(event) => { event.preventDefault(); void redeem(); }}>
              <label htmlFor="commander-redemption-code">兑换码</label>
              <div>
                <input
                  id="commander-redemption-code"
                  aria-label="兑换码"
                  type="text"
                  value={redemptionCode}
                  maxLength={64}
                  autoComplete="off"
                  onChange={(event) => setRedemptionCode(event.target.value)}
                />
                <button type="submit" className="hud-command" disabled={redeeming || redemptionCode.trim().length === 0}>
                  {redeeming ? "兑换中" : "兑换"}
                </button>
              </div>
            </form>
          </> : <p className="commander-skill-panel__economy-status" role={economyError ? "alert" : "status"}>{economyError || "正在读取赛季容量"}</p>}
        </div> : <div className="commander-skill-panel__content">
          <header className="commander-skill-panel__summary">
            <strong>可用技能点 {snapshot.unspentCommanderPoints}</strong>
            <span>下一技能点：{snapshot.nextCommanderPointLevel === null ? "已达赛季上限" : `等级 ${snapshot.nextCommanderPointLevel}`}</span>
          </header>
          <div className="commander-skill-panel__list">
            {COMMANDER_SKILLS.map((definition) => {
              const { key, label, art, unavailable } = definition;
              const skill = snapshot.skills[key];
              const available = !!skill && skill.available !== false && !unavailable;
              const level = skill?.level ?? 0;
              const isExpanded = expandedSkill === key;
              const isMax = level === 10;
              return <article className="commander-skill-row" key={key}>
                <div className="commander-skill-row__main">
                  <button type="button" className="commander-skill-row__info" aria-label={`查看${label}效果`} title={`${label}效果`} onClick={() => setExpandedSkill(isExpanded ? null : key)}><Info aria-hidden="true" /></button>
                  <span className="commander-skill-row__glyph" aria-hidden="true">{art ? <img width="32" height="32" src={`/assets/preview-ui/commander-skills/${art}.png`} alt=""/> : label.slice(0, 1)}</span>
                  <div><span><strong>{label}</strong><em>{level}/10</em></span><span className="commander-skill-row__track"><i style={{ width: `${level * 10}%` }} /></span></div>
                  {isMax ? <span className="commander-skill-row__complete" aria-label={`${label}已满级`}><Check aria-hidden="true" /></span> : <button type="button" className="commander-skill-row__plus" aria-label={`提升${label}`} title={unavailable ?? `消耗 ${skill?.nextLevelCost ?? 1} 点`} disabled={pendingSkill !== null || !available} onClick={() => void allocate(key)}><Plus aria-hidden="true" /></button>}
                </div>
                <div className="commander-skill-row__cost">{unavailable ? "暂未开放" : `下一级消耗 ${skill?.nextLevelCost ?? "已满级"}`}</div>
                {isExpanded ? <div className="commander-skill-row__effects">{art ? commanderSkillDescription(definition, level) : <><span>当前：{definition.effect} {level*definition.percentPerLevel>=0?"+":""}{level*definition.percentPerLevel}%</span><span>下一级：{isMax?"已达最高等级":`${definition.effect} ${(level+1)*definition.percentPerLevel>=0?"+":""}${(level+1)*definition.percentPerLevel}%`}</span></>}</div> : null}
              </article>;
            })}
          </div>
        </div>
      )}
      <CommandToast message={toast} onDismiss={() => setToast(null)} duration={1_800} />
    </section>
  );
}
