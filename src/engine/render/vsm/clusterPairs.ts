/**
 * Cluster casters in the virtual shadow maps (ADR 0782 §4 "The cluster path", wave-5 task T25): the cluster pipeline's
 * visible clusters (ADR 0781) crossed with the pages a view draws, and drawn depth-only into them by the raster.
 * Renderer-neutral, raw WebGPU, no Babylon; it reads the cluster pipeline only through its port (`render/clusters/`'s
 * `ClusterDrawBuffers` and argument records). Internal: not public API.
 *
 * **A view's cluster casters** are a "shadow" view of the cluster culling (`ClusterScene.addView("shadow")`) that the
 * Babylon side culls with `clusterCasterView`'s state each frame before this view's pairs (`encode`). Its opaque shadow
 * bins (still casters', movers') hold the clusters that cast; the pairs take still clusters into the render list's
 * pages (static pool) and moving ones into the compose list's (composite pool), as `CULL` does for classic casters.
 *
 * **Per-page error** (ADR 0782 §4 asks for "one texel of the page's level"): the cluster cut is made once per view, with
 * the error measured in texels of the level, or mip, that marking gives receivers at the cluster's distance from the
 * camera (`clusterCasterView`). Marking chooses a sun level by that footprint (`vsmSunLevel`: `floor(log2(d·θ) + 13 +
 * bias)`, a texel of `2^(level − 13)` m, so between half the footprint and the footprint), and a local map's mip by the
 * same footprint, so one perspective error from the eye puts every cluster at about one texel of the pages its own
 * neighbourhood reads, for the sun and local lights together. A cut per map (14 sun levels, 16 lights' faces) would run
 * the culling up to 110 times a view. A caster whose shadow falls on much nearer receivers draws coarser there than one
 * texel, as a classic caster draws the level its `LODGroup` chose for the main camera (§4 "Level of detail").
 *
 * **Steps, after `VirtualShadows.encodeView`** (render and compose lists made) and before `VsmRaster.encode`, all on
 * the renderer's encoder (`cull.ts`): `CLUSTER_PREP` (the view's bins and lists into the header, the dispatch),
 * `CLUSTER_PAIRS` (indirect: visible clusters × items), `CLUSTER_FINISH` (the two draws' arguments). The raster draws
 * each pool's pairs after its bins (`VsmRaster.setClusters`), so cluster and classic casters write one depth.
 *
 * **Per frame** nothing is allocated: the per-view parameters are written only when a view's bins move in the argument
 * buffer, bind groups are made when the cluster buffers are replaced (`ClusterDrawBuffers.version`), and the dispatch
 * offsets are kept.
 *
 * References: Unreal Engine's VSM documentation (Nanite geometry culled per page into the same physical pages as other
 * geometry, docs only); Bevy's meshlet shadow views (`crates/bevy_pbr/src/meshlet/`, MIT/Apache-2.0, `79896718`).
 */
import type { ClusterDrawBuffers, ClusterViewState } from "../clusters/index";
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { CLUSTER_FINISH_KERNEL, CLUSTER_PAIRS_KERNEL, CLUSTER_PREP_KERNEL, type VsmClusterPairKernel, type VsmClusterPairResource } from "./cull";
import type { VirtualShadows } from "./index";
import { CLUSTER_PAIR_PARAMS, CLUSTER_PAIRS, NONE, PAIR } from "./layout";

/** A view's slot of the cluster pairs' parameters: the 256-byte dynamic-offset alignment. */
const SLOT_BYTES = 256;
import { LEVEL_TEXEL_SHIFT } from "./pageMath";
import type { VsmRaster } from "./raster";

/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x100;
/** GPUShaderStage.COMPUTE. */
const COMPUTE = 0x4;

/** What `VsmClusterPairs` takes. */
export interface VsmClusterPairsOptions {
  /** Pairs held (half each pool); the tier's `pairs` is a fair size. */
  readonly capacity: number;
  /** Views a frame (`VsmCapacities.views`): one parameter slot each. */
  readonly views: number;
}

/** Where a view's opaque shadow bins' `drawIndirect` arguments are in `ClusterDrawBuffers.args` (bytes; −1: no bin). */
export interface VsmClusterBins {
  readonly still: number;
  readonly moving: number;
}

/** A compute pass (the few methods used). */
interface Pass {
  setPipeline(p: unknown): void;
  setBindGroup(i: number, g: unknown, offsets?: readonly number[]): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  dispatchWorkgroupsIndirect(b: GpuBuffer, offset: number): void;
  end(): void;
}

interface Kernel {
  readonly spec: VsmClusterPairKernel;
  readonly layout: unknown;
  readonly pipeline: unknown;
  group: unknown;
}

/**
 * A view's cluster-caster culling as the cluster pipeline takes it (`ClusterScene.setView`), written into `out` (kept by
 * the caller, so a frame allocates nothing): no planes (a caster anywhere may shadow what the view sees; pairs keep only
 * those over a page drawn), no occlusion, the eye the view's, and the error in texels of the virtual level marking picks
 * at a cluster's distance (`footprint` per metre of view depth, or `footprintBase` for an orthographic view; `bias` the
 * level bias, the tier's `lodBias` and the pool pressure's), under `pixelError` of them.
 */
export function clusterCasterView(eye: ArrayLike<number>, footprint: number, footprintBase: number, bias: number, pixelError: number, minSize: number, out: { -readonly [K in keyof ClusterViewState]: ClusterViewState[K] }): void {
  const orthographic = !(footprint > 0);
  // A texel of the level chosen at depth d is d · footprint · 2^bias (between half that and that: `vsmSunLevel` floors).
  const texel = (orthographic ? footprintBase : footprint) * 2 ** bias;
  out.planes = NO_PLANES;
  out.orthographic = orthographic;
  out.pixelScale = texel > 0 ? 1 / texel : 2 ** LEVEL_TEXEL_SHIFT;
  out.pixelError = pixelError;
  out.near = 0.05;
  out.minSize = minSize;
  out.layers = 0xffffffff;
  out.pyramid = null;
  const e = out.eye as Float32Array | number[];
  e[0] = eye[0]!;
  e[1] = eye[1]!;
  e[2] = eye[2]!;
}

const NO_PLANES = new Float32Array(0);

/** One device's cluster pairs (see the head of this file). */
export class VsmClusterPairs {
  readonly compiled: Promise<string[]>;
  readonly pairs: GpuBuffer;
  /** The two `drawIndirect` records the raster draws (static pool's, composite pool's). */
  readonly args: GpuBuffer;
  private readonly header: GpuBuffer;
  private readonly dispatch: GpuBuffer;
  private readonly params: GpuBuffer;
  private readonly kernels: { prep: Kernel; pairs: Kernel; finish: Kernel };
  /** Each view slot's parameters as last written (`NONE`-filled until first written). */
  private readonly written: Uint32Array;
  private readonly words = new Uint32Array(CLUSTER_PAIR_PARAMS.WORDS);
  private readonly offsets: number[][];
  private buffers: Pick<ClusterDrawBuffers, "pool" | "clusters" | "instances" | "visible" | "args" | "version"> | null = null;
  private version = -1;
  private readonly source: VsmClusterSource;

  constructor(
    private readonly device: GpuDevice,
    private readonly shadows: VirtualShadows,
    private readonly raster: Pick<VsmRaster, "setClusters">,
    readonly options: VsmClusterPairsOptions,
  ) {
    const capacity = Math.max(2, options.capacity & ~1);
    this.pairs = device.createBuffer({ label: "vsm cluster pairs", size: capacity * PAIR.WORDS * 4, usage: BUFFER.STORAGE });
    this.args = device.createBuffer({ label: "vsm cluster pair draws", size: 2 * 4 * 4, usage: BUFFER.STORAGE | INDIRECT });
    this.header = device.createBuffer({ label: "vsm cluster pair header", size: CLUSTER_PAIRS.WORDS * 4, usage: BUFFER.STORAGE });
    this.dispatch = device.createBuffer({ label: "vsm cluster pair dispatch", size: 4 * 4, usage: BUFFER.STORAGE | INDIRECT });
    this.params = device.createBuffer({ label: "vsm cluster pair params", size: Math.max(1, options.views) * SLOT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.written = new Uint32Array(Math.max(1, options.views) * CLUSTER_PAIR_PARAMS.WORDS).fill(NONE);
    this.offsets = Array.from({ length: Math.max(1, options.views) }, (_, v) => [v * SLOT_BYTES]);
    this.words[CLUSTER_PAIR_PARAMS.CAPACITY] = capacity;
    this.source = { buffers: null as unknown as VsmClusterSource["buffers"], pairs: this.pairs, args: this.args, capacity };
    const errors: Promise<string[]>[] = [];
    const make = (spec: VsmClusterPairKernel): Kernel => {
      const module = device.createShaderModule({ label: spec.label, code: spec.code });
      if (typeof module.getCompilationInfo === "function") {
        errors.push(module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${spec.label} ${m.lineNum}: ${m.message}`)));
      }
      const layout = device.createBindGroupLayout!({
        entries: [
          { binding: 0, visibility: COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: CLUSTER_PAIR_PARAMS.WORDS * 4 } },
          ...spec.storage.map(([, kind], i) => ({ binding: i + 1, visibility: COMPUTE, buffer: { type: kind === "read" ? "read-only-storage" : "storage" } })),
        ],
      });
      const pipeline = device.createComputePipeline({ label: spec.label, layout: device.createPipelineLayout!({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: "main" } });
      return { spec, layout, pipeline, group: null };
    };
    this.kernels = { prep: make(CLUSTER_PREP_KERNEL), pairs: make(CLUSTER_PAIRS_KERNEL), finish: make(CLUSTER_FINISH_KERNEL) };
    this.compiled = Promise.all(errors).then((e) => e.flat());
  }

  /**
   * The cluster pipeline's buffers whose visible clusters cast (null: none; the raster then draws no cluster pairs).
   * Bind groups are made again whenever `buffers.version` changes.
   */
  attach(buffers: VsmClusterPairs["buffers"]): void {
    if (buffers === this.buffers) return;
    this.buffers = buffers;
    this.version = -1;
    if (!buffers) {
      this.raster.setClusters(null);
      return;
    }
    (this.source as { buffers: unknown }).buffers = buffers;
    this.raster.setClusters(this.source);
  }

  /**
   * Records view slot `slot`'s cluster pairs (after its `encodeView`, before the raster's `encode`): `bins` says where
   * its opaque shadow bins' arguments are in the attached buffers' `args` (byte offsets; −1 for a bin it hasn't). Does
   * nothing without attached buffers.
   */
  encode(encoder: GpuEncoder, slot: number, bins: VsmClusterBins): void {
    const buffers = this.buffers;
    if (!buffers || this.shadows.lost || slot < 0 || slot >= this.offsets.length) return;
    if (buffers.version !== this.version) {
      this.version = buffers.version;
      this.bind(buffers);
    }
    this.writeParams(slot, bins);
    const offset = this.offsets[slot]!;
    const k = this.kernels;
    const pass = encoder.beginComputePass() as Pass;
    pass.setPipeline(k.prep.pipeline);
    pass.setBindGroup(0, k.prep.group, offset);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(k.pairs.pipeline);
    pass.setBindGroup(0, k.pairs.group, offset);
    pass.dispatchWorkgroupsIndirect(this.dispatch, 0);
    pass.setPipeline(k.finish.pipeline);
    pass.setBindGroup(0, k.finish.group, offset);
    pass.dispatchWorkgroups(1);
    pass.end();
  }

  dispose(): void {
    this.attach(null);
    this.pairs.destroy();
    this.args.destroy();
    this.header.destroy();
    this.dispatch.destroy();
    this.params.destroy();
  }

  /** Slot `slot`'s parameters, written only when they changed (the bins' places move rarely). */
  private writeParams(slot: number, bins: VsmClusterBins): void {
    const w = this.words, at = slot * CLUSTER_PAIR_PARAMS.WORDS;
    w[CLUSTER_PAIR_PARAMS.STILL_ARGS] = bins.still < 0 ? NONE : bins.still / 4;
    w[CLUSTER_PAIR_PARAMS.MOVING_ARGS] = bins.moving < 0 ? NONE : bins.moving / 4;
    let same = true;
    for (let i = 0; i < w.length; i++) if (this.written[at + i] !== w[i]) same = false;
    if (same) return;
    this.written.set(w, at);
    this.device.queue.writeBuffer(this.params, slot * SLOT_BYTES, w.buffer, w.byteOffset, w.byteLength);
  }

  /** Each kernel's bind group over `buffers` and the core's. */
  private bind(buffers: NonNullable<VsmClusterPairs["buffers"]>): void {
    const b = this.shadows.buffers;
    const of: Record<VsmClusterPairResource, GpuBuffer> = {
      clusterArgs: buffers.args,
      lists: b.lists,
      items: b.items,
      maps: b.maps,
      header: this.header,
      dispatch: this.dispatch,
      drawArgs: this.args,
      instances: buffers.instances,
      clusters: buffers.clusters,
      visible: buffers.visible,
      pairs: this.pairs,
    };
    for (const k of [this.kernels.prep, this.kernels.pairs, this.kernels.finish]) {
      k.group = this.device.createBindGroup({
        label: k.spec.label,
        layout: k.layout,
        entries: [{ binding: 0, resource: { buffer: this.params, size: CLUSTER_PAIR_PARAMS.WORDS * 4 } }, ...k.spec.storage.map(([name], i) => ({ binding: i + 1, resource: { buffer: of[name] } }))],
      });
    }
  }
}

/** What the raster draws from (`VsmRasterClusters`). */
interface VsmClusterSource {
  readonly buffers: Pick<ClusterDrawBuffers, "pool" | "clusters" | "instances" | "visible" | "version">;
  readonly pairs: GpuBuffer;
  readonly args: GpuBuffer;
  readonly capacity: number;
}

