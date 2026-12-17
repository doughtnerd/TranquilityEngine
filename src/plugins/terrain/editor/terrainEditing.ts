// Sculpting and painting a terrain in the editor (ADR 0689 §2), without UI: brush strokes on a loaded terrain's CPU
// heights and splat weights (which the drawing and the TerrainCollider follow through their versions), their undo
// history, writing the pngs and the asset back through the project, importing a heightmap, and welding a terrain tile's
// seams with its neighbours before its heights are written (ADR 0786 §1.9).
//
// Strokes edit the terrain's shared data in place (every World showing the asset sees them at once). Each stroke is
// one undo step holding the rectangle it changed, before and after. The history is its own (the scene's command stack
// holds text files only): the scene view takes it while the terrain tool is active, the Terrain card while focused.
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { normalizeAssetPath } from "../../../engine/scene/Assets";
import { paintLayer, sculpt, unionRect, type DirtyRect, type SculptTool } from "../runtime/brushes";
import { formatTerrain, type TerrainSettings } from "../runtime/format";
import { heightsFromImage, heightsFromRaw, localHeightAt, type Heightmap } from "../runtime/heightmap";
import { decodePng, encodePng } from "../../../engine/core/png";
import type { TerrainData } from "../runtime/terrainData";
import { adoptTerrainFiles } from "../runtime/terrainLoading";
import { TileSide } from "../runtime/quadtree";
import { weldTileSeams, type TileKey } from "../runtime/tiles";

/** The terrain tools: the five sculpt tools and Paint. */
export type TerrainTool = SculptTool | "paint";

export const TERRAIN_TOOLS: readonly { readonly id: TerrainTool; readonly label: string; readonly hint: string }[] = [
  { id: "raise", label: "Raise", hint: "Raise the ground under the brush (Shift: lower)" },
  { id: "lower", label: "Lower", hint: "Lower the ground under the brush" },
  { id: "smooth", label: "Smooth", hint: "Even out bumps under the brush" },
  { id: "flatten", label: "Flatten", hint: "Pull the ground to the height where the stroke started" },
  { id: "setHeight", label: "Set height", hint: "Pull the ground to the target height" },
  { id: "paint", label: "Paint", hint: "Paint the chosen layer under the brush" },
];

/** The brush as the user sets it. */
export interface TerrainBrushSettings {
  readonly tool: TerrainTool;
  /** Radius in metres. */
  readonly radius: number;
  /** 0–1. */
  readonly strength: number;
  /** 0 (hard edge) to 1 (soft all the way in). */
  readonly falloff: number;
  /** The layer Paint paints. */
  readonly layer: number;
  /** Set height's target, in metres above the terrain's base. */
  readonly target: number;
}

export const DEFAULT_TERRAIN_BRUSH: TerrainBrushSettings = { tool: "raise", radius: 10, strength: 0.5, falloff: 0.5, layer: 0, target: 10 };

/** One undo step: the rectangle a stroke (or an import) changed, before and after. */
export interface TerrainEdit {
  readonly label: string;
  readonly path: string;
  readonly data: TerrainData;
  readonly heights?: { readonly rect: DirtyRect; readonly before: Uint16Array; readonly after: Uint16Array };
  readonly splat?: { readonly rect: DirtyRect; readonly before: readonly Uint8Array[]; readonly after: readonly Uint8Array[] };
  /** A whole new heightmap (an import, maybe at another resolution). */
  readonly replaced?: { readonly before: Heightmap; readonly after: Heightmap };
}

const copyRect = <A extends Uint16Array | Uint8Array>(src: ArrayLike<number>, n: number, r: DirtyRect, channels: number, out: A): A => {
  const w = (r.x1 - r.x0 + 1) * channels;
  for (let z = r.z0; z <= r.z1; z++) for (let k = 0; k < w; k++) out[(z - r.z0) * w + k] = src[(z * n + r.x0) * channels + k]!;
  return out;
};
const pasteRect = (dst: Uint16Array | Uint8Array, n: number, r: DirtyRect, channels: number, src: ArrayLike<number>) => {
  const w = (r.x1 - r.x0 + 1) * channels;
  for (let z = r.z0; z <= r.z1; z++) for (let k = 0; k < w; k++) dst[(z * n + r.x0) * channels + k] = src[(z - r.z0) * w + k]!;
};
const rectSize = (r: DirtyRect) => (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1);

/**
 * One stroke of a brush on a terrain: dabs along the pointer's path, each changing the data in place and telling it
 * so. `finish` gives the undo step.
 */
export class TerrainStroke {
  private readonly heightsBefore: Uint16Array | null;
  private readonly splatBefore: Uint8Array[] | null;
  private rect: DirtyRect | null = null;
  private last: [number, number] | null = null;
  private flattenTo: number | null = null;

  constructor(
    readonly path: string,
    readonly data: TerrainData,
    private readonly brush: TerrainBrushSettings,
    /** The sculpt tool to use instead of the brush's (Shift held on Raise lowers). */
    private readonly tool: TerrainTool = brush.tool,
  ) {
    this.heightsBefore = tool === "paint" ? null : data.heights.data.slice();
    this.splatBefore = tool === "paint" ? data.splat.maps.map((m) => m.slice()) : null;
  }

  /** The brush's centre moved to local (x, z) metres: dab along the way, a quarter of the radius apart. */
  moveTo(x: number, z: number): boolean {
    const last = this.last;
    this.last = [x, z];
    if (!last) return this.dab(x, z);
    const spacing = Math.max(this.brush.radius * 0.25, 1e-3);
    const steps = Math.min(Math.ceil(Math.hypot(x - last[0], z - last[1]) / spacing), 256);
    let changed = false;
    for (let i = 1; i <= steps; i++) changed = this.dab(last[0] + ((x - last[0]) * i) / steps, last[1] + ((z - last[1]) * i) / steps) || changed;
    return changed;
  }

  /** One dab at local (x, z) metres. */
  dab(x: number, z: number): boolean {
    const d = this.data, s = d.settings;
    const n = d.heights.resolution;
    const gx = (x / s.size[0]) * (n - 1), gz = (z / s.size[1]) * (n - 1);
    const metresPerSample = Math.max(s.size[0], s.size[1]) / (n - 1);
    const brush = { radius: Math.max(this.brush.radius / metresPerSample, 0.5), strength: this.brush.strength, falloff: this.brush.falloff };
    let rect: DirtyRect | null;
    if (this.tool === "paint") {
      rect = paintLayer(d.splat, Math.min(Math.max(Math.round(this.brush.layer), 0), s.layers.length - 1), gx, gz, brush);
      if (rect) d.splatChanged(rect);
    } else {
      let target = 0;
      if (this.tool === "flatten") target = this.flattenTo ??= localHeightAt(d.heights, s.size[0], s.size[1], 1, x, z);
      else if (this.tool === "setHeight") target = s.height > 0 ? this.brush.target / s.height : 0;
      rect = sculpt(d.heights, this.tool, gx, gz, brush, target);
      if (rect) d.heightsChanged(rect);
    }
    this.rect = unionRect(this.rect, rect);
    return rect !== null;
  }

  /** Put everything back as it was before the stroke (a cancelled drag). */
  revert(): void {
    const edit = this.finish();
    if (edit) applyEdit(edit, "before");
  }

  /** The stroke's undo step, or null if it changed nothing. */
  finish(): TerrainEdit | null {
    const r = this.rect, d = this.data;
    if (!r) return null;
    const label = TERRAIN_TOOLS.find((t) => t.id === this.tool)?.label ?? "Sculpt";
    if (this.splatBefore) {
      const n = d.splat.resolution;
      const before = this.splatBefore.map((m) => copyRect(m, n, r, 4, new Uint8Array(rectSize(r) * 4)));
      const after = d.splat.maps.map((m) => copyRect(m, n, r, 4, new Uint8Array(rectSize(r) * 4)));
      return { label: `Paint terrain`, path: this.path, data: d, splat: { rect: r, before, after } };
    }
    const n = d.heights.resolution;
    const before = copyRect(this.heightsBefore!, n, r, 1, new Uint16Array(rectSize(r)));
    const after = copyRect(d.heights.data, n, r, 1, new Uint16Array(rectSize(r)));
    return { label: `${label} terrain`, path: this.path, data: d, heights: { rect: r, before, after } };
  }
}

/** Put an edit's `side` into its terrain's data. */
export function applyEdit(edit: TerrainEdit, side: "before" | "after"): void {
  const d = edit.data;
  if (edit.replaced) d.replaceHeights(copyMap(edit.replaced[side]));
  if (edit.heights) {
    if (d.heights.resolution - 1 >= edit.heights.rect.x1) {
      pasteRect(d.heights.data, d.heights.resolution, edit.heights.rect, 1, edit.heights[side]);
      d.heightsChanged(edit.heights.rect);
    }
  }
  if (edit.splat) {
    const n = d.splat.resolution;
    edit.splat[side].forEach((src, m) => d.splat.maps[m] && pasteRect(d.splat.maps[m]!, n, edit.splat!.rect, 4, src));
    d.splatChanged(edit.splat.rect);
  }
}

const copyMap = (m: Heightmap): Heightmap => ({ resolution: m.resolution, data: m.data.slice() });

/** The most strokes the history keeps. */
export const TERRAIN_HISTORY_LIMIT = 100;

/**
 * Every terrain's strokes, one linear history (an `UndoHistory`, ADR 0145). `changed` hears each step it makes, undoes
 * or redoes (the editor writes the terrain's files then).
 */
export class TerrainHistory {
  readonly name = "Terrain";
  private readonly steps = signal<readonly TerrainEdit[]>([]);
  private readonly at = signal(0);
  private readonly undoable: ReadonlySignal<TerrainEdit | null> = computed(() => this.steps.value[this.at.value - 1] ?? null);
  private readonly redoable: ReadonlySignal<TerrainEdit | null> = computed(() => this.steps.value[this.at.value] ?? null);

  constructor(private readonly changed: (edit: TerrainEdit) => void) {}

  get canUndo(): boolean {
    return this.undoable.value !== null;
  }
  get canRedo(): boolean {
    return this.redoable.value !== null;
  }
  get undoLabel(): string | null {
    return this.undoable.value?.label ?? null;
  }
  get redoLabel(): string | null {
    return this.redoable.value?.label ?? null;
  }

  /** A step that is already applied (a finished stroke). Drops what could be redone. */
  push(edit: TerrainEdit): void {
    const kept = this.steps.peek().slice(0, this.at.peek());
    kept.push(edit);
    if (kept.length > TERRAIN_HISTORY_LIMIT) kept.splice(0, kept.length - TERRAIN_HISTORY_LIMIT);
    this.steps.value = kept;
    this.at.value = kept.length;
    this.changed(edit);
  }

  undo(): void {
    const edit = this.undoable.peek();
    if (!edit) return;
    applyEdit(edit, "before");
    this.at.value--;
    this.changed(edit);
  }

  redo(): void {
    const edit = this.redoable.peek();
    if (!edit) return;
    applyEdit(edit, "after");
    this.at.value++;
    this.changed(edit);
  }

  /** Forget the steps of a terrain whose data was replaced by a reload. */
  forget(data: TerrainData): void {
    const steps = this.steps.peek();
    if (!steps.some((s) => s.data === data)) return;
    const before = steps.slice(0, this.at.peek()).filter((s) => s.data !== data).length;
    this.steps.value = steps.filter((s) => s.data !== data);
    this.at.value = before;
  }
}

/** What saving a terrain needs of the project (`EditorProject`). */
export interface TerrainFiles {
  readonly canSave: boolean;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  writeFile(path: string, text: string): Promise<void>;
}

/** The file a terrain's heightmap or splat map `m` saves to: the one its asset names, else one beside the asset. */
export function terrainFilePath(path: string, settings: TerrainSettings, which: "heightmap" | number): string {
  const ref = which === "heightmap" ? settings.heightmap : (settings.splat[which] ?? "");
  if (ref) {
    const p = normalizeAssetPath(ref);
    if (/\.png$/i.test(p)) return p;
  }
  const stem = path.replace(/\.terrain\.json$/i, "");
  return which === "heightmap" ? `${stem}.height.png` : `${stem}.splat${which}.png`;
}

/**
 * Write the terrain at `path`'s heights and/or splat maps as pngs (16-bit grey; RGBA), and the asset itself when it
 * didn't name them yet. The loaded data stays as it is (`adoptTerrainFiles`).
 */
export async function saveTerrain(files: TerrainFiles, path: string, data: TerrainData, what: { heights: boolean; splat: boolean }): Promise<void> {
  if (!files.canSave) throw new Error("Read-only: open a project folder to save terrain edits.");
  const settings: TerrainSettings = { ...data.settings, splat: [...data.settings.splat] };
  let named = false;
  if (what.heights) {
    const file = terrainFilePath(path, settings, "heightmap");
    const h = data.heights;
    await files.writeBinary(file, await encodePng({ width: h.resolution, height: h.resolution, channels: 1, depth: 16, data: h.data }));
    if (normalizeAssetPath(settings.heightmap || "") !== file) {
      settings.heightmap = `asset:${file}`;
      named = true;
    }
  }
  if (what.splat) {
    const s = data.splat;
    for (let m = 0; m < s.maps.length; m++) {
      const file = terrainFilePath(path, settings, m);
      await files.writeBinary(file, await encodePng({ width: s.resolution, height: s.resolution, channels: 4, depth: 8, data: s.maps[m]! }));
      if (normalizeAssetPath(settings.splat[m] || "") !== file) {
        settings.splat[m] = `asset:${file}`;
        named = true;
      }
    }
  }
  if (named) await files.writeFile(path, formatTerrain(settings));
  adoptTerrainFiles(path, data);
}

/** A heightmap from an imported file: a png (16-bit grey best; any png's first channel) or a .raw/.r16 of 16-bit little-endian samples. */
export async function importHeightmap(name: string, bytes: Uint8Array): Promise<Heightmap> {
  if (/\.png$/i.test(name) || (bytes[0] === 0x89 && bytes[1] === 0x50)) {
    const image = await decodePng(bytes);
    return heightsFromImage(image.width, image.height, image.channels, image.depth, image.data);
  }
  return heightsFromRaw(bytes);
}

/** Replace a terrain's heights with an imported heightmap, as one undo step. */
export function importEdit(path: string, data: TerrainData, map: Heightmap): TerrainEdit {
  const edit: TerrainEdit = { label: "Import heightmap", path, data, replaced: { before: copyMap(data.heights), after: copyMap(map) } };
  applyEdit(edit, "after");
  return edit;
}

/** A loaded terrain tile (ADR 0786 §1.9): its grid key (`Terrain.tile`), its asset and its data. */
export interface TerrainTile {
  readonly key: TileKey;
  readonly path: string;
  readonly data: TerrainData;
}

/** The sides of a tile and the key step to the neighbour on each (`TileSide` order). */
const SIDES: readonly (readonly [TileSide, number, number])[] = [
  [TileSide.NegX, -1, 0],
  [TileSide.PosX, 1, 0],
  [TileSide.NegZ, 0, -1],
  [TileSide.PosZ, 0, 1],
];

/** A tile's edge on `side` as a dirty rectangle of its samples. */
function edgeRect(n: number, side: TileSide): DirtyRect {
  const last = n - 1;
  if (side === TileSide.NegX) return { x0: 0, z0: 0, x1: 0, z1: last };
  if (side === TileSide.PosX) return { x0: last, z0: 0, x1: last, z1: last };
  if (side === TileSide.NegZ) return { x0: 0, z0: 0, x1: last, z1: 0 };
  return { x0: 0, z0: last, x1: last, z1: last };
}

const OPPOSITE: Record<TileSide, TileSide> = { [TileSide.NegX]: TileSide.PosX, [TileSide.PosX]: TileSide.NegX, [TileSide.NegZ]: TileSide.PosZ, [TileSide.PosZ]: TileSide.NegZ };

/**
 * Welds terrain `path`'s seams with its loaded neighbours among `tiles` (ADR 0786 §1.9) before its heights are written:
 * along each shared edge both tiles take the same samples, the mean after an import (`keep` "both": two tiles made
 * apart) or the edited tile's own after strokes (`keep` "edited": the edit moves the seam the whole way). A neighbour of
 * another resolution is left alone (`tileProblems` reports it). Tells both tiles' data what changed; returns the
 * neighbours whose heights changed, whose files must be written too. Nothing when `path` isn't a tile in `tiles`.
 */
export function weldTerrainTile(path: string, tiles: readonly TerrainTile[], keep: "both" | "edited"): TerrainTile[] {
  const own = tiles.find((t) => t.path === path);
  if (!own) return [];
  const changed: TerrainTile[] = [];
  const n = own.data.heights.resolution;
  for (const [side, dx, dz] of SIDES) {
    const other = tiles.find((t) => t.key[0] === own.key[0] + dx && t.key[1] === own.key[1] + dz);
    if (!other || other.data === own.data || other.data.heights.resolution !== n) continue;
    if (weldTileSeams(own.data.heights, other.data.heights, side, keep === "edited" ? "a" : "both") === 0) continue;
    own.data.heightsChanged(edgeRect(n, side));
    other.data.heightsChanged(edgeRect(n, OPPOSITE[side]));
    if (!changed.includes(other)) changed.push(other);
  }
  return changed;
}
