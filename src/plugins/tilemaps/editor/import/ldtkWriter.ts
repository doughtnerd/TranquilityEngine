/**
 * The native writer for LDtk (ADR 0438, 0632): a parsed LDtk project (`ldtk.ts`) → `<folder>/<project>/<level>.prefab.json`
 * per level, `<folder>/<project>/<world>.world.prefab.json` per world instancing its levels, and
 * `<folder>/<project>.intgrid.tileset.json` for the IntGrid layers. Writes through the shared `Writer` (`nativeFiles.ts`).
 */

import { randomUuid } from "../../../../engine/core/uuid";
import type { ComponentEntry, NodeEntry } from "../../../../engine/scene/SceneLoader";
import type { TilemapLayerData } from "../../runtime/format";
import type { GridParams, GridPoint } from "../../runtime/grids";
import { TILESET_FORMAT, TILESET_SUFFIX, parseTileset, type TileDef } from "../../runtime/tileset";
import type { ImportCell, ImportEntityLayer, ImportIntGridLayer, ImportLayer, ImportLdtkProject, ImportLevel, ImportRect } from "./model";
import { type NativeImportOptions, intGridKey, type NativeImportResult, type ExistingText, join, r, fileSafe, idSafe, uniqueId, transform, prefabText, type WrittenTileset, Writer, tilesetText, encodeLayer, flagsOfCell, tilemapComponent, SHAPE_COLLIDER, mapObject, type ValueContext, jsonProps, defaultPixelsPerUnit } from "./nativeFiles";

// ---------------------------------------------------------------------------------------------------------------
// LDtk projects

/** Every IntGrid layer of a project's levels with its values, by layer name (for the import dialog's collision choices). */
export function ldtkIntGridLayers(project: ImportLdtkProject): { layer: string; values: ImportIntGridLayer["values"] }[] {
  const out = new Map<string, ImportIntGridLayer["values"]>();
  for (const world of project.worlds) for (const level of world.levels) for (const l of level.layers) if (l.kind === "intGrid" && !out.has(l.name)) out.set(l.name, l.values);
  return [...out].map(([layer, values]) => ({ layer, values }));
}

/** Write a parsed LDtk project: its tilesets, the IntGrid tileset, a prefab per level and per world. */
export function writeLdtkProject(project: ImportLdtkProject, options: NativeImportOptions, existing: ExistingText, newUuid: () => string = randomUuid): NativeImportResult {
  const w = new Writer(options, existing, newUuid, project.warnings);
  const ppu = options.pixelsPerUnit && options.pixelsPerUnit > 0 ? options.pixelsPerUnit : defaultPixelsPerUnit(project);
  const written = project.tilesets.map((ts) => (ts.tiles.length ? w.tileset(ts, w.tilesetPath(ts.name), [ts.tileWidth, ts.tileHeight], { shape: "square" }, "square") : null));
  const intGrid = ldtkIntGridTileset(project, w, ppu);
  const levelFolder = join(w.folder, fileSafe(project.name));
  const levelPath = (level: ImportLevel) => join(levelFolder, `${fileSafe(level.identifier)}.prefab.json`);

  for (const world of project.worlds) {
    for (const level of world.levels) w.add(levelPath(level), prefabText(ldtkLevel(level, ppu, w, written, intGrid, options, project)));
    // The world: an instance of each level at its world position (pixels y down → units y up, the level's bottom-left).
    const nodes: NodeEntry[] = [{ id: world.iid, name: world.identifier, components: [transform([0, 0])] }];
    let along = 0;
    for (const level of world.levels) {
      let x: number, yTop: number;
      if (world.layout === "LinearHorizontal") [x, yTop] = [along, 0];
      else if (world.layout === "LinearVertical") [x, yTop] = [0, along];
      else [x, yTop] = [level.worldX, level.worldY];
      along += world.layout === "LinearVertical" ? level.pxHeight : level.pxWidth;
      nodes.push({
        id: level.iid,
        name: level.identifier,
        parent: world.iid,
        prefab: levelPath(level),
        overrides: [{ component: "engine.Transform", field: "position", value: [r(x / ppu), r((-yTop - level.pxHeight) / ppu), 0] }],
      });
    }
    w.add(join(levelFolder, `${fileSafe(world.identifier)}.world.prefab.json`), prefabText(nodes));
  }
  return w.result();
}

/** The generated IntGrid tileset: one tile per (layer, value), no sprite, `data` naming the value. */
interface IntGridTileset {
  path: string;
  uuidOf: Map<string, string>;
  collides: Set<string>;
}

function ldtkIntGridTileset(project: ImportLdtkProject, w: Writer, ppu: number): IntGridTileset | null {
  const layers = ldtkIntGridLayers(project);
  if (!layers.length) return null;
  const path = join(w.folder, `${fileSafe(project.name)}.intgrid${TILESET_SUFFIX}`);
  // Re-import keeps each value's uuid and id (matched by layer and value).
  const prev = new Map<string, TileDef>();
  const text = w.existing(path);
  if (text !== null) {
    try {
      for (const t of parseTileset(JSON.parse(text), path).tileset.tiles) {
        const d = t.data;
        if (d && typeof d.intGrid === "number" && typeof d.layer === "string") prev.set(intGridKey(d.layer, d.intGrid), t);
      }
    } catch (err) {
      w.warn(`${path} couldn't be read (${(err as Error).message}); its tiles get new uuids.`);
    }
  }
  const uuidOf = new Map<string, string>();
  const collides = new Set<string>();
  const used = new Set([...prev.values()].map((t) => t.id));
  let next = 1;
  const tiles: TileDef[] = [];
  for (const { layer, values } of layers) {
    for (const v of values) {
      const key = intGridKey(layer, v.value);
      const old = prev.get(key);
      let id = old?.id;
      if (id === undefined) {
        while (used.has(next)) next++;
        id = next;
        used.add(id);
      }
      const uuid = old?.uuid ?? w.newUuid();
      uuidOf.set(key, uuid);
      const collision = w.options.intGridCollision?.[key] ?? "none";
      if (collision !== "none") collides.add(key);
      tiles.push({ id, uuid, ...(v.identifier ? { name: v.identifier } : {}), sprite: "", collision, data: { intGrid: v.value, name: v.identifier, layer } });
    }
  }
  tiles.sort((a, b) => a.id - b.id);
  const grid = project.worlds.flatMap((x) => x.levels)[0]?.grid.tileWidth ?? ppu;
  w.add(path, tilesetText({ format: TILESET_FORMAT, tileSize: [grid, grid], terrains: [], tiles, previewGrid: "square" }));
  return { path, uuidOf, collides };
}

/** An LDtk level → its prefab's nodes. */
function ldtkLevel(level: ImportLevel, ppu: number, w: Writer, written: (WrittenTileset | null)[], intGrid: IntGridTileset | null, options: NativeImportOptions, project: ImportLdtkProject): NodeEntry[] {
  const pxH = level.pxHeight;
  const rootId = level.iid;
  const nodes: NodeEntry[] = [];
  // Points of a layer (pixels from the level's top-left, y down) in the level's local units.
  const local = (layer: ImportLayer, px: number, py: number): GridPoint => [(px + layer.offset[0]) / ppu, (pxH - (py + layer.offset[1])) / ppu];
  const tileOf = (tilesetIndex: number, rect: ImportRect): unknown => {
    const ts = written[tilesetIndex];
    const tile = ts?.source.tiles.find((t) => t.rect.x === rect.x && t.rect.y === rect.y && t.rect.w === rect.w && t.rect.h === rect.h);
    const sprite = tile ? ts!.spriteOf.get(tile.index) : undefined;
    if (sprite) return sprite;
    const image = project.tilesets[tilesetIndex]?.image;
    return image ? { image: image.path, rect: [rect.x, rect.y, rect.w, rect.h] } : null;
  };
  const levelCtx: ValueContext = { object: () => null, point: (cx, cy) => [cx, cy], tile: tileOf };
  const rootComponents: ComponentEntry[] = [transform([0, 0])];
  if (Object.keys(level.fields).length) rootComponents.push(mapObject("", jsonProps(level.fields, levelCtx)));
  nodes.push({ id: rootId, name: level.identifier, components: rootComponents });

  // Tile layers grouped by tileset and cell size (a Tilemap has one of each); IntGrid layers on their own Tilemaps.
  const groups = new Map<string, { tileset: WrittenTileset; cw: number; ch: number; layers: TilemapLayerData[]; collides: boolean }>();
  level.layers.forEach((layer, order) => {
    if (layer.kind === "tiles") {
      const byTs = new Map<number, ImportCell[]>();
      for (const c of layer.cells) {
        let g = byTs.get(c.tilesetIndex);
        if (!g) byTs.set(c.tilesetIndex, (g = []));
        g.push(c);
      }
      for (const [ti, cells] of byTs) {
        const ts = written[ti];
        if (!ts) {
          w.warn(`Level "${level.identifier}", layer "${layer.name}": its tileset has no tiles; ${cells.length} cell(s) skipped.`);
          continue;
        }
        const key = `${ti}|${layer.cellWidth}x${layer.cellHeight}`;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { tileset: ts, cw: layer.cellWidth, ch: layer.cellHeight, layers: [], collides: false }));
        const myco = cells.flatMap((c) => {
          const uuid = ts.uuidOf.get(c.tileIndex);
          if (!uuid) return [];
          if (ts.collides.has(c.tileIndex)) g!.collides = true;
          return [{ x: c.x, y: layer.height - 1 - c.y, uuid, flags: flagsOfCell(c) }];
        });
        g.layers.push(encodeLayer(layer.name, { ...layer, offset: [layer.offset[0] / ppu, (-layer.offset[1] + pxH - layer.height * layer.cellHeight) / ppu] }, order, myco));
      }
    } else if (layer.kind === "intGrid" && intGrid) {
      const cells = layer.cells.flatMap((c) => {
        const uuid = intGrid.uuidOf.get(intGridKey(layer.name, c.value));
        return uuid ? [{ x: c.x, y: layer.height - 1 - c.y, uuid, flags: 0 }] : [];
      });
      const collides = layer.values.some((v) => intGrid.collides.has(intGridKey(layer.name, v.value)));
      const data = encodeLayer(layer.name, { ...layer, visible: false, offset: [layer.offset[0] / ppu, (-layer.offset[1] + pxH - layer.height * layer.cellHeight) / ppu] }, order, cells);
      const grid: GridParams = { shape: "square", cellSize: { x: layer.cellWidth / ppu, y: layer.cellHeight / ppu } };
      const components: ComponentEntry[] = [transform([0, 0]), tilemapComponent(intGrid.path, grid, [data])];
      if (collides) components.push(SHAPE_COLLIDER);
      nodes.push({ id: `${layer.id}-intgrid`, name: `${layer.name} (IntGrid)`, parent: rootId, components });
    } else if (layer.kind === "entities" && options.objectsAsNodes !== false) {
      nodes.push(...ldtkEntityLayer(layer, rootId, ppu, local, tileOf, options, w));
    }
  });
  const sizes = new Map<number, Set<string>>();
  for (const g of groups.values()) {
    const ti = written.indexOf(g.tileset);
    let s = sizes.get(ti);
    if (!s) sizes.set(ti, (s = new Set()));
    s.add(`${g.cw}x${g.ch}`);
  }
  for (const g of groups.values()) {
    const ti = written.indexOf(g.tileset);
    const several = (sizes.get(ti)?.size ?? 0) > 1;
    const grid: GridParams = { shape: "square", cellSize: { x: g.cw / ppu, y: g.ch / ppu } };
    const components: ComponentEntry[] = [transform([0, 0]), tilemapComponent(g.tileset.path, grid, g.layers)];
    if (g.collides) components.push(SHAPE_COLLIDER);
    const suffix = several ? ` ${g.cw}x${g.ch}` : "";
    nodes.push({ id: uniqueId(`${rootId}-ts-${idSafe(g.tileset.source.name)}${several ? `-${g.cw}x${g.ch}` : ""}`, nodes), name: `${g.tileset.source.name}${suffix}`, parent: rootId, components });
  }
  return nodes;
}

/** An LDtk Entities layer → a node, with a node per entity (its iid as its id, so references find it). */
function ldtkEntityLayer(
  layer: ImportEntityLayer,
  parent: string,
  ppu: number,
  local: (layer: ImportLayer, px: number, py: number) => GridPoint,
  tileOf: (tilesetIndex: number, rect: ImportRect) => unknown,
  options: NativeImportOptions,
  w: Writer,
): NodeEntry[] {
  const out: NodeEntry[] = [{ id: layer.id, name: layer.name, parent, ...(layer.visible ? {} : { active: false }), components: [transform([0, 0])] }];
  for (const e of layer.entities) {
    const ctx: ValueContext = {
      object: () => null,
      point: (cx, cy) => local(layer, (cx + 0.5) * layer.cellWidth, (cy + 0.5) * layer.cellHeight),
      tile: tileOf,
    };
    const position = local(layer, e.x, e.y);
    const components: ComponentEntry[] = [transform(position), mapObject(e.identifier, jsonProps(e.fields, ctx))];
    // The entity's box relative to its pivot, in units (y up).
    const centre: GridPoint = [((0.5 - e.pivot[0]) * e.width) / ppu, (-(0.5 - e.pivot[1]) * e.height) / ppu];
    if (options.shapesAsTriggers && e.width > 0 && e.height > 0) {
      components.push({ type: "engine.BoxCollider2D", data: { size: [r(e.width / ppu), r(e.height / ppu)], center: [r(centre[0]), r(centre[1])], isTrigger: true } });
    }
    out.push({ id: e.iid, name: e.identifier, parent: layer.id, components });
    if (e.tile) {
      const sprite = tileOf(e.tile.tilesetIndex, e.tile);
      if (typeof sprite === "string") {
        out.push({ id: `${e.iid}-sprite`, name: "Sprite", parent: e.iid, components: [transform(centre), { type: "engine.SpriteRenderer", data: { sprite, size: [r(e.width / ppu), r(e.height / ppu)] } }] });
      } else w.warn(`Entity "${e.identifier}" (${e.iid}): its tile isn't in a written tileset; it has no sprite.`);
    }
  }
  return out;
}

