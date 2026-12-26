/**
 * HLOD proxies to draw (ADR 0786 §2.3–§2.4, T22): the renderer-neutral step between the partition's HLOD streaming and
 * a backend. The partition runtime asks its HLOD view each frame (`PartitionHlodView.select`); this view decodes the
 * proxies that loaded (`readHlodProxyEntry`, then `decodeBakedModel` with `HLOD_PROXY_BAKE_SETTINGS`), runs the draw rule
 * and crossfade (`selection.ts`) over the decoded ones only (a proxy is ready once it can draw, so a late decode shows
 * the coarser proxy, never a hole), and drops a proxy's meshes when it unloads. The backend reads the World's proxies
 * (`hlodProxiesOf(world)`): each decoded proxy's header (origin, world bounds, materials, the baked material) and
 * meshes, and its opacity this frame.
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
   * By partition cell: its own content's crossfade value, the complement of the proxies over it (1 shown whole, 0 not
   * shown; between while a proxy crossfades over it); empty without a view.
   */
  cellFade: Float32Array = new Float32Array(0);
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
  private input: PartitionHlodInput | null = null;
  /** What the selection is asked: the runtime's answers, a proxy ready once decoded (made once). */
  private readonly asked = {
    cellShown: (cell: number): boolean => this.input!.cellShown(cell),
    proxyReady: (hlod: number): boolean => this.out.decoded[hlod] != null && this.input!.proxyReady(hlod),
    cellLeaving: (cell: number): boolean => this.input!.cellLeaving?.(cell) ?? false,
  };

  constructor(world: World, setup: PartitionHlodSetup) {
    this.selection = new HlodSelection(setup);
    this.out = hlodProxiesOf(world);
    const n = setup.hlodCells.length;
    this.out.decoded.length = 0;
    for (let i = 0; i < n; i++) this.out.decoded.push(null);
    this.out.opacity = this.selection.opacity;
    this.out.cellFade = this.selection.cellFade;
    this.out.version++;
    this.tried = new Uint8Array(n);
  }

  get drawn(): number {
    return this.selection.drawn;
  }

  mayDeactivate(cell: number): boolean {
    return this.selection.mayDeactivate(cell);
  }

  select(input: PartitionHlodInput, fadeFrames: number): void {
    this.input = input;
    const out = this.out, decoded = out.decoded;
    let budget = HLOD_DECODES_A_FRAME;
    for (let h = 0; h < decoded.length; h++) {
      const bytes = input.proxyBytes(h);
      if (!bytes) {
        this.tried[h] = 0;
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
