import {
  maximumStructureLevel,
  slicePlanetBaseRules,
  type ResourceCost,
  type StructureType,
} from "@gofa/content/planet-base-rules";
import {
  calculateEconomyV3Capacity,
  calculateEconomyV3Production,
  headquartersCapacityAtLevel,
  tradeCenterCapacityAtLevelV3,
} from "@gofa/content/economy-v3-rules";
import {
  BLUEPRINT_TYPES,
  isOriginalProductionItem,
  type PlanetTechnologyType,
  type StructureFunctionItemKey,
  type StructureFunctionKind,
} from "@gofa/content/structure-function-rules";
import type {BlueprintType,PlanetBaseSnapshot} from "@gofa/contracts";
import {
  claimOperationKey,
  quoteStructureTaskForSnapshot,
  structureOperationKey
} from "../../features/planet-base/usePlanetBase.js";
import { sliceStructureFunctionV5Rules as functionRules } from "@gofa/content/structure-function-rules-v5";
import {
  laboratorySlotCount,
  resourceTradeRate,
  resourceTradeProceeds,
  resourceTradeYieldBasisPoints,
  laboratoryTechnologyLevelCap,
  quoteCreditAcceleration,
  quoteStructureFunction,
  quoteAdjustedStructureFunction,
  quoteNewStructureRemovalWithRules,
  quoteNewStructureTaskWithRules,
  validateStructureCommand,
  v5PlanetBaseQuoteRules,
} from "@gofa/domain";

export type BuildingType = StructureType;
export type Resource = keyof ResourceCost;
export type PreviewBuilding = { id: string; type: BuildingType; level: number };
export type PreviewJob = {
  id: string;
  buildingId: string;
  kind: "build" | "upgrade" | "remove" | "function";
  label: string;
  itemKey?: StructureFunctionItemKey;
  quantity: number;
  paidCost: ResourceCost;
  startedAt: number;
  endsAt: number;
  targetLevel?: number;
  refund?: ResourceCost;
  status?: "scheduled" | "resolving" | "readyToClaim";
  relic?:boolean;
};
export type PreviewState = {
  buildings: PreviewBuilding[];
  jobs: PreviewJob[];
  inventory: ResourceCost;
  units: Record<string, number>;
  tech: Partial<Record<PlanetTechnologyType, number>>;
  techAssignments: Partial<Record<PlanetTechnologyType, string>>;
  missions: number;
  missionSources: string[];
  credits: number;
  nextId: number;
  error: string | null;
  isCitadel: boolean;
  citadelType?: 'red'|'yellow'|'blue'|null;
  // Read-only presentation binding. Live commands never run previewReducer.
  live?: {
    snapshot:PlanetBaseSnapshot;
    readOnly:boolean;
    pending:boolean;
    isPending?(operationKey:string):boolean;
    now():number;
  };
};
export type PreviewAction =
  | { type: "build"; buildingType: BuildingType; now: number }
  | { type: "upgrade"; buildingId: string; now: number }
  | { type: "remove"; buildingId: string; now: number; confirmedAbandon?:boolean }
  | {
      type: "function";
      buildingId: string;
      itemKey: StructureFunctionItemKey;
      quantity: number;
      now: number;
    }
  | { type: "cancel" | "accelerate" | "claim"; jobId: string; now: number; position?:{x:number;y:number} }
  | { type: "removeTechnology"; itemKey: PlanetTechnologyType; now?: number }
  | { type: "removeBlueprint"; itemKey: BlueprintType; now?: number }
  | { type: "trade"; from: Resource; to: Resource; quantity: number }
  | { type: "dismissError" }
  | { type: "abandonMission"; buildingId?: string };
export type PreviewFunctionOption = {
  key: StructureFunctionItemKey;
  label: string;
  kind: StructureFunctionKind;
  minimumLevel: number;
  unitCost: ResourceCost;
  durationMs: number;
  maximumQuantity?:number;
  available?: boolean;
  disabledReason?: string | null;
};

export function previewActionOperationKey(state: PreviewState, action: PreviewAction): string | null {
  if (action.type === "build") return structureOperationKey("build", action.buildingType);
  if (action.type === "upgrade" || action.type === "remove") {
    const building = state.buildings.find((candidate) => candidate.id === action.buildingId);
    return building ? structureOperationKey(action.type, building.type, building.id) : `building:${action.buildingId}`;
  }
  if (action.type === "function") return `building:${action.buildingId}`;
  if (action.type === "claim" || action.type === "cancel" || action.type === "accelerate") {
    return claimOperationKey(action.jobId);
  }
  if (action.type === "removeTechnology") return `technology:${action.itemKey}`;
  if (action.type === "removeBlueprint") return `blueprint:${action.itemKey}`;
  if (action.type === "trade") return "trade";
  return null;
}

export function previewActionPending(state: PreviewState, action: PreviewAction): boolean {
  const operationKey = previewActionOperationKey(state, action);
  return operationKey !== null && Boolean(state.live?.isPending?.(operationKey));
}

const RESOURCE_KEYS: Resource[] = ["metal", "gas", "crystal"];
const emptyCost = (): ResourceCost => ({ metal: 0, gas: 0, crystal: 0 });
const number = (value: number) => value.toLocaleString("en-US");
const functionNames: Partial<Record<StructureFunctionItemKey, string>> = {
  redGodstone: "红色神石",
  yellowGodstone: "黄色神石",
  blueGodstone: "蓝色神石",
  groundForces: "地面部队",
  fighter: "战斗飞船 MK I",
  fighterMk2: "战斗飞船 MK II",
  fighterMk3: "战斗飞船 MK III",
  interceptor: "拦截飞船 MK I",
  interceptorMk2: "拦截飞船 MK II",
  interceptorMk3: "拦截飞船 MK III",
  bomber: "轰炸飞船 MK I",
  bomberMk2: "轰炸飞船 MK II",
  bomberMk3: "轰炸飞船 MK III",
  freighterMk1: "运输飞船 MK I",
  freighterMk2: "运输飞船 MK II",
  carrierMk1: "航母 MK I",
  carrierMk2: "航母 MK II",
  carrierMk3: "航母 MK III",
  carrierVoid: "VOID 航母",
  metalExtraction: "金属提炼",
  gasExtraction: "气体提炼",
  crystalExtraction: "水晶提炼",
  planetaryStorage: "发射井",
  shipDefense: "舰船防御",
  spyDrone: "间谍无人机",
  quickScan: "快速扫描",
  deepScan: "深度扫描",
};

export function createBuildingPreviewState(_now = Date.now()): PreviewState {
  const levels: [BuildingType, number][] = [
    ["headquarters", 12],
    ["metalExtractor", 7],
    ["gasExtractor", 7],
    ["crystalExtractor", 7],
    ["storageTradeCenter", 11],
    ["laboratory", 5],
    ["scanningArray", 5],
    ["shipyard", 8],
    ["barracks", 7],
  ];
  return {
    buildings: levels.map(([type, level]) => ({ id: type, type, level })),
    jobs: [],
    inventory: { metal: 500_000, gas: 500_000, crystal: 500_000 },
    units: {
      fighter: 146,
      freighterMk1: 12,
      groundForces: 600,
      spyDrone: 30,
      carrierMk1: 3,
    },
    tech: { metalExtraction: 2 },
    techAssignments: { metalExtraction: "laboratory" },
    missions: 1,
    missionSources: ["scanningArray"],
    credits: 100_000,
    nextId: 1,
    error: null,
    isCitadel: false,
  };
}

export function quoteBuilding(type: BuildingType, targetLevel: number, state?:PreviewState, structureId?:string) {
  if(state?.live)return quoteStructureTaskForSnapshot(state.live.snapshot,type,targetLevel,structureId);
  return quoteNewStructureTaskWithRules(
    { type, targetLevel, efficiency: 1 },
    v5PlanetBaseQuoteRules,
  );
}

export function quoteRemoval(building: PreviewBuilding, state?:PreviewState) {
  if(state?.live){
    const quote=state.live.snapshot.removalQuotes?.find(q=>q.structureId===building.id);
    return {durationMs:quote?.durationMs??0,refund:quote?.refund??emptyCost()};
  }
  return quoteNewStructureRemovalWithRules(
    {
      type: building.type,
      currentLevel: building.level,
      efficiency: 1,
    },
    v5PlanetBaseQuoteRules,
  );
}

export function quoteFunction(
  building: PreviewBuilding,
  itemKey: StructureFunctionItemKey,
  quantity = 1,
  tech: Partial<Record<PlanetTechnologyType, number>> = {},
  state?:PreviewState,
) {
  if(state?.live){
    const option=state.live.snapshot.functionOptions.find(o=>o.structureId===building.id&&o.itemKey===itemKey);
    if(option?.batchQuote){
      const {cost,durationMs}=quoteAdjustedStructureFunction({...option.batchQuote,kind:option.kind,itemKey,quantity});
      return {cost,durationMs};
    }
    return {cost:Object.fromEntries(RESOURCE_KEYS.map(key=>[key,(option?.unitCost[key]??0)*quantity])) as ResourceCost,durationMs:(option?.unitDurationMs??0)*quantity};
  }
  const definition = functionRules.definitions[itemKey];
  return quoteStructureFunction({
    kind: definition.kind,
    itemKey,
    quantity,
    structureLevel: building.level,
    targetLevel:
      definition.kind === "researchTechnology"
        ? (tech[itemKey as PlanetTechnologyType] ?? 0) + 1
        : undefined,
    ruleVersion: functionRules.ruleVersion,
  });
}

export function structureFunctionLabel(itemKey: StructureFunctionItemKey): string {
  return functionNames[itemKey] ?? functionNames[itemKey.replace(/Blueprint$/, "") as StructureFunctionItemKey]?.concat("蓝图") ?? itemKey;
}

export function functionCatalog(type: BuildingType,state?:PreviewState,structureId?:string): PreviewFunctionOption[] {
  if(state?.live)return state.live.snapshot.functionOptions.filter(o=>o.structureId===structureId&&isOriginalProductionItem(o.itemKey)).map(o=>({key:o.itemKey,label:structureFunctionLabel(o.itemKey),kind:o.kind,minimumLevel:o.productionRequirements?.minimumLevel??0,unitCost:o.unitCost,durationMs:o.unitDurationMs,maximumQuantity:o.maximumQuantity,available:o.available,disabledReason:o.disabledReason}));
  return Object.entries(functionRules.definitions)
    .filter(
      ([key, item]) =>
        item.structureType === type &&
        isOriginalProductionItem(key) &&
        item.kind !== "researchBlueprint" &&
        (item.kind !== "extractGodstone" || (state?.isCitadel && key===`${state.citadelType}Godstone`)),
    )
    .map(([key, item]) => ({
      key: key as StructureFunctionItemKey,
      label: functionNames[key as StructureFunctionItemKey] ?? key,
      kind: item.kind,
      minimumLevel: item.minimumLevel,
      unitCost: { ...item.cost },
      durationMs: item.durationMs,
      available: true,
    }));
}

export function previewCapacity(state: PreviewState): ResourceCost {
  if(state.live)return state.live.snapshot.economy.capacity;
  return calculateEconomyV3Capacity({
    headquartersLevel: Math.max(
      0,
      ...state.buildings
        .filter((b) => b.type === "headquarters")
        .map((b) => b.level),
    ),
    tradeCenterLevels: state.buildings
      .filter((b) => b.type === "storageTradeCenter")
      .map((b) => b.level),
    storageTechnologyLevel: state.tech.planetaryStorage ?? 0,
  });
}

export function previewProduction(state: PreviewState): ResourceCost {
  if(state.live)return state.live.snapshot.economy.perHour;
  const levels = (type: BuildingType) =>
    state.buildings
      .filter((b) => b.type === type && b.level > 0)
      .map((b) => b.level);
  return calculateEconomyV3Production({
    resourceStars: { metal: 5, gas: 4, crystal: 3 },
    extractorLevels: {
      metal: levels("metalExtractor"),
      gas: levels("gasExtractor"),
      crystal: levels("crystalExtractor"),
    },
    speciesBonusPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 },
    resourceSkillPpm: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 },
    resourceTechnologyLevel: {
      metal: state.tech.metalExtraction ?? 0,
      gas: state.tech.gasExtraction ?? 0,
      crystal: state.tech.crystalExtraction ?? 0,
    },
  });
}


export function buildingEffects(
  type: BuildingType,
  level: number,
  state: PreviewState,
  structureId?:string,
): { label: string; value: string }[] {
  if(state.live){
    const snapshot=state.live.snapshot;
    const extractor=snapshot.extractorProduction.find(p=>p.structureId===structureId);
    if(extractor)return [{label:"建筑产量",value:`${number(extractor.currentPerHour)} /h`},{label:"星球每小时产量",value:`${number(extractor.currentPlanetPerHour)} /h`}];
    if(type==="headquarters")return [{label:"航行时间缩短",value:`${(10000-snapshot.modifiers.headquartersTravelDurationPpm)/100}%`}];
    if(type==="storageTradeCenter")return [{label:"资源兑换率",value:`${snapshot.modifiers.tradeYieldPpm/100}%`}];
    if(type==="planetaryDefense")return [{label:"星球防御加成",value:`+${(snapshot.modifiers.defensePpm-10000)/100}%`}];
    if(type==="laboratory")return [
      {label:"科技槽位",value:String(laboratorySlotCount(level,"slice-structure-function-4"))},
      {label:"科技等级上限",value:String(laboratoryTechnologyLevelCap(level,"slice-structure-function-4"))},
      {label:"研究成本与时间减少",value:`${Math.min(functionRules.maximumEfficiencyDiscountPpm, (level-1)*functionRules.efficiencyPpmPerLevel)/100}%`},
    ];
    if(type==="scanningArray")return [{label:"任务保留时间",value:"2 天"}];
    return [];
  }
  if (level < 1) return [];
  if (type === "headquarters")
    return [
      { label: "资源容量", value: number(headquartersCapacityAtLevel(level)) },
      { label: "建筑等级上限", value: String(level) },
      { label: "航行时间缩短", value: `${Math.min(20, level)}%` },
    ];
  if (type === "storageTradeCenter")
    return [
      {
        label: "增加资源容量",
        value: number(tradeCenterCapacityAtLevelV3(level)),
      },
      { label: "资源兑换率", value: `${tradeYieldPpm(state, level) / 100}%` },
    ];
  if (type === "laboratory")
    return [
      {
        label: "科技槽位",
        value: String(laboratorySlotCount(level, functionRules.ruleVersion)),
      },
      {
        label: "科技等级上限",
        value: String(
          laboratoryTechnologyLevelCap(level, functionRules.ruleVersion),
        ),
      },
      {
        label: "研究成本与时间减少",
        value: `${Math.min(functionRules.maximumEfficiencyDiscountPpm, (level - 1) * functionRules.efficiencyPpmPerLevel) / 100}%`,
      },
    ];
  if (type === "scanningArray")
    return [{ label: "任务保留时间", value: "2 天" }];
  if (type === "planetaryDefense")
    return [
      {
        label: "星球防御加成",
        value: `+${(level * functionRules.planetaryDefensePpmPerLevel) / 100}%`,
      },
    ];
  if (type === "citadelRelicCenter")
    return [{ label: "挖掘时间与成本减少", value: `${Math.max(0,level-1)}%` }];
  if (type === "shipyard" || type === "barracks")
    return [
      {
        label: "生产成本与时间减少",
        value: `${Math.min(functionRules.maximumEfficiencyDiscountPpm, (level - 1) * functionRules.efficiencyPpmPerLevel) / 100}%`,
      },
    ];
  const resource: Resource =
    type === "metalExtractor"
      ? "metal"
      : type === "gasExtractor"
        ? "gas"
        : "crystal";
  const without = { ...state, buildings: state.buildings.filter(b => b.type !== type) };
  const single = { ...without, buildings: [...without.buildings, { id: "effect-preview", type, level }] };
  return [
    {
      label: "建筑产量",
      value: `${number(previewProduction(single)[resource] - previewProduction(without)[resource])} /h`,
    },
    {
      label: "星球每小时产量",
      value: `${number(previewProduction(state)[resource])} /h`,
    },
  ];
}

const commandErrors: Record<string, string> = {
  CITADEL_REQUIRED: "仅堡垒星球可以建造遗迹中心",
  STRUCTURE_NOT_FOUND: "建筑不存在",
  LEVEL_CAP_REACHED: "建筑已达到最高等级",
  HQ_LEVEL_REQUIRED: "需要更高等级的总部",
  DUPLICATE_STRUCTURE: "该星球已拥有此建筑",
  SLOT_UNAVAILABLE: "建筑格位不足",
  HEADQUARTERS_IMMUTABLE: "总部无法拆除",
};
export function functionDisabledReason(code:string|null):string{
  if(code==='CARRIER_CAPACITY_EXCEEDED')return "航母总量已达到上限，请先提升等级、技能或使用航母上限扩充器";
  if(code==='SHIP_CAPACITY_EXCEEDED')return "飞船总量已达到上限，请先提升等级、技能或使用飞船上限扩充器";
  if(code==='INSUFFICIENT_VOID_CRYSTALS')return "Void 水晶不足，请以当前报价为准";
  if(code==='CITADEL_COLOR_MISMATCH')return "只能挖掘本堡垒颜色的神石";
  return ({STRUCTURE_FUNCTION_BUSY:"该建筑正在执行任务",STRUCTURE_LEVEL_REQUIRED:"建筑等级不足",BLUEPRINT_REQUIRED:"缺少对应蓝图",BLUEPRINT_CERTIFICATION_REQUIRED:"需要完成本星球实验室认证",BLUEPRINT_CERTIFICATION_ALREADY_COMPLETE:"本星球已经完成认证",BLUEPRINT_ADAPTATION_REQUIRED:"需要完成本星球蓝图认证",CITADEL_REQUIRED:"仅堡垒星球可用",RELIC_PRODUCTION_AUTOMATIC:"遗迹中心自动生产神石",TECHNOLOGY_LEVEL_CAP:"该科技已达到实验室当前科技上限",BLUEPRINT_ALREADY_RESEARCHED:"已经拥有该蓝图",BLUEPRINT_ITEM_REQUIRED:"缺少扫描获得的蓝图物品",TECHNOLOGY_SLOT_OCCUPIED:"实验室技术槽已占用",TECHNOLOGY_SLOTS_FULL:"实验室技术槽已满",TECHNOLOGY_ASSIGNED_TO_OTHER_LAB:"该科技属于另一座实验室",BLUEPRINT_RESEARCH_MOVED_TO_MOTHERSHIP:"蓝图研究位于母舰"} as Record<string,string>)[code??""]??"当前条件不满足";
}
export const buildingJobReady=(job:PreviewJob,now:number)=>job.status?job.status==="readyToClaim":now>=job.endsAt;
const canAfford = (inventory: ResourceCost, cost: ResourceCost) =>
  RESOURCE_KEYS.every((resource) => inventory[resource] >= cost[resource]);

export function buildingCreationReason(state: PreviewState, buildingType: BuildingType): string | null {
  if(state.live?.readOnly)return "当前星球不可操作";
  if(state.live?.isPending?.(structureOperationKey("build", buildingType)))return "操作正在提交";
  if(state.live){const option=state.live.snapshot.buildOptions.find(o=>o.type===buildingType);if(!option?.available)return commandErrors[option?.disabledReason??""]??"当前不可建造";}
  const validation = validateStructureCommand({ structures: state.buildings, slots: state.live?.snapshot.slots.total??12, isCitadel: state.isCitadel, command: { action: "build", type: buildingType } });
  if (!validation.ok) return commandErrors[validation.code] ?? "无法建造";
  if (state.jobs.some(job => job.kind !== "function")) return "该星球正在建造、升级或拆除建筑";
  return canAfford(state.inventory, quoteBuilding(buildingType, 1,state).cost) ? null : "资源不足";
}

export function buildingActionReason(
  state: PreviewState,
  buildingId: string,
  kind: "upgrade" | "remove",
): string | null {
  if(state.live?.readOnly)return "当前星球不可操作";
  const building = state.buildings.find((b) => b.id === buildingId);
  if (!building) return "建筑不存在";
  if(state.live?.isPending?.(structureOperationKey(kind, building.type, building.id)))return "操作正在提交";
  if(kind==='remove'&&state.jobs.some(job=>(job.buildingId===buildingId||building.type==='headquarters')&&job.status==='readyToClaim'&&(job.itemKey==='quickScan'||job.itemKey==='deepScan')))return '扫描已完成，请先在扫描页面确认领取扫描结果；已发现的任务不影响拆除';
  if(state.live&&kind==="remove"&&(building.type==="headquarters"||building.type==="citadelRelicCenter")&&state.jobs.some(job=>building.type==="headquarters"||job.buildingId===buildingId))return "请先确认或结束星球上的建筑功能与遗物任务";
  if (state.jobs.some((job) => job.buildingId === buildingId&&!job.relic))
    return "该建筑正在执行任务";
  if (state.jobs.some((job) => job.kind !== "function"))
    return "该星球正在建造、升级或拆除建筑";
  const validation = validateStructureCommand({
    structures: state.buildings,
    slots: state.live?.snapshot.slots.total??12,
    isCitadel: state.isCitadel,
    command: { action: kind, type: building.type, structureId: buildingId },
  });
  if (!validation.ok)
    return commandErrors[validation.code] ?? "当前无法执行此操作";
  if (
    kind === "upgrade" &&
    !canAfford(
      state.inventory,
      quoteBuilding(building.type, building.level + 1,state,building.id).cost,
    )
  )
    return "资源不足";
  if(kind==="remove"&&building.type!=="headquarters"&&state.live&&!state.live.snapshot.removalQuotes?.some(q=>q.structureId===buildingId))return "拆除报价尚未获取";
  return null;
}

export function functionActionReason(
  state: PreviewState,
  buildingId: string,
  itemKey: StructureFunctionItemKey,
  quantity = 1,
): string | null {
  if(state.live){
    if(state.live.readOnly)return "当前星球不可操作";
    if(state.live.isPending?.(`building:${buildingId}`))return "操作正在提交";
    const option=state.live.snapshot.functionOptions.find(o=>o.structureId===buildingId&&o.itemKey===itemKey);
    if(!option)return "该建筑不支持此功能";
     if(!option.available){
       const levelGap=option.requirementGaps.find(gap=>gap.kind==="level");
       if(levelGap){
         const subject=levelGap.subject==="scan"?"扫描阵列":levelGap.subject==="laboratory"||option.kind.startsWith("research")||option.kind.endsWith("Blueprint")||option.kind==="certifyBlueprint"||option.kind==="adaptBlueprint"?"实验室":"建筑";
         return `${subject}需要等级 ${levelGap.required}，当前等级 ${levelGap.current}`;
       }
       return functionDisabledReason(option.disabledReason);
     }
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>option.maximumQuantity)return `当前最多可生产 ${option.maximumQuantity}`;
    if(!canAfford(state.inventory,quoteFunction(state.buildings.find(b=>b.id===buildingId)!,itemKey,quantity,state.tech,state).cost))return "资源不足";
    return null;
  }
  const building = state.buildings.find((b) => b.id === buildingId);
  if (!building || building.level < 1) return "建筑尚未建造完成";
  const item = functionRules.definitions[itemKey];
  if (!item || item.structureType !== building.type)
    return "该建筑不支持此功能";
  if (state.jobs.some((job) => job.buildingId === buildingId))
    return "该建筑正在执行任务";
  if (
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > functionRules.maximumQuantity
  )
    return "请输入有效数量";
  if (
    [
      "researchTechnology",
      "researchBlueprint",
      "quickScan",
      "deepScan",
      "extractGodstone",
    ].includes(item.kind) &&
    quantity !== 1
  )
    return "此任务每次只能执行一次";
  if (building.level < item.minimumLevel) {
    const subject = item.kind === "deepScan" || item.kind === "quickScan" ? "扫描阵列" : building.type === "laboratory" ? "实验室" : "建筑";
    return `${subject}需要等级 ${item.minimumLevel}，当前等级 ${building.level}`;
  }
  if (item.kind === "researchBlueprint") return "蓝图研究位于母舰";
  if (item.kind === "extractGodstone" && (!state.isCitadel || itemKey!==`${state.citadelType}Godstone`)) return "只能挖掘本堡垒颜色的神石";
  if (item.kind === "researchTechnology") {
    const technology = itemKey as PlanetTechnologyType;
    const assigned = state.techAssignments[technology];
    if (assigned && assigned !== buildingId) return "该科技属于另一座实验室";
    const occupied = Object.values(state.techAssignments).filter(
      (id) => id === buildingId,
    ).length;
    if (
      !assigned &&
      occupied >= laboratorySlotCount(building.level, functionRules.ruleVersion)
    )
      return "实验室科技槽位已满";
    if (
      (state.tech[technology] ?? 0) >=
      laboratoryTechnologyLevelCap(building.level, functionRules.ruleVersion)
    )
      return "需要更高等级的实验室才能继续研究";
  }
  if (item.kind === "quickScan" || item.kind === "deepScan") {
    const drones =
      item.kind === "quickScan"
        ? functionRules.scan.droneCost.quick
        : functionRules.scan.droneCost.deep;
    if ((state.units.spyDrone ?? 0) < drones)
      return `间谍无人机不足，需要 ${drones} 架`;
  }
  // The preview account has completed global blueprint research and certification.
  if ("blueprint" in item && !BLUEPRINT_TYPES.includes(item.blueprint))
    return "缺少所需蓝图";
  if (
    !canAfford(
      state.inventory,
      quoteFunction(building, itemKey, quantity, state.tech).cost,
    )
  )
    return "资源不足";
  return null;
}

function withInventory(
  state: PreviewState,
  delta: ResourceCost,
  cap = false,
): ResourceCost {
  const capacity = previewCapacity(state);
  return Object.fromEntries(
    RESOURCE_KEYS.map((resource) => [
      resource,
      cap
        ? Math.min(
            capacity[resource],
            state.inventory[resource] + delta[resource],
          )
        : state.inventory[resource] + delta[resource],
    ]),
  ) as ResourceCost;
}
const negativeCost = (cost: ResourceCost): ResourceCost => ({
  metal: -cost.metal,
  gas: -cost.gas,
  crystal: -cost.crystal,
});
const fail = (state: PreviewState, error: string): PreviewState => ({
  ...state,
  error,
});

export function tradeRate(state: PreviewState, substituteLevel?: number) {
  if(state.live)return state.live.snapshot.modifiers.tradeRate;
  const centers = state.buildings.filter(
    (building) => building.type === "storageTradeCenter",
  );
  const totalLevel = centers.reduce(
    (sum, building, index) =>
      sum +
      (index === 0 && substituteLevel !== undefined
        ? substituteLevel
        : building.level),
    0,
  );
  return resourceTradeRate(totalLevel);
}
function tradeYieldPpm(state: PreviewState, substituteLevel?: number) {
  if(state.live)return state.live.snapshot.modifiers.tradeYieldPpm;
  return resourceTradeYieldBasisPoints(tradeRate(state, substituteLevel)!);
}
export function tradeRatioLabel(state: PreviewState) {
  const rate = tradeRate(state);
  return (rate ? rate.denominator / rate.numerator : 10_000 / tradeYieldPpm(state)).toFixed(2);
}

export function quoteTrade(
  state: PreviewState,
  from: Resource,
  to: Resource,
  quantity: number,
) {
  const spent = Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 0;
  if(state.live?.readOnly||state.live?.isPending?.("trade"))return {spent,received:0,yieldPpm:tradeYieldPpm(state),reason:state.live.readOnly?"当前星球不可操作":"操作正在提交"};
  const centers = state.buildings.filter(b => b.type === "storageTradeCenter" && b.level > 0);
  if (!centers.length) return { spent, received: 0, yieldPpm: 0, reason: "需要贸易中心" };
  if (centers.every(center => state.jobs.some(job => job.buildingId === center.id))) return { spent, received: 0, yieldPpm: tradeYieldPpm(state), reason: "贸易中心正在执行任务" };
  if (from === to)
    return {
      spent,
      received: 0,
      yieldPpm: tradeYieldPpm(state),
      reason: "请选择不同的资源",
    };
  if (spent === 0)
    return {
      spent: 0,
      received: 0,
      yieldPpm: tradeYieldPpm(state),
      reason: "请输入有效数量",
    };
  if (state.inventory[from] < spent)
    return {
      spent,
      received: 0,
      yieldPpm: tradeYieldPpm(state),
      reason: "资源不足",
    };
  const yieldPpm = tradeYieldPpm(state);
  const rate = tradeRate(state);
  const received = rate ? resourceTradeProceeds(spent, rate) : Math.floor((spent * yieldPpm) / 10_000);
  if (received === 0) return { spent, received, yieldPpm, reason: "交易数量不足，无法获得资源" };
  return state.inventory[to] + received > previewCapacity(state)[to]
    ? { spent, received, yieldPpm, reason: "兑换后将超过资源容量" }
    : { spent, received, yieldPpm, reason: null };
}

export function previewReducer(
  state: PreviewState,
  action: PreviewAction,
): PreviewState {
  if(state.live)return state;
  if (action.type === "dismissError") return { ...state, error: null };
  if (action.type === "abandonMission") {
    const index = action.buildingId
      ? state.missionSources.indexOf(action.buildingId)
      : 0;
    if (index < 0 || index >= state.missionSources.length) return state;
    const missionSources = state.missionSources.filter(
      (_, sourceIndex) => sourceIndex !== index,
    );
    return {
      ...state,
      missionSources,
      missions: missionSources.length,
      error: null,
    };
  }
  if (action.type === "removeTechnology") {
    const labId = state.techAssignments[action.itemKey];
    if (!labId) return fail(state, "尚未研究该科技");
    if (state.jobs.some((job) => job.buildingId === labId))
      return fail(state, "该实验室正在执行任务");
    const tech = { ...state.tech };
    const techAssignments = { ...state.techAssignments };
    delete tech[action.itemKey];
    delete techAssignments[action.itemKey];
    const updated = { ...state, tech, techAssignments, error: null };
    return { ...updated, inventory: withInventory(updated, emptyCost(), true) };
  }
  if (action.type === "removeBlueprint") return fail(state, "试玩蓝图删除仅在实时模式可用");
  if (action.type === "trade") {
    const quote = quoteTrade(state, action.from, action.to, action.quantity);
    if (quote.reason) return fail(state, quote.reason);
    return {
      ...state,
      error: null,
      inventory: {
        ...state.inventory,
        [action.from]: state.inventory[action.from] - quote.spent,
        [action.to]: state.inventory[action.to] + quote.received,
      },
    };
  }
  if (action.type === "upgrade" || action.type === "remove") {
    const reason = buildingActionReason(state, action.buildingId, action.type);
    if (reason) return fail(state, reason);
    const building = state.buildings.find((b) => b.id === action.buildingId)!;
    const quote =
      action.type === "upgrade"
        ? quoteBuilding(building.type, building.level + 1)
        : quoteRemoval(building);
    const cost = "cost" in quote ? quote.cost : emptyCost();
    return {
      ...state,
      error: null,
      nextId: state.nextId + 1,
      inventory: withInventory(state, negativeCost(cost)),
      jobs: [
        ...state.jobs,
        {
          id: `job-${state.nextId}`,
          buildingId: building.id,
          kind: action.type,
          label: action.type === "upgrade" ? "升级中" : "拆除中",
          quantity: 1,
          paidCost: cost,
          targetLevel:
            action.type === "upgrade" ? building.level + 1 : undefined,
          refund: "refund" in quote ? quote.refund : undefined,
          startedAt: action.now,
          endsAt: action.now + quote.durationMs,
        },
      ],
    };
  }
  if (action.type === "build") {
    const reason = buildingCreationReason(state, action.buildingType);
    if (reason) return fail(state, reason);
    const quote = quoteBuilding(action.buildingType, 1);
    const buildingId = `${action.buildingType}-${state.nextId}`;
    return {
      ...state,
      error: null,
      nextId: state.nextId + 1,
      inventory: withInventory(state, negativeCost(quote.cost)),
      buildings: [
        ...state.buildings,
        { id: buildingId, type: action.buildingType, level: 0 },
      ],
      jobs: [
        ...state.jobs,
        {
          id: `job-${state.nextId}`,
          buildingId,
          kind: "build",
          label: "建造中",
          quantity: 1,
          targetLevel: 1,
          paidCost: quote.cost,
          startedAt: action.now,
          endsAt: action.now + quote.durationMs,
        },
      ],
    };
  }
  if (action.type === "function") {
    const reason = functionActionReason(
      state,
      action.buildingId,
      action.itemKey,
      action.quantity,
    );
    if (reason) return fail(state, reason);
    const building = state.buildings.find((b) => b.id === action.buildingId)!;
    const item = functionRules.definitions[action.itemKey];
    const quote = quoteFunction(
      building,
      action.itemKey,
      action.quantity,
      state.tech,
    );
    const units = { ...state.units };
    if (item.kind === "quickScan" || item.kind === "deepScan")
      units.spyDrone =
        (units.spyDrone ?? 0) -
        (item.kind === "quickScan"
          ? functionRules.scan.droneCost.quick
          : functionRules.scan.droneCost.deep);
    return {
      ...state,
      error: null,
      nextId: state.nextId + 1,
      units,
      inventory: withInventory(state, negativeCost(quote.cost)),
      jobs: [
        ...state.jobs,
        {
          id: `job-${state.nextId}`,
          buildingId: building.id,
          kind: "function",
          itemKey: action.itemKey,
          label: functionNames[action.itemKey] ?? action.itemKey,
          quantity: action.quantity,
          paidCost: quote.cost,
          targetLevel:
            item.kind === "researchTechnology"
              ? (state.tech[action.itemKey as PlanetTechnologyType] ?? 0) + 1
              : undefined,
          startedAt: action.now,
          endsAt: action.now + quote.durationMs,
        },
      ],
    };
  }
  const job = state.jobs.find((candidate) => candidate.id === action.jobId);
  if (!job) return state;
  if (action.type === "accelerate") {
    const credits = quoteCreditAcceleration(job.endsAt - action.now);
    if (credits > state.credits) return fail(state, "信用点不足");
    return {
      ...state,
      error: null,
      credits: state.credits - credits,
      jobs: state.jobs.map((candidate) =>
        candidate.id === job.id
          ? { ...job, endsAt: Math.min(job.endsAt, action.now) }
          : candidate,
      ),
    };
  }
  if (action.type === "cancel") {
    if (action.now >= job.endsAt) return fail(state, "任务已完成，请领取成果");
    const ppm =
      job.kind === "function"
        ? functionRules.cancellationRefundPpm
        : slicePlanetBaseRules.constructionCancellationRefundPpm;
    const refund = Object.fromEntries(
      RESOURCE_KEYS.map((resource) => [
        resource,
        Math.floor((job.paidCost[resource] * ppm) / 10_000),
      ]),
    ) as ResourceCost;
    const updated = {
      ...state,
      error: null,
      buildings:
        job.kind === "build"
          ? state.buildings.filter((b) => b.id !== job.buildingId)
          : state.buildings,
      jobs: state.jobs.filter((candidate) => candidate.id !== job.id),
    };
    return { ...updated, inventory: withInventory(updated, refund, true) };
  }
  if (action.now < job.endsAt) return fail(state, "任务尚未完成");
  let updated: PreviewState = {
    ...state,
    error: null,
    jobs: state.jobs.filter((candidate) => candidate.id !== job.id),
  };
  if (job.kind === "build" || job.kind === "upgrade")
    updated.buildings = state.buildings.map((building) =>
      building.id === job.buildingId
        ? { ...building, level: job.targetLevel! }
        : building,
    );
  if (job.kind === "remove") {
    updated.buildings = state.buildings.filter(
      (building) => building.id !== job.buildingId,
    );
    updated.techAssignments = { ...state.techAssignments };
    updated.tech = { ...state.tech };
    for (const key of Object.keys(
      updated.techAssignments,
    ) as PlanetTechnologyType[]) {
      if (updated.techAssignments[key] === job.buildingId) {
        delete updated.techAssignments[key];
        delete updated.tech[key];
      }
    }
    updated.missionSources = state.missionSources.filter(
      (id) => id !== job.buildingId,
    );
    updated.missions = updated.missionSources.length;
    updated.inventory = withInventory(updated, job.refund ?? emptyCost(), true);
  }
  if (job.kind === "function" && job.itemKey) {
    const kind = functionRules.definitions[job.itemKey].kind;
    if (kind === "researchTechnology") {
      updated.tech = { ...state.tech, [job.itemKey]: job.targetLevel! };
      updated.techAssignments = {
        ...state.techAssignments,
        [job.itemKey]: job.buildingId,
      };
    } else if (kind === "quickScan" || kind === "deepScan") {
      updated.missionSources = [...state.missionSources, job.buildingId];
      updated.missions = updated.missionSources.length;
    } else
      updated.units = {
        ...state.units,
        [job.itemKey]: (state.units[job.itemKey] ?? 0) + job.quantity,
      };
  }
  return updated;
}

export { maximumStructureLevel };
