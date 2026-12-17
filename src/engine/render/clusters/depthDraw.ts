/**
 * The depth-only draw of cluster bins into a shadow map (ADR 0781 §7 "Shadows", Build plan wave 3 T14): raw WebGPU, no
 * Babylon. A sun cascade is a view of the cluster pipeline (`ClusterScene.addView("shadow")`, orthographic error at one
 * shadow texel); this draws what the culling binned for it, one `drawIndirect` a bin, into the cascade's layer of the
 * shadow map, in a render pass the renderer begins on that layer's depth. Internal: not public API.
 *
 * **Bins.** Opaque casters of every material share one bin a cascade: the depth is the same whatever the material, so
 * one pipeline draws them all. A cutout surface keeps a bin of its own material, whose draw runs the material's alpha
 * clip at the plain threshold (ADR 0779 §3: shadow maps don't hash): its alpha texture, sampler, UV matrix and cut-off
 * are bound as group 2 (`cutout`). Faces aren't culled: the nearest surface to the light writes the depth either way,
 * and one pipeline serves one- and two-sided materials and mirrored instances.
 *
 * **The depth** is Babylon 9.32's shadow map metric, so cluster and classic casters write the same values into one map
 * (`ShadersWGSL/ShadersInclude/shadowMapVertexNormalBias`, `shadowMapVertexMetric`, `shadowMapFragment` with
 * `SM_DEPTHTEXTURE`, a directional light, no ESM): the normal bias moves the world position against the normal by
 * `normalBias × sin(N, L)`, the depth bias adds `bias × w × 0.5` (WebGPU's half z range), and with depth clamping the
 * vertex keeps its z for the fragment, which writes `clamp((z + depthValues.x) / depthValues.y + bias)` (reversed: one
 * minus it). The normal goes to world space as Babylon's thin-instance path does (scaled by each axis's inverse squared
 * length). A cascade's values (`ClusterDepthState`) are set per slot before its draws.
 *
 * **Per frame** this allocates nothing: pipelines are made once per target (`prepare`, asynchronously; `ready` says when
 * they can draw), bind groups when the scene's buffers change (`ClusterDrawBuffers.version`) and once per cutout
 * material, and each slot's values go through one reused array.
 *
 * **Local lights** (ADR 0781 wave 5, the building block): a slot's light may be a position (`lightPosition`: spot and
 * point lights, Babylon's `SM_DIRECTIONINLIGHTDATA 0`), so the normal bias leans against the direction from the vertex
 * to the light; a spot's PCF map is then a plain (unclamped) target with its perspective matrix. A point light's Poisson
 * cube face is a `distance` target: a float colour attachment beside the depth, the fragment writing Babylon's distance
 * metric (`SM_USEDISTANCE`, `SM_FLOAT`: `(length(p − light) + depthValues.x) / depthValues.y + bias` in red) and the
 * rasterised depth keeping only the nearest, with no depth bias (`SM_DEPTHTEXTURE 0`). A kept cube face's movers blend
 * their distances by the minimum over the face restored from its cache (`minBlend`, ADR 0711 §2).
 *
 * References: Bevy's meshlet shadow views draw the same visible-cluster list depth-only
 * (`crates/bevy_pbr/src/meshlet/visibility_buffer_raster_node.rs`, shadow views, MIT/Apache-2.0, `79896718`); the
 * metric is Babylon's (Apache-2.0), named above.
 */
import type { ClusterDrawBuffers } from "./index";
import { CLUSTER_DRAW_BINDINGS, CLUSTER_DRAW_LAYOUT, clusterPullWgsl } from "./vertexPull";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The device calls this needs beside `GpuDevice`'s. */
export interface ClusterDepthDevice extends GpuDevice {
  createBindGroupLayout(d: any): any;
  createPipelineLayout(d: any): any;
  createRenderPipelineAsync(d: any): Promise<any>;
}
/** The render pass calls a draw makes. */
export interface ClusterDepthPass {
  setPipeline(pipeline: any): void;
  setBindGroup(index: number, group: any, offsets?: readonly number[]): void;
  drawIndirect(buffer: GpuBuffer, offset: number): void;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** What a shadow map's depth attachment is and how its shader writes it: one set of pipelines each. */
export interface ClusterDepthTarget {
  /** The depth texture's format (`depth32float`, `depth24plus`…). */
  readonly format: string;
  /** Depth clamping (Babylon's `SM_DEPTHCLAMP`: a cascaded map with PCF): the fragment writes the depth. */
  readonly depthClamp: boolean;
  /** A reversed depth buffer (`engine.useReverseDepthBuffer`). */
  readonly reverseDepth: boolean;
  /**
   * A distance-metric map's colour format (a point light's cube face: `r32float`, `rgba16float`…; float formats only),
   * or absent for a depth-only map.
   */
  readonly distance?: string;
  /**
   * With `distance`: the colour blends by the minimum (a point light's kept cube face, ADR 0711 §2: its movers drawn over
   * the face restored from its cache, the nearer distance winning, as Babylon's `ALPHA_MIN` blends its own movers there).
   */
  readonly minBlend?: boolean;
}

/** A cascade's values, as Babylon's shadow generator binds them for its layer. */
export interface ClusterDepthState {
  /** The cascade's world-to-clip matrix (column-major, 16). */
  readonly viewProjection: ArrayLike<number>;
  /** The light's direction (3; Babylon's `lightDataSM` for a directional light), or its position with `lightPosition`. */
  readonly lightDirection: ArrayLike<number>;
  /** `lightDirection` is the light's world position (spot and point lights). */
  readonly lightPosition?: boolean;
  /** Depth bias and normal bias (`biasAndScaleSM.x`, `.y`). */
  readonly bias: number;
  readonly normalBias: number;
  /** `depthValuesSM`: the light's near depth and near + far (2). */
  readonly depthValues: ArrayLike<number>;
}

/** A cutout material's alpha clip (ADR 0779 §3: the plain threshold in shadow maps). */
export interface ClusterCutout {
  /** Its alpha texture's view (`texture_2d<f32>`, filterable) and sampler. */
  readonly view: unknown;
  readonly sampler: unknown;
  /** The texture's UV matrix (column-major, 16; Babylon's `diffuseMatrix`: `uv' = (M × (uv, 1, 0)).xy`). */
  readonly uvMatrix: ArrayLike<number>;
  /** Pixels whose alpha is under it are cut. */
  readonly cutoff: number;
}

/** GPUShaderStage flags. */
const STAGE = { VERTEX: 1, FRAGMENT: 2 } as const;
/** Bytes a slot's uniform takes (the guaranteed `minUniformBufferOffsetAlignment`). */
const SLOT_BYTES = 256;
/** Floats a slot's values take: the matrix, the light direction, bias, normal bias, depth values. */
const SLOT_FLOATS = 24;
/** Bytes of a cutout's uniform: the UV matrix and the cut-off. */
const CUTOUT_BYTES = 80;

const VIEW_WGSL = /* wgsl */ `
struct ClusterDepthView {
  viewProjection: mat4x4f,
  // xyz: the light's direction, or (w = 1) its position.
  lightDirection: vec4f,
  // x: depth bias, y: normal bias, zw: Babylon's depthValuesSM.
  bias: vec4f,
}
@group(1) @binding(0) var<uniform> clusterDepthView: ClusterDepthView;
`;

const CUTOUT_WGSL = /* wgsl */ `
struct ClusterDepthCutout {
  uvMatrix: mat4x4f,
  cutoff: vec4f,
}
@group(2) @binding(0) var clusterAlphaTexture: texture_2d<f32>;
@group(2) @binding(1) var clusterAlphaSampler: sampler;
@group(2) @binding(2) var<uniform> clusterDepthCutout: ClusterDepthCutout;
`;

/** The module of a target's pipelines: one vertex entry, a fragment entry when the depth or the alpha needs one. */
function moduleCode(target: ClusterDepthTarget, cutout: boolean): string {
  const reverse = target.reverseDepth;
  const distance = target.distance !== undefined;
  const out = [`@builtin(position) position: vec4f`, `@location(0) zSM: f32`];
  if (cutout) out.push(`@location(1) uv: vec2f`);
  if (distance) out.push(`@location(2) worldSM: vec3f`);
  const fragment: string[] = [];
  if (cutout) fragment.push(`  if (textureSample(clusterAlphaTexture, clusterAlphaSampler, input.uv).a < clusterDepthCutout.cutoff.x) {\n    discard;\n  }`);
  if (distance) {
    fragment.push(
      `  let d = (length(input.worldSM - clusterDepthView.lightDirection.xyz) + clusterDepthView.bias.z) / clusterDepthView.bias.w + clusterDepthView.bias.x;`,
      `  return vec4f(d, 1.0, 1.0, 1.0);`,
    );
  } else if (target.depthClamp) {
    fragment.push(
      `  let d = clamp((${reverse ? "-input.zSM" : "input.zSM"} + clusterDepthView.bias.z) / clusterDepthView.bias.w + clusterDepthView.bias.x, 0.0, 1.0);`,
      `  return ${reverse ? "clamp(1.0 - d, 0.0, 1.0)" : "d"};`,
    );
  }
  const fragmentEntry = fragment.length
    ? `@fragment fn fragmentMain(input: ClusterDepthVarying)${distance ? " -> @location(0) vec4f" : target.depthClamp ? " -> @builtin(frag_depth) f32" : ""} {\n${fragment.join("\n")}\n}\n`
    : "";
  return `${clusterPullWgsl(0)}
${VIEW_WGSL}
${cutout ? CUTOUT_WGSL : ""}
struct ClusterDepthVarying {
  ${out.join(",\n  ")},
}

@vertex fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> ClusterDepthVarying {
  clusterPull(vertexIndex, instanceIndex);
  let world = clusterPulled.world;
  var worldPos = world * vec4f(clusterPulled.position, 1.0);
  // The normal in world space, as Babylon's thin instances (each axis over its squared length), then the normal bias.
  let axes = mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz);
  let normal = normalize(axes * (clusterPulled.normal / vec3f(dot(axes[0], axes[0]), dot(axes[1], axes[1]), dot(axes[2], axes[2]))));
  let light = clusterDepthView.lightDirection;
  let toLight = normalize(select(-light.xyz, light.xyz - worldPos.xyz, light.w > 0.5));
  let ndl = dot(normal, toLight);
  let sinNL = sqrt(max(1.0 - ndl * ndl, 0.0));
  worldPos = vec4f(worldPos.xyz - normal * (clusterDepthView.bias.y * sinNL), worldPos.w);
  var output: ClusterDepthVarying;
  var position = clusterDepthView.viewProjection * worldPos;
${distance ? "  output.worldSM = worldPos.xyz;\n" : `  position.z = position.z ${reverse ? "-" : "+"} clusterDepthView.bias.x * position.w * 0.5;\n`}  output.zSM = position.z;
${target.depthClamp && !distance ? "  position.z = 0.0;\n" : ""}  output.position = position;
${cutout ? "  output.uv = (clusterDepthCutout.uvMatrix * vec4f(clusterPulled.uv, 1.0, 0.0)).xy;\n" : ""}  return output;
}

${fragmentEntry}`;
}

interface Pipelines {
  opaque: unknown;
  cutout: unknown;
  errors: string[];
  done: boolean;
}

const keyOf = (t: ClusterDepthTarget): string => `${t.format}|${t.depthClamp ? 1 : 0}|${t.reverseDepth ? 1 : 0}|${t.distance ?? ""}|${t.distance !== undefined && t.minBlend ? 1 : 0}`;
/** The blend of a `minBlend` target's colour: the minimum of the two, factors one. */
const MIN_BLEND = { color: { operation: "min", srcFactor: "one", dstFactor: "one" }, alpha: { operation: "min", srcFactor: "one", dstFactor: "one" } } as const;

/** @internal The depth-only draw of cluster bins into shadow maps, on one device. */
export class ClusterDepthDraw {
  private readonly buffersLayout: unknown;
  private readonly viewLayout: unknown;
  private readonly cutoutLayout: unknown;
  private readonly opaqueLayout: unknown;
  private readonly cutoutPipelineLayout: unknown;
  private readonly slotBuffer: GpuBuffer;
  private readonly viewGroup: unknown;
  private readonly values = new Float32Array(SLOT_FLOATS);
  private readonly offset: number[] = [0];
  private readonly pipelines = new Map<string, Pipelines>();
  private buffersGroup: unknown = null;
  private buffersVersion = -1;
  private readonly cutouts = new Map<object, { group: unknown; buffer: GpuBuffer; view: unknown; sampler: unknown; values: Float32Array }>();
  /** Each target object's key as last made, and what it was made from: asked each frame, made again only when they change. */
  private readonly keys = new WeakMap<ClusterDepthTarget, { format: string; depthClamp: boolean; reverseDepth: boolean; distance: string | undefined; minBlend: boolean; key: string }>();
  private disposed = false;

  /** `slots`: the cascades' values held at once (a slot per cascade of every map drawn). */
  constructor(
    private readonly device: ClusterDepthDevice,
    readonly slots: number,
  ) {
    this.buffersLayout = device.createBindGroupLayout({ label: "cluster depth buffers", entries: CLUSTER_DRAW_LAYOUT.entries });
    this.viewLayout = device.createBindGroupLayout({
      label: "cluster depth view",
      entries: [{ binding: 0, visibility: STAGE.VERTEX | STAGE.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: SLOT_FLOATS * 4 } }],
    });
    this.cutoutLayout = device.createBindGroupLayout({
      label: "cluster depth cutout",
      entries: [
        { binding: 0, visibility: STAGE.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 1, visibility: STAGE.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 2, visibility: STAGE.VERTEX | STAGE.FRAGMENT, buffer: { type: "uniform" } },
      ],
    });
    this.opaqueLayout = device.createPipelineLayout({ label: "cluster depth", bindGroupLayouts: [this.buffersLayout, this.viewLayout] });
    this.cutoutPipelineLayout = device.createPipelineLayout({ label: "cluster depth cutout", bindGroupLayouts: [this.buffersLayout, this.viewLayout, this.cutoutLayout] });
    this.slotBuffer = device.createBuffer({ label: "cluster depth views", size: slots * SLOT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.viewGroup = device.createBindGroup({ label: "cluster depth view", layout: this.viewLayout, entries: [{ binding: 0, resource: { buffer: this.slotBuffer, size: SLOT_FLOATS * 4 } }] });
  }

  /** Start making `target`'s pipelines (once); `ready` says when they're made. */
  prepare(target: ClusterDepthTarget): void {
    const key = this.keyOf(target);
    if (!this.pipelines.has(key)) this.make(target, key);
  }

  /** Make `target`'s pipelines, asynchronously (apart from `prepare`: its closures would make it allocate on every call). */
  private make(target: ClusterDepthTarget, key: string): void {
    const made: Pipelines = { opaque: null, cutout: null, errors: [], done: false };
    this.pipelines.set(key, made);
    const pipeline = (cutout: boolean): Promise<unknown> => {
      const label = `cluster depth${cutout ? " cutout" : ""}`;
      const module = this.device.createShaderModule({ label, code: moduleCode(target, cutout) });
      const colour = target.distance !== undefined;
      const fragment = cutout || target.depthClamp || colour ? { module, entryPoint: "fragmentMain", targets: colour ? [target.minBlend ? { format: target.distance, blend: MIN_BLEND } : { format: target.distance }] : [] } : undefined;
      return this.device.createRenderPipelineAsync({
        label,
        layout: cutout ? this.cutoutPipelineLayout : this.opaqueLayout,
        vertex: { module, entryPoint: "vertexMain", buffers: [] },
        ...(fragment ? { fragment } : {}),
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: target.format, depthWriteEnabled: true, depthCompare: target.reverseDepth ? "greater-equal" : "less-equal" },
      });
    };
    const fail = (e: unknown) => {
      made.errors.push(String((e as Error)?.message ?? e).split("\n")[0]!);
      return null;
    };
    void Promise.all([pipeline(false).catch(fail), pipeline(true).catch(fail)]).then(([opaque, cutout]) => {
      if (this.disposed) return;
      made.opaque = opaque;
      made.cutout = cutout;
      made.done = true;
      if (made.errors.length) console.warn(`[myco] cluster shadows: the depth pipelines didn't build, so cluster meshes cast their classic levels:\n${made.errors.join("\n")}`);
    });
  }

  /** Whether `target`'s pipelines are made (false after an error: casters stay classic). */
  ready(target: ClusterDepthTarget): boolean {
    const p = this.pipelines.get(this.keyOf(target));
    return !!p && p.done && p.errors.length === 0;
  }

  /** Set slot `slot`'s values (written through the queue: before this frame's commands run). */
  setSlot(slot: number, state: ClusterDepthState): void {
    const v = this.values;
    for (let i = 0; i < 16; i++) v[i] = state.viewProjection[i]!;
    v[16] = state.lightDirection[0]!;
    v[17] = state.lightDirection[1]!;
    v[18] = state.lightDirection[2]!;
    v[19] = state.lightPosition ? 1 : 0;
    v[20] = state.bias;
    v[21] = state.normalBias;
    v[22] = state.depthValues[0]!;
    v[23] = state.depthValues[1]!;
    this.device.queue.writeBuffer(this.slotBuffer, slot * SLOT_BYTES, v.buffer, v.byteOffset, v.byteLength);
  }

  /**
   * Draw `buffers`' bin whose arguments are at `argsOffset` in `buffers.args` into `pass`, with slot `slot`'s values,
   * opaque or with `cutout`'s alpha clip (keyed by `material`, whose group is made once and its values written when
   * they change). False when `target`'s pipelines aren't ready.
   */
  draw(pass: ClusterDepthPass, target: ClusterDepthTarget, slot: number, buffers: ClusterDrawBuffers, argsOffset: number, material: object | null = null, cutout: ClusterCutout | null = null): boolean {
    const p = this.pipelines.get(this.keyOf(target));
    if (!p || !p.done || p.errors.length) return false;
    if (this.buffersVersion !== buffers.version || !this.buffersGroup) this.bindBuffers(buffers);
    const clip = material !== null && cutout !== null;
    pass.setPipeline(clip ? p.cutout : p.opaque);
    pass.setBindGroup(0, this.buffersGroup);
    this.offset[0] = slot * SLOT_BYTES;
    pass.setBindGroup(1, this.viewGroup, this.offset);
    if (clip) pass.setBindGroup(2, this.cutoutGroup(material, cutout));
    pass.drawIndirect(buffers.args, argsOffset);
    return true;
  }

  /** The buffers' group, made again (apart from `draw`: its closure would make it allocate on every call). */
  private bindBuffers(buffers: ClusterDrawBuffers): void {
    this.buffersVersion = buffers.version;
    this.buffersGroup = this.device.createBindGroup({
      label: "cluster depth buffers",
      layout: this.buffersLayout,
      entries: CLUSTER_DRAW_BINDINGS.map((b) => ({ binding: b.binding, resource: { buffer: buffers[b.buffer] } })),
    });
  }

  /** Forget a cutout material's group (the material went). */
  forget(material: object): void {
    const c = this.cutouts.get(material);
    if (!c) return;
    this.cutouts.delete(material);
    c.buffer.destroy();
  }

  dispose(): void {
    this.disposed = true;
    this.slotBuffer.destroy();
    for (const c of this.cutouts.values()) c.buffer.destroy();
    this.cutouts.clear();
  }

  /** `target`'s pipelines' key, made again only when the target's values changed (the renderer asks each frame). */
  private keyOf(target: ClusterDepthTarget): string {
    let k = this.keys.get(target);
    const minBlend = target.minBlend === true;
    if (!k || k.format !== target.format || k.depthClamp !== target.depthClamp || k.reverseDepth !== target.reverseDepth || k.distance !== target.distance || k.minBlend !== minBlend) {
      k = { format: target.format, depthClamp: target.depthClamp, reverseDepth: target.reverseDepth, distance: target.distance, minBlend, key: keyOf(target) };
      this.keys.set(target, k);
    }
    return k.key;
  }

  /** `material`'s group, made when its texture or sampler is new; its values written when they changed. */
  private cutoutGroup(material: object, cutout: ClusterCutout): unknown {
    let c = this.cutouts.get(material);
    if (!c || c.view !== cutout.view || c.sampler !== cutout.sampler) {
      const buffer = c?.buffer ?? this.device.createBuffer({ label: "cluster depth cutout", size: CUTOUT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
      const group = this.device.createBindGroup({
        label: "cluster depth cutout",
        layout: this.cutoutLayout,
        entries: [
          { binding: 0, resource: cutout.view },
          { binding: 1, resource: cutout.sampler },
          { binding: 2, resource: { buffer } },
        ],
      });
      const values = c?.values ?? new Float32Array(CUTOUT_BYTES / 4).fill(NaN); // NaN: never written
      this.cutouts.set(material, (c = { group, buffer, view: cutout.view, sampler: cutout.sampler, values }));
    }
    const v = c.values;
    // Compared as stored (float32), or a double such as 0.4 would never match and be written every draw.
    let changed = v[16] !== Math.fround(cutout.cutoff);
    for (let i = 0; i < 16; i++) if (v[i] !== Math.fround(cutout.uvMatrix[i]!)) changed = true;
    if (changed) {
      for (let i = 0; i < 16; i++) v[i] = cutout.uvMatrix[i]!;
      v[16] = cutout.cutoff;
      this.device.queue.writeBuffer(c.buffer, 0, v.buffer, v.byteOffset, v.byteLength);
    }
    return c.group;
  }
}
