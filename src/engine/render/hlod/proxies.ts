/**
 * HLOD proxies to draw (ADR 0786 §2.3–§2.4, T22): the renderer-neutral step between the partition's HLOD streaming and
 * a backend. The partition runtime asks its HLOD view each frame (`PartitionHlodView.select`); this view decodes the
 * proxies that loaded (`readHlodProxyEntry`, then `decodeBakedModel` with `HLOD_PROXY_BAKE_SETTINGS`), runs the draw rule
 * and crossfade (`selection.ts`) over the decoded ones only (a proxy is ready once it can draw, so a late decode shows
 * the coarser proxy, never a hole; a backend that answers `HlodProxies.drawable` says when), and drops a proxy's meshes
 * when it unloads. The backend reads the World's proxies (`hlodProxiesOf(world)`): each decoded proxy's header (origin,
 * world bounds, materials, the baked material) and meshes, its opacity this frame and which way it fades.
 *
 * **Decoding** is bounded: at most `HLOD_DECODES_A_FRAME` proxies a frame (a proxy is a few hundred kilobytes; its PNG
 * atlases are decoded by the backend's textures, not here). Decoding allocates; a steady frame (nothing loading) does
 * not.
 *
 * Renderer-neutral, no Babylon. Internal: not public API.
 */
import type { World } from "../../core/World";
import { decodeBakedModel } from "../../models/bakedModel";
import { HLOD_PROXY_BAKE_SETTINGS, readHlodProxyEntry, type HlodProxyHeader } from "../../models/hlod/proxyFile";
import { parseCellKey } from "../../scene/partition/grid";
import type { PartitionHlodInput, PartitionHlodSetup, PartitionHlodView } from "../../scene/partition/ports";
import type { ModelMesh } from "../../scene/models";
import { HlodSelection } from "./selection";

/** Proxies decoded a frame at most. */
export const HLOD_DECODES_A_FRAME = 2;

/** A decoded proxy: its entry's header and its meshes (positions relative to `header.origin`, world space). */
export interface HlodProxyDecoded {
  readonly header: HlodProxyHeader;
  readonly meshes: readonly ModelMesh[];
}

/** One World's proxies for a backend (see the module comment). */
export class HlodProxies {
  /** By proxy index: decoded, or null (not loaded, not decoded yet, or failed). */
  readonly decoded: (HlodProxyDecoded | null)[] = [];
  /** By proxy index: this frame's crossfade value (0 hidden, 1 drawn); empty without a view. */
  opacity: Float32Array = new Float32Array(0);
  /**
   * By proxy index: 1 while the draw rule wants it drawn, else 0; empty without a view. The direction of its crossfade:
   * at an opacity between 0 and 1 it dissolves in (1) or out (0), and a proxy going out draws the complement of the
   * pattern the proxies coming in draw (`selection.ts`).
   */
  target: Uint8Array = new Uint8Array(0);
  /**
   * Whether the renderer could draw decoded proxy `hlod` whole now (its rows made, its meshes and pipelines on the
   * device), set by a backend that answers; null: every decoded proxy counts as drawable. Until it answers yes the
   * proxy is not ready: the cell or the coarser proxy it would replace stays.
   */
  drawable: ((hlod: number) => boolean) | null = null;
  /**
   * By partition cell: its own content's crossfade value, the complement of the proxies over it (1 shown whole, 0 not
   * shown; between while a proxy crossfades over it); empty without a view.
   */
  cellFade: Float32Array = new Float32Array(0);
  /**
   * By partition cell: the proxy its content crossfades with (the one of the largest opacity over it), or -1 while
   * none draws over it (`HlodSelection.cellProxy`); empty without a view.
   */
  cellProxy: Int32Array = new Int32Array(0);
  /**
   * The partition cells' places in `cellFade` and `cellProxy` by their key (`scene/partition/grid.ts`' `CellKey`, as a
   * static block names its cell); empty without a view. Another map when another view takes the World.
   */
  cells: ReadonlyMap<number, number> = new Map();
  /** Bumped when a proxy is decoded or dropped. */
  version = 0;
  /** Proxies whose entry failed to decode (warned once each). */
  failed = 0;
}

const proxiesByWorld = new WeakMap<World, HlodProxies>();

/** The World's HLOD proxies (made on first use). */
export function hlodProxiesOf(world: World): HlodProxies {
  let p = proxiesByWorld.get(world);
  if (!p) proxiesByWorld.set(world, (p = new HlodProxies()));
  return p;
}

/** The partition's HLOD view (its `hlod` port): decode, then select over the decoded proxies. */
export class HlodProxyView implements PartitionHlodView {
  private readonly selection: HlodSelection;
  private readonly out: HlodProxies;
  private readonly tried: Uint8Array;
  /**
   * Per proxy: 1 once the renderer could draw it (`HlodProxies.drawable`), until it is dropped. Kept: a renderer that
   * makes its rows again (another device) must not take back a proxy that stands in for a cell already gone.
   */
  private readonly drawable: Uint8Array;
  private input: PartitionHlodInput | null = null;
  /** What the selection is asked: the runtime's answers, a proxy ready once decoded and drawable (made once). */
  private readonly asked = {
    cellShown: (cell: number): boolean => this.input!.cellShown(cell),
    proxyReady: (hlod: number): boolean => this.drawable[hlod] === 1 && this.input!.proxyReady(hlod),
    // loaded, and neither ready nor given up on (an entry that couldn't be read)
    proxyComing: (hlod: number): boolean => this.drawable[hlod] === 0 && this.input!.proxyBytes(hlod) !== null && (this.out.decoded[hlod] != null || this.tried[hlod] === 0),
    cellLeaving: (cell: number): boolean => this.input!.cellLeaving?.(cell) ?? false,
  };

  constructor(world: World, setup: PartitionHlodSetup) {
    this.selection = new HlodSelection(setup);
    this.out = hlodProxiesOf(world);
    const n = setup.hlodCells.length;
    this.out.decoded.length = 0;
    for (let i = 0; i < n; i++) this.out.decoded.push(null);
    this.out.opacity = this.selection.opacity;
    this.out.target = this.selection.target;
    this.out.cellFade = this.selection.cellFade;
    this.out.cellProxy = this.selection.cellProxy;
    this.out.cells = new Map(setup.cells.map((cell, index) => [parseCellKey(cell.key), index]));
    this.out.version++;
    this.tried = new Uint8Array(n);
    this.drawable = new Uint8Array(n);
  }

  get drawn(): number {
    return this.selection.drawn;
  }

  mayDeactivate(cell: number): boolean {
    return this.selection.mayDeactivate(cell);
  }

  select(input: PartitionHlodInput, fadeFrames: number): void {
    this.input = input;
    const out = this.out, decoded = out.decoded, drawable = this.drawable;
    let budget = HLOD_DECODES_A_FRAME;
    for (let h = 0; h < decoded.length; h++) {
      const bytes = input.proxyBytes(h);
      if (!bytes) {
        this.tried[h] = drawable[h] = 0;
        if (decoded[h]) {
          decoded[h] = null;
          out.version++;
        }
        continue;
      }
      if (decoded[h] || this.tried[h] || budget === 0) continue;
      budget--;
      this.tried[h] = 1;
      decoded[h] = decodeProxy(bytes, out);
      if (decoded[h]) out.version++;
    }
    for (let h = 0; h < decoded.length; h++) if (drawable[h] === 0 && decoded[h] && (out.drawable === null || out.drawable(h))) drawable[h] = 1;
    this.selection.select(this.asked, fadeFrames);
  }
}

/** An entry's header and meshes, or null (warned) when it can't be read. */
function decodeProxy(bytes: Uint8Array, out: HlodProxies): HlodProxyDecoded | null {
  try {
    const { header, model } = readHlodProxyEntry(bytes);
    const buffer = model.buffer.slice(model.byteOffset, model.byteOffset + model.byteLength) as ArrayBuffer;
    const data = decodeBakedModel(buffer, HLOD_PROXY_BAKE_SETTINGS, (p) => p);
    if (!data) throw new Error("its model was baked with other settings");
    return { header, meshes: data.meshes };
  } catch (err) {
    out.failed++;
    console.warn(`[myco] HLOD: a proxy couldn't be read (${(err as Error)?.message ?? err}); build the HLODs again.`);
    return null;
  }
}
