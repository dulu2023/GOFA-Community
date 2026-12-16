import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Anchor, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { colonizationPresentation, relativeColonizationSystems, COLONIZATION_COLORS, type ColonizationIntel } from "./colonization-presentation.js";
import { buildInfluenceCells, type InfluenceCell, type InfluencePoint } from "../../features/space/influence-geometry.js";
import { spreadGalaxyPoints } from "../../features/space/galaxy-layout.js";
import { DIPLOMACY_COLORS, DIPLOMACY_LABEL_COLORS, VOID_DIPLOMACY_COLOR, VOID_LABEL_COLOR, diplomacyColor, diplomacyTerritory } from "./diplomacy-presentation.js";
import type { MapRegion, OwnFleetMovement, ViewerAffiliation } from "@gofa/contracts";
import {mapMovementMarkers} from "./live-movement-data.js";
import { LegacyGlyph } from "./LegacyGlyph.js";
import { StarMapIcon } from "./StarMapIcon.js";
import { buildTerritoryBorders,territoryGlowRadius,territoryGroup } from "./territory-borders.js";
import "./legacy-star-map.css";
import {useMapTouchGesture} from './useMapTouchGesture.js';
import type {PlanetMarkers} from '@gofa/contracts';
import {PlanetOrderGlyph} from './PlanetOrderGlyph.js';
import {PlanetThreatMarker} from './PlanetThreatMarker.js';

export type StarMapMode = "heatmap" | "resources" | "diplomacy" | "colonization";
type Camera = { x: number; y: number; zoom: number };
type System = { id: string; name: string; mapRegion?: MapRegion; x: number; y: number; affiliation: ViewerAffiliation; ownerId: string | null; allianceId?: string | null; owner: string; planets: number; empty: number; citadels: number; colonization?: ColonizationIntel; metal: number; gas: number; crystal: number; ships: number; troops: number; drones: number; activity?:number; mothershipAnchor?:boolean; voidPresence?:boolean };
export type StarMapSystem = System;
const WIDTH = 1800;
const HEIGHT = 1200;
const NO_MOVEMENTS: readonly OwnFleetMovement[] = [];
export function starMapMinimumZoom(dense: boolean, liveLayoutScale: number): number {
  // The live world grows with system count; its zoom-out limit must compensate
  // for the same scale so an expanded galaxy can still be viewed as a whole.
  return (dense ? .15 : .45) / Math.max(1, liveLayoutScale);
}
export function starMapLiveLayoutScale(
  systems: readonly {mapRegion?:MapRegion}[],
  initialOverview: boolean
): number {
  const mainSystemCount=systems.filter(system=>(system.mapRegion??"main")==="main").length;
  return initialOverview ? 1 : Math.sqrt(Math.max(13,mainSystemCount)/13);
}
export function buildRegionInfluenceCells(
  points: readonly (InfluencePoint&{mapRegion?:MapRegion})[],
  bounds: {width:number;height:number;margin:number}
): InfluenceCell[] {
  const cellsById=new Map<InfluenceCell["systemId"],InfluenceCell>();
  for(const mapRegion of ["main","voidFortress"] as const){
    const regionPoints=points.filter(point=>(point.mapRegion??"main")===mapRegion);
    if(!regionPoints.length)continue;
    for(const cell of buildInfluenceCells(regionPoints,bounds))cellsById.set(cell.systemId,cell);
  }
  return points.flatMap(point=>{
    const cell=cellsById.get(point.systemId);
    return cell?[cell]:[];
  });
}
const MODES = [
  { id: "heatmap", name: "热点图" },
  { id: "resources", name: "资源图" },
  { id: "colonization", name: "殖民图" },
  { id: "diplomacy", name: "外交图" }
] as const;
// Resource fields are the viewer's ownAssets, independent of system control.
const RESOURCE_ITEMS = [
  { key: "metal", glyph: "metal", label: "自己的金属" },
  { key: "crystal", glyph: "crystal", label: "自己的水晶" },
  { key: "gas", glyph: "gas", label: "自己的气体" },
  { key: "drones", glyph: "spyDrones", label: "自己的间谍无人机" },
  { key: "troops", glyph: "troops", label: "自己的地面部队" },
  { key: "ships", glyph: "carrier", label: "自己的舰船" },
  { key: "planets", glyph: "planet", label: "全部星球" }
] as const;
const resourceNumber = new Intl.NumberFormat("en-US");
const NAMES = ["BATHY", "MIZAR", "AFALNES", "URSAC", "ERIDAN", "TAURON", "ZABEN", "Y'MIR", "VEGA", "CHAGEA", "AQUILA", "NASHIRA", "DENEB", "SIRIUS", "ALHENA", "LOUHKAL", "MIDO", "NOTITI", "PAN", "ATRIUM", "RIGEL", "ALTAIR", "VAR HASTRA", "KNARTHOM", "HOME", "SAFITE", "BELLATRIX", "TARAK", "CYGNUS", "HELIOS", "LYRA", "ACHERNAR", "VALDOR", "FOMALHAUT", "IZAR", "NUNKI", "ANTARES", "DRACO", "KEID", "SAGITTA", "MERAK", "ALCOR"];
const RELATIONS: ViewerAffiliation[] = ["neutral", "neutral", "diplomaticFriend", "diplomaticFriend", "sameAlliance", "sameAlliance", "neutral", "neutral", "diplomaticFriend", "sameAlliance", "sameAlliance", "sameAlliance", "neutral", "hostile", "neutral", "self", "self", "hostile", "hostile", "neutral", "neutral", "diplomaticFriend", "sameAlliance", "self", "self", "self", "neutral", "hostile", "neutral", "sameAlliance", "sameAlliance", "neutral", "neutral", "hostile", "neutral", "neutral", "sameAlliance", "diplomaticFriend", "diplomaticFriend", "neutral", "hostile", "hostile"];
const OWNER_LABELS: Record<ViewerAffiliation, string> = { self: "Pilot 1", sameAlliance: "Pilot 2", diplomaticFriend: "Pilot 3", neutral: "Pilot 4", hostile: "Pilot 5" };
const UNOWNED_SYSTEMS = new Set(["MIZAR", "ERIDAN", "Y'MIR", "VEGA", "CHAGEA", "ALHENA", "ALTAIR", "BELLATRIX", "RIGEL", "CYGNUS", "FOMALHAUT"]);
// A deterministic sector fixture keeps the preview stable while sharing the live map's Voronoi geometry.
const SYSTEM_SEEDS: System[] = NAMES.map((name, index) => {
  const column = index % 7;
  const row = Math.floor(index / 7);
  const unowned = UNOWNED_SYSTEMS.has(name);
  const affiliation = unowned ? "neutral" : RELATIONS[index]!;
  const planets = 4 + index * 7 % 5;
  const isOwn = affiliation === "self";
  const alternateAlly = affiliation === "sameAlliance" && index >= 28;
  const ownerId = unowned ? null : alternateAlly ? "preview-player-lin" : `preview-player-${affiliation}`;
  return {
    id: `preview-system-${index}`, name,
    x: 90 + column * 255 + Math.sin(index * 4.17) * 66,
    y: 60 + row * 215 + Math.cos(index * 3.81) * 65,
    affiliation, ownerId, allianceId: unowned ? null : affiliation === "self" || affiliation === "sameAlliance" ? "preview-nc" : `preview-${affiliation}`, owner: unowned ? "" : alternateAlly ? "Pilot 6" : OWNER_LABELS[affiliation], planets,activity:affiliation==="hostile"?1:0,
    empty: isOwn ? 0 : index * 3 % (planets + 1), citadels: index % 9 === 0 ? 1 : 0,
    colonization: { emptyPlanets: isOwn ? 0 : index * 3 % planets, citadelPlanets: index % 9 === 0 ? 1 : 0, value: isOwn ? null : [.2,.5,.8][index%3]!, band: isOwn || index * 3 % planets === 0 ? "unavailable" : (["low","medium","high"] as const)[index%3]! },
    metal: isOwn ? 456000 + index * 7340 : 0,
    gas: isOwn ? 382000 + index * 2510 : 0,
    crystal: isOwn ? 215000 + index * 4200 : 0,
    ships: isOwn ? 72 + index * 8 : 0, troops: isOwn ? 840 + index * 20 : 0, drones: isOwn ? 24 + index * 2 : 0
  };
});
const SYSTEMS = spreadGalaxyPoints(SYSTEM_SEEDS.map(system=>({...system,systemId:system.id})), {x:90,y:60,width:1620,height:1080});
const HOME = SYSTEMS.find((system) => system.name === "HOME")!;
const DEFAULT_CAMERA = { x: HOME.x - 50, y: HOME.y - 90, zoom: 1 };

function colorFor(system: System, mode: StarMapMode): string {
  if (mode === "colonization") return colonizationPresentation(system).color;
  if (mode === "resources") {
    const total = system.metal + system.gas + system.crystal;
    if (total <= 0) return "#596269";
    const sorted = [system.metal, system.gas, system.crystal].sort((a, b) => b - a);
    // Resource mode has no diplomatic tint. A dominant resource gets its
    // material hue; balanced holdings use the green mixed-resource glow.
    if (sorted[0] - sorted[1] <= Math.max(1, sorted[0] * .12)) return "#55c77b";
    if (system.metal === sorted[0]) return "#d8bd55";
    if (system.gas === sorted[0]) return "#55b9d8";
    return "#bd66d8";
  }
  if (mode === "diplomacy") return diplomacyColor(system);
  if (!system.ownerId) return "#a8b6bd";
  if (mode === "heatmap") return system.activity ? "#d9474f" : "#56d866";
  return DIPLOMACY_COLORS[system.affiliation];
}

function modeSummary(system: System, mode: StarMapMode): string {
  if (mode === "colonization") { const data = colonizationPresentation(system); return `空闲普通星球 ${data.empty}，共 ${system.planets} 颗星球，堡垒 ${data.citadels}`; }
  if (mode === "resources") return RESOURCE_ITEMS.slice(0, 6).map(item => `${item.label} ${resourceNumber.format(system[item.key])}`).join("，");
  if (!system.ownerId) return "";
  if (mode === "heatmap") return "";
  return system.owner;
}

function LegendSwatch({ color }: { color: string }) {
  return <i style={{ "--legend-color": color } as CSSProperties} aria-hidden="true" />;
}

export const LegacyStarMap = memo(function LegacyStarMap({ onEnter, systems: liveSystems, initialOverview = false, initialFocusSystemId = null, initialMode, onModeChange, movements = NO_MOVEMENTS, now = 0, fleetNames, onMovement, markers, onMarker, threatenedSystemIds }: { onEnter(systemName: string,systemId?:string): void; systems?:readonly StarMapSystem[]; initialOverview?:boolean; initialFocusSystemId?:string|null; initialMode?:StarMapMode; onModeChange?(mode:StarMapMode):void; movements?:readonly OwnFleetMovement[]; now?:number; fleetNames?:ReadonlyMap<string,string>; onMovement?(orderIds:string[]):void; markers?:PlanetMarkers['marks']; onMarker?(planetId:string):void; threatenedSystemIds?:ReadonlySet<string> }) {
  const systems=useMemo(()=>relativeColonizationSystems(liveSystems??SYSTEMS),[liveSystems]);
  const orderLabels=useRef(new Map<string,HTMLButtonElement>());
  const mainSystemCount=systems.filter(system=>(system.mapRegion??"main")==="main").length;
  const dense = initialOverview && mainSystemCount > 80;
  // Grow the browsable live area, not the symbols, from the original 13-system density.
  const liveLayoutScale = liveSystems ? starMapLiveLayoutScale(systems,initialOverview) : 1;
  const movementNow = movements.length ? now : 0;
  const movementMarkers=useMemo(()=>mapMovementMarkers(movements,systems,movementNow),[movements,systems,movementNow]);
  const movementLabels=useRef(new Map<string,HTMLButtonElement>());
  // Label responses create new System objects, but do not change coordinates.
  // Keep geometry and the expensive raster layer independent of those labels.
  // These are single-entry, component-local memos, not an unbounded map cache.
  const positionKey=JSON.stringify(systems.map(({id,x,y,mapRegion})=>({systemId:id,x,y,mapRegion:mapRegion??"main"})));
  const positions=useMemo(()=>JSON.parse(positionKey) as Array<InfluencePoint&{mapRegion:MapRegion}>,[positionKey]);
  const paintKey=JSON.stringify(systems.map(system=>({...system,owner:""})));
  const paintSystems=useMemo(()=>JSON.parse(paintKey) as System[],[paintKey]);
  const nearestDistances = useMemo(() => new Map(positions.map(system => [system.systemId,
    Math.min(...positions.filter(other => other.systemId !== system.systemId&&other.mapRegion===system.mapRegion).map(other => Math.hypot(system.x - other.x, system.y - other.y)))
  ])), [positions]);
  const cells=useMemo(()=>buildRegionInfluenceCells(positions,{width:WIDTH,height:HEIGHT,margin:120}),[positions]);
  const CELL_PATHS=useMemo(()=>{const byId=new Map(paintSystems.map(s=>[s.id,s]));return cells.map(cell=>{const system=byId.get(cell.systemId)!;return {cell,system,radius:territoryGlowRadius(cell,system)};});},[paintSystems,cells]);
  const TERRITORY_BORDERS=useMemo(()=>buildTerritoryBorders(cells,new Map(paintSystems.map(s=>[s.id,s.ownerId])),new Map(paintSystems.map(s=>[s.id,territoryGroup(s)]))),[paintSystems,cells]);
  const home=systems.find(s=>s.affiliation==="self")??systems[0];
  const initialFocus=systems.find(system=>system.id===initialFocusSystemId)??null;
  const initialCamera=initialFocus ? {x:initialFocus.x,y:initialFocus.y,zoom:dense?2.6:1.45} : liveSystems ? {x:(home?.x??900)-50/liveLayoutScale,y:(home?.y??600)-90/liveLayoutScale,zoom:1} : DEFAULT_CAMERA;
  const modes=MODES;
  const [mode, setModeState] = useState<StarMapMode>(initialMode ?? (liveSystems?"diplomacy":"heatmap"));
  const setMode = (next: StarMapMode) => { setModeState(next); onModeChange?.(next); };
  const fieldGroup = (system: System) => mode === "colonization"
    ? colonizationPresentation(system).visibleField ? system.id : null
    : territoryGroup(mode === "diplomacy" ? diplomacyTerritory(system) : system);
  const modeBorders = useMemo(() => mode === "colonization"
    ? buildTerritoryBorders(cells, new Map(paintSystems.map(s => [s.id, colonizationPresentation(s).visibleField ? s.id : null])))
    : mode === "diplomacy"
      ? buildTerritoryBorders(cells,new Map(paintSystems.map(s=>[s.id,diplomacyTerritory(s).ownerId])),new Map(paintSystems.map(s=>[s.id,territoryGroup(diplomacyTerritory(s))])))
      : TERRITORY_BORDERS, [mode, cells, paintSystems, TERRITORY_BORDERS]);
  const territoryLight = useMemo(() => {
    const layer = document.createElement("canvas");
    layer.width = WIDTH + 240; layer.height = HEIGHT + 240;
    const output = layer.getContext("2d");
    if (!output || mode === "resources") return layer;
    const scratch = document.createElement("canvas");
    const paint = scratch.getContext("2d");
    if (!paint) return layer;
    for (const group of new Set(paintSystems.map(fieldGroup).filter(key => key !== null))) {
      const regions = CELL_PATHS.filter(entry => fieldGroup(entry.system) === group);
      // A small source surface avoids a full-map GPU synchronization for each
      // group (one per star in colonization mode), preserving the same pixels.
      const points = regions.flatMap(({cell}) => cell.points);
      if (!points.length) continue;
      const left = Math.max(0, Math.floor(Math.min(...points.map(p=>p[0])) + 119));
      const top = Math.max(0, Math.floor(Math.min(...points.map(p=>p[1])) + 119));
      const right = Math.min(layer.width, Math.ceil(Math.max(...points.map(p=>p[0])) + 121));
      const bottom = Math.min(layer.height, Math.ceil(Math.max(...points.map(p=>p[1])) + 121));
      const width = right-left, height=bottom-top;
      if(width<=0||height<=0)continue;
      scratch.width = width; scratch.height = height;
      paint.save(); paint.translate(120-left, 120-top);
      // Neighbours in one alliance share a contour and continuous light field;
      // the individual owners and their diplomatic colors remain unchanged.
      paint.beginPath();
      for (const { cell } of regions) {
        cell.points.forEach(([x, y], i) => i ? paint.lineTo(x, y) : paint.moveTo(x, y));
        paint.closePath();
      }
      paint.clip();
      for (const { system, radius } of regions) {
        if (radius <= 0) continue;
        const color = colorFor(system, mode);
        // Gameplay's color remains visible between stars and near the outline.
        // The alliance clip still leaves unowned gaps completely unpainted.
        const lightRadius = radius * 1.15;
        const gradient = paint.createRadialGradient(system.x, system.y, 0, system.x, system.y, lightRadius);
        gradient.addColorStop(0, `${color}c4`);
        gradient.addColorStop(.18, `${color}94`);
        gradient.addColorStop(.45, `${color}59`);
        gradient.addColorStop(.75, `${color}26`);
        gradient.addColorStop(1, `${color}00`);
        paint.fillStyle = gradient;
        paint.fillRect(system.x - lightRadius, system.y - lightRadius, lightRadius * 2, lightRadius * 2);
      }
      // Original gameplay has light centred on stars and a fine yellow line;
      // no inset shadow, polygon bevel or erased dark band around territories.
      paint.restore();
      output.drawImage(scratch, left, top);
    }
    return layer;
  }, [paintSystems, CELL_PATHS, TERRITORY_BORDERS, mode]);
  const [selected, setSelected] = useState<System | null>(()=>initialFocus);
  // Keep the player-captured map's mode strip and full-width legend together.
  const [legendOpen, setLegendOpen] = useState(true);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef(new Map<string, HTMLButtonElement>());
  const cameraRef = useRef<Camera>({ ...initialCamera });
  const overviewRef = useRef(initialOverview&&!initialFocus);
  const viewportRef = useRef({ width: 1000, height: 700 });
  const dragRef = useRef<{ id: number; x: number; y: number; startX:number; startY:number; moved:boolean } | null>(null);
  const suppressClick=useRef(false);
  const cameraAnimationRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const coordinateRef = useRef<HTMLOutputElement>(null);
  const modeIndex = Math.max(0,modes.findIndex((entry) => entry.id === mode));

  const requestDraw = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => { frameRef.current = null; drawRef.current(); });
  }, []);

  function scaleForViewport(): number {
    const { width, height } = viewportRef.current;
    return Math.max(0.68, Math.min(width / 1140, Math.max(250, height - 200) / 670)) * cameraRef.current.zoom * liveLayoutScale;
  }

  function zoomAt(factor: number, screenX?: number, screenY?: number) {
    overviewRef.current = false;
    if (cameraAnimationRef.current !== null) cancelAnimationFrame(cameraAnimationRef.current);
    cameraAnimationRef.current = null;
    const { width, height } = viewportRef.current;
    const before = scaleForViewport();
    const pointX = (screenX ?? width / 2) - width / 2;
    const pointY = (screenY ?? height / 2) - height / 2;
    cameraRef.current.zoom = Math.max(starMapMinimumZoom(dense, liveLayoutScale), Math.min(dense ? 5 : 3, cameraRef.current.zoom * factor));
    const after = scaleForViewport();
    cameraRef.current.x += pointX / before - pointX / after;
    cameraRef.current.y += pointY / before - pointY / after;
    requestDraw();
  }

  function focusSystem(system: System) {
    overviewRef.current = false;
    if (cameraAnimationRef.current !== null) cancelAnimationFrame(cameraAnimationRef.current);
    const start = { ...cameraRef.current };
    const target = { x: system.x, y: system.y, zoom: Math.max(start.zoom, dense ? 2.6 : 1.45) };
    const startedAt = performance.now();
    const duration = 280;
    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      cameraRef.current = {
        x: start.x + (target.x - start.x) * eased,
        y: start.y + (target.y - start.y) * eased,
        zoom: start.zoom + (target.zoom - start.zoom) * eased
      };
      requestDraw();
      if (progress < 1) cameraAnimationRef.current = requestAnimationFrame(animate);
      else cameraAnimationRef.current = null;
    };
    cameraAnimationRef.current = requestAnimationFrame(animate);
  }

  useMapTouchGesture(stageRef,{
    onStart:()=>{
      if(cameraAnimationRef.current!==null)cancelAnimationFrame(cameraAnimationRef.current);
      cameraAnimationRef.current=null;dragRef.current=null;suppressClick.current=false;
    },
    onPan:(dx,dy)=>{
      overviewRef.current=false;suppressClick.current=true;
      stageRef.current!.dataset.dragging='true';
      const scale=scaleForViewport();
      cameraRef.current.x=Math.max(-120,Math.min(WIDTH+120,cameraRef.current.x-dx/scale));
      cameraRef.current.y=Math.max(-120,Math.min(HEIGHT+120,cameraRef.current.y-dy/scale));
      requestDraw();
    },
    onPinch:(factor,point)=>{
      suppressClick.current=true;stageRef.current!.dataset.dragging='true';
      const bounds=stageRef.current!.getBoundingClientRect();
      zoomAt(factor,point.x-bounds.left,point.y-bounds.top);
    },
    onEnd:cancelled=>{stageRef.current!.dataset.dragging='false';if(cancelled)suppressClick.current=false;}
  });

  drawRef.current = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const { width, height } = viewportRef.current;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const scale = scaleForViewport();
    const camera = cameraRef.current;
    if(stageRef.current)stageRef.current.dataset.zoom=String(camera.zoom);
    const offsetX = width / 2 - camera.x * scale;
    const offsetY = height / 2 - camera.y * scale;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.translate(offsetX, offsetY);
    context.scale(scale, scale);

    context.drawImage(territoryLight, -120, -120);

    for (const border of modeBorders) {
      const selectedOwner = selected && (mode === "diplomacy" ? diplomacyTerritory(selected).ownerId : selected.ownerId);
      const selectedTerritory = selectedOwner && border.ownerIds.includes(selectedOwner);
      context.beginPath();
      context.moveTo(...border.from);
      context.lineTo(...border.to);
      context.strokeStyle = selectedTerritory ? "rgba(224,224,30,.95)" : "rgba(190,190,18,.88)";
      context.lineWidth = (selectedTerritory ? 1.15 : .95) / scale;
      context.stroke();
    }
    context.lineWidth = 0.7 / scale;
    context.strokeStyle = "rgba(56, 153, 174, 0.14)";
    context.beginPath();
    for (let x = -240; x <= WIDTH + 240; x += 240/liveLayoutScale) { context.moveTo(x, -240); context.lineTo(x, HEIGHT + 240); }
    for (let y = -240; y <= HEIGHT + 240; y += 240/liveLayoutScale) { context.moveTo(-240, y); context.lineTo(WIDTH + 240, y); }
    context.stroke();

    for (const system of systems) {
      const screenX = system.x * scale + offsetX;
      const screenY = system.y * scale + offsetY;
      const label = labelsRef.current.get(system.id);
      const isSelected = selected?.id === system.id;
      const spacing = (nearestDistances.get(system.id) ?? 200) * scale;
      // Original captures show distant stars without labels and close stars with icon rings.
      // These zoom thresholds are calibrated UI values, not recovered client constants.
      const lod = dense ? (isSelected || spacing >= 210 ? "detail" : spacing >= 135 ? "name" : "point")
        : camera.zoom < .8 ? "point" : camera.zoom < 1.35 ? "name" : "detail";
      // Match the rendered canvas bounds; HUD controls intercept only their
      // actual footprint rather than hiding an entire band of visible stars.
      const isVisible = screenX >= -22 && screenX <= width + 22 && screenY >= -22 && screenY <= height + 22;
      if (label) {
        label.style.transform = `translate(${screenX}px, ${screenY}px)`;
        label.hidden = !isVisible;
        label.dataset.lod = lod;
        label.style.setProperty("--hit-size", `${dense || lod === 'point' ? Math.max(20, Math.min(44, spacing * .75)) : 44}px`);
        label.style.setProperty("--label-left", `${dense ? 22 + (isSelected ? 23 : mode === "colonization" ? 30 : 13) * scale + 8 : 51}px`);
        label.dataset.detail = String(lod === "detail");
      }
      if (screenX < -140 || screenX > width + 140 || screenY < -140 || screenY > height + 140) continue;
      const color = colorFor(system, mode);
      // The original mobile map keeps the selected-system reticle compact while
      // zooming. A fixed world-space radius made it grow to a very large ring
      // on touch screens (especially at the zoom cap), so cap its rendered
      // screen-space radius separately from the normal system rings.
      const selectedRadiusPixels = width <= 900 ? 15 : 38;
      const radius = (isSelected
        ? Math.min(23 / liveLayoutScale, selectedRadiusPixels / scale)
        : mode === "colonization" ? 17 : 13) / liveLayoutScale;
      const pointOnly = lod === "point";
      // Keep the colonization score visible at overview scale; the original
      // map uses a saturated heat spot even when labels/icons are collapsed.
      const glowRadius = (pointOnly ? (mode === "colonization" ? 22 : 12) : 50)/liveLayoutScale;
      const glow = context.createRadialGradient(system.x, system.y, 0, system.x, system.y, glowRadius);
      glow.addColorStop(0, `${color}${mode === "colonization" ? "f2" : "cf"}`);
      glow.addColorStop(0.25, `${color}${mode === "colonization" ? "80" : "4f"}`);
      glow.addColorStop(1, `${color}00`);
      context.fillStyle = glow;
      context.fillRect(system.x - glowRadius, system.y - glowRadius, glowRadius * 2, glowRadius * 2);
      if (!pointOnly) {
        context.beginPath();
        context.arc(system.x, system.y, radius, 0, Math.PI * 2);
        context.strokeStyle = isSelected ? "#82ddeb" : "#b8c7cd58";
        context.lineWidth = (isSelected ? 1.8 : 1) / scale;
        context.stroke();
        context.beginPath();
        context.arc(system.x, system.y, 9/liveLayoutScale, 0, Math.PI * 2);
        context.strokeStyle = "#d9f8fc52";
        context.lineWidth = 1 / scale;
        context.stroke();
      }
      context.fillStyle = "#ecffff";
      context.beginPath();
      context.fillStyle = pointOnly && mode === "colonization" ? color : "#ecffff";
      const pointRadius = (isSelected ? 4.2 : 2.6) / liveLayoutScale;
      context.arc(system.x, system.y, pointOnly ? mode === "colonization" ? 2.4 / scale : Math.max(pointRadius, 1 / scale) : pointRadius, 0, Math.PI * 2);
      context.fill();
      if (isSelected || system.name === "HOME") {
        context.beginPath();
        for (let index = 0; index < 4; index += 1) {
          const angle = Math.PI / 4 + index * Math.PI / 2;
          context.moveTo(system.x + Math.cos(angle) * 27/liveLayoutScale, system.y + Math.sin(angle) * 27/liveLayoutScale);
          context.lineTo(system.x + Math.cos(angle) * 35/liveLayoutScale, system.y + Math.sin(angle) * 35/liveLayoutScale);
        }
        context.strokeStyle = isSelected ? "#f8f4c3" : "#24e6fa";
        context.lineWidth = 1.2 / scale;
        context.stroke();
      }
    }
    for(const marker of markers??[]){
      const label=orderLabels.current.get(marker.planetId),system=systems.find(s=>s.id===marker.systemId);
      if(!label)continue;
      if(!system){label.hidden=true;continue;}
      const siblings=(markers??[]).filter(m=>m.systemId===marker.systemId),index=siblings.findIndex(m=>m.planetId===marker.planetId);
      const x=system.x*scale+offsetX+(index-(siblings.length-1)/2)*34,y=system.y*scale+offsetY-30;
      label.style.transform=`translate(${x}px,${y}px)`;label.hidden=x < -35||x>width+35||y < -35||y>height+35;
    }
    for(const marker of movementMarkers){
      context.strokeStyle=marker.kind==="attack"?"#ff3434cf":"#48f600a8";context.lineWidth=1/scale;context.beginPath();
      for(const line of marker.lines){context.moveTo(line.from.x,line.from.y);context.lineTo(line.to.x,line.to.y);}
      context.stroke();
      const label=movementLabels.current.get(marker.id);
      if(label){label.style.transform=`translate(${marker.x*scale+offsetX}px, ${marker.y*scale+offsetY}px)`;label.hidden=marker.x*scale+offsetX < -60||marker.x*scale+offsetX>width+60||marker.y*scale+offsetY < -60||marker.y*scale+offsetY>height+60;}
    }
    if (coordinateRef.current) coordinateRef.current.value = `${(camera.x / 2).toFixed(2)} - ${(camera.y / 2).toFixed(2)}`;
  };

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const resize = () => {
      const bounds = stage.getBoundingClientRect();
      viewportRef.current = { width: bounds.width, height: bounds.height };
      if (overviewRef.current) {
        const base = Math.max(.68, Math.min(bounds.width / 1140, Math.max(250, bounds.height - 200) / 670));
        const fit = Math.max(bounds.width / WIDTH, Math.max(180, bounds.height - 150) / HEIGHT);
        cameraRef.current = { x: WIDTH / 2, y: HEIGHT / 2 + 35 / fit, zoom: fit / base };
      }
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(bounds.width * ratio));
      canvas.height = Math.max(1, Math.round(bounds.height * ratio));
      requestDraw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    resize();
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = stage.getBoundingClientRect();
      zoomAt(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.0018), event.clientX - bounds.left, event.clientY - bounds.top);
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      stage.removeEventListener("wheel", wheel);
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      if (cameraAnimationRef.current !== null) cancelAnimationFrame(cameraAnimationRef.current);
      cameraAnimationRef.current = null;
    };
  }, [requestDraw, dense, liveLayoutScale]);

  useEffect(() => { requestDraw(); }, [mode, selected, requestDraw, systems,movementMarkers,markers]);
  useEffect(()=>{if(!modes.some(entry=>entry.id===mode))setMode("diplomacy");},[mode]);
  useEffect(()=>{setSelected(current=>current?systems.find(s=>s.id===current.id)??null:null);},[systems]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if(event.pointerType==='touch')return;
    if (event.button !== 0 || (dragRef.current && dragRef.current.id !== event.pointerId)) return;
    if(cameraAnimationRef.current!==null)cancelAnimationFrame(cameraAnimationRef.current);
    cameraAnimationRef.current=null;suppressClick.current=false;
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY,startX:event.clientX,startY:event.clientY,moved:false };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if(event.pointerType==='touch')return;
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    if(event.pointerType!=="pen"&&event.buttons===0){endDrag(event);return;}
    if(!drag.moved&&Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY)<4)return;
    drag.moved=true;suppressClick.current=true;
    overviewRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging="true";
    const scale = scaleForViewport();
    cameraRef.current.x = Math.max(-120, Math.min(WIDTH + 120, cameraRef.current.x - (event.clientX - drag.x) / scale));
    cameraRef.current.y = Math.max(-120, Math.min(HEIGHT + 120, cameraRef.current.y - (event.clientY - drag.y) / scale));
    drag.x = event.clientX;
    drag.y = event.clientY;
    requestDraw();
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.dataset.dragging = "false";
  }

  function cycleMode(direction: number) { setMode(modes[(modeIndex + direction + modes.length) % modes.length]!.id); }

  return <div className="legacy-star-map" data-map-mode={mode} data-legend-open={legendOpen}>
    <div ref={stageRef} className="legacy-star-map__viewport" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={event=>{endDrag(event);suppressClick.current=false;}} onLostPointerCapture={event=>{if(event.target===event.currentTarget)endDrag(event);}} onClickCapture={event=>{if(suppressClick.current&&event.detail!==0){suppressClick.current=false;event.preventDefault();event.stopPropagation();}}}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <div className="legacy-star-map__labels">
        {markers?.map(marker=><button key={`order:${marker.planetId}`} ref={node=>{if(node)orderLabels.current.set(marker.planetId,node);else orderLabels.current.delete(marker.planetId);}} className="legacy-star-map__order" aria-label={`${marker.kind==='attack'?'进攻':'防守'} ${marker.planetName}`} onClick={()=>onMarker?.(marker.planetId)}><PlanetOrderGlyph kind={marker.kind}/></button>)}
        {systems.map((system) => <button
          key={system.id}
          ref={(node) => { if (node) labelsRef.current.set(system.id, node); else labelsRef.current.delete(system.id); }}
          className={`legacy-star-map__node${selected?.id === system.id ? " is-selected" : ""}`}
          style={{ "--node-color": colorFor(system, mode), "--owner-label-color": mode === "diplomacy" && system.voidPresence ? VOID_LABEL_COLOR : DIPLOMACY_LABEL_COLORS[system.affiliation] } as CSSProperties}
          aria-label={[system.name,`${system.planets} 颗星球`,modeSummary(system,mode),threatenedSystemIds?.has(system.id)?"即将遭受攻击":""].filter(Boolean).join("，")}
          aria-pressed={selected?.id === system.id}
          data-owner-id={system.ownerId??""}
          data-map-region={system.mapRegion??"main"}
          onClick={() => {
            if (selected?.id === system.id) onEnter(system.name,system.id);
            else {
              setSelected(system);
              focusSystem(system);
            }
          }}
        >
          <span className="legacy-star-map__node-target" />
          {threatenedSystemIds?.has(system.id)?<PlanetThreatMarker/>:null}
          <span className="legacy-star-map__node-copy"><strong>{system.name}</strong>{mode === "diplomacy" && system.ownerId && system.owner ? <small>{system.owner}</small> : null}{system.mothershipAnchor?<small className="live-mothership-anchor" aria-label="母舰锚点"><Anchor size={14}/>母舰</small>:null}</span>
          {mode !== "colonization" && mode !== "resources" ? <span className="legacy-star-map__planet-count"><StarMapIcon kind="planet" size={23} disc />{system.planets}</span> : null}
          {mode === "resources" ? <span className="legacy-star-map__resource-ring" aria-hidden="true">
            {RESOURCE_ITEMS.map(item => <span key={item.key} title={item.label}><StarMapIcon kind={item.glyph==='planet'?'planet-resource':item.glyph} size={30} disc /><b>{resourceNumber.format(system[item.key])}</b></span>)}
          </span> : null}
          {mode === "colonization" ? <span className="legacy-star-map__colonization-badge" aria-hidden="true">
            <span title="空闲普通星球"><StarMapIcon kind="colonize" size={34} disc/><b>{colonizationPresentation(system).empty}</b></span>
            <span title="堡垒星球"><StarMapIcon kind="citadel" size={34} disc/><b>{colonizationPresentation(system).citadels}</b></span>
            <span title="全部星球"><StarMapIcon kind="planet-colony" size={34} disc/><b>{system.planets}</b></span>
          </span> : null}
        </button>)}
        {movementMarkers.map(marker=><button key={marker.id} ref={node=>{if(node)movementLabels.current.set(marker.id,node);else movementLabels.current.delete(marker.id);}} className="legacy-star-map__movement" style={{color:marker.kind==="attack"?"#ff3434":"#48f600"}} aria-label={`航行 ${marker.fleetIds.length>1?`${marker.fleetIds.length} 支舰队`:fleetNames?.get(marker.fleetIds[0]!)??"舰队"}`} onClick={()=>onMovement?.(marker.orderIds)}><span className="legacy-movement-disc" style={{transform:`rotate(${marker.heading}deg)`}}><LegacyGlyph kind="carrier" size={30}/></span><span>{marker.fleetIds.length>1?`${marker.fleetIds.length} 支舰队`:fleetNames?.get(marker.fleetIds[0]!)??"舰队"}<small>{marker.completed?"等待结算":[Math.floor(marker.remainingMs/3600000),Math.floor(marker.remainingMs%3600000/60000),Math.ceil(marker.remainingMs/1000)%60].map(n=>String(n).padStart(2,"0")).join(":")}</small></span></button>)}
      </div>
    </div>
    <div className="legacy-star-map__coordinates">位置: <output ref={coordinateRef} /></div>
    <div className="legacy-star-map__modebar">
      <button className="legacy-star-map__mode-arrow" title="上一个星图模式" aria-label="上一个星图模式" onClick={() => cycleMode(-1)}><ChevronLeft /></button>
      <label className="legacy-star-map__mode-select"><span className="legacy-star-map__mode-icon" aria-hidden="true"><StarMapIcon kind={mode==='colonization'?'colonize':mode} size={32} disc/></span><select aria-label="星图显示模式" value={mode} onChange={(event) => setMode(event.target.value as StarMapMode)}>{modes.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
      <button className="legacy-star-map__mode-arrow" title="下一个星图模式" aria-label="下一个星图模式" onClick={() => cycleMode(1)}><ChevronRight /></button>
    </div>
    <button className="legacy-star-map__legend-toggle" title={legendOpen ? "收起图例" : "展开图例"} aria-label={legendOpen ? "收起图例" : "展开图例"} aria-expanded={legendOpen} onClick={() => setLegendOpen(!legendOpen)}>{legendOpen ? <ChevronDown /> : <ChevronUp />}</button>
    {legendOpen ? <div className="legacy-star-map__legend" aria-label="星图图例">
      {mode === "resources" ? <><span>星球<StarMapIcon kind="planet" /></span>{RESOURCE_ITEMS.slice(0, 6).map(item => <span key={item.key}>{item.label.replace("自己的", "")}<StarMapIcon kind={item.glyph} /></span>)}</> : null}
      {mode === "heatmap" ? <><span>许多战役<LegendSwatch color="#ed1508" /></span><span>少数战役<LegendSwatch color="#52ef0a" /></span><span>星球<StarMapIcon kind="planet" /></span><span>受攻击的星球<StarMapIcon kind="planetAttack" /></span><span>星系中的战役<StarMapIcon kind="battle" /></span></> : null}
      {mode === "diplomacy" ? <><span>你自己的星系<LegendSwatch color={DIPLOMACY_COLORS.self} /></span><span>联盟控制<LegendSwatch color={DIPLOMACY_COLORS.sameAlliance} /></span><span>友好控制<LegendSwatch color={DIPLOMACY_COLORS.diplomaticFriend} /></span><span>中立控制<LegendSwatch color={DIPLOMACY_COLORS.neutral} /></span><span>敌军控制<LegendSwatch color={DIPLOMACY_COLORS.hostile} /></span><span>Void 据点<LegendSwatch color={VOID_DIPLOMACY_COLOR} /></span></> : null}
      {mode === "colonization" ? <><span>高价值星系<LegendSwatch color={COLONIZATION_COLORS.high} /></span><span>低价值星系<LegendSwatch color={COLONIZATION_COLORS.low} /></span><span>星球<StarMapIcon kind="planet" /></span><span>堡垒星球<StarMapIcon kind="citadel" /></span><span>空闲星球<StarMapIcon kind="colonize" /></span></> : null}
    </div> : null}
  </div>;
});
