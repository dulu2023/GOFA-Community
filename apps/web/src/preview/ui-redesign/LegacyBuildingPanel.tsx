import { Fragment, useEffect, useState, type CSSProperties, type ReactNode, type MouseEvent } from "react";
import {originalBuildingOrder} from "./original-building-order.js";
import {carrierThumbnail} from "./carrier-presentation.js";
import {maximumAffordableFunctionQuantity} from '@gofa/domain';
import './original-loadout.css';
import {OriginalQuantityControl} from './OriginalQuantityControl.js';
import {OriginalBuildingGlyph} from './OriginalBuildingGlyph.js';
import {
  ArrowLeftRight,
  Check,
  Clock3,
  Info,
  List,
  Minus,
  Plus,
  Shield,
  Wrench,
  X,
} from "lucide-react";
import type { StructureFunctionItemKey } from "@gofa/contracts";
import type { ResourceCost } from "@gofa/content/planet-base-rules";
import { laboratorySlotCount, quoteCreditAcceleration } from "@gofa/domain";
import type { PlanetTechnologyType } from "@gofa/content/structure-function-rules";
import { sliceStructureFunctionV4Rules } from "@gofa/content/structure-function-rules-v4";
import { LegacyGlyph } from "./LegacyGlyph.js";
import { VOID_DIPLOMACY_COLOR } from "./diplomacy-presentation.js";
import { UnitBadge } from "./LegacyCampaignReports.js";
import { CommandToast } from "../../components/CommandToast.js";
import {
  buildingActionReason,
  buildingJobReady,
  buildingCreationReason,
  buildingEffects,
  functionActionReason,
  functionCatalog,
  structureFunctionLabel,
  previewCapacity,
  previewActionPending,
  previewProduction,
  previewReducer,
  quoteBuilding,
  quoteFunction,
  quoteRemoval,
  quoteTrade,
  tradeRatioLabel,
  maximumStructureLevel,
  type BuildingType,
  type PreviewBuilding,
  type PreviewJob,
  type PreviewState,
} from "./planet-building-state.js";
import "./legacy-buildings.css";
import "./original-planet-panels.css";

const resources = ["metal", "gas", "crystal"] as const;
const resourceNames = { metal: "金属", gas: "燃气", crystal: "水晶" };
import {OriginalBuildingInfo} from "./OriginalBuildingInfo.js";
import {OriginalRelicProgress} from "./OriginalRelicProgress.js";

const buildingCopy: Record<
  BuildingType,
  { name: string; tabs: string[]; description: string }
> = {
  headquarters: {
    name: "总部",
    tabs: ["详细", "资源"],
    description:
      "星球的指挥中枢。总部等级决定其他建筑的升级上限，并提供基础资源容量。",
  },
  metalExtractor: {
    name: "金属提炼站",
    tabs: ["详细", "提炼信息"],
    description: "从星球上开采金属。升级这座建筑可以提高金属产量。",
  },
  gasExtractor: {
    name: "燃气提炼站",
    tabs: ["详细", "提炼信息"],
    description: "从星球大气中收集燃气。升级这座建筑可以提高燃气产量。",
  },
  crystalExtractor: {
    name: "水晶提炼站",
    tabs: ["详细", "提炼信息"],
    description: "从星球上提炼水晶。升级这座建筑可以提高水晶产量。",
  },
  barracks: {
    name: "军营",
    tabs: ["详细", "军队"],
    description:
      "训练保卫和占领星球的地面军队。升级军营可以降低训练成本和耗时。",
  },
  shipyard: {
    name: "船舰厂",
    tabs: ["详细", "船舰", "航母飞船"],
    description: "制造作战飞船、运输飞船和航母。升级建筑可提升生产效率。",
  },
  laboratory: {
    name: "实验室",
    tabs: ["详细", "技术列表"],
    description: "研究星球技术。达到对应等级后，可消耗舰船图纸研究本星球的生产技术。",
  },
  scanningArray: {
    name: "扫描阵列雷达",
    tabs: ["详细", "扫描", "间谍无人机"],
    description: "使用间谍无人机扫描异常和任务，也可生产更多间谍无人机。",
  },
  storageTradeCenter: {
    name: "贸易中心",
    tabs: ["详细", "贸易"],
    description: "增加星球的资源容量，并与星际商人交换资源。",
  },
  planetaryDefense: {
    name: "行星防御",
    tabs: ["详细", "防御"],
    description: "增强停靠在此星球的舰队防御，并查看驻守的舰隊。",
  },
  citadelRelicCenter: {
    name: "堡垒",
    tabs: ["详细", "神石"],
    description: "堡垒星上的古代设施。定时生成与星球相同颜色的神石。",
  },
};
const buildingTypes = originalBuildingOrder;
const modelTypes: BuildingType[] = ["laboratory", "scanningArray", "barracks", "storageTradeCenter", "shipyard", "crystalExtractor", "citadelRelicCenter"];
const shipOrder: StructureFunctionItemKey[] = [
  "fighter", "freighterMk1", "bomber", "interceptor",
  "fighterMk2", "freighterMk2", "bomberMk2", "interceptorMk2",
];
const forceCarrierOrder = ["carrierMk1", "carrierMk2", "carrierMk3", "carrierVoid"] as const;
const forceShipOrder = [
  "fighter", "fighterMk2", "fighterMk3",
  "bomber", "bomberMk2", "bomberMk3",
  "interceptor", "interceptorMk2", "interceptorMk3",
  "freighterMk1", "freighterMk2",
] as const;
const laboratoryBlueprintOrder: StructureFunctionItemKey[] = [
  "carrierMk2Blueprint", "fighterMk2Blueprint", "freighterMk2Blueprint", "bomberMk2Blueprint", "interceptorMk2Blueprint", "carrierMk3Blueprint"
];
const shipCopy = {
  fighter: "VS 拦截飞船能力优良",
  freighter: "运输货物",
  bomber: "VS 战斗飞船能力优良",
  interceptor: "VS 轰炸飞船能力优良",
};
function shipFamily(itemKey: StructureFunctionItemKey): keyof typeof shipCopy | null {
  return (Object.keys(shipCopy) as (keyof typeof shipCopy)[]).find(family => itemKey.startsWith(family)) ?? null;
}
function FunctionGlyph({ itemKey }: { itemKey: StructureFunctionItemKey }) {
  const resource = itemKey === "metalExtraction" ? "metalExtractor" : itemKey === "gasExtraction" ? "gasExtractor" : itemKey === "crystalExtraction" ? "crystalExtractor" : null;
  if (resource) return <OriginalBuildingGlyph kind={resource} size={31} />;
  if (itemKey === "planetaryStorage") return <svg width="31" height="31" viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="7" rx="10" ry="3" fill="currentColor"/><path d="M6 11c0 4 20 4 20 0M6 16c0 4 20 4 20 0M6 21c0 4 20 4 20 0M6 26c0 4 20 4 20 0" fill="none" stroke="currentColor" strokeWidth="2.5"/></svg>;
  if (itemKey === "shipDefense") return <Shield size={29} />;
  // Blueprint rows use the same orange unit badge as the original client.
  // Keep the badge artwork; only the old layout positioning was corrected.
  if (itemKey.endsWith("Blueprint")) return <FunctionGlyph itemKey={itemKey.replace(/Blueprint$/, "") as StructureFunctionItemKey} />;
  const kind = itemKey === "groundForces" ? "troops" : itemKey === "spyDrone" ? "drone" : itemKey.startsWith("freighter") ? "freighter" : itemKey.startsWith("fighter") ? "fighter" : itemKey.startsWith("interceptor") ? "interceptor" : itemKey.startsWith("bomber") ? "bomber" : "carrier";
  return <UnitBadge kind={kind} tier={itemKey.endsWith("3") ? 3 : itemKey.endsWith("2") ? 2 : 1} />;
}
const technologyCopy: Record<PlanetTechnologyType, string> = {
  metalExtraction: "提高金属产量",
  gasExtraction: "提高燃气产量",
  crystalExtraction: "提高水晶产量",
  planetaryStorage: "提高资源容量",
  shipDefense: "增强星球驻防舰队防御",
};
const laboratorySlotUnlockLevels = [1, 5, 9] as const;

function TechnologySlot({itemKey, job, now, level = 0, locked = false, unlockLevel}: {itemKey?: StructureFunctionItemKey; job?: PreviewJob; now: number; level?: number; locked?: boolean; unlockLevel?: number}) {
  const percent = job ? Math.min(100, Math.max(0, Math.floor((now-job.startedAt)/Math.max(1,job.endsAt-job.startedAt)*100))) : null;
  return <span className={`lb-tech-slot${itemKey ? "" : " is-empty"}${locked ? " is-locked" : ""}`}>
    <span className="lb-tech-slot-icon">{itemKey ? <FunctionGlyph itemKey={itemKey}/> : null}</span>
    {itemKey ? percent !== null ? <span className="lb-tech-slot-meter" aria-label={`研究进度 ${percent}%`}><span>{percent}%</span><i style={{width:`${percent}%`}}/></span> : <span className="lb-tech-slot-level" aria-label={itemKey.endsWith('Blueprint')?`已研究蓝图级别 ${level}`:`已验收技术级别 ${level}`}>{level}</span> : locked ? <span className="lb-tech-slot-lock">实验室{unlockLevel}级</span> : null}
  </span>;
}
const number = (value: number) => Math.floor(value).toLocaleString("en-US");
const duration = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours >= 24
    ? `${Math.floor(hours / 24)}d ${hours % 24}h`
    : hours
      ? `${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m`
      : `${String(minutes).padStart(2, "0")}m ${String(seconds % 60).padStart(2, "0")}s`;
};

function BuildingGlyph({
  type,
  size = 33,
}: {
  type: BuildingType;
  size?: number;
}) {
  return <OriginalBuildingGlyph kind={type} size={size} />;
}

function Round({
  label,
  children,
  onClick,
  muted = false,
  tone = "",
  small = false,
  disabled = false,
  pending = false,
}: {
  label: string;
  children: ReactNode;
  onClick(event:MouseEvent<HTMLButtonElement>): void;
  muted?: boolean;
  tone?: string;
  small?: boolean;
  disabled?: boolean;
  pending?: boolean;
}) {
  return (
    <button
      type="button"
      className={`legacy-circle lb-round${small ? " lb-round--small" : ""}${muted ? " is-muted" : ""}${pending ? " is-pending" : ""}${tone ? ` lb-round--${tone}` : ""}`}
      title={label}
      aria-label={label}
      aria-disabled={muted}
      aria-busy={pending}
      disabled={disabled || pending}
      onClick={onClick}
    >
      {pending ? <span className="lb-round-spinner" aria-hidden="true" /> : children}
    </button>
  );
}
function Band({ children }: { children: ReactNode }) {
  return <h3 className="lb-band">{children}</h3>;
}
function orderedForceKeys(values: ReadonlyMap<string, number>, preferred: readonly string[]) {
  const ranks = new Map(preferred.map((key, index) => [key, index]));
  return [...values]
    .filter(([, count]) => count > 0)
    .map(([key]) => key)
    .sort((left, right) => (ranks.get(left) ?? Number.MAX_SAFE_INTEGER)
      - (ranks.get(right) ?? Number.MAX_SAFE_INTEGER)
      || structureFunctionLabel(left as StructureFunctionItemKey)
        .localeCompare(structureFunctionLabel(right as StructureFunctionItemKey), "zh-CN"));
}
function HeadquartersForceSummary({ state }: { state: PreviewState }) {
  const liveForces = state.live?.snapshot.forces;
  const carrierCounts = new Map<string, number>();
  const garrisonShips = new Map<string, number>();
  const carriedShips = new Map<string, number>();

  if (liveForces) {
    for (const fleet of liveForces.stationedFleets) {
      carrierCounts.set(fleet.carrierModel, (carrierCounts.get(fleet.carrierModel) ?? 0) + 1);
      for (const [model, count] of Object.entries(fleet.ships)) {
        carriedShips.set(model, (carriedShips.get(model) ?? 0) + count);
      }
    }
    for (const [model, count] of Object.entries(liveForces.ships)) garrisonShips.set(model, count);
  } else {
    for (const model of forceCarrierOrder) carrierCounts.set(model, state.units[model] ?? 0);
    for (const model of forceShipOrder) garrisonShips.set(model, state.units[model] ?? 0);
  }

  const shipTotals = new Map<string, number>();
  for (const model of new Set([...garrisonShips.keys(), ...carriedShips.keys()])) {
    shipTotals.set(model, (garrisonShips.get(model) ?? 0) + (carriedShips.get(model) ?? 0));
  }
  const carrierModels = orderedForceKeys(carrierCounts, forceCarrierOrder);
  const shipModels = orderedForceKeys(shipTotals, forceShipOrder);

  return <>
    <Band>停靠航母</Band>
    {carrierModels.length > 0 ? carrierModels.map(model => (
      <div className="lb-info-line" key={model}>
        <span>{structureFunctionLabel(model as StructureFunctionItemKey)}</span>
        <b>{number(carrierCounts.get(model) ?? 0)}</b>
      </div>
    )) : <p className="lb-description">无</p>}
    <Band>飞船统计</Band>
    {shipModels.length > 0 ? shipModels.map(model => {
      const garrison = garrisonShips.get(model) ?? 0;
      const carried = carriedShips.get(model) ?? 0;
      return <div className="lb-info-line" key={model}>
        <span>{structureFunctionLabel(model as StructureFunctionItemKey)}</span>
        <b>{number(garrison + carried)}（驻防 {number(garrison)} · 搭载 {number(carried)}）</b>
      </div>;
    }) : <p className="lb-description">无</p>}
  </>;
}
function Quote({
  cost,
  durationMs,
}: {
  cost: ResourceCost;
  durationMs: number;
}) {
  return (
    <div className="lb-quote" aria-label="资源和时间报价">
      {resources.map((key) => (
        <span
          key={key}
          aria-label={`${resourceNames[key]} ${number(cost[key])}`}
        >
          <LegacyGlyph kind={key} size={33} />
          <b>{number(cost[key])}</b>
        </span>
      ))}
      <span>
        <Clock3 size={25} />
        <b>{duration(durationMs)}</b>
      </span>
    </div>
  );
}
function Quantity({
  value,
  max,
  setValue,
}: {
  value: number;
  max: number;
  setValue(value: number): void;
}) {
  return <OriginalQuantityControl value={value} max={max} onChange={setValue} label="生产数量"/>;
}
type Dispatch = (action: Parameters<typeof previewReducer>[1]) => void;
type PlanetHudContext = { name: string; kind: string };
const defaultPlanetHudContext: PlanetHudContext = {
  name: "Home1",
  kind: "海洋星球",
};

function JobProgress({
  job,
  now,
  dispatch,
  state,
}: {
  job: PreviewJob;
  now: number;
  dispatch: Dispatch;
  state: PreviewState;
}) {
  const ready = buildingJobReady(job,now);
  const waiting=job.status!==undefined&&!ready&&(now>=job.endsAt||job.id.startsWith("optimistic:"));
  const progress = Math.min(
    100,
    Math.max(
      0,
      ((now - job.startedAt) / Math.max(1, job.endsAt - job.startedAt)) * 100,
    ),
  );
  const cancelPending = previewActionPending(state, { type: "cancel", jobId: job.id, now });
  const primaryType = ready ? "claim" : "accelerate";
  const primaryPending = previewActionPending(state, { type: primaryType, jobId: job.id, now });
  return (
    <section
      className={`lb-job${ready ? " is-ready" : ""}`}
      aria-label={`${job.label}任务`}
    >
      <div className="lb-job-line">
        {!ready&&!job.relic ? (
          <Round
            label="取消任务"
            muted={waiting || cancelPending}
            pending={cancelPending}
            tone="danger"
            onClick={() => dispatch({ type: "cancel", jobId: job.id, now })}
          >
            <X size={27} />
          </Round>
        ) : (
          <span />
        )}
        <div className="lb-job-meter">
          <time>{waiting ? "正在同步" : ready ? "00:00" : duration(job.endsAt - now)}</time>
          <div
            role="progressbar"
            aria-label={job.label}
            aria-valuenow={Math.floor(progress)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <i style={{ width: `${progress}%` }} />
          </div>
        </div>
        {(!job.relic||ready)?<Round
          label={waiting ? "正在同步任务" : ready ? "确认完成" : "信用点加速"}
          muted={waiting}
          pending={primaryPending}
          tone={ready ? "ready" : ""}
          onClick={event => {
            const rect=event.currentTarget.getBoundingClientRect();
            dispatch({type:ready?"claim":"accelerate",jobId:job.id,now,position:{x:rect.left+rect.width/2,y:rect.top+rect.height/2}});
          }}
        >
          {ready ? (
            <Check size={33} />
          ) : (
            <LegacyGlyph kind="accelerate" size={29} />
          )}
        </Round>:<span/>}
      </div>
      <div className="lb-job-meta">
        <span>
          {ready ? "工作完成于" : "预计完成"}{" "}
          {new Date(job.endsAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
        <span>
          {ready ? job.label.replace(/中$/, "完成") : job.label}
          {job.quantity > 1 ? ` × ${number(job.quantity)}` : ""}
        </span>
        {!ready&&!job.relic && <span>加速: {number(quoteCreditAcceleration(job.endsAt - now))} 信用点</span>}
      </div>
    </section>
  );
}

export function LegacyBuildingPanel({
  onClose,
  onNavigate,
  state,
  dispatch,
  planet = defaultPlanetHudContext,
}: {
  onClose(): void;
  onNavigate(view: "scan"): void;
  state: PreviewState;
  dispatch: Dispatch;
  planet?: PlanetHudContext;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState(false);
  const [newType, setNewType] = useState<BuildingType | null>(null);
  const [tab, setTab] = useState(0);
  const [itemKey, setItemKey] = useState<StructureFunctionItemKey | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [confirmation, setConfirmation] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [infoBuildingId,setInfoBuildingId]=useState<string|null>(null);
  const clockNow=state.live?.now??Date.now;
  const [now, setNow] = useState(clockNow);
  useEffect(() => {
    setNow(clockNow());
    const tick = window.setInterval(() => setNow(clockNow()), 500);
    return () => window.clearInterval(tick);
  }, [clockNow]);
  const selected = state.buildings.find(
    (building) => building.id === selectedId,
  );
  const buildingType = newType ?? selected?.type;
  const copy = buildingType ? buildingCopy[buildingType] : null;
  const selectedJobs=selected?state.jobs.filter(entry=>entry.buildingId===selected.id):[];
  const job=selectedJobs[0];
  const capacity = previewCapacity(state);
  const perHour = previewProduction(state);
  const backToList = () => {
    setSelectedId(null);
    setCatalog(false);
    setNewType(null);
    setTab(0);
    setItemKey(null);
    setConfirmation(false);
  };
  const openBuilding = (id: string) => {
    setSelectedId(id);
    setCatalog(false);
    setNewType(null);
    setTab(0);
    setItemKey(null);
    setQuantity(1);
  };
  const selectItem = (key: StructureFunctionItemKey) => {
    setItemKey(key);
    setQuantity(1);
  };
  const showInfo = () =>
    setInfoBuildingId(selected?.id??null);
  const upgradeReason = selected
    ? buildingActionReason(state, selected.id, "upgrade")
    : null;
  const title = newType
    ? copy!.name
    : catalog
      ? "新建筑"
      : selected
        ? copy!.name
        : "建筑";
  const slotsLeft = state.live?.snapshot.slots.available??(12 - state.buildings.length);
  const options = selected ? functionCatalog(selected.type,state,selected.id).sort((a, b) =>
    selected.type === "shipyard" && a.kind === "buildShip" && b.kind === "buildShip"
      ? shipOrder.indexOf(a.key) - shipOrder.indexOf(b.key)
      : 0,
  ) : [];
  const jobOption = options.find(option => option.key === job?.itemKey);
  const jobInTab = selected?.type === "shipyard" && (tab === 2 ? jobOption?.kind === "buildCarrier" : jobOption?.kind === "buildShip");
  const chosen = options.find((option) => option.key === (itemKey ?? (jobInTab ? job?.itemKey : null)));
  const buildReason = newType ? buildingCreationReason(state, newType) : null;
  const hasModel = Boolean(buildingType && modelTypes.includes(buildingType));
  const productionKey = chosen?.key ?? (selected?.type === "barracks" && tab === 1 ? "groundForces" : selected?.type === "scanningArray" && tab === 2 ? "spyDrone" : null);
  const activeProduction = selectedJobs.find(job=>job.kind === "function" && job.itemKey === productionKey);
  const abandoning=Boolean(state.live&&selected?.type==="headquarters");
  const goBack = () => {
    if (itemKey) {
      setItemKey(null);
      setQuantity(1);
    } else if (newType) setNewType(null);
    else backToList();
  };
  return (
    <>
      <BuildingResourceHud state={state} planet={planet} />
      {buildingType && hasModel && (
        <div className="lb-model-scene" aria-label={`${copy!.name}外观`}>
          <img
            key={buildingType}
            src={`/assets/preview-ui/building-${buildingType}${buildingType==='citadelRelicCenter'?'-hd':''}.png`}
            alt={`${copy!.name}原作建筑外观`}
          />
        </div>
      )}
      <div
        className={`legacy-panels legacy-panels--planet legacy-planet-buildings${buildingType ? " lb-is-detail" : ""}${hasModel ? " lb-has-model" : ""}`}
        aria-label="星球建筑预览"
      >
        <div className="legacy-panel-content legacy-planet-panel lb-panel">
          <header className="legacy-panel-title lb-title">
            <span className="legacy-title-icon">
              {buildingType ? (
                <BuildingGlyph type={buildingType} />
              ) : (
                <OriginalBuildingGlyph kind="wrench" size={34} />
              )}
            </span>
            <div className="legacy-title-copy">
              <h2>{title}</h2>
            </div>
            <Round
              small
              label={
                itemKey ? "返回功能列表" : newType ? "返回建筑目录" : selected || catalog ? "返回建筑列表" : "关闭面板"
              }
              onClick={selected || catalog || newType ? goBack : onClose}
            >
              {selected || catalog || newType ? (
                <List size={26} />
              ) : (
                <LegacyGlyph kind="close" size={24} />
              )}
            </Round>
          </header>
          {selected && (
            <div
              className={`lb-tabs${copy!.tabs.length === 3 ? " lb-tabs--three" : ""}${selected.type === "scanningArray" ? " lb-tabs--scan" : ""}`}
              role="tablist"
              aria-label={`${copy!.name}功能`}
            >
              {copy!.tabs.map((label, index) => (
                <button
                  key={label}
                  type="button"
                  role="tab"
                  aria-selected={tab === index}
                  className={tab === index ? "is-active" : ""}
                  onClick={() => {
                    if (selected.level < 1 && index > 0) { setInfo("建筑尚未建造完成"); return; }
                    setTab(index);
                    setItemKey(null);
                    setQuantity(1);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div
            className={`lb-scroll${selected || newType ? " lb-scroll--detail" : ""}${selected?.type === "laboratory" && tab === 1 ? " lb-technology-list" : ""}`}
            key={`${selectedId}-${newType}-${catalog}-${tab}-${itemKey}`}
          >
            {!selected && !newType && !catalog && (
              <div className="lb-building-list">
                {slotsLeft > 0 && (
                  <article className="lb-list-row lb-new-row">
                    <span className="lb-ring">
                      <OriginalBuildingGlyph kind="slots" size={29} />
                    </span>
                    <button
                      className="lb-list-copy"
                      type="button"
                      onClick={() => setCatalog(true)}
                    >
                      <strong>新建筑</strong>
                      <small>剩余 {slotsLeft} 个格位</small>
                    </button>
                    <Round label="新建建筑" onClick={() => setCatalog(true)}>
                      <Wrench size={28} />
                    </Round>
                  </article>
                )}
                {state.buildings.slice().sort((a,b)=>originalBuildingOrder.indexOf(a.type)-originalBuildingOrder.indexOf(b.type)||b.level-a.level).map((building) => {
                  const task = state.jobs.find(
                    (entry) => entry.buildingId === building.id,
                  );
                  const reason = buildingActionReason(
                    state,
                    building.id,
                    "upgrade",
                  );
                  const taskAction = task
                    ? {type: buildingJobReady(task, now) ? "claim" as const : "accelerate" as const, jobId: task.id, now}
                    : {type: "upgrade" as const, buildingId: building.id, now};
                  const actionPending = previewActionPending(state, taskAction);
                  const name = buildingCopy[building.type].name;
                  const taskProgress = task
                    ? Math.min(
                        100,
                        Math.max(
                          0,
                          ((now - task.startedAt) /
                            Math.max(1, task.endsAt - task.startedAt)) *
                            100,
                        ),
                      )
                    : 0;
                  return (
                    <article key={building.id} className="lb-list-row">
                      <span className={`lb-ring lb-ring--${building.type}`}>
                        <BuildingGlyph type={building.type} size={27} />
                      </span>
                      <button
                        type="button"
                        className="lb-list-copy"
                        aria-label={`${name}详情`}
                        onClick={() => setInfoBuildingId(building.id)}
                      >
                        <strong>{name}</strong>
                        <small>级别 {building.level}</small>
                      </button>
                      {task && (
                        <span
                          className={`lb-list-meter${buildingJobReady(task,now) ? " is-ready" : ""}`}
                          aria-label={`${name}进度`}
                        >
                          <i style={{ width: `${taskProgress}%` }} />
                        </span>
                      )}
                      <Round
                        label={
                          task
                            ? `${name}${buildingJobReady(task,now) ? "确认完成" : "加速"}`
                            : `${name}升级`
                        }
                        muted={Boolean(task?.id.startsWith("optimistic:"))||Boolean(task?.status&&!buildingJobReady(task,now)&&now>=task.endsAt)||(!task && Boolean(reason))}
                        pending={actionPending}
                        tone={task ? buildingJobReady(task,now) ? "ready" : "accelerate" : ""}
                        onClick={(event) =>
                          task
                            ? dispatch({
                                type:
                                  buildingJobReady(task,now) ? "claim" : "accelerate",
                                jobId: task.id,
                                now,
                                position: {x:event.currentTarget.getBoundingClientRect().x+event.currentTarget.clientWidth/2,y:event.currentTarget.getBoundingClientRect().y+event.currentTarget.clientHeight/2},
                              })
                            : dispatch({
                                type: "upgrade",
                                buildingId: building.id,
                                now,
                              })
                        }
                      >
                        {task ? (
                          buildingJobReady(task,now) ? (
                            <Check size={32} />
                          ) : (
                            <LegacyGlyph kind="accelerate" size={31} />
                          )
                        ) : (
                          <LegacyGlyph kind="upgrade" size={30} />
                        )}
                      </Round>
                      <Round
                        label={`进入${name}`}
                        onClick={() => openBuilding(building.id)}
                      >
                        <LegacyGlyph kind="arrow" size={30} />
                      </Round>
                    </article>
                  );
                })}
              </div>
            )}
            {catalog &&
              !newType &&
              buildingTypes.filter((type) => type !== "headquarters" && (state.isCitadel || type !== "citadelRelicCenter")).map((type) => (
                <article className="lb-list-row lb-catalog-row" key={type}>
                  <span className={`lb-ring lb-ring--${type}`}>
                    <BuildingGlyph type={type} size={27} />
                  </span>
                  <button
                    type="button"
                    className="lb-list-copy"
                    onClick={() => setNewType(type)}
                  >
                    <strong>{buildingCopy[type].name}</strong>
                    <small>
                      已建造{" "}
                      {
                        state.buildings.filter(
                          (building) => building.type === type,
                        ).length
                      }{" "}
                      座
                    </small>
                  </button>
                  <Round
                    label={`选择${buildingCopy[type].name}`}
                    onClick={() => setNewType(type)}
                  >
                    <LegacyGlyph kind="arrow" size={30} />
                  </Round>
                </article>
              ))}
            {newType && (
              <>
                <p className="lb-description">{copy!.description}</p>
                <div className="lb-command-row">
                  <span>确认建造</span>
                <Round
                  label="确认建造"
                  muted={Boolean(buildReason)}
                  pending={previewActionPending(state, {type:"build",buildingType:newType,now})}
                  onClick={() => {
                    if (buildReason) { setInfo(buildReason); return; }
                    dispatch({ type: "build", buildingType: newType, now });
                      backToList();
                    }}
                  >
                    <Wrench size={30} />
                  </Round>
                </div>
                <Quote {...quoteBuilding(newType, 1,state)} />
              </>
            )}
            {selected && tab === 0 && (
              <>
                {(!job || job.kind === "function") && <><div className="lb-upgrade-row">
                  <span>下一级别:</span>
                  <span className="lb-level">
                    <b>
                      {Math.min(
                        maximumStructureLevel(selected.type),
                        selected.level + 1,
                      )}
                    </b>
                  </span>
                  <Round small label="建筑说明" onClick={showInfo}>
                    <Info size={26} />
                  </Round>
                  <span className={upgradeReason ? "lb-muted" : ""}>升级</span>
                  <Round
                    label="升级建筑"
                    muted={Boolean(upgradeReason)}
                    pending={previewActionPending(state,{type:"upgrade",buildingId:selected.id,now})}
                    onClick={() =>
                      dispatch({
                        type: "upgrade",
                        buildingId: selected.id,
                        now,
                      })
                    }
                  >
                    <LegacyGlyph kind="upgrade" size={30} />
                  </Round>
                </div>
                {selected.level <
                maximumStructureLevel(selected.type) ? (
                  <Quote
                    {...quoteBuilding(selected.type, selected.level + 1,state,selected.id)}
                  />
                ) : (
                  <p className="lb-max-level">已达到最大建筑级别。</p>
                )}
                </>}
                {selectedJobs.filter(job=>!['citadelRelicCenter','scanningArray','shipyard','barracks'].includes(selected.type)||job.kind!=='function').map(job=><JobProgress key={job.id} job={job} now={now} dispatch={dispatch} state={state} />)}
                <section className="lb-demolish">
                  <p>{abandoning?"拆除总部将放弃整个星球。":"通过拆毁此建筑而重新获得资源。"}</p>
                  <div className="lb-command-row">
                    <span />
                    <span
                      className={
                        buildingActionReason(state, selected.id, "remove")
                          ? "lb-muted"
                          : ""
                      }
                    >
                      {abandoning?"放弃星球":"拆毁"}
                    </span>
                    <Round
                      label={abandoning?"放弃星球":"拆毁建筑"}
                      muted={Boolean(
                        buildingActionReason(state, selected.id, "remove"),
                      )}
                      tone="danger"
                      onClick={() => {
                        const reason = buildingActionReason(
                          state,
                          selected.id,
                          "remove",
                        );
                        if (reason) setInfo(reason);
                        else setConfirmation(true);
                      }}
                    >
                      <svg className="lb-demolish-glyph" width="29" height="29" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4 44 38H4L24 4Z" fill="currentColor"/><path d="M22 15h4v12h-4zM22 30h4v4h-4z" fill="white"/></svg>
                    </Round>
                  </div>
                </section>
              </>
            )}
            {selected && tab > 0 && (
              <>
                {selected.type === "headquarters" && (
                  <>
                    <Band>资源</Band>
                    {resources.map((resource) => (
                      <section key={resource} className="lb-resource-info">
                        <h4>
                          <LegacyGlyph kind={resource} size={31} />
                          {resourceNames[resource]}
                        </h4>
                        <p>
                          星球产量:<b>{number(perHour[resource])} /h</b>
                        </p>
                        <p>
                          星球容量:
                          <b>
                            {number(state.inventory[resource])} /{" "}
                            {number(capacity[resource])}
                          </b>
                        </p>
                      </section>
                    ))}
                    <Band>星球信息</Band>
                    <div className="lb-info-line">
                      建筑格位:<b>{state.live?.snapshot.slots.used??state.buildings.length} / {state.live?.snapshot.slots.total??12}</b>
                    </div>
                    {buildingEffects(selected.type, selected.level, state,selected.id).map(
                      (effect) => (
                        <div className="lb-info-line" key={effect.label}>
                          {effect.label}
                          <b>{effect.value}</b>
                        </div>
                      ),
                    )}
                    <HeadquartersForceSummary state={state} />
                  </>
                )}
                {[
                  "metalExtractor",
                  "gasExtractor",
                  "crystalExtractor",
                ].includes(selected.type) && (
                  <>
                    <Band>提炼信息</Band>
                    {buildingEffects(selected.type, selected.level, state,selected.id).map(
                      (effect) => (
                        <div key={effect.label} className="lb-info-line">
                          {effect.label}:<b>{effect.value}</b>
                        </div>
                      ),
                    )}
                    <Band>容量</Band>
                    <div className="lb-info-line">
                      星球容量:
                      <b>
                        {number(
                          state.inventory[
                            selected.type === "metalExtractor"
                              ? "metal"
                              : selected.type === "gasExtractor"
                                ? "gas"
                                : "crystal"
                          ],
                        )}{" "}
                        / {number(capacity[selected.type==="metalExtractor"?"metal":selected.type==="gasExtractor"?"gas":"crystal"])}
                      </b>
                    </div>
                  </>
                )}
                {selected.type === "storageTradeCenter" && (
                  <Trade state={state} dispatch={dispatch} onInfo={setInfo} />
                )}
                {selected.type === "planetaryDefense" && (
                  <>
                    <Band>防御</Band>
                    {buildingEffects(selected.type, selected.level, state,selected.id).map(
                      (effect) => (
                        <div className="lb-info-line" key={effect.label}>
                          {effect.label}
                          <b>{effect.value}</b>
                        </div>
                      ),
                    )}
                    <Band>驻守的己方舰队</Band>
                    {state.live?<>{state.live.snapshot.forces.stationedFleets.filter(f=>f.ownerId===state.live!.snapshot.planet.ownerId).map(f=><div className="lb-info-line" key={f.id}>{f.ownerName}<b>{f.name??({carrierMk1:"航母 MK I",carrierMk2:"航母 MK II",carrierMk3:"航母 MK III",carrierVoid:"VOID 航母"} as Record<string,string>)[f.carrierModel]??f.carrierModel}</b></div>)}<Band>驻守的其他舰队</Band>{state.live.snapshot.forces.stationedFleets.filter(f=>f.ownerId!==state.live!.snapshot.planet.ownerId).map(f=><div className="lb-info-line" key={f.id}>{f.ownerName}<b>{f.name??({carrierMk1:"航母 MK I",carrierMk2:"航母 MK II",carrierMk3:"航母 MK III",carrierVoid:"VOID 航母"} as Record<string,string>)[f.carrierModel]??f.carrierModel}</b></div>)}</>:<><div className="lb-info-line">
                      航母 MK I<b>{state.units.carrierMk1 ?? 0}</b>
                    </div>
                    <Band>驻守的联盟舰队</Band>
                    <p className="lb-description">无</p>
                    <Band>驻守的友好舰队</Band>
                    <p className="lb-description">无</p></>}
                  </>
                )}
                {selected.type === "citadelRelicCenter" && (
                  <>
                    {selectedJobs.filter(job=>job.kind==='function').map(job=><OriginalRelicProgress key={job.id} job={job} now={now} disabled={Boolean(state.live?.readOnly)} pending={previewActionPending(state,{type:'claim',jobId:job.id,now})} onClaim={position=>dispatch({type:'claim',jobId:job.id,now,position})} onCancel={()=>dispatch({type:'cancel',jobId:job.id,now})} onAccelerate={()=>dispatch({type:'accelerate',jobId:job.id,now})}/>)}
                    {!selectedJobs.some(job=>job.kind==='function')&&options.filter(option=>option.kind==='extractGodstone').map(option=><section key={option.key} className="lb-relic-idle">
                      <div className="lb-relic-start"><span>开始挖掘</span><Round label="开始挖掘" muted={Boolean(functionActionReason(state,selected.id,option.key))} pending={previewActionPending(state,{type:'function',buildingId:selected.id,itemKey:option.key,quantity:1,now})} onClick={()=>dispatch({type:'function',buildingId:selected.id,itemKey:option.key,quantity:1,now})}><Check size={32}/></Round></div>
                      <Quote {...quoteFunction(selected,option.key,1,state.tech,state)}/>
                    </section>)}
                  </>
                )}
                {selected.type === "scanningArray" && tab === 1 && (
                  <>
                    {(!job||state.live) && options
                      .filter(
                        (option) =>
                          option.key === "quickScan" ||
                          option.key === "deepScan",
                      )
                      .map((option) => (
                        <section key={option.key} className="lb-scan-option">
                          <div className="lb-scan-line">
                            <Round
                              small
                              label={`${option.label}说明`}
                              onClick={() =>
                                setInfo(
                                  option.key === "quickScan"
                                    ? "使用 1 架间谍无人机进行快速扫描。"
                                    : "使用 5 架间谍无人机进行深度扫描。",
                                )
                              }
                            >
                              <Info size={27} />
                            </Round>
                            <span>
                              {option.key === "quickScan"
                                ? "短距离:"
                                : "长距离:"}
                            </span>
                            <b>
                              {option.key === "quickScan" ? 1 : 5}/
                              {number(state.units.spyDrone ?? 0)}
                            </b>
                            <span className="lb-unit-badge">
                              <FunctionGlyph itemKey="spyDrone" />
                            </span>
                            <span>间谍无人机</span>
                            <Round
                              label={`启动${option.label}`}
                              muted={Boolean(
                                functionActionReason(
                                  state,
                                  selected.id,
                                  option.key,
                                ),
                              )}
                              pending={previewActionPending(state,{type:'function',buildingId:selected.id,itemKey:option.key,quantity:1,now})}
                              onClick={() =>
                                dispatch({
                                  type: "function",
                                  buildingId: selected.id,
                                  itemKey: option.key,
                                  quantity: 1,
                                  now,
                                })
                              }
                            >
                              <Check size={32} />
                            </Round>
                          </div>
                          <Quote
                            {...quoteFunction(
                              selected,
                              option.key,
                              1,
                              state.tech,
                              state,
                            )}
                          />
                        </section>
                      ))}
                  </>
                )}
                {(selected.type === "shipyard" ||
                  selected.type === "laboratory") &&
                  !chosen && (
                    <>
                      {selected.type === "laboratory" && (
                        <>
                          <Band>技术格位：</Band>
                          {Array.from(
                            {
                              // The original panel always shows three rows;
                              // unavailable rows remain visible as locked slots.
                              length: 3,
                            },
                            (_, index) => {
                              const allBlueprints = state.live?.snapshot.blueprintIntegrations ?? [];
                              const laboratoryIds = state.buildings.filter(building => building.type === "laboratory").map(building => building.id);
                              const primaryLaboratoryId = laboratoryIds[0];
                              // Older cached responses intentionally omit the
                              // provenance fields. Those records still belong
                              // to the first laboratory, so do not hide learned
                              // blueprints merely because structureId/slotIndex
                              // is absent. New responses retain their exact slot.
                              const blueprints = allBlueprints
                                .filter(blueprint => blueprint.structureId === selected.id
                                  || (!blueprint.structureId && primaryLaboratoryId === selected.id))
                                .map((blueprint, fallbackIndex) => ({
                                  ...blueprint,
                                  slotIndex: blueprint.slotIndex ?? fallbackIndex
                                }))
                                .sort((left, right) => left.slotIndex - right.slotIndex);
                              const blueprint=blueprints.find(b=>b.slotIndex===index);
                              if(blueprint){
                                const job=selectedJobs.find(j=>j.itemKey===blueprint.blueprintType);
                                const ready=job&&buildingJobReady(job,now);
                                const canAdapt=(blueprint.status==='certified'||blueprint.status==='adapted')&&!job;
                                const label=structureFunctionLabel(blueprint.blueprintType);
                                const open=()=>ready?dispatch({type:'claim',jobId:job.id,now}):canAdapt?selectItem(blueprint.blueprintType):undefined;
                                const claimPending=Boolean(job&&previewActionPending(state,{type:'claim',jobId:job.id,now}));
                                const disabled=Boolean(state.live?.readOnly)||(!ready&&!canAdapt);
                                return <div className="lb-function-row lb-technology-row lb-technology-slot-row" key={`slot-${index}`}>
                                  <TechnologySlot itemKey={blueprint.blueprintType} level={blueprint.level ?? 1} job={job} now={now}/>
                                  <button type="button" className="lb-list-copy" disabled={disabled} onClick={open}><strong>{label}</strong><small className={ready?'lb-tech-complete':undefined}>{job?ready?'研究完成':`研究中 · ${duration(job.endsAt-now)}`:`级别 ${blueprint.level ?? 1} · 建造资源和工时 −${blueprint.efficiencyBonusPpm / 100}%`}</small></button>
                                  <Round label={ready?'完成研究':`查看${label}`} disabled={disabled} pending={claimPending} onClick={open}><LegacyGlyph kind="arrow" size={30}/></Round>
                                </div>;
                              }
                              const entries = Object.entries(
                                state.techAssignments,
                              ).filter(
                                ([key, id]) =>
                                  id === selected.id &&
                                  state.tech[key as PlanetTechnologyType] !==
                                    undefined,
                              );
                              const assignedKeys = state.live ? state.live.snapshot.technologies.filter(t=>t.structureId===selected.id).map(t=>t.type) : entries.map(([key])=>key);
                              const pendingResearch = selectedJobs.find(j=>j.kind === "function" && j.itemKey && j.itemKey in technologyCopy && !assignedKeys.includes(j.itemKey));
                              const firstEmptyIndex = state.live ? Array.from({length:laboratorySlotCount(selected.level,sliceStructureFunctionV4Rules.ruleVersion)},(_,i)=>i).find(i=>!state.live!.snapshot.technologies.some(t=>t.structureId===selected.id&&t.slotIndex===i)&&!blueprints.some(b=>b.slotIndex===i)) : entries.length;
                              const techKey = ((state.live ? state.live.snapshot.technologies.find(t=>t.structureId===selected.id&&t.slotIndex===index)?.type : entries[index]?.[0]) ?? (index === firstEmptyIndex ? pendingResearch?.itemKey : undefined)) as
                                PlanetTechnologyType | undefined;
                              const activeSlotCount = laboratorySlotCount(selected.level, sliceStructureFunctionV4Rules.ruleVersion);
                              const lockedSlot = !techKey && index >= activeSlotCount;
                              const unlockLevel = laboratorySlotUnlockLevels[index] ?? laboratorySlotUnlockLevels[laboratorySlotUnlockLevels.length - 1];
                              const researchJob = selectedJobs.find(j=>j.kind === "function" && j.itemKey === techKey);
                              const ready = researchJob && buildingJobReady(researchJob, now);
                              const claimPending = Boolean(researchJob&&previewActionPending(state,{type:"claim",jobId:researchJob.id,now}));
                              return (
                                <div
                                  className="lb-function-row lb-technology-row lb-technology-slot-row"
                                  key={`slot-${index}`}
                                >
                                  <TechnologySlot itemKey={techKey} job={researchJob} now={now} level={techKey ? state.tech[techKey] ?? 0 : 0} locked={lockedSlot} unlockLevel={unlockLevel}/>
                                  <button type="button" disabled={lockedSlot} aria-disabled={lockedSlot} className="lb-list-copy" title={techKey ? `级别 ${state.tech[techKey] ?? 0}` : undefined} onClick={() => lockedSlot ? undefined : techKey ? selectItem(techKey) : document.getElementById("lb-planet-tech-catalog")?.scrollIntoView({block: "start"})}>
                                    <strong>
                                      {techKey
                                        ? (functionCatalog(selected.type,state,selected.id).find(
                                            (option) => option.key === techKey,
                                          )?.label ?? techKey)
                                        : "空技术槽"}
                                    </strong>
                                    <small className={ready ? "lb-tech-complete" : undefined}>
                                      {techKey
                                        ? researchJob ? ready ? "研究完成" : `研究中 · ${duration(researchJob.endsAt-now)}` : `级别 ${state.tech[techKey] ?? 0}`
                                        : lockedSlot ? `实验室${unlockLevel}级解锁` : "级别 N/A"}
                                    </small>
                                  </button>
                                  <Round disabled={lockedSlot || Boolean(ready&&state.live?.readOnly)} muted={lockedSlot || Boolean(ready&&state.live?.readOnly)} pending={claimPending} label={lockedSlot ? `第${index + 1}个技术格位，实验室${unlockLevel}级解锁` : ready ? "完成研究" : techKey ? `查看${options.find(option => option.key === techKey)?.label ?? techKey}技术` : `选择第${index + 1}个技术格位`} onClick={() => lockedSlot ? undefined : ready ? !state.live?.readOnly && dispatch({type:"claim",jobId:researchJob.id,now}) : techKey ? selectItem(techKey) : document.getElementById("lb-planet-tech-catalog")?.scrollIntoView({block: "start"})}><LegacyGlyph kind="arrow" size={30} /></Round>
                                </div>
                              );
                            },
                          )}
                          <div id="lb-planet-tech-catalog"><Band>行星技术：</Band></div>
                        </>
                      )}
                      {options
                        .filter(
                          (option) =>
                            !state.live?.snapshot.blueprintIntegrations?.some(b=>b.blueprintType===option.key) && (option.kind !== "researchTechnology" || (state.tech[option.key as PlanetTechnologyType] === undefined && !state.jobs.some(j=>j.kind === "function"&&j.itemKey===option.key))) && (selected.type !== "shipyard" ||
                            (tab === 2
                              ? option.kind === "buildCarrier"
                              : option.kind === "buildShip")),
                        )
                        .sort((left,right) => {
                          if (selected.type !== "laboratory") return 0;
                          const leftBlueprint = left.kind === "certifyBlueprint" || left.kind === "adaptBlueprint" || left.kind === "researchBlueprint";
                          const rightBlueprint = right.kind === "certifyBlueprint" || right.kind === "adaptBlueprint" || right.kind === "researchBlueprint";
                          if (leftBlueprint !== rightBlueprint) return leftBlueprint ? 1 : -1;
                          if (!leftBlueprint) return 0;
                          const leftRank = laboratoryBlueprintOrder.indexOf(left.key);
                          const rightRank = laboratoryBlueprintOrder.indexOf(right.key);
                          return (leftRank < 0 ? Number.MAX_SAFE_INTEGER : leftRank) - (rightRank < 0 ? Number.MAX_SAFE_INTEGER : rightRank);
                        })
                        .map((option, index, catalog) => option.kind === "buildShip" && shipFamily(option.key) ? (
                          <article className="lb-function-row lb-ship-row" key={option.key}>
                            <img className="lb-ship-thumb" src={`/assets/preview-ui/ship-${shipFamily(option.key)}.png`} alt="" draggable={false} />
                            <b className="lb-ship-stock" aria-label={`${option.label}库存 ${number(state.units[option.key] ?? 0)}`}>{number(state.units[option.key] ?? 0)}</b>
                            <span className="lb-unit-badge"><FunctionGlyph itemKey={option.key} /></span>
                            <button type="button" disabled={option.available === false} className={`lb-list-copy${option.available === false ? " is-locked" : ""}`} onClick={() => selectItem(option.key)}>
                              <strong>{option.label}</strong>
                              <small>{shipCopy[shipFamily(option.key)!]}</small>
                            </button>
                            <Round label={`选择${option.label}`} onClick={() => selectItem(option.key)}><LegacyGlyph kind="arrow" size={30} /></Round>
                          </article>
                        ) : (
                          <Fragment key={option.key}>
                          {selected.type === "laboratory" && option.kind !== "researchTechnology" && (index === 0 || catalog[index-1]?.kind === "researchTechnology") ? <Band>蓝图技术</Band> : null}
                          <article className={`lb-function-row${selected.type === "laboratory" ? " lb-technology-row lb-technology-catalog-row" : ""}`}>
                            {option.kind==='buildCarrier'?<img className="lb-ship-thumb" src={carrierThumbnail(option.key as import('@gofa/contracts').Fleet['carrierModel'])} alt="" draggable={false}/>:null}
                            <span className={selected.type === "laboratory" ? "lb-technology-icon" : "lb-unit-badge"}>
                              <FunctionGlyph itemKey={option.key} />
                            </span>
                            <button
                              type="button"
                              disabled={option.available === false}
                              className={`lb-list-copy${option.available === false ? " is-locked" : ""}`}
                              onClick={() => selectItem(option.key)}
                            >
                              <strong>{option.label}</strong>
                              <small>
                                {option.kind === "researchTechnology"
                                  ? technologyCopy[option.key as PlanetTechnologyType]
                                  : option.kind === "certifyBlueprint" ? "蓝图研究"
                                  : option.kind === "adaptBlueprint" ? "蓝图升级"
                                  : `库存 ${number(state.units[option.key] ?? 0)}`}
                              </small>
                            </button>
                            <Round
                              label={`选择${option.label}`}
                              onClick={() => selectItem(option.key)}
                            >
                              <LegacyGlyph kind="arrow" size={30} />
                            </Round>
                          </article>
                          </Fragment>
                        ))}
                    </>
                  )}
                {productionKey && (
                    <Production
                      building={selected}
                      state={state}
                      itemKey={productionKey}
                      job={activeProduction}
                      now={now}
                      quantity={quantity}
                      setQuantity={setQuantity}
                      dispatch={dispatch}
                      onInfo={setInfo}
                      onBack={()=>setItemKey(null)}
                    />
                  )}
                {selectedJobs.filter(job=>job!==activeProduction&&!(selected.type==='citadelRelicCenter'&&job.kind==='function')&&(selected.type!=='shipyard'||job.kind!=='function'||options.find(o=>o.key===job.itemKey)?.kind===(tab===1?'buildShip':tab===2?'buildCarrier':null))&&(selected.type!=='barracks'||job.kind!=='function'||tab===1)&&(selected.type!=='scanningArray'||job.kind!=='function'||(tab===1?(job.itemKey==='quickScan'||job.itemKey==='deepScan'):tab===2&&job.itemKey==='spyDrone'))).map(job=><JobProgress key={job.id} job={job} now={now} dispatch={dispatch} state={state} />)}
              </>
            )}
          </div>
          {confirmation && selected && (
            <div
              className="lb-confirm"
              role="dialog"
              aria-modal="true"
              aria-label={abandoning?"确认放弃星球":"确认拆毁"}
            >
              <h3>{abandoning?"确认放弃星球？":`确认拆毁${copy!.name}？`}</h3>
              {abandoning?<p>所有建筑都会被拆除，星球将变成无主状态。</p>:<><p>获得资源:</p>
              <Quote
                cost={quoteRemoval(selected,state).refund}
                durationMs={quoteRemoval(selected,state).durationMs}
              />
              {state.live?.snapshot.removalQuotes?.find(q=>q.structureId===selected.id)&&<p>容量减少后的资源损失：{resources.map(key=>`${resourceNames[key]} ${number(state.live!.snapshot.removalQuotes!.find(q=>q.structureId===selected.id)!.lost[key])}`).join("，")}</p>}
              </>}
              <div className="lb-command-row">
                <Round label="取消拆毁" onClick={() => setConfirmation(false)}>
                  <X size={28} />
                </Round>
                <Round
                  label={abandoning?"确认放弃星球":"确认拆毁"}
                  pending={previewActionPending(state,{type:"remove",buildingId:selected.id,now,...(abandoning?{confirmedAbandon:true}:{})})}
                  onClick={() => {
                    dispatch({ type: "remove", buildingId: selected.id, now, ...(abandoning?{confirmedAbandon:true}:{}) });
                    setConfirmation(false);
                  }}
                >
                  <Check size={31} />
                </Round>
              </div>
            </div>
          )}
          {infoBuildingId&&state.buildings.some(b=>b.id===infoBuildingId)?(()=>{const building=state.buildings.find(b=>b.id===infoBuildingId)!;const copy=buildingCopy[building.type];return <OriginalBuildingInfo building={building} state={state} name={copy.name} description={copy.description} onClose={()=>setInfoBuildingId(null)}/>;})():null}
          <CommandToast
            message={state.error ?? info}
            onDismiss={() => {
              dispatch({ type: "dismissError" });
              setInfo(null);
            }}
            duration={2600}
          />
        </div>
      </div>
    </>
  );
}

function Production({
  building,
  state,
  itemKey,
  now,
  quantity,
  setQuantity,
  dispatch,
  onInfo,
  onBack,
  job,
}: {
  building: PreviewBuilding;
  state: PreviewState;
  itemKey: StructureFunctionItemKey;
  now: number;
  quantity: number;
  setQuantity(value: number): void;
  dispatch: Dispatch;
  onInfo(value: string): void;
  onBack():void;
  job?: PreviewJob;
}) {
  const option = functionCatalog(building.type,state,building.id).find(
    (entry) => entry.key === itemKey,
  );
  if (!option) return null;
  const research =
    option.kind === "researchTechnology" ||
    option.kind === "adaptBlueprint" ||
    option.kind === "certifyBlueprint" ||
    option.kind === "researchBlueprint";
  const blueprintResearch = option.kind === "certifyBlueprint" || option.kind === "adaptBlueprint";
  const max = Math.max(1, maximumAffordableFunctionQuantity(state.inventory,
    option.maximumQuantity??1_000_000,
    amount=>quoteFunction(building,itemKey,amount,state.tech,state)));
  const amount = research ? 1 : Math.min(quantity, max);
  const quote = quoteFunction(building, itemKey, amount, state.tech,state);
  const reason = functionActionReason(state, building.id, itemKey, amount);
  const liveRequirementOption=state.live?.snapshot.functionOptions.find(o=>o.structureId===building.id&&o.itemKey===itemKey);
  const showRequirements=option.kind==='buildShip'||option.kind==='buildCarrier';
  const replacementAvailable=showRequirements&&(!state.live||!!liveRequirementOption?.productionRequirements||!!liveRequirementOption?.requirementGaps.some(g=>g.kind==="level"&&g.subject==="structure"));
  const functionPending=previewActionPending(state,{type:"function",buildingId:building.id,itemKey,quantity:amount,now});
  return (
    <section className="lb-production">
      <div className="lb-stock-line">
        {(option.kind==='buildShip'||option.kind==='buildCarrier')?<Round label="返回生产列表" onClick={onBack}><LegacyGlyph kind="back" size={28}/></Round>:null}
        {option.kind==='buildCarrier'?<img className="lb-ship-thumb" src={carrierThumbnail(itemKey as import('@gofa/contracts').Fleet['carrierModel'])} alt="" draggable={false}/>:option.kind==='buildShip'&&shipFamily(itemKey)?<img className="lb-ship-thumb" src={`/assets/preview-ui/ship-${shipFamily(itemKey)}.png`} alt="" draggable={false}/>:null}
        {!blueprintResearch && <b>
          {number(
            research
              ? (state.tech[itemKey as PlanetTechnologyType] ?? 0)
              : ((state.units as Record<string, number>)[itemKey] ?? 0),
          )}
        </b>}
        <span className="lb-unit-badge"><FunctionGlyph itemKey={itemKey} /></span>
        <strong>{option.label}</strong>
        <Round
          small
          label={`${option.label}说明`}
          onClick={() =>
            onInfo(
              option.kind === "certifyBlueprint"
                ? "消耗1张图纸，在本星球研究对应型号。完成后确认即可生产；取消研究不退图纸。费用和时间为试玩重建数值。"
                : research
                ? "研究完成后确认，技术效果在本星球生效。"
                : "完成生产后确认领取，单位进入本星球库存。",
            )
          }
        >
          <Info size={27} />
        </Round>
      </div>
      {job ? <JobProgress job={job} now={now} dispatch={dispatch} state={state} /> : <><div className="lb-production-command">
        {research ? (
          <span className="lb-research-level">
            {blueprintResearch ? option.kind === "adaptBlueprint" ? (liveRequirementOption?.blueprintLevel ?? 1)>=10 ? "蓝图已满级 · 10级" : `蓝图级别 ${liveRequirementOption?.blueprintLevel ?? 1} → ${liveRequirementOption?.nextBlueprintLevel ?? 2}` : "蓝图研究 · 消耗1张" : <>下一级别: <b>{((state.tech as Record<string, number>)[itemKey] ?? 0) + 1}</b></>}
          </span>
        ) : (
          <Quantity value={amount} max={max} setValue={setQuantity} />
        )}
        <Round
          label={research ? `研究${option.label}` : `生产${option.label}`}
          muted={Boolean(reason)}
          disabled={Boolean(reason)}
          pending={functionPending}
          onClick={() =>
            dispatch({
              type: "function",
              buildingId: building.id,
              itemKey,
              quantity: amount,
              now,
            })
          }
        >
          <Check size={32} />
        </Round>
      </div>
      <Quote {...quote} /></>}
      {itemKey === "carrierVoid" && <p className="lb-requirement">Void 水晶：需要 {number(amount * (liveRequirementOption?.voidCrystalCost ?? 50))} 颗 · 库存 {number(liveRequirementOption?.voidCrystalInventory ?? 0)} 颗。Void 水晶不参与活动减免；取消生产退回实际支付的水晶。</p>}
      {!job && showRequirements && <ProductionRequirements building={building} state={state} itemKey={itemKey}/>}
      {!job && reason && !(replacementAvailable&&['需要建筑等级','建筑等级不足','需要蓝图'].some(text=>reason.startsWith(text))) && <p className="lb-requirement">{reason}</p>}
      {option.kind === "certifyBlueprint" && <p className="lb-requirement">{state.live ? `图纸库存 ${state.live.snapshot.blueprintItems?.find(i=>i.type===itemKey)?.count??0} 张 · ` : ""}仅解锁本星球；取消研究不退图纸。</p>}
      {option.kind === "adaptBlueprint" && <p className="lb-requirement">不额外消耗图纸，仍占原技术槽。每升一级，对应型号在本星球的建造资源和工时减少1%，10级共减少9%。升级中保留原等级效果，确认后生效。</p>}
      {!job && blueprintResearch && state.live?.snapshot.blueprintIntegrations?.some(row=>row.blueprintType===itemKey) && (
        <div className="lb-command-row">
          <span>删除后不返还图纸或研究资源。</span>
          <Round
            label="删除蓝图"
            tone="danger"
            pending={previewActionPending(state,{type:"removeBlueprint",itemKey:itemKey as import("@gofa/contracts").BlueprintType,now})}
            onClick={()=>dispatch({type:"removeBlueprint",itemKey:itemKey as import("@gofa/contracts").BlueprintType,now})}
          >
            <img className="lb-delete-command-icon" src="/assets/preview-ui/carrier-controls/delete.svg" alt="" />
          </Round>
        </div>
      )}
      {!job && option.kind === "researchTechnology" &&
        ((state.tech as Record<string, number>)[itemKey] ?? 0) > 0 && (
          <div className="lb-command-row">
            <span>移除此技术</span>
            <Round
              label="移除技术"
              tone="danger"
              pending={previewActionPending(state,{type:"removeTechnology",itemKey:itemKey as PlanetTechnologyType,now})}
              onClick={() =>
                dispatch({
                  type: "removeTechnology",
                  itemKey: itemKey as PlanetTechnologyType,
                  now,
                })
              }
            >
              <X size={26} />
            </Round>
          </div>
        )}
    </section>
  );
}

function ProductionRequirements({building,state,itemKey}:{building:PreviewBuilding;state:PreviewState;itemKey:StructureFunctionItemKey}){
 const liveOption=state.live?.snapshot.functionOptions.find(o=>o.structureId===building.id&&o.itemKey===itemKey);
 const definition=sliceStructureFunctionV4Rules.definitions[itemKey];
 const liveRequirements=liveOption?.productionRequirements;
 const gap=liveOption?.requirementGaps.find(g=>g.kind==='level'&&g.subject==='structure');
 const minimum=state.live?(liveRequirements?.minimumLevel??(gap?.kind==='level'?gap.required:null)):definition.minimumLevel;
 const blueprint=state.live?liveRequirements?.blueprint:('blueprint' in definition?{type:definition.blueprint,satisfied:true}:undefined);
 if(minimum===null)return null;
 const buildingMet=building.level>=minimum;
 return <section className="lb-production-requirements" aria-label="生产要求"><h3>要求:</h3><div>
  <span className={buildingMet?'is-met':'is-unmet'}><BuildingGlyph type={building.type} size={40}/><span>{buildingCopy[building.type].name}<small>级别 {minimum}</small></span></span>
  {blueprint?<span className={blueprint.satisfied?'is-met':'is-unmet'}><img className="lb-blueprint-thumb lb-blueprint-thumb--requirement" src="/assets/preview-ui/information/blueprint.png" alt="" draggable={false}/><span>{functionCatalog(building.type,state,building.id).find(o=>o.key===itemKey)?.label}<small>级别 1</small></span></span>:null}
 </div></section>;
}

export function BuildingResourceHud({
  state,
  planet = defaultPlanetHudContext,
}: {
  state: PreviewState;
  planet?: PlanetHudContext;
}) {
  const perHour = previewProduction(state);
  return <PlanetResourceHud inventory={state.inventory} perHour={perHour} planet={planet}/>;
}
export function PlanetResourceHud({inventory,perHour,planet}:{inventory:ResourceCost;perHour:ResourceCost;planet:PlanetHudContext}){
  return <div className="lb-planet-hud"><strong aria-label={`当前星球 ${planet.name}`}>{planet.name}</strong><small>{planet.kind}</small>{resources.map(resource => <span key={resource} aria-label={`${resourceNames[resource]}库存 ${number(inventory[resource])}`}><LegacyGlyph kind={resource} size={33} /><small>{number(perHour[resource])}/h</small><b>{number(inventory[resource])}</b></span>)}</div>;
}

function Trade({
  state,
  dispatch,
  onInfo,
}: {
  state: PreviewState;
  dispatch: Dispatch;
  onInfo(message: string): void;
}) {
  const [from, setFrom] = useState<(typeof resources)[number]>("crystal");
  const [to, setTo] = useState<(typeof resources)[number]>("gas");
  const [quantity, setQuantity] = useState(1);
  const amount = Math.min(quantity, Math.max(1, state.inventory[from]));
  const quote = quoteTrade(state, from, to, amount);
  const tradePending=previewActionPending(state,{type:"trade",from,to,quantity:amount});
  return (
    <section className="lb-trade">
      <div className="lb-trade-head">
        <span>库存</span>
        <ArrowLeftRight size={29} />
        <span>交易</span>
      </div>
      <div className="lb-trade-options">
        {["from", "to"].map((side) => (
          <div
            key={side}
            role="radiogroup"
            aria-label={side === "from" ? "支出资源" : "获得资源"}
          >
            {resources.map((resource) => (
              <button
                type="button"
                role="radio"
                aria-checked={(side === "from" ? from : to) === resource}
                aria-label={`${side === "from" ? "支出" : "获得"}${resourceNames[resource]}`}
                key={resource}
                onClick={() => {
                  if (side === "from") {
                    setFrom(resource);
                    if (to === resource) setTo(from);
                  } else {
                    setTo(resource);
                    if (from === resource) setFrom(to);
                  }
                  setQuantity(1);
                }}
              >
                <span className="lb-checkbox">
                  {(side === "from" ? from : to) === resource && (
                    <Check size={23} />
                  )}
                </span>
                <b>
                  {side === "from"
                    ? number(Math.max(0,state.inventory[resource]-(resource===from?quote.spent:0)))
                    : resource === to
                      ? number(quote.received)
                      : 0}
                </b>
                <LegacyGlyph kind={resource} size={33} />
              </button>
            ))}
          </div>
        ))}
      </div>
      <Quantity
        value={amount}
        max={state.inventory[from]}
        setValue={setQuantity}
      />
      <div className="lb-info-line">
        <span>比率:</span>
        <b>{quote.yieldPpm > 0 ? tradeRatioLabel(state) : "—"} : 1</b>
      </div>
      <div className="lb-command-row">
        <Round small label="交易比率说明" onClick={() => onInfo(`支出 ${number(amount)} ${resourceNames[from]}，获得 ${number(quote.received)} ${resourceNames[to]}。兑换率随贸易中心等级变化。`)}><Info size={24} /></Round>
        <span className={quote.reason ? "lb-muted" : ""}>贸易</span>
        <Round
          label="确认贸易"
          muted={Boolean(quote.reason)}
          pending={tradePending}
          onClick={() => dispatch({ type: "trade", from, to, quantity: amount })}
        >
          <Check size={32} />
        </Round>
      </div>
    </section>
  );
}
