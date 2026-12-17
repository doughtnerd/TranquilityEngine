/**
 * HLOD selection (ADR 0786 §2.1, T21): which loaded HLOD proxies draw, and their crossfade. Renderer-neutral: flat
 * arrays, no backend imports, no allocation per call. The apply half (static blocks, T14) shows each proxy's block
 * with its `opacity` as the dithered crossfade value of 0542 §4; until it exists the selection still runs and its
 * counts reach the Profiler. Internal: not public API.
 *
 * **The draw rule.** A proxy stands for the partition cells whose centre lies in its HLOD cell's square, and for the
 * proxies of the next finer layer whose centre does (its children). Evaluated coarse to fine, a proxy draws when:
 * 1. it is loaded and ready, and none of the partition cells it stands for is shown (active, its rows drawn and
 *    warmed), so a proxy never draws over live content; and
 * 2. its parent isn't drawing; and
 * 3. it can't be replaced: some of its children aren't ready. When every child is ready the children draw instead,
 *    which makes the drawn layer the finest whose proxies are loaded (each layer loads within its own `loadRange`), and
 *    an area whose finer proxies are still loading keeps its coarser one: a late cell shows as a proxy, never a hole.
 * This is Unreal's rule as the ADR states it ("draws when none of its cells is active and its parent layer's cell isn't
 * drawing instead; the finest HLOD whose own cell is loaded"), read from Unreal's World Partition HLOD documentation, no
 * Unreal source used.
 *
 * **Crossfade.** A proxy's `opacity` moves toward its target (1 drawing, 0 not) by `1 / fadeFrames` a frame, so a
 * switch dissolves over `hlodFadeFrames` (the tier field; 0 snaps). It draws while its opacity is above 0. The cells it
 * gives way to are already shown when it starts fading out (rule 1 waits for their rows to be warmed).
 */
import { cellLevel, cellX, cellZ, levelCellSize, parseCellKey } from "../../scene/partition/grid";
import type { HlodCellRecord, PartitionSettings } from "../../scene/partition/types";

/** What selection is built over: the partition's cells and HLOD proxies (`partition.json`) and the layers' cell spans. */
export interface HlodSelectionSetup {
  readonly settings: Pick<PartitionSettings, "cellSize">;
  /** The partition's cells (`PartitionManifest.cells`): their keys. */
  readonly cells: readonly { readonly key: string }[];
  /** The proxies (`PartitionManifest.hlodCells`). */
  readonly hlodCells: readonly HlodCellRecord[];
  /** The HLOD description's layers, fine to coarse: each HLOD cell covers `cells × cells` partition cells. */
  readonly layers: readonly { readonly cells: number }[];
}

/** What selection asks each frame, by index (no key passed, nothing boxed). */
export interface HlodSelectionInput {
  /** Whether partition cell `cell` is shown: active, its rows drawn and their pipelines warmed. */
  cellShown(cell: number): boolean;
  /** Whether proxy `hlod` is loaded and ready to draw. */
  proxyReady(hlod: number): boolean;
}

/** The selection's state and output: one per streamed World. */
export class HlodSelection {
  /** Per proxy: its crossfade value, 0 (hidden) to 1 (drawn). It draws while above 0. */
  readonly opacity: Float32Array;
  /** Per proxy: 1 when the draw rule wants it drawn this frame. */
  readonly target: Uint8Array;
  /** Proxies drawn (opacity above 0) after the last `select`. */
  drawn = 0;

  /** Per proxy, its parent proxy (next coarser layer with one there), or -1. */
  private readonly parent: Int32Array;
  /** Proxies coarse to fine (parents before children). */
  private readonly order: Int32Array;
  /** Children of proxy h: `children[childStart[h] .. childStart[h + 1])`. */
  private readonly childStart: Int32Array;
  private readonly children: Int32Array;
  /** Partition cells of proxy h: `cells[cellStart[h] .. cellStart[h + 1])`. */
  private readonly cellStart: Int32Array;
  private readonly cells: Int32Array;

  constructor(setup: HlodSelectionSetup) {
    const n = setup.hlodCells.length;
    this.opacity = new Float32Array(n);
    this.target = new Uint8Array(n);
    this.parent = new Int32Array(n).fill(-1);
    const size = (layer: number): number => Math.max(1, setup.layers[layer]?.cells ?? 1) * setup.settings.cellSize;
    // Proxies by layer and HLOD grid square.
    const at = new Map<string, number>();
    const coords = setup.hlodCells.map((c, h) => {
      const key = parseCellKey(c.key);
      const x = cellX(key), z = cellZ(key);
      at.set(`${c.layer},${x},${z}`, h);
      return { layer: c.layer, x, z };
    });
    const layerCount = setup.layers.length;
    /** The proxy covering world point (x, z) at the first layer from `from` that has one there, or -1. */
    const covering = (from: number, x: number, z: number): number => {
      for (let l = from; l < layerCount; l++) {
        const s = size(l);
        const h = at.get(`${l},${Math.floor(x / s)},${Math.floor(z / s)}`);
        if (h !== undefined) return h;
      }
      return -1;
    };
    // Parents: the proxy of a coarser layer holding this one's centre.
    coords.forEach((c, h) => {
      const s = size(c.layer);
      this.parent[h] = covering(c.layer + 1, (c.x + 0.5) * s, (c.z + 0.5) * s);
    });
    const kids: number[][] = coords.map(() => []);
    coords.forEach((_, h) => {
      const p = this.parent[h]!;
      if (p >= 0) kids[p]!.push(h);
    });
    [this.childStart, this.children] = packLists(kids);
    // Partition cells: each goes to the proxy holding its centre on every layer.
    const cellLists: number[][] = coords.map(() => []);
    setup.cells.forEach((cell, i) => {
      const key = parseCellKey(cell.key);
      const edge = levelCellSize(setup.settings as PartitionSettings, cellLevel(key));
      const cx = (cellX(key) + 0.5) * edge, cz = (cellZ(key) + 0.5) * edge;
      for (let l = 0; l < layerCount; l++) {
        const s = size(l);
        const h = at.get(`${l},${Math.floor(cx / s)},${Math.floor(cz / s)}`);
        if (h !== undefined) cellLists[h]!.push(i);
      }
    });
    [this.cellStart, this.cells] = packLists(cellLists);
    this.order = Int32Array.from(coords.map((_, h) => h).sort((a, b) => coords[b]!.layer - coords[a]!.layer));
  }

  /** One frame: the draw rule for every proxy, then each opacity one step of a `fadeFrames` crossfade toward it. */
  select(input: HlodSelectionInput, fadeFrames: number): void {
    const target = this.target, opacity = this.opacity, parent = this.parent;
    for (let k = 0; k < this.order.length; k++) {
      const h = this.order[k]!;
      target[h] = 0;
      const p = parent[h]!;
      if (p >= 0 && target[p] === 1) continue;
      if (!input.proxyReady(h) || this.anyCellShown(input, h) || this.replaceable(input, h)) continue;
      target[h] = 1;
    }
    const step = fadeFrames > 0 ? 1 / fadeFrames : 1;
    let drawn = 0;
    for (let h = 0; h < opacity.length; h++) {
      const o = opacity[h]!;
      const next = target[h] === 1 ? Math.min(1, o + step) : Math.max(0, o - step);
      opacity[h] = next;
      if (next > 0) drawn++;
    }
    this.drawn = drawn;
  }

  /** Whether proxy `h` draws this frame (its opacity is above 0). */
  drawing(h: number): boolean {
    return (this.opacity[h] ?? 0) > 0;
  }

  private anyCellShown(input: HlodSelectionInput, h: number): boolean {
    for (let k = this.cellStart[h]!; k < this.cellStart[h + 1]!; k++) if (input.cellShown(this.cells[k]!)) return true;
    return false;
  }

  /** Whether `h` has children and every one of them is ready to draw in its place. */
  private replaceable(input: HlodSelectionInput, h: number): boolean {
    const a = this.childStart[h]!, b = this.childStart[h + 1]!;
    if (a === b) return false;
    for (let k = a; k < b; k++) if (!input.proxyReady(this.children[k]!)) return false;
    return true;
  }
}

/** Lists packed as offsets (length n + 1) and values. */
function packLists(lists: readonly (readonly number[])[]): [Int32Array, Int32Array] {
  const start = new Int32Array(lists.length + 1);
  lists.forEach((l, i) => (start[i + 1] = start[i]! + l.length));
  const values = new Int32Array(start[lists.length]!);
  lists.forEach((l, i) => values.set(l, start[i]!));
  return [start, values];
}
