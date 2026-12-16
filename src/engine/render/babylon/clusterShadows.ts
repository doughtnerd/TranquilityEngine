/**
 * Cluster casters in the sun's shadow cascades (ADR 0781 §7 "Shadows", Build plan wave 3 T14): each cascade of a cascaded
 * map is a shadow view of the scene's cluster culling (`ClusterScene.addView("shadow")`), culled against the cascade's box
 * with its error at one shadow texel (orthographic: no distance), and its bins drawn depth-only into the cascade's layer
 * after Babylon's own casters (`clusters/depthDraw.ts`), with the generator's bias and metric, so both kinds of caster
 * write one map. WebGPU only; not public API (ADR 0010).
 *
 * **When.** The culling is recorded when the map binds, after the cascaded generator worked out this frame's cascades
 * (its own `onBeforeBindObservable` observer runs first), so it uses this frame's boxes: no frame of lag, no padding but
 * the normal bias's reach and two texels. Each layer's bins are drawn when Babylon's pass on that layer ends
 * (`onAfterRenderObservable`), in a pass of their own on the layer's depth (`loadOp: "load"`), as `cascadeCopy.ts` draws.
 *
 * **Bins.** `shadowBin` gives each surface its shadow bin: one shared by every opaque surface (the depth is the same
 * whatever the material), one per cutout material, whose draw runs that material's alpha clip at its `alphaCutOff` (the
 * plain threshold, ADR 0779 §3), as Babylon's shadow pass does with `getAlphaTestTexture()`. A cutout whose alpha comes
 * from a second UV set can't (the cluster vertex has one): null, and the instance casts its classic level.
 *
 * **Kept cascades (ADR 0741).** Cluster casters count as still casters: they're drawn in a cascade's "all" and "still"
 * passes, never in its "moving" one. Where a cluster caster came, went or moved goes into the cache's changes (`stand`,
 * `changes`), so a cascade it moved in is drawn again. A pass that couldn't draw its bins (pipelines not made yet, a
 * texture loading) redraws every cascade the next frame.
 *
 * **Who casts.** The scene's cluster draws attach the culling (`ClusterShadows.attach`) and bin each surface with
 * `shadowBin`; the mesh feature marks which instances cast and where they stand. Plain directional maps, point and spot
 * lights draw the instances' classic levels, as before.
 *
 * Relies on Babylon 9.32 internals (`_renderEncoder`, `_endCurrentRenderPass`, a texture's `_hardwareTexture`, the cascaded
 * generator's `_cachedDirection`, `_getCamera`, the map's `_currentLayer`): re-check on each Babylon upgrade.
 *
 * References: Bevy draws its meshlet shadow views from the same culling as its camera views
 * (`crates/bevy_pbr/src/meshlet/`, MIT/Apache-2.0, `79896718`); Unreal's Nanite shadows cull clusters per shadow view
 * against the view's own frustum, error in shadow texels (docs, ideas only).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Observable, Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { ClusterDepthDraw, type ClusterCutout, type ClusterDepthDevice, type ClusterDepthPass, type ClusterDepthTarget } from "../clusters/depthDraw";
import { NO_BIN, type ClusterBinId, type ClusterScene, type ClusterViewId } from "../clusters/index";
import type { GpuEncoder } from "../gpuKernels/commands";
import { queueOfMaterial } from "./queues";

/** The device calls this needs: the depth draw's and samplers. */
export interface ClusterShadowDevice extends ClusterDepthDevice {
  createSampler(d: object): unknown;
}

/** A matrix as Babylon keeps it (`m`: 16 numbers, column-major in clip terms). */
interface MatrixLike {
  readonly m: ArrayLike<number>;
}

/** The parts of a shadow map this drives (Babylon's `RenderTargetTexture`). */
export interface ClusterShadowMap {
  readonly onBeforeBindObservable: Observable<unknown>;
  readonly onAfterRenderObservable: Observable<number>;
  readonly depthStencilTexture: InternalTexture | null;
  getScene(): Scene | null;
}

/** The parts of Babylon 9.32's cascaded generator this reads (`CascadedShadowGenerator` has them all). */
export interface ClusterShadowCascades {
  getShadowMap(): ClusterShadowMap | null;
  readonly numCascades: number;
  readonly mapSize: number;
  readonly filter: number;
  readonly depthClamp: boolean;
  readonly bias: number;
  readonly normalBias: number;
  getCascadeTransformMatrix(cascade: number): MatrixLike | null;
  getCascadeProjectionMatrix(cascade: number): MatrixLike | null;
  getLight(): { getDepthMinZ(camera: unknown): number; getDepthMaxZ(camera: unknown): number };
}

/** Its internals, read alongside. */
interface CascadeInternals {
  _cachedDirection: { x: number; y: number; z: number };
  _getCamera(): unknown;
}

interface EngineInternals {
  _renderEncoder: { beginRenderPass(d: object): ClusterDepthPass & { end(): void } };
  _endCurrentRenderPass(): void;
  useReverseDepthBuffer: boolean;
}

/** Babylon's `ShadowGenerator.FILTER_PCSS`: no depth clamping (`SM_DEPTHCLAMP 0`). */
const FILTER_PCSS = 8;
/** Babylon's `ShadowGenerator.FILTER_PCF`: the two filters that read the depth attachment (`SM_DEPTHTEXTURE`). */
const FILTER_PCF = 7;
/** Shadow-map texels of padding around a cascade's box. */
const PAD_TEXELS = 2;
/** The cascades held at once (a slot each): four suns of four cascades. */
const SLOTS = 16;
/** Frames a map may go unfollowed before its views go. */
const FOLLOW_FRAMES = 2;
/** Every layer bit. */
const ALL_LAYERS = 0xffffffff;
/** A box holding everything: every kept cascade redraws. */
const EVERYWHERE = [-1e30, -1e30, -1e30, 1e30, 1e30, 1e30] as const;

/** Which of a kept cascade's passes is being drawn (`cascadeCache.ts`'s `wanted`). */
export type ClusterCastersWanted = () => "all" | "still" | "moving";

/** A surface's shadow bin: the opaque one, or a cutout material's. */
interface ShadowBin {
  readonly id: ClusterBinId;
  refs: number;
  /** The cutout's material, texture and what the draw binds (null: opaque). */
  readonly material: Material | null;
  readonly texture: BaseTexture | null;
  readonly cutout: { view: unknown; sampler: unknown; uvMatrix: ArrayLike<number>; cutoff: number } | null;
}

/** A cascaded map followed: its views, its slots, its hooks. */
interface Followed {
  readonly generator: ClusterShadowCascades;
  map: ClusterShadowMap | null;
  readonly slot: number;
  readonly views: ClusterViewId[];
  /** Each cascade's `ClusterViewState`; `planes` is `six` or its first five planes (`five`). */
  readonly states: { planes: Float32Array; six: Float32Array; five: Float32Array; clip: Float32Array; eye: Float32Array; orthographic: true; pixelScale: number; pixelError: number; near: number; minSize: number; layers: number; pyramid: null }[];
  /** Its depth pipelines were ready at the last culling. */
  ready: boolean;
  /** The engine frame its culling was last recorded in (a readiness check binds the map too). */
  culledAt: number;
  /** The `changes` frame it was last followed in. */
  usedAt: number;
  readonly target: { format: string; depthClamp: boolean; reverseDepth: boolean };
  depth: unknown;
  readonly passes: { depthStencilAttachment: { view: unknown; depthLoadOp: "load"; depthStoreOp: "store" }; colorAttachments: never[] }[];
  bind: Observer<unknown> | null;
  render: Observer<number> | null;
  /** The culling was recorded for this frame's binding. */
  live: boolean;
  wanted: ClusterCastersWanted | null;
  readonly eye: Float32Array;
  minSize: number;
  pixelError: number;
}

const attached = new WeakMap<object, ClusterShadows>();

/** The cluster shadows attached to `scene`'s cluster culling, or null. */
export function clusterShadowsOf(scene: Scene | null): ClusterShadows | null {
  return (scene && attached.get(scene)) ?? null;
}

/** Where a cluster caster stands, as last seen. */
interface Stood {
  readonly box: Float32Array;
  at: number;
}

/** @internal One scene's cluster casters in its cascaded shadow maps. */
export class ClusterShadows {
  private readonly depth: ClusterDepthDraw;
  private opaque: ShadowBin | null = null;
  private readonly cutouts = new Map<Material, ShadowBin>();
  private readonly bins: ShadowBin[] = [];
  private readonly followed: Followed[] = [];
  private readonly samplers: unknown[] = [];
  private readonly state = { viewProjection: null as unknown as ArrayLike<number>, lightDirection: new Float32Array(3), bias: 0, normalBias: 0, depthValues: new Float32Array(2) };
  private readonly stood = new Map<object, Stood>();
  private readonly changed: number[] = [];
  private frame = 0;
  private missed = false;
  private disposed = false;

  /** Attach `culling` (on `device`) to `scene`'s cascaded maps; the cluster draws call this once they have the culling. */
  static attach(scene: Scene, culling: ClusterScene, device: ClusterShadowDevice): ClusterShadows {
    attached.get(scene)?.dispose();
    const shadows = new ClusterShadows(scene, culling, device);
    attached.set(scene, shadows);
    return shadows;
  }

  private constructor(
    private readonly scene: Scene,
    private readonly culling: ClusterScene,
    private readonly device: ClusterShadowDevice,
  ) {
    this.depth = new ClusterDepthDraw(device, SLOTS);
  }

  /**
   * Whether cluster casters are drawn into a cascaded map: one is followed, its culling recorded and its pipelines made.
   * While false, instances cast their classic levels everywhere.
   */
  get casting(): boolean {
    for (const f of this.followed) if (f.live && this.depth.ready(f.target)) return true;
    return false;
  }

  /**
   * The shadow bin of a surface drawn with `material` (counted: `releaseShadowBin` each). `NO_BIN` when it casts no
   * shadow (blended), null when its clip can't be drawn from clusters (the instance casts classic), or when full.
   */
  shadowBin(material: Material): ClusterBinId | null {
    const queue = queueOfMaterial(material);
    if (queue !== "opaque" && queue !== "cutout") return NO_BIN;
    const texture = queue === "cutout" ? material.getAlphaTestTexture() : null;
    if (texture && texture.coordinatesIndex !== 0) return null;
    let bin = texture ? this.cutouts.get(material) : this.opaque;
    if (!bin) {
      const id = this.culling.addBin();
      if (id === null) return null;
      const cutout = texture ? { view: null, sampler: null, uvMatrix: texture.getTextureMatrix().m, cutoff: 0 } : null;
      bin = { id, refs: 0, material: texture ? material : null, texture, cutout };
      if (texture) this.cutouts.set(material, bin);
      else this.opaque = bin;
      this.bins.push(bin);
    }
    bin.refs++;
    return bin.id;
  }

  /** A surface drawn with `material`, which `shadowBin` gave a bin (not `NO_BIN` or null), no longer casts from it. */
  releaseShadowBin(material: Material): void {
    const bin = this.cutouts.get(material) ?? this.opaque;
    if (!bin || --bin.refs > 0) return;
    this.culling.removeBin(bin.id);
    this.bins.splice(this.bins.indexOf(bin), 1);
    if (bin.material) {
      this.cutouts.delete(bin.material);
      this.depth.forget(bin.material);
    } else this.opaque = null;
  }

  /**
   * Cluster caster `key` casts this frame from model box `bounds` (min x, y, z, max x, y, z) placed by `world` (16,
   * column-major): where it moved, came or went goes into `changes`.
   */
  stand(key: object, bounds: ArrayLike<number>, world: ArrayLike<number>): void {
    let s = this.stood.get(key);
    const fresh = !s;
    if (!s) this.stood.set(key, (s = { box: new Float32Array(6), at: 0 }));
    s.at = this.frame;
    const b = s.box;
    const was0 = b[0]!, was1 = b[1]!, was2 = b[2]!, was3 = b[3]!, was4 = b[4]!, was5 = b[5]!;
    worldBox(bounds, world, b);
    if (!fresh && was0 === b[0] && was1 === b[1] && was2 === b[2] && was3 === b[3] && was4 === b[4] && was5 === b[5]) return;
    if (!fresh) this.changed.push(was0, was1, was2, was3, was4, was5);
    for (let i = 0; i < 6; i++) this.changed.push(b[i]!);
  }

  /**
   * Add to `out` the boxes where cluster casters came, went or moved since the last call (ADR 0741). Once a frame; a map
   * no longer followed (its generator was made anew) lets its views and slots go.
   */
  changes(out: number[]): void {
    for (let i = this.followed.length - 1; i >= 0; i--) {
      const f = this.followed[i]!;
      if (this.frame - f.usedAt > FOLLOW_FRAMES) this.unfollow(f.generator);
    }
    for (const [key, s] of this.stood) {
      if (s.at === this.frame) continue;
      for (let i = 0; i < 6; i++) this.changed.push(s.box[i]!);
      this.stood.delete(key);
    }
    if (this.missed) {
      this.missed = false;
      for (const n of EVERYWHERE) out.push(n);
    }
    for (const n of this.changed) out.push(n);
    this.changed.length = 0;
    this.frame++;
  }

  /**
   * Each frame, for each cascaded map: draw cluster casters into its cascades, culled with the error at `pixelError`
   * shadow texels and, where `minSize` > 0, only those big enough from `eye` (ADR 0710). `wanted` says which pass of a
   * kept cascade is drawn (null: every pass draws whole). False when the scene has no room for its views.
   */
  follow(generator: ClusterShadowCascades, eye: ArrayLike<number> | null, minSize: number, pixelError: number, wanted: ClusterCastersWanted | null): boolean {
    if (this.disposed || this.culling.lost) return false;
    let f: Followed | undefined;
    for (const g of this.followed) if (g.generator === generator) f = g;
    if (!f) {
      const made = this.add(generator);
      if (!made) return false;
      f = made;
    }
    const n = generator.numCascades;
    while (f.views.length < n) {
      const id = this.culling.addView("shadow");
      if (id === null) return false;
      f.views.push(id);
      const six = new Float32Array(24);
      f.states.push({ planes: six, six, five: six.subarray(0, 20), clip: new Float32Array(16), eye: f.eye, orthographic: true, pixelScale: 1, pixelError: 1, near: 0.1, minSize: 0, layers: ALL_LAYERS, pyramid: null });
      f.passes.push({ depthStencilAttachment: { view: null, depthLoadOp: "load", depthStoreOp: "store" }, colorAttachments: [] });
    }
    if (eye) {
      f.eye[0] = eye[0]!;
      f.eye[1] = eye[1]!;
      f.eye[2] = eye[2]!;
    }
    f.minSize = eye ? minSize : 0;
    f.pixelError = pixelError;
    f.wanted = wanted;
    f.usedAt = this.frame;
    this.hook(f);
    return true;
  }

  /** Stop following `generator` (its light went or stopped casting). */
  unfollow(generator: ClusterShadowCascades): void {
    const i = this.followed.findIndex((f) => f.generator === generator);
    if (i < 0) return;
    const f = this.followed[i]!;
    this.unhook(f);
    for (const v of f.views) this.culling.removeView(v);
    this.followed.splice(i, 1);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (attached.get(this.scene) === this) attached.delete(this.scene);
    for (const f of [...this.followed]) this.unfollow(f.generator);
    for (const b of this.bins) this.culling.removeBin(b.id);
    this.bins.length = 0;
    this.cutouts.clear();
    this.opaque = null;
    this.depth.dispose();
  }

  private add(generator: ClusterShadowCascades): Followed | null {
    const used = new Set(this.followed.map((f) => f.slot));
    let slot = 0;
    while (used.has(slot)) slot += 4;
    if (slot + generator.numCascades > SLOTS) return null;
    const f: Followed = {
      generator,
      map: null,
      slot,
      views: [],
      states: [],
      target: { format: "", depthClamp: true, reverseDepth: false },
      depth: null,
      passes: [],
      bind: null,
      render: null,
      live: false,
      ready: false,
      culledAt: -1,
      usedAt: this.frame,
      wanted: null,
      eye: new Float32Array(3),
      minSize: 0,
      pixelError: 1,
    };
    this.followed.push(f);
    return f;
  }

  /** Hook the generator's map (again when it made a new one, or cleared its observers). */
  private hook(f: Followed): void {
    const map = f.generator.getShadowMap();
    if (map !== f.map) {
      this.unhook(f);
      f.map = map;
      f.depth = null;
    }
    if (!map) return;
    // After the generator's own observer, which works out the cascades; it clears them all when it makes its map anew.
    if (!f.bind || map.onBeforeBindObservable.observers.indexOf(f.bind) < 0) f.bind = map.onBeforeBindObservable.add(() => this.cull(f));
    if (!f.render || map.onAfterRenderObservable.observers.indexOf(f.render) < 0) f.render = map.onAfterRenderObservable.add(() => this.draw(f));
  }

  private unhook(f: Followed): void {
    if (f.map && f.bind) f.map.onBeforeBindObservable.remove(f.bind);
    if (f.map && f.render) f.map.onAfterRenderObservable.remove(f.render);
    f.bind = f.render = null;
    f.live = false;
  }

  /** Each cascade's view for this frame, and its culling recorded before the map's passes. */
  private cull(f: Followed): void {
    const g = f.generator, map = f.map;
    const engine = map?.getScene()?.getEngine() as (AbstractEngine & EngineInternals) | undefined;
    if (engine && f.culledAt === engine.frameId && f.live) return; // bound again this frame: culled already
    f.live = false;
    if (engine) f.culledAt = engine.frameId;
    const texture = (map?.depthStencilTexture?._hardwareTexture as { underlyingResource?: { format: string; createView(d: object): unknown } | null } | null | undefined)?.underlyingResource;
    // Only the filters that read the depth attachment (the engine's sun uses PCF or PCSS, ADR 0688).
    if (!engine || !texture || this.culling.lost || (g.filter !== FILTER_PCF && g.filter !== FILTER_PCSS)) return;
    const t = f.target;
    t.format = texture.format;
    t.depthClamp = g.depthClamp && g.filter !== FILTER_PCSS;
    t.reverseDepth = engine.useReverseDepthBuffer;
    this.depth.prepare(t);
    if (f.depth !== texture) {
      f.depth = texture;
      for (let i = 0; i < f.passes.length; i++) f.passes[i]!.depthStencilAttachment.view = texture.createView({ dimension: "2d", baseArrayLayer: i, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 });
    }
    const n = Math.min(g.numCascades, f.views.length);
    for (let i = 0; i < n; i++) {
      const transform = g.getCascadeTransformMatrix(i), projection = g.getCascadeProjectionMatrix(i);
      if (!transform || !projection) return;
      const s = f.states[i]!;
      s.clip.set(transform.m as ArrayLike<number>);
      // One texel is the cascade's height over the map's size: the error is in texels (`ClusterViewState.pixelScale`).
      const height = 2 / Math.max(Math.abs(projection.m[5]!), 1e-12);
      s.pixelScale = g.mapSize / height;
      s.pixelError = f.pixelError;
      s.minSize = f.minSize;
      // The normal bias moves a caster's vertices up to its length: a cluster that far outside still reaches the box.
      const count = cascadePlanes(transform.m, t.depthClamp, t.reverseDepth, (PAD_TEXELS * height) / g.mapSize + Math.abs(g.normalBias), s.six);
      s.planes = count === 6 ? s.six : s.five; // the culling reads the count from the length
      this.culling.setView(f.views[i]!, s);
    }
    engine._endCurrentRenderPass();
    for (let i = 0; i < n; i++) this.culling.encodeEarly(engine._renderEncoder as unknown as GpuEncoder, f.views[i]!);
    f.live = true;
    // Its pipelines were made since a kept cascade was drawn without its cluster casters: every cascade redraws.
    const ready = this.depth.ready(t);
    if (ready && !f.ready && this.bins.length) this.missed = true;
    f.ready = ready;
  }

  /** Draw the bins of the layer Babylon just drew, unless it was a kept cascade's movers. */
  private draw(f: Followed): void {
    const map = f.map as (ClusterShadowMap & { _currentLayer?: number }) | null;
    if (!map || this.bins.length === 0 || f.wanted?.() === "moving") return;
    const layer = map._currentLayer ?? 0;
    const target = f.target;
    if (!this.depth.ready(target)) return; // redrawn when they're made (`cull`)
    if (!f.live || layer >= f.views.length) {
      this.missed = true; // a kept cascade drawn without them: drawn again next frame
      return;
    }
    const g = f.generator, internals = g as unknown as CascadeInternals;
    const engine = map.getScene()!.getEngine() as unknown as EngineInternals;
    const transform = g.getCascadeTransformMatrix(layer);
    if (!transform) return;
    const st = this.state;
    st.viewProjection = transform.m;
    const d = internals._cachedDirection;
    st.lightDirection[0] = d.x;
    st.lightDirection[1] = d.y;
    st.lightDirection[2] = d.z;
    st.bias = g.bias;
    st.normalBias = g.normalBias; // this layer's (`cascadeBias.ts` sets it per layer)
    const camera = internals._getCamera(), light = g.getLight();
    const minZ = light.getDepthMinZ(camera);
    st.depthValues[0] = minZ;
    st.depthValues[1] = minZ + light.getDepthMaxZ(camera);
    const slot = f.slot + layer;
    this.depth.setSlot(slot, st);
    engine._endCurrentRenderPass();
    const pass = engine._renderEncoder.beginRenderPass(f.passes[layer]!);
    const view = f.views[layer]!, buffers = this.culling.buffers;
    for (const bin of this.bins) {
      const cutout = bin.cutout ? this.cutoutOf(bin) : null;
      if (bin.cutout && !cutout) {
        this.missed = true; // its texture is loading: drawn when it's there
        continue;
      }
      this.depth.draw(pass, target, slot, buffers, this.culling.argsOffset(view, bin.id), bin.material, cutout);
    }
    pass.end();
  }

  /** A cutout bin's alpha texture, sampler, UV matrix and cut-off as they are now; null while its texture loads. */
  private cutoutOf(bin: ShadowBin): ClusterCutout | null {
    const texture = bin.texture!, c = bin.cutout!;
    const view = (texture.getInternalTexture()?._hardwareTexture as { view?: unknown } | null | undefined)?.view;
    if (!texture.isReady() || !view) return null;
    c.view = view;
    c.sampler = this.sampler(texture.wrapU, texture.wrapV);
    c.uvMatrix = texture.getTextureMatrix().m;
    c.cutoff = (bin.material as { alphaCutOff?: number }).alphaCutOff ?? 0.4;
    return c;
  }

  /** A filtering sampler for Babylon's wrap modes (0 clamp, 1 wrap, 2 mirror), made once each. */
  private sampler(wrapU: number, wrapV: number): unknown {
    const key = clampWrap(wrapU) * 3 + clampWrap(wrapV);
    let s = this.samplers[key];
    if (!s) {
      const mode = (w: number) => (w === 0 ? "clamp-to-edge" : w === 2 ? "mirror-repeat" : "repeat");
      s = this.samplers[key] = this.device.createSampler({ label: "cluster depth alpha", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: mode(clampWrap(wrapU)), addressModeV: mode(clampWrap(wrapV)) });
    }
    return s;
  }
}

const clampWrap = (w: number): number => (w === 0 || w === 2 ? w : 1);

/**
 * The inward planes of an orthographic cascade from its world-to-clip matrix `m` (Babylon's array: clip row r is
 * `m[r], m[4 + r], m[8 + r], m[12 + r]`; WebGPU's z from 0 to w), normalised and moved `pad` outwards, into `out`: the
 * four sides (x ≥ -w, x ≤ w, y ≥ -w, y ≤ w), the far side, and the near (light) side unless the depth is clamped, which
 * draws what lies before it too. Returns the count. Reversed depth puts the near side at z = w.
 */
function cascadePlanes(m: ArrayLike<number>, clamped: boolean, reversed: boolean, pad: number, out: Float32Array): number {
  let n = 0;
  for (let p = 0; p < 6; p++) {
    // Sides: w ± x, w ± y. Then the far side and the near one: z ≥ 0 is (0, 0, 1, 0) · row, z ≤ w is w - z.
    const near = p === 5;
    if (near && clamped) break;
    const far = p === 4;
    const zIsZero = far ? reversed : !reversed; // the side at z = 0
    const r = p >> 1, sign = p & 1 ? -1 : 1;
    let a = 0, b = 0, c = 0, d = 0;
    for (let i = 0; i < 4; i++) {
      const w = m[i * 4 + 3]!;
      const v = p < 4 ? w + sign * m[i * 4 + r]! : zIsZero ? m[i * 4 + 2]! : w - m[i * 4 + 2]!;
      if (i === 0) a = v;
      else if (i === 1) b = v;
      else if (i === 2) c = v;
      else d = v;
    }
    const len = Math.hypot(a, b, c) || 1;
    out[n * 4] = a / len;
    out[n * 4 + 1] = b / len;
    out[n * 4 + 2] = c / len;
    out[n * 4 + 3] = d / len + pad;
    n++;
  }
  return n;
}

/** The world AABB of model box `b` placed by `w` (column-major), into `out`. */
function worldBox(b: ArrayLike<number>, w: ArrayLike<number>, out: Float32Array): void {
  for (let r = 0; r < 3; r++) {
    let lo = w[12 + r]!, hi = lo;
    for (let c = 0; c < 3; c++) {
      const k = w[c * 4 + r]!;
      const a = k * b[c]!, z = k * b[c + 3]!;
      lo += Math.min(a, z);
      hi += Math.max(a, z);
    }
    out[r] = lo;
    out[r + 3] = hi;
  }
}
