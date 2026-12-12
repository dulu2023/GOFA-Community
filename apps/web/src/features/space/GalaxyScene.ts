import { Container, Graphics } from "pixi.js";
import { applySpatialCamera, type SpatialCamera } from "./camera-transform.js";
import { buildInfluenceCells } from "./influence-geometry.js";
import { spreadGalaxyPoints } from "./galaxy-layout.js";
import {
  diplomacyBorderAlphaAtZoom,
  influenceBorderAlpha,
  influenceRadialBands,
  influenceUniformAlpha
} from "./influence-visuals.js";
import type { SystemMapModeView } from "./map-mode.js";
import type { GalaxySceneModel } from "./scene-model.js";

export type GalaxySceneOptions = {
  width: number;
  height: number;
  camera: SpatialCamera;
  selectedSystemId: string | null;
  modeViews: ReadonlyMap<string, SystemMapModeView>;
  onActivate(systemId: string): void;
};

type PositionedNode = {
  node: GalaxySceneModel["nodes"][number];
  x: number;
  y: number;
};

export function galaxyNodePixelPositions(
  model: GalaxySceneModel,
  width: number,
  height: number
): ReadonlyMap<string, { x: number; y: number }> {
  const leftInset = width * 0.1;
  const rightInset = Math.max(width * 0.1, height <= 480 ? 229 : 136);
  const horizontalRange = Math.max(0, width - leftInset - rightInset);
  return new Map(spreadGalaxyPoints(model.nodes.map((node) => ({
      systemId: node.system.id,
      x: leftInset + node.x * horizontalRange,
      y: 84 + (height - 160) * (0.08 + node.y * 0.84)
  })), {x:leftInset,y:84+(height-160)*.08,width:horizontalRange,height:Math.max(0,(height-160)*.84)}).map(point=>[point.systemId,{x:point.x,y:point.y}]));
}

function colorNumber(color: string): number {
  return Number.parseInt(color.slice(1), 16);
}

const DIPLOMACY_BORDERS_LABEL = "galaxy-diplomacy-borders";

function drawInfluenceFields(
  layer: Container,
  positions: readonly PositionedNode[],
  options: GalaxySceneOptions
): void {
  const cells = buildInfluenceCells(
    positions.map((position) => ({
      systemId: position.node.system.id,
      x: position.x,
      y: position.y
    })),
    { width: options.width, height: options.height, margin: 96 }
  );
  const fields = new Container();
  const uniformFields = new Graphics();
  const diplomacyBorders = new Container();
  diplomacyBorders.label = DIPLOMACY_BORDERS_LABEL;

  for (const cell of cells) {
    const view = options.modeViews.get(cell.systemId);
    if (!view || cell.points.length < 3) continue;
    const fillColor = view.mode === "resources" ? 0x426775 : colorNumber(view.color);
    const radialBands = influenceRadialBands(view);
    if (radialBands.length > 0) {
      const center = positions.find((position) => position.node.system.id === cell.systemId);
      if (!center) continue;
      const radius = Math.max(...cell.points.map(([x, y]) => Math.hypot(x - center.x, y - center.y)));
      const mask = new Graphics()
        .poly(cell.points.map(([x, y]) => ({ x, y })), true)
        .fill({ color: 0xffffff });
      const radialField = new Graphics();
      for (const band of radialBands) {
        if (band.alpha <= 0) continue;
        radialField
          .circle(center.x, center.y, radius * band.radiusRatio)
          .fill({ color: fillColor, alpha: band.alpha });
      }
      radialField.mask = mask;
      const clippedField = new Container();
      clippedField.addChild(mask, radialField);
      fields.addChild(clippedField);

      const border = new Graphics()
        .poly(cell.points.map(([x, y]) => ({ x, y })), true)
        .stroke({ color: fillColor, width: 1, alpha: 1 });
      diplomacyBorders.addChild(border);
      continue;
    }

    const uniformAlpha = influenceUniformAlpha(view);
    if (uniformAlpha === 0) continue;
    uniformFields
      .poly(cell.points.map(([x, y]) => ({ x, y })), true)
      .fill({ color: fillColor, alpha: uniformAlpha })
      .stroke({
        color: 0x8cb2bf,
        width: 1,
        alpha: influenceBorderAlpha(view, options.camera.zoom)
      });
  }

  fields.addChild(uniformFields);
  diplomacyBorders.alpha = diplomacyBorderAlphaAtZoom(options.camera.zoom);
  layer.addChild(fields, diplomacyBorders);
}

export function updateGalaxyInfluenceZoom(layer: Container, zoom: number): void {
  const diplomacyBorders = layer.getChildByLabel(DIPLOMACY_BORDERS_LABEL);
  if (diplomacyBorders) diplomacyBorders.alpha = diplomacyBorderAlphaAtZoom(zoom);
}

function drawAttackMarker(graphics: Graphics): void {
  graphics
    .circle(0, 0, 9)
    .stroke({ width: 1.5, color: 0xff557b, alpha: 0.96 })
    .moveTo(-14, 0)
    .lineTo(-5, 0)
    .moveTo(5, 0)
    .lineTo(14, 0)
    .moveTo(0, -14)
    .lineTo(0, -5)
    .moveTo(0, 5)
    .lineTo(0, 14)
    .stroke({ width: 1.5, color: 0xff557b, alpha: 0.96 });
}

function drawDefendMarker(graphics: Graphics): void {
  graphics
    .poly([
      { x: 0, y: -11 },
      { x: 9, y: -6 },
      { x: 7, y: 6 },
      { x: 0, y: 12 },
      { x: -7, y: 6 },
      { x: -9, y: -6 }
    ], true)
    .fill({ color: 0x22cce8, alpha: 0.18 })
    .stroke({ width: 1.5, color: 0x6ee7ff, alpha: 0.96 });
}

function drawMarkers(
  layer: Container,
  positions: readonly PositionedNode[],
  options: GalaxySceneOptions
): void {
  const markers = new Container();
  for (const position of positions) {
    const marker = options.modeViews.get(position.node.system.id)?.intel?.markers;
    if (!marker?.attack && !marker?.defend) continue;

    if (marker.attack) {
      const attack = new Graphics();
      drawAttackMarker(attack);
      attack.position.set(position.x + 27, position.y - 25);
      markers.addChild(attack);
    }
    if (marker.defend) {
      const defend = new Graphics();
      drawDefendMarker(defend);
      defend.position.set(position.x - 27, position.y - 25);
      markers.addChild(defend);
    }
  }
  layer.addChild(markers);
}

function drawResourceAnchors(graphics: Graphics, accent: number, radius: number): void {
  graphics.circle(0, 0, radius).stroke({ width: 1.5, color: accent, alpha: 0.74 });
  for (let index = 0; index < 7; index += 1) {
    const angle = -Math.PI / 2 + index / 7 * Math.PI * 2;
    graphics
      .circle(Math.cos(angle) * radius, Math.sin(angle) * radius, 2.2)
      .fill({ color: accent, alpha: 0.92 });
  }
}

function drawNodes(
  layer: Container,
  positions: readonly PositionedNode[],
  options: GalaxySceneOptions
): void {
  const nodes = new Container();
  for (const position of positions) {
    const selected = position.node.system.id === options.selectedSystemId;
    const view = options.modeViews.get(position.node.system.id);
    if (!view) continue;

    const accent = colorNumber(view.color);
    const radius = selected ? 26 : 20;
    const node = new Graphics();

    for (let glow = 3; glow >= 1; glow -= 1) {
      node.circle(0, 0, radius + glow * 9).fill({
        color: accent,
        alpha: (selected ? 0.04 : 0.025) * glow
      });
    }
    node
      .circle(0, 0, selected ? 13 : 9)
      .fill({ color: selected ? 0xeefaff : 0x77cbe5, alpha: selected ? 1 : 0.94 });

    if (view.mode === "resources") {
      drawResourceAnchors(node, accent, radius);
    } else {
      node.circle(0, 0, radius).stroke({
        width: selected ? 3 : 2,
        color: accent,
        alpha: 0.92
      });
    }

    if (selected) {
      node.circle(0, 0, radius + 6).stroke({ width: 1, color: 0xeefaff, alpha: 0.72 });
    }
    node.alpha = selected ? Math.max(0.68, view.opacity) : view.opacity;
    node.position.set(position.x, position.y);
    node.eventMode = "static";
    node.cursor = "pointer";
    node.hitArea = {
      contains: (x: number, y: number) => Math.hypot(x, y) <= position.node.hitRadius
    };
    node.on("pointertap", () => options.onActivate(position.node.system.id));
    nodes.addChild(node);
  }
  layer.addChild(nodes);
}

export function renderGalaxyScene(
  parent: Container,
  model: GalaxySceneModel,
  options: GalaxySceneOptions
): Container {
  const layer = new Container();
  parent.addChild(layer);
  applySpatialCamera(layer, options.camera, options);

  const pixelPositions = galaxyNodePixelPositions(model, options.width, options.height);
  const positions: PositionedNode[] = model.nodes.map((node) => {
    const position = pixelPositions.get(node.system.id)!;
    return { node, ...position };
  });

  drawInfluenceFields(layer, positions, options);
  drawMarkers(layer, positions, options);
  drawNodes(layer, positions, options);
  return layer;
}
