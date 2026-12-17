/**
 * What the World Partition panel's map and the scene view's partition debug views draw (ADR 0786 §1.8, T26), from a
 * build's manifest: each cell's square in the grid (x, z), its bytes, layers and, while playing, its streaming state;
 * HLOD proxies' squares by layer; the scene nodes a cell holds (a click on the map selects them); and the scene view's
 * lines (cell borders coloured by state or content, HLOD borders coloured by layer). Pure; colours are theme tokens'
 * names here and become numbers in the overlay. Internal to the editor.
 */
import { pathKey } from "../document";
import { cellLevel, cellSquare, levelCellSize, parseCellKey } from "../../engine/scene/partition/grid";
import { CellStateCode, type PartitionManifest } from "../../engine/scene/partition/types";
import type { Classification } from "../../engine/scene/partition/classify";
import type { ResolvedScene } from "../../engine/scene/resolvedScene";

/** How the map and the scene view colour cells. */
export type PartitionColouring = "content" | "state" | "hlod";

/** The scene view's partition debug view (the Partition toolbar popover). */
export type PartitionDebugView = "none" | "cells" | "hlod";

/** A streaming state's name on the map (`CellStateCode` folded as `stateAt` folds it). */
export type CellStateName = "unloaded" | "loading" | "loaded" | "active";

/** One cell on the map. */
export interface MapCell {
  readonly index: number;
  readonly key: string;
  readonly level: number;
  /** Its grid square, metres: min x, min z, max x, max z. */
  readonly square: readonly [number, number, number, number];
  /** Compressed bytes in the archive. */
  readonly bytes: number;
  readonly layers: readonly string[];
}

/** One HLOD proxy on the map. */
export interface MapHlod {
  readonly index: number;
  readonly key: string;
  readonly layer: number;
  readonly square: readonly [number, number, number, number];
}

/** The map of a build. */
export interface PartitionMap {
  readonly cells: readonly MapCell[];
  readonly hlod: readonly MapHlod[];
  /** Everything's extent: min x, min z, max x, max z (a cell's square at least). */
  readonly extent: readonly [number, number, number, number];
  /** The largest cell's bytes (content colouring's scale). */
  readonly maxBytes: number;
}

/** The map of `manifest`'s cells and HLOD proxies. */
export function partitionMap(manifest: PartitionManifest): PartitionMap {
  const s = manifest.settings;
  const box = new Float64Array(6);
  const cells = manifest.cells.map((c, index): MapCell => {
    const key = parseCellKey(c.key);
    cellSquare(s, key, box);
    return { index, key: c.key, level: cellLevel(key), square: [box[0]!, box[2]!, box[3]!, box[5]!], bytes: c.length, layers: c.layers.map((l) => manifest.layers[l] || "default") };
  });
  const hlod = manifest.hlodCells.map((h, index): MapHlod => ({ index, key: h.key, layer: h.layer, square: [h.bounds[0], h.bounds[2], h.bounds[3], h.bounds[5]] }));
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const q of [...cells.map((c) => c.square), ...hlod.map((h) => h.square)]) {
    x0 = Math.min(x0, q[0]);
    z0 = Math.min(z0, q[1]);
    x1 = Math.max(x1, q[2]);
    z1 = Math.max(z1, q[3]);
  }
  if (x0 > x1) [x0, z0, x1, z1] = [0, 0, s.cellSize, s.cellSize];
  return { cells, hlod, extent: [x0, z0, x1, z1], maxBytes: cells.reduce((m, c) => Math.max(m, c.bytes), 0) };
}

/** A state code's name on the map. */
export function stateName(code: number): CellStateName {
  return code === CellStateCode.UNLOADED ? "unloaded" : code === CellStateCode.LOADING ? "loading" : code === CellStateCode.ACTIVE ? "active" : "loaded";
}

/** The theme token a cell's state draws in (scene view lines and the map). */
export const STATE_TOKENS: Readonly<Record<CellStateName, "faint" | "warning" | "accent" | "success">> = { unloaded: "faint", loading: "warning", loaded: "accent", active: "success" };

/** HLOD layers' tokens, fine to coarse (cycled). */
export const HLOD_TOKENS = ["accent2", "link", "warning", "danger"] as const;

/** The scene node keys (selection keys) of a cell's content: its static nodes and its actor groups' members. */
export function cellNodeKeys(classification: Classification, scene: ResolvedScene, cellKey: string): string[] {
  const key = parseCellKey(cellKey);
  const content = classification.cells.find((c) => c.key === key);
  if (!content) return [];
  const nodes = [...content.statics, ...content.groups.flatMap((g) => classification.groups[g]!.roots)];
  return nodes.sort((a, b) => a - b).map((i) => pathKey(scene.nodes[i]!.path));
}

/** A line in the scene view: a closed square at height `y`, in a colour token. */
export interface PartitionLine {
  readonly points: [number, number, number][];
  readonly token: string;
}

/**
 * The scene view's lines for `view`: cell borders (coloured by state while `states` gives them, else by level) or
 * HLOD borders by layer, each square at its content's floor (`bounds` min y) and inset a little so neighbours' borders
 * don't overlap.
 */
export function partitionLines(manifest: PartitionManifest, view: PartitionDebugView, states: ((cell: number) => number) | null): PartitionLine[] {
  if (view === "none") return [];
  const square = (q: readonly [number, number, number, number], y: number, inset: number): [number, number, number][] => [
    [q[0] + inset, y, q[1] + inset],
    [q[2] - inset, y, q[1] + inset],
    [q[2] - inset, y, q[3] - inset],
    [q[0] + inset, y, q[3] - inset],
  ];
  const map = partitionMap(manifest);
  if (view === "hlod") return map.hlod.map((h) => ({ points: square(h.square, manifest.hlodCells[h.index]!.bounds[1], 0.5 + h.layer), token: HLOD_TOKENS[h.layer % HLOD_TOKENS.length]! }));
  return map.cells.map((c) => {
    const inset = Math.min(1 + c.level, levelCellSize(manifest.settings, c.level) / 8);
    const token = states ? STATE_TOKENS[stateName(states(c.index))] : c.level === 0 ? "accent" : "accent2";
    return { points: square(c.square, manifest.cells[c.index]!.bounds[1], inset), token };
  });
}
