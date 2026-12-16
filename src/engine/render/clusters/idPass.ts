/**
 * The cluster id pass (ADR 0781 §5, "The id pass"; Build plan wave 3 T15): raw WebGPU, no Babylon. It draws one view's
 * bins, every visible cluster of both occlusion phases (the arguments after the merge), with the pulled vertices of
 * `vertexPull.ts`, into an `r32uint` target with a depth test, each pixel `visible slot << ID_TRIANGLE_BITS | triangle`
 * (`NO_CLUSTER_ID` where no cluster drew). It is the visibility buffer's raster half: the editor's cluster, triangle and
 * LOD-level views resolve it to colour (`resolve`), and editor picking reads one pixel of it (`readId`, wave 5).
 * Internal: not public API.
 *
 * **On demand only.** Nothing is made until a caller asks: the pipelines at the first `prepare`, the targets at the first
 * `encode` (sized to the view, reused while the size holds), and `release` drops the targets when no view or pick needs
 * them. A frame that doesn't ask encodes nothing and holds no target.
 *
 * **The depth** is the id pass's own (`depth32float`, cleared to far), so the nearest cluster wins whatever classic
 * geometry stands in front of it; the clip matrix is the visibility stage's (`visibility/views.ts`: z from 0 at near to
 * 1 at far, unjittered). Faces aren't culled, so mirrored bins draw with the others, and a cutout material's holes are
 * drawn filled (the pass binds no material).
 *
 * **The resolve** draws a full-viewport triangle over a colour target (the canvas), reading the ids: each cluster a
 * hashed colour (`"clusters"`), each triangle of each cluster one (`"triangles"`), or the cluster's DAG level on a fixed
 * ramp (`"levels"`, `CLUSTER_LEVEL_RAMP`, from `CLUSTER.PACKED`'s level bits), blended opaque over what is there, and
 * the pixels with no cluster darkened. The colour maths is KSL (`CLUSTER_DEBUG_COLORS`, ADR 0250), so its JavaScript twin
 * runs the very code the GPU compiles; only the reads are WGSL.
 *
 * **Per frame** it allocates nothing: bind groups are made when the targets or the scene's buffers change, and each
 * frame's values go through reused arrays. `readId` makes a 4-byte staging buffer per read (picking, not frames).
 *
 * References: Bevy's hardware raster of the visibility buffer writes `cluster id << 7 | triangle` (as a 64-bit atomic
 * with depth; here a colour target with the depth buffer comparing), `crates/bevy_pbr/src/meshlet/
 * visibility_buffer_hardware_raster.wesl:47-66` (MIT/Apache-2.0, `79896718`); its debug resolve hashes the cluster and
 * triangle ids to colours (`visibility_buffer_resolve.wesl`, `rand_vec3f`); the hash is PCG (Jarzynski and Olano,
 * "Hash Functions for GPU Rendering", JCGT 9(3), 2020).
 */
import type { ClusterDrawBuffers } from "./index";
import { clusterWgsl, ID_TRIANGLE_BITS, CLUSTER_PACKED, NONE } from "./layout";
import { CLUSTER_DRAW_BINDINGS, CLUSTER_DRAW_LAYOUT, clusterPullWgsl } from "./vertexPull";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** The id where no cluster drew. */
export const NO_CLUSTER_ID = NONE;

/** What a resolve shows: a colour per cluster, per triangle of each cluster, or per DAG level. */
export type ClusterIdView = "clusters" | "triangles" | "levels";

/**
 * The level view's ramp (0xRRGGBB): level 0 (the finest) first; levels past the last take the last. Samples of Google's
 * Turbo (Mikhailov 2019, Apache-2.0), so neighbouring levels stay apart. The editor's legend shows the same colours.
 */
export const CLUSTER_LEVEL_RAMP: readonly number[] = [0x30123b, 0x4686fb, 0x1bcfd4, 0x62fc6b, 0xd2e935, 0xfe9b2d, 0xdb3a07, 0x7a0403];

/** The share of the scene's colour kept where no cluster drew (the rest is black). */
const EMPTY_KEEP = 0.35;

/** `ClusterIdView` as the resolve's `mode`. */
const MODES: Record<ClusterIdView, number> = { clusters: 0, triangles: 1, levels: 2 };

const rgb = (c: number): string => `KV3(${fl(((c >> 16) & 255) / 255)}, ${fl(((c >> 8) & 255) / 255)}, ${fl((c & 255) / 255)})`;

/**
 * The resolve's colours, in KSL. Constants come from `layout.ts` (the level bits) and `CLUSTER_LEVEL_RAMP`.
 * - `clusterIdHash(x)`: PCG's output hash of a uint (Jarzynski and Olano 2020, `pcg`).
 * - `clusterHashColor(h)`: a colour from a hash's low three bytes, each in [0.2, 1] (never black: black is "no cluster").
 * - `clusterLevelColor(level)`: the ramp's colour of a level, the last past its end.
 * - `clusterDebugColor(mode, instance, cluster, triangle, bits)`: what the resolve draws for a pixel (`MODES`): the
 *   cluster's hash (with its instance's, so two instances of a mesh differ), that hashed again with the triangle, or the
 *   level in `bits` (`CLUSTER.PACKED`).
 */
export const CLUSTER_DEBUG_COLORS: ShaderSource = shaderSource(/* KSL */ `
FN(KU, clusterIdHash, KU x) {
  VAR(KU, s) = (x * 747796405u) + 2891336453u;
  VAR(KU, w) = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

FN(KV3, clusterHashColor, KU h) {
  return KV3(0.2 + (0.8 * (KF(h & 255u) / 255.0)), 0.2 + (0.8 * (KF((h >> 8u) & 255u) / 255.0)), 0.2 + (0.8 * (KF((h >> 16u) & 255u) / 255.0)));
}

FN(KV3, clusterLevelColor, KU level) {
  VAR(KV3[${CLUSTER_LEVEL_RAMP.length}], ramp) = KV3[${CLUSTER_LEVEL_RAMP.length}](${CLUSTER_LEVEL_RAMP.map(rgb).join(", ")});
  return ramp[min(level, ${CLUSTER_LEVEL_RAMP.length - 1}u)];
}

FN(KV3, clusterDebugColor, KU mode, KU instance, KU cluster, KU triangle, KU bits) {
  if (mode == ${MODES.levels}u) {
    return clusterLevelColor((bits >> ${CLUSTER_PACKED.LEVEL_SHIFT}u) & ${CLUSTER_PACKED.LEVEL_MASK}u);
  }
  VAR(KU, h) = clusterIdHash(cluster ^ clusterIdHash(instance));
  if (mode == ${MODES.triangles}u) {
    h = clusterIdHash(h ^ triangle);
  }
  return clusterHashColor(h);
}
`);

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The device calls the id pass makes beside `GpuDevice`'s. */
export interface ClusterIdDevice extends GpuDevice {
  createBindGroupLayout(d: any): any;
  createPipelineLayout(d: any): any;
  createRenderPipelineAsync(d: any): Promise<any>;
  createTexture(d: any): { createView(d?: any): unknown; destroy(): void };
}
/** The render pass calls the id pass and the resolve make. */
export interface ClusterIdRenderPass {
  setPipeline(pipeline: any): void;
  setBindGroup(index: number, group: any, offsets?: readonly number[]): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  drawIndirect(buffer: GpuBuffer, offset: number): void;
  draw(vertices: number): void;
  end(): void;
}
/** An encoder (outside any pass) the id pass and the resolve begin their passes on. */
export interface ClusterIdEncoder {
  beginRenderPass(d: any): ClusterIdRenderPass;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** One view's bins as the id pass draws them. */
export interface ClusterIdSource {
  /** The scene's draw buffers (`ClusterScene.buffers`). */
  readonly buffers: ClusterDrawBuffers;
  /** World to clip (column-major, 16), z from 0 at near to 1 at far (the visibility stage's `viewProjection`). */
  readonly clip: ArrayLike<number>;
  /** The first `count` entries: each bin's argument offset in `buffers.args` for the view (`ClusterScene.argsOffset`). */
  readonly offsets: ArrayLike<number>;
  readonly count: number;
}

/** Where a resolve draws: a colour target's view and format, and the rectangle (pixels, from the top left) it covers. */
export interface ClusterIdOutput {
  readonly view: unknown;
  readonly format: string;
  readonly x: number;
  readonly y: number;
}

/** One pixel of the id target: the visible-cluster slot (of the frame drawn) and the triangle in its cluster. */
export interface ClusterPixelId {
  readonly slot: number;
  readonly triangle: number;
}

/** GPUShaderStage and GPUTextureUsage flags. */
const STAGE = { VERTEX: 1, FRAGMENT: 2 } as const;
const TEXTURE = { COPY_SRC: 0x01, TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10 } as const;
/** `GPUMapMode.READ`. */
const MAP_READ = 1;
/** The id and depth targets' formats, and their bytes a pixel together. */
const ID_FORMAT = "r32uint";
const DEPTH_FORMAT = "depth32float";
const BYTES_PER_PIXEL = 8;

const ID_WGSL = /* wgsl */ `
@group(1) @binding(0) var<uniform> clusterIdClip: mat4x4f;

struct ClusterIdVarying {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) id: u32,
}

@vertex fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> ClusterIdVarying {
  clusterPull(vertexIndex, instanceIndex);
  var output: ClusterIdVarying;
  output.position = clusterIdClip * (clusterPulled.world * vec4f(clusterPulled.position, 1.0));
  output.id = (instanceIndex << CLUSTER_ID_TRIANGLE_BITS) | (vertexIndex / 3u);
  return output;
}

@fragment fn fragmentMain(input: ClusterIdVarying) -> @location(0) u32 {
  return input.id;
}
`;

/** The id pass's module: the pull in group 0, the clip in group 1. */
const idModuleCode = (): string => `${clusterPullWgsl(0)}\n${ID_WGSL}`;

/** The resolve's module: the ids, the visible list and the cluster records, and where its rectangle starts. */
const resolveModuleCode = (): string => `${clusterWgsl()}

@group(0) @binding(0) var clusterIds: texture_2d<u32>;
@group(0) @binding(1) var<storage, read> clusterVisible: array<ClusterVisible>;
@group(0) @binding(2) var<storage, read> clusterRecords: array<Cluster>;
struct ClusterResolveParams {
  origin: vec2u,
  mode: u32,
  pad: u32,
}
@group(0) @binding(3) var<uniform> clusterResolve: ClusterResolveParams;

${CLUSTER_DEBUG_COLORS.text("wgsl")}

@vertex fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  return vec4f((corner * 2.0) - vec2f(1.0), 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let id = textureLoad(clusterIds, vec2u(at.xy) - clusterResolve.origin, 0).x;
  if (id == ${NO_CLUSTER_ID}u) {
    return vec4f(0.0, 0.0, 0.0, ${fl(1 - EMPTY_KEEP)});
  }
  let visible = clusterVisible[id >> CLUSTER_ID_TRIANGLE_BITS];
  let triangle = id & ${(1 << ID_TRIANGLE_BITS) - 1}u;
  return vec4f(clusterDebugColor(clusterResolve.mode, visible.instance, visible.cluster, triangle, clusterRecords[visible.cluster].packed), 1.0);
}
`;

interface Made {
  pipeline: unknown;
  error: string | null;
  done: boolean;
}

interface Target {
  readonly width: number;
  readonly height: number;
  readonly ids: { createView(d?: unknown): unknown; destroy(): void };
  readonly depth: { createView(d?: unknown): unknown; destroy(): void };
  readonly idView: unknown;
  readonly depthView: unknown;
}

/** @internal The id pass of one device: draws a view's bins into an id target, resolves it to colour, reads a pixel. */
export class ClusterIdPass {
  private buffersLayout: unknown = null;
  private clipLayout: unknown = null;
  private resolveLayout: unknown = null;
  private idPipelineLayout: unknown = null;
  private resolvePipelineLayout: unknown = null;
  private clipBuffer: GpuBuffer | null = null;
  private clipGroup: unknown = null;
  private resolveBuffer: GpuBuffer | null = null;
  private id: Made | null = null;
  private readonly resolves = new Map<string, Made>();
  private target: Target | null = null;
  private buffersGroup: unknown = null;
  private buffersVersion = -1;
  private resolveGroup: unknown = null;
  /** What `resolveGroup` was made for: the target and the buffers' version. */
  private resolveTarget: Target | null = null;
  private resolveVersion = -1;
  private readonly clip = new Float32Array(16);
  private readonly params = new Uint32Array(4);
  private readonly passDescriptor = {
    label: "cluster ids",
    colorAttachments: [{ view: null as unknown, clearValue: [NO_CLUSTER_ID, 0, 0, 0], loadOp: "clear", storeOp: "store" }],
    depthStencilAttachment: { view: null as unknown, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" },
  };
  private readonly resolveDescriptor = {
    label: "cluster id resolve",
    colorAttachments: [{ view: null as unknown, loadOp: "load", storeOp: "store" }],
  };
  private disposed = false;

  constructor(private readonly device: ClusterIdDevice) {}

  /** Start making the id pipeline and, with `format`, the resolve's for a colour target of that format (each once). */
  prepare(format?: string): void {
    this.layouts();
    if (!this.id) {
      const module = this.device.createShaderModule({ label: "cluster ids", code: idModuleCode() });
      this.id = this.make({
        label: "cluster ids",
        layout: this.idPipelineLayout,
        vertex: { module, entryPoint: "vertexMain", buffers: [] },
        fragment: { module, entryPoint: "fragmentMain", targets: [{ format: ID_FORMAT }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less" },
      });
    }
    if (format !== undefined && !this.resolves.has(format)) {
      const module = this.device.createShaderModule({ label: "cluster id resolve", code: resolveModuleCode() });
      this.resolves.set(
        format,
        this.make({
          label: "cluster id resolve",
          layout: this.resolvePipelineLayout,
          vertex: { module, entryPoint: "vertexMain", buffers: [] },
          fragment: {
            module,
            entryPoint: "fragmentMain",
            targets: [{ format, blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } } }],
          },
          primitive: { topology: "triangle-list" },
        }),
      );
    }
  }

  /** Whether the id pipeline is made (and, with `format`, the resolve's for it). False for good after a compile error. */
  ready(format?: string): boolean {
    const ok = (m: Made | null | undefined) => !!m && m.done && m.error === null;
    return ok(this.id) && (format === undefined || ok(this.resolves.get(format)));
  }

  /** Bytes the targets hold now (the ids and their depth), 0 when none is allocated. */
  get targetBytes(): number {
    const t = this.target;
    return t ? t.width * t.height * BYTES_PER_PIXEL : 0;
  }

  /**
   * Record the id pass of `source` into `encoder` (outside any pass), into targets of `width` × `height` (made or remade
   * at that size). False, recording nothing, until the pipeline is made (`prepare`).
   */
  encode(encoder: ClusterIdEncoder, width: number, height: number, source: ClusterIdSource): boolean {
    const id = this.id;
    if (!id || !id.done || id.error !== null || this.disposed) return false;
    const target = this.targetOf(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
    const buffers = source.buffers;
    if (this.buffersVersion !== buffers.version || !this.buffersGroup) {
      this.buffersVersion = buffers.version;
      this.buffersGroup = this.device.createBindGroup({
        label: "cluster id buffers",
        layout: this.buffersLayout,
        entries: CLUSTER_DRAW_BINDINGS.map((b) => ({ binding: b.binding, resource: { buffer: buffers[b.buffer] } })),
      });
    }
    const clip = this.clip;
    for (let i = 0; i < 16; i++) clip[i] = source.clip[i]!;
    this.device.queue.writeBuffer(this.clipBuffer!, 0, clip.buffer, clip.byteOffset, clip.byteLength);
    const d = this.passDescriptor;
    d.colorAttachments[0]!.view = target.idView;
    d.depthStencilAttachment.view = target.depthView;
    const pass = encoder.beginRenderPass(d);
    pass.setPipeline(id.pipeline);
    pass.setBindGroup(0, this.buffersGroup);
    pass.setBindGroup(1, this.clipGroup);
    for (let i = 0; i < source.count; i++) pass.drawIndirect(buffers.args, source.offsets[i]!);
    pass.end();
    return true;
  }

  /**
   * Record the resolve of the last `encode`'s ids as `view` shows them, over `output` (its rectangle the target's size,
   * from `output.x`, `output.y`), reading `buffers` (the visible list and cluster records). False, recording nothing,
   * before an `encode` or while the resolve's pipeline for `output.format` isn't made (`prepare(format)`).
   */
  resolve(encoder: ClusterIdEncoder, output: ClusterIdOutput, view: ClusterIdView, buffers: ClusterDrawBuffers): boolean {
    const made = this.resolves.get(output.format);
    const target = this.target;
    if (!made || !made.done || made.error !== null || !target || this.disposed) return false;
    if (this.resolveTarget !== target || this.resolveVersion !== buffers.version || !this.resolveGroup) {
      this.resolveTarget = target;
      this.resolveVersion = buffers.version;
      this.resolveGroup = this.device.createBindGroup({
        label: "cluster id resolve",
        layout: this.resolveLayout,
        entries: [
          { binding: 0, resource: target.idView },
          { binding: 1, resource: { buffer: buffers.visible } },
          { binding: 2, resource: { buffer: buffers.clusters } },
          { binding: 3, resource: { buffer: this.resolveBuffer! } },
        ],
      });
    }
    const p = this.params;
    p[0] = Math.max(0, Math.floor(output.x));
    p[1] = Math.max(0, Math.floor(output.y));
    p[2] = MODES[view];
    this.device.queue.writeBuffer(this.resolveBuffer!, 0, p.buffer, p.byteOffset, p.byteLength);
    const d = this.resolveDescriptor;
    d.colorAttachments[0]!.view = output.view;
    const pass = encoder.beginRenderPass(d);
    pass.setPipeline(made.pipeline);
    pass.setBindGroup(0, this.resolveGroup);
    pass.setViewport(p[0]!, p[1]!, target.width, target.height, 0, 1);
    pass.draw(3);
    pass.end();
    return true;
  }

  /**
   * The id at pixel (`x`, `y`) of the last `encode`'s target (from the top left), read back through a 1 × 1 copy once
   * the GPU has drawn it; null where no cluster drew, outside the target, or with no target. Its slot indexes the visible
   * list as that frame left it.
   */
  async readId(x: number, y: number): Promise<ClusterPixelId | null> {
    const t = this.target;
    x = Math.floor(x);
    y = Math.floor(y);
    if (!t || this.disposed || !(x >= 0 && y >= 0 && x < t.width && y < t.height)) return null;
    const device = this.device;
    const staging = device.createBuffer({ size: 4, usage: BUFFER.MAP_READ | BUFFER.COPY_DST, label: "cluster id read" });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: t.ids, origin: { x, y, z: 0 } }, { buffer: staging, bytesPerRow: 256 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
    device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync!(MAP_READ);
      const id = new Uint32Array(staging.getMappedRange!().slice(0, 4))[0]!;
      staging.unmap!();
      return id === NO_CLUSTER_ID ? null : { slot: id >>> ID_TRIANGLE_BITS, triangle: id & ((1 << ID_TRIANGLE_BITS) - 1) };
    } finally {
      staging.destroy();
    }
  }

  /** Drop the targets (nothing asks for ids any more); the next `encode` makes them again. Pipelines are kept. */
  release(): void {
    const t = this.target;
    if (!t) return;
    this.target = null;
    this.resolveTarget = null;
    this.resolveGroup = null;
    t.ids.destroy();
    t.depth.destroy();
  }

  dispose(): void {
    this.disposed = true;
    this.release();
    this.clipBuffer?.destroy();
    this.resolveBuffer?.destroy();
  }

  // --- internals ------------------------------------------------------------------------------------------------------

  /** The layouts and the small uniforms, made at the first `prepare`. */
  private layouts(): void {
    if (this.buffersLayout) return;
    const device = this.device;
    this.buffersLayout = device.createBindGroupLayout({ label: "cluster id buffers", entries: CLUSTER_DRAW_LAYOUT.entries });
    this.clipLayout = device.createBindGroupLayout({ label: "cluster id clip", entries: [{ binding: 0, visibility: STAGE.VERTEX, buffer: { type: "uniform" } }] });
    this.resolveLayout = device.createBindGroupLayout({
      label: "cluster id resolve",
      entries: [
        { binding: 0, visibility: STAGE.FRAGMENT, texture: { sampleType: "uint" } },
        { binding: 1, visibility: STAGE.FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: STAGE.FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: STAGE.FRAGMENT, buffer: { type: "uniform" } },
      ],
    });
    this.idPipelineLayout = device.createPipelineLayout({ label: "cluster ids", bindGroupLayouts: [this.buffersLayout, this.clipLayout] });
    this.resolvePipelineLayout = device.createPipelineLayout({ label: "cluster id resolve", bindGroupLayouts: [this.resolveLayout] });
    this.clipBuffer = device.createBuffer({ label: "cluster id clip", size: 64, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.clipGroup = device.createBindGroup({ label: "cluster id clip", layout: this.clipLayout, entries: [{ binding: 0, resource: { buffer: this.clipBuffer } }] });
    this.resolveBuffer = device.createBuffer({ label: "cluster id resolve", size: 16, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  }

  /** A render pipeline, made asynchronously; a compile error is warned once and keeps it from drawing. */
  private make(descriptor: { label: string }): Made {
    const made: Made = { pipeline: null, error: null, done: false };
    this.device.createRenderPipelineAsync(descriptor).then(
      (pipeline) => {
        made.pipeline = pipeline;
        made.done = true;
      },
      (e: unknown) => {
        made.error = String((e as Error)?.message ?? e).split("\n")[0]!;
        made.done = true;
        if (!this.disposed) console.warn(`[myco] cluster debug views: the ${descriptor.label} pipeline didn't build:\n${made.error}`);
      },
    );
    return made;
  }

  /** The targets at `width` × `height`: the ones held when they're that size, else new ones (the old destroyed). */
  private targetOf(width: number, height: number): Target {
    const held = this.target;
    if (held && held.width === width && held.height === height) return held;
    this.release();
    const size = { width, height, depthOrArrayLayers: 1 };
    const ids = this.device.createTexture({ label: "cluster ids", size, format: ID_FORMAT, usage: TEXTURE.RENDER_ATTACHMENT | TEXTURE.TEXTURE_BINDING | TEXTURE.COPY_SRC });
    const depth = this.device.createTexture({ label: "cluster id depth", size, format: DEPTH_FORMAT, usage: TEXTURE.RENDER_ATTACHMENT });
    return (this.target = { width, height, ids, depth, idView: ids.createView(), depthView: depth.createView() });
  }
}
