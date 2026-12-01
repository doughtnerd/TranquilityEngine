/**
 * The native writer for Tiled (ADR 0438, 0632): a parsed Tiled map (`tiled.ts`) → `<folder>/<map>.prefab.json`, one
 * Tilemap child per tileset the map's tile layers use, every layer's order in layer its place in Tiled's stack, object
 * layers and image layers as nodes; and a standalone Tiled tileset → its tileset and sidecar slices. Tile cells
 * convert through `grids.ts` (`tiledCellToCell`); every other source point maps by the same flip, anchored on cell
 * (0, 0), so objects land on the tiles they sat on. Writes through the shared `Writer` (`nativeFiles.ts`).
 */

import { formatHex, parseHex } from "../../../../engine/core/colorSpace";
import { randomUuid } from "../../../../engine/core/uuid";
import type { ComponentEntry, NodeEntry } from "../../../../engine/scene/SceneLoader";
import type { TilemapLayerData } from "../../runtime/format";
import { tiledCellToCell, tileGrid, type GridParams, type GridPoint } from "../../runtime/grids";
import type { ImportCell, ImportImageLayer, ImportObject, ImportObjectLayer, ImportTiledMap, ImportTiledTilesetFile } from "./model";
import { baseName } from "./shared";
import { type NativeImportOptions, type NativeImportResult, type ExistingText, join, r, fileSafe, idSafe, shortHash, uniqueId, splitColor, transform, prefabText, ellipsePoints, previewGridOf, type WrittenTileset, Writer, encodeLayer, flagsOfCell, tilemapComponent, SHAPE_COLLIDER, mapObject, type ValueContext, jsonProps } from "./nativeFiles";

// ---------------------------------------------------------------------------------------------------------------
// Tiled maps

/** Where Tiled's pixels land in a map's local space (y up, in pixels; divide by pixels per unit for units). */
interface TiledSpace {
  /** A screen pixel of the map (y down) in local pixels. */
  screen(px: number, py: number): GridPoint;
  /** An object position (Tiled's object space: screen pixels, or on isometric maps its projected space) in local pixels. */
  object(px: number, py: number): GridPoint;
}

function tiledSpace(map: ImportTiledMap, grid: GridParams): TiledSpace {
  const { tileWidth: tw, tileHeight: th } = map.grid;
  const W = map.width, H = map.height;
  const shift0 = map.grid.staggerIndex === "even";
  // Tiled's centre of cell (0, 0) in screen pixels, and Myco's centre of the cell it converts to: the rest is a flip.
  let t0: GridPoint;
  switch (map.grid.shape) {
    case "isometric":
      t0 = [(H * tw) / 2, th / 2];
      break;
    case "staggered":
    case "hexagonal":
      t0 = map.grid.staggerAxis === "x" ? [tw / 2, th / 2 + (shift0 ? th / 2 : 0)] : [tw / 2 + (shift0 ? tw / 2 : 0), th / 2];
      break;
    default:
      t0 = [tw / 2, th / 2];
  }
  const pixelGrid = tileGrid({ ...grid, cellSize: { x: tw, y: th } });
  const [c0x, c0y] = tiledCellToCell(grid, 0, 0, W, H);
  const m0 = pixelGrid.cellToLocal(c0x, c0y);
  const screen = (px: number, py: number): GridPoint => [m0[0] + px - t0[0], m0[1] - (py - t0[1])];
  const object =
    map.grid.shape === "isometric"
      ? (px: number, py: number): GridPoint => {
          // Tiled's isometric object space: both axes in tile-height units along the map's axes.
          const a = px / th, b = py / th;
          return screen((a - b) * (tw / 2) + (H * tw) / 2, (a + b) * (th / 2));
        }
      : screen;
  return { screen, object };
}

/** Write a parsed Tiled map: its tilesets, the sidecar slices they need, and its prefab. */
export function writeTiledMap(map: ImportTiledMap, options: NativeImportOptions, existing: ExistingText, newUuid: () => string = randomUuid): NativeImportResult {
  const w = new Writer(options, existing, newUuid, map.warnings);
  const ppu = options.pixelsPerUnit && options.pixelsPerUnit > 0 ? options.pixelsPerUnit : map.grid.tileWidth;
  const grid: GridParams = { shape: map.grid.shape, cellSize: { x: map.grid.tileWidth / ppu, y: map.grid.tileHeight / ppu }, staggerAxis: map.grid.staggerAxis, staggerIndex: map.grid.staggerIndex, hexSide: map.grid.hexSide };
  const space = tiledSpace(map, grid);
  const units = (p: GridPoint): GridPoint => [p[0] / ppu, p[1] / ppu];
  const preview = previewGridOf(map.grid.shape);
  const written = map.tilesets.map((ts) => w.tileset(ts, w.tilesetPath(ts.path ? baseName(ts.path) : ts.name), [map.grid.tileWidth, map.grid.tileHeight], grid, preview));

  const h = shortHash(map.path);
  const rootId = `${h}-map`;
  const objectId = (id: string) => `${h}-o${id}`;
  const nodes: NodeEntry[] = [];
  const rootComponents: ComponentEntry[] = [transform([0, 0])];
  const ctx: ValueContext = {
    object: (id) => (id && id !== "0" ? objectId(id) : null),
    point: (cx, cy) => [cx, cy],
    tile: (_i, rect) => rect,
  };
  if (map.class || Object.keys(map.properties).length) rootComponents.push(mapObject(map.class ?? "", jsonProps(map.properties, ctx)));
  nodes.push({ id: rootId, name: map.name, components: rootComponents });

  if (map.layers.some((l) => l.parallax[0] !== 1 || l.parallax[1] !== 1) && (map.parallaxOrigin[0] !== 0 || map.parallaxOrigin[1] !== 0)) {
    w.warn(`${map.name}: the parallax origin (${map.parallaxOrigin[0]}, ${map.parallaxOrigin[1]}) isn't imported; parallax layers move about the camera's view as Myco's do.`);
  }

  // Tile layers: one Tilemap per tileset, each with every layer's cells from it.
  const byTileset = new Map<number, TilemapLayerData[]>();
  map.layers.forEach((layer, order) => {
    if (layer.kind !== "tiles") return;
    const groups = new Map<number, ImportCell[]>();
    for (const c of layer.cells) {
      let g = groups.get(c.tilesetIndex);
      if (!g) groups.set(c.tilesetIndex, (g = []));
      g.push(c);
    }
    for (const [ti, cells] of [...groups].sort((a, b) => a[0] - b[0])) {
      const ts = written[ti];
      if (!ts) continue;
      const myco = cells.flatMap((c) => {
        const uuid = ts.uuidOf.get(c.tileIndex);
        if (!uuid) return [];
        const [x, y] = tiledCellToCell(grid, c.x, c.y, map.width, map.height);
        return [{ x, y, uuid, flags: flagsOfCell(c) }];
      });
      if (myco.length < cells.length) w.warn(`Layer "${layer.name}": ${cells.length - myco.length} cell(s) name a tile tileset "${ts.source.name}" doesn't have; they were left empty.`);
      const meta = { ...layer, offset: units([layer.offset[0], -layer.offset[1]]) };
      let list = byTileset.get(ti);
      if (!list) byTileset.set(ti, (list = []));
      list.push(encodeLayer(layer.name, meta, order, myco));
    }
  });
  for (const [ti, layers] of [...byTileset].sort((a, b) => a[0] - b[0])) {
    const ts = written[ti]!;
    const collides = map.layers.some((l) => l.kind === "tiles" && l.cells.some((c) => c.tilesetIndex === ti && ts.collides.has(c.tileIndex)));
    const components: ComponentEntry[] = [transform([0, 0]), tilemapComponent(ts.path, grid, layers)];
    if (collides) components.push(SHAPE_COLLIDER);
    nodes.push({ id: uniqueId(`${h}-ts-${idSafe(ts.source.path ?? ts.source.name)}`, nodes), name: ts.source.name, parent: rootId, components });
  }

  // Object layers and image layers, as nodes.
  map.layers.forEach((layer, order) => {
    if (layer.kind === "objects" && options.objectsAsNodes !== false) nodes.push(...tiledObjectLayer(layer, order, { w, h, rootId, ppu, space, ctx, written, iso: map.grid.shape === "isometric", options }));
    else if (layer.kind === "image") {
      const n = tiledImageLayer(layer, order, `${h}-l${layer.id}`, rootId, ppu, space);
      if (n) nodes.push(n);
      if (layer.repeatX || layer.repeatY) w.warn(`Image layer "${layer.name}": repeating isn't imported; the image is drawn once.`);
      if (layer.parallax[0] !== 1 || layer.parallax[1] !== 1) w.warn(`Image layer "${layer.name}": parallax isn't imported for images (only for tile layers); it moves with the map.`);
    }
  });

  w.add(join(w.folder, `${fileSafe(map.name)}.prefab.json`), prefabText(nodes));
  return w.result();
}

interface ObjectLayerContext {
  w: Writer;
  h: string;
  rootId: string;
  ppu: number;
  space: TiledSpace;
  ctx: ValueContext;
  written: WrittenTileset[];
  iso: boolean;
  options: NativeImportOptions;
}

/** A Tiled object layer → a node, with a node per object. */
function tiledObjectLayer(layer: ImportObjectLayer, order: number, c: ObjectLayerContext): NodeEntry[] {
  const { ppu, space } = c;
  const layerId = `${c.h}-l${layer.id}`;
  const layerComponents: ComponentEntry[] = [transform([layer.offset[0] / ppu, -layer.offset[1] / ppu])];
  if (layer.class || Object.keys(layer.properties).length) layerComponents.push(mapObject(layer.class ?? "", jsonProps(layer.properties, c.ctx)));
  const out: NodeEntry[] = [{ id: layerId, name: layer.name, parent: c.rootId, ...(layer.visible ? {} : { active: false }), components: layerComponents }];
  // The layer node sits at the layer's offset; objects are placed relative to the map's origin.
  const local = (px: number, py: number): GridPoint => {
    const [x, y] = space.object(px, py);
    return [x / ppu, y / ppu];
  };
  for (const o of layer.objects) {
    const origin = local(o.x, o.y);
    const angle = (-o.rotation * Math.PI) / 180;
    const components: ComponentEntry[] = [];
    let position = origin;
    const nodeAngle = c.iso ? 0 : angle;
    if (c.iso && Math.abs(o.rotation) > 1e-9) c.w.warn(`Object ${o.id}${o.name ? ` "${o.name}"` : ""}: rotation on isometric maps isn't imported.`);
    if (o.shape === "tile" && o.tile) {
      const ts = c.written[o.tile.tilesetIndex];
      const sprite = ts?.spriteOf.get(o.tile.tileIndex);
      // The sprite is drawn about its centre: bottom-left (orthogonal) or bottom-centre (isometric) origin, rotated.
      if (c.iso) position = [origin[0], origin[1] + o.height / 2 / ppu];
      else {
        const hx = o.width / 2 / ppu, hy = o.height / 2 / ppu;
        position = [origin[0] + hx * Math.cos(angle) - hy * Math.sin(angle), origin[1] + hx * Math.sin(angle) + hy * Math.cos(angle)];
      }
      if (sprite) {
        const data: Record<string, unknown> = { sprite, size: [r(o.width / ppu), r(o.height / ppu)], orderInLayer: order };
        if (o.tile.flipX) data.flipX = true;
        if (o.tile.flipY) data.flipY = true;
        components.push({ type: "engine.SpriteRenderer", data });
        if (o.tile.flipDiagonal) c.w.warn(`Object ${o.id}: its tile's diagonal flip isn't imported.`);
      } else c.w.warn(`Object ${o.id}${o.name ? ` "${o.name}"` : ""}: its tile isn't in a written tileset; it has no sprite.`);
    }
    if (c.options.shapesAsTriggers) {
      const collider = c.iso ? isoCollider(o, origin, local) : objectCollider(o, ppu);
      if (collider) components.push(collider);
    }
    components.unshift(transform(position, nodeAngle));
    components.push(mapObject(o.class, jsonProps(o.properties, c.ctx)));
    out.push({ id: `${c.h}-o${o.id}`, name: o.name || o.class || `Object ${o.id}`, parent: layerId, ...(o.visible ? {} : { active: false }), components });
  }
  return out;
}

/** A trigger collider for an object on a non-isometric map, in the node's frame (origin at the object's, y up). */
function objectCollider(o: ImportObject, ppu: number): ComponentEntry | null {
  const w = o.width / ppu, h = o.height / ppu;
  const pts = (list: [number, number][]) => list.map(([x, y]) => [r(x / ppu), r(-y / ppu)]);
  switch (o.shape) {
    case "rect":
      return { type: "engine.BoxCollider2D", data: { size: [r(w), r(h)], center: [r(w / 2), r(-h / 2)], isTrigger: true } };
    case "ellipse":
      if (Math.abs(w - h) < 1e-9) return { type: "engine.CircleCollider2D", data: { radius: r(w / 2), center: [r(w / 2), r(-h / 2)], isTrigger: true } };
      return { type: "engine.PolygonCollider2D", data: { points: ellipsePoints(w / 2, -h / 2, w / 2, h / 2).map(([x, y]) => [r(x), r(y)]), isTrigger: true } };
    case "polygon":
      return o.points && o.points.length >= 3 ? { type: "engine.PolygonCollider2D", data: { points: pts(o.points), isTrigger: true } } : null;
    case "polyline":
      return o.points && o.points.length >= 2 ? { type: "engine.EdgeCollider2D", data: { points: pts(o.points), isTrigger: true } } : null;
    default:
      return null;
  }
}

/** A trigger collider for an object on an isometric map: its outline through the projection, relative to its origin. */
function isoCollider(o: ImportObject, origin: GridPoint, local: (px: number, py: number) => GridPoint): ComponentEntry | null {
  const rel = (px: number, py: number) => {
    const [x, y] = local(o.x + px, o.y + py);
    return [r(x - origin[0]), r(y - origin[1])];
  };
  switch (o.shape) {
    case "rect": {
      // Counter-clockwise once projected and flipped.
      const pts = [rel(0, 0), rel(0, o.height), rel(o.width, o.height), rel(o.width, 0)];
      return { type: "engine.PolygonCollider2D", data: { points: pts, isTrigger: true } };
    }
    case "ellipse":
      return { type: "engine.PolygonCollider2D", data: { points: ellipsePoints(o.width / 2, o.height / 2, o.width / 2, o.height / 2).map(([x, y]) => rel(x, y)), isTrigger: true } };
    case "polygon":
      return o.points && o.points.length >= 3 ? { type: "engine.PolygonCollider2D", data: { points: o.points.map(([x, y]) => rel(x, y)), isTrigger: true } } : null;
    case "polyline":
      return o.points && o.points.length >= 2 ? { type: "engine.EdgeCollider2D", data: { points: o.points.map(([x, y]) => rel(x, y)), isTrigger: true } } : null;
    default:
      return null;
  }
}

/** A Tiled image layer → a node with a SpriteRenderer of its image, centred where Tiled draws it. */
function tiledImageLayer(layer: ImportImageLayer, order: number, id: string, parent: string, ppu: number, space: TiledSpace): NodeEntry | null {
  if (!layer.image) return null;
  const { rgb, alpha } = splitColor(layer.tint);
  const a = layer.opacity * alpha;
  const data: Record<string, unknown> = { sprite: `asset:${layer.image.path}`, orderInLayer: order };
  let centre: GridPoint;
  if (layer.image.width && layer.image.height) {
    data.size = [r(layer.image.width / ppu), r(layer.image.height / ppu)];
    centre = space.screen(layer.offset[0] + layer.image.width / 2, layer.offset[1] + layer.image.height / 2);
  } else {
    data.pixelsPerUnit = ppu;
    centre = space.screen(layer.offset[0], layer.offset[1]);
  }
  if (rgb !== "#ffffff" || a < 1) data.color = formatHex(parseHex(rgb)!, a);
  const components: ComponentEntry[] = [transform([centre[0] / ppu, centre[1] / ppu]), { type: "engine.SpriteRenderer", data }];
  if (layer.class || Object.keys(layer.properties).length) components.push(mapObject(layer.class ?? "", jsonProps(layer.properties, { object: () => null, point: (x, y) => [x, y], tile: (_i, rr) => rr })));
  return { id, name: layer.name, parent, ...(layer.visible ? {} : { active: false }), components };
}

// ---------------------------------------------------------------------------------------------------------------
// Tiled tilesets

/** Write a standalone Tiled tileset (TSX or TSJ): the tileset and its sidecar slices. */
export function writeTiledTileset(file: ImportTiledTilesetFile, options: NativeImportOptions, existing: ExistingText, newUuid: () => string = randomUuid): NativeImportResult {
  const w = new Writer(options, existing, newUuid, file.warnings);
  const ts = file.tileset;
  const shape = ts.previewGrid === "isometric" ? "isometric" : "square";
  w.tileset(ts, w.tilesetPath(ts.path ? baseName(ts.path) : ts.name), [ts.tileWidth, ts.tileHeight], { shape }, ts.previewGrid);
  return w.result();
}

