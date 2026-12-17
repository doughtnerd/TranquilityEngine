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
 * from a second UV set can't (the cluster vertex has one): null, and the instance casts its classic level. Each comes
 * twice: for still casters and for moving ones.
 *
 * **Kept cascades (ADR 0741).** As classic casters (`cascadeCache.ts`'s `CasterWatch`, `meshBatches.ts`'s `settle`), a
 * cluster caster that moved within its settle frames is a mover: its instance names the moving bins, drawn in a kept
 * cascade's "moving" pass (and "all"), and where it stands this frame goes to the cache's movers (`mover`,
 * `ClusterKeptCascades.moreMovers`) so it is taken away again next frame. A still one names the still bins, drawn in the
 * "still" and "all" passes; where a still one came or went goes into the cache's changes (`note`, `changes`). The
 * cluster draws decide which is which, before they upload. When the cluster casters start or stop being drawn into a map
 * (pipelines made, the views stop drawing clusters), every cascade redraws the next frame.
 *
 * **Who casts.** The scene's cluster draws attach the culling (`ClusterShadows.attach`), bin each surface with
 * `shadowBin`, mark which instances cast and settle them. While `drawsInto` a map, the classic casters of instances that
 * cast through clusters leave its cascades (`shadowCulling.ts`, `meshBatches.ts`); plain directional maps draw the
 * instances' classic levels, as before.
 *
 * **Point and spot lights** (ADR 0781 wave 5; `LocalShadowClusters`, the port `localShadows.ts` drives). Each face a
 * light's map draws this frame (ADR 0702 draws a map only when something in it changed, ADR 0711 a cube face by face) gets
 * a shadow view of its own from a pool of `LOCAL_VIEWS`, granted per frame (`claim`; a map that can't have one for every
 * face it draws casts classic that frame), culled when Babylon starts the face (perspective: the error at one texel at
 * its distance from the light, `pixelScale` the map's size × the projection's [1][1] / 2) and drawn when Babylon's pass
 * on it ends: a spot light's PCF or PCSS map into its depth, a point light's Poisson or unfiltered cube face as its
 * distance metric into the face's colour beside its depth. The ADR 0702 and 0711 decisions see the cluster casters too:
 * where still ones came or went (`note`) and where moving ones stand (`mover`) redraw the faces they reach, and a kept
 * cube face (ADR 0711 §2) draws its still bins with its static casters and its moving bins over the face restored from
 * its cache, blended by the minimum. The classic casters of instances that cast through clusters leave such a map's list.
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
import { NO_BIN, type ClusterBinId, type ClusterScene, type ClusterViewId, type ClusterViewState } from "../clusters/index";
import type { GpuEncoder } from "../gpuKernels/commands";
import { Graphics } from "../Graphics";
import type { LocalClusterBoxes, LocalClusterCasters, LocalShadowClusters } from "./localShadows";
import { queueOfMaterial } from "./queues";
import type { Sink } from "./refill";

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
/**
 * What `ClusterShadows.follow` culls a followed map's views by, read each frame: an object the caller keeps, not numbers
 * (W1-A: fractional numbers handed to a call V8 doesn't inline are boxed, each frame).
 */
export interface ClusterShadowFollow {
  /** The smallest radius over distance from the eye a cluster caster needs (ADR 0710's threshold; 0 without an eye). */
  readonly minSize: number;
  /** The error, in shadow texels, a cluster level may make (over the tier's LOD bias). */
  readonly pixelError: number;
}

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

/** The parts of Babylon 9.32's shadow generator a point or spot light's map is drawn with (`ShadowGenerator` has them all). */
export interface ClusterShadowLocal {
  getShadowMap(): ClusterShadowLocalMap | null;
  readonly filter: number;
  readonly bias: number;
  readonly normalBias: number;
  /** The face's world-to-clip matrix, as Babylon set it for the face it draws. */
  getTransformMatrix(): MatrixLike;
  getLight(): { getDepthMinZ(camera: never): number; getDepthMaxZ(camera: never): number };
}

/** The parts of such a map (Babylon's `RenderTargetTexture`). */
export interface ClusterShadowLocalMap {
  readonly depthStencilTexture: InternalTexture | null;
  getInternalTexture(): InternalTexture | null;
  getRenderSize(): number;
  getScene(): Scene | null;
  readonly isCube: boolean;
}

/** Its internals, read alongside: the face's projection and the light's position, as the generator worked them out. */
interface LocalInternals {
  _projectionMatrix: MatrixLike;
  _cachedPosition: { x: number; y: number; z: number };
  _getCamera(): unknown;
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
/** Babylon's `ShadowGenerator.FILTER_NONE` and `FILTER_POISSONSAMPLING`: a cube's filters that hold the distance metric. */
const FILTER_NONE = 0;
const FILTER_POISSON = 1;
/**
 * Point and spot lights' faces culled at once, a frame (ADR 0781 wave 5): with a camera and a sun's cascades, a point
 * light redrawing all six faces and two spots. A culling view's buffers are sized for the scene's busiest (8 MiB each,
 * `clusterDraws.ts`' capacities, which hold room for these).
 */
const LOCAL_VIEWS = 8;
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
/** Changed places told apart before they're asked for (as `meshBatches.ts`'s). */
const MOST_CHANGES = 256;

/** A kept cascaded map's side (ADR 0741, `cascadeCache.ts`): which pass is drawn, and who else has movers in a cascade. */
export interface ClusterKeptCascades {
  /** Which of a kept cascade's passes is being drawn. */
  readonly wanted: () => "all" | "still" | "moving";
  /** Appends to `out` the boxes of other movers (six numbers each) that reach cascade `layer`; set by the follower. */
  moreMovers: ((layer: number, out: number[]) => void) | null;
}

/** A surface's shadow bin: the opaque one, or a cutout material's; for still casters or moving ones. */
interface ShadowBin {
  readonly id: ClusterBinId;
  readonly moving: boolean;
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
  /** Cluster casters were drawn into it at the last culling (`drawsInto`). */
  drawing: boolean;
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
  kept: ClusterKeptCascades | null;
  /** `ClusterKeptCascades.moreMovers` for this map: the cluster movers reaching a cascade. */
  readonly movers: (layer: number, out: number[]) => void;
  readonly eye: Float32Array;
  minSize: number;
  pixelError: number;
}

/** A point or spot light's map drawn with cluster casters: its targets, its faces' passes and the views they were granted. */
interface LocalFollowed {
  readonly generator: ClusterShadowLocal;
  map: ClusterShadowLocalMap | null;
  /** Its target, and a kept cube face's movers' (the colour blended by the minimum). */
  readonly target: { format: string; depthClamp: boolean; reverseDepth: boolean; distance: string | undefined; minBlend: boolean };
  readonly movers: { format: string; depthClamp: boolean; reverseDepth: boolean; distance: string | undefined; minBlend: boolean };
  depth: unknown;
  colour: unknown;
  readonly passes: { colorAttachments: { view: unknown; loadOp: "load"; storeOp: "store" }[]; depthStencilAttachment: { view: unknown; depthLoadOp: "load"; depthStoreOp: "store"; stencilLoadOp?: "load"; stencilStoreOp?: "store" } }[];
  /** Per face: the pool view it was granted this frame (-1: none), and the engine frame it was culled in. */
  readonly faceView: number[];
  readonly culledAt: number[];
  grantedAt: number;
  /** Faces whose cluster draws were missed (a cutout's texture loading), a bit each: drawn again next frame. */
  missed: number;
  /** The `boxes` frame it was last asked about. */
  usedAt: number;
}

/** A face's culling: as a cascade's, perspective. */
interface LocalViewState {
  planes: Float32Array;
  readonly six: Float32Array;
  readonly clip: Float32Array;
  readonly eye: Float32Array;
  readonly orthographic: false;
  pixelScale: number;
  pixelError: number;
  near: number;
  readonly minSize: 0;
  readonly layers: number;
  readonly pyramid: null;
}

const attached = new WeakMap<object, ClusterShadows>();

/**
 * Where cluster casters' boxes go besides the kept cascades (ADR 0782 T25: the virtual shadow maps, which hold no caster
 * row for them): a still one came, went or changed at `box` (`mover` false), or a moving one stands there this frame.
 */
export type ClusterCasterBoxes = (box: ArrayLike<number>, offset: number, mover: boolean) => void;

/** The cluster shadows attached to `scene`'s cluster culling, or null. */
export function clusterShadowsOf(scene: Scene | null): ClusterShadows | null {
  return (scene && attached.get(scene)) ?? null;
}

/** @internal One scene's cluster casters in its cascaded shadow maps, and in its point and spot lights' maps. */
export class ClusterShadows implements LocalShadowClusters {
  private readonly depth: ClusterDepthDraw;
  /** The opaque bins and each cutout material's, still ([0]) and moving ([1]). */
  private readonly opaque: (ShadowBin | null)[] = [null, null];
  private readonly cutouts = [new Map<Material, ShadowBin>(), new Map<Material, ShadowBin>()];
  private readonly bins: ShadowBin[] = [];
  private readonly followed: Followed[] = [];
  private readonly samplers: unknown[] = [];
  private readonly state = { viewProjection: null as unknown as ArrayLike<number>, lightDirection: new Float32Array(3), bias: 0, normalBias: 0, depthValues: new Float32Array(2) };
  /** A point or spot light's face's values: the light a position. */
  private readonly localDepth = { viewProjection: null as unknown as ArrayLike<number>, lightDirection: new Float32Array(3), lightPosition: true, bias: 0, normalBias: 0, depthValues: new Float32Array(2) };
  /** Where still cluster casters came or went since `changes`; where moving ones stand this frame (six numbers each). */
  private readonly changed: number[] = [];
  private readonly moverBoxes: number[] = [];
  private frame = 0;
  private missed = false;
  private active = true;
  private disposed = false;
  /** Where the casters' boxes also go (the virtual shadow maps', T25), or null. */
  private boxes: ClusterCasterBoxes | null = null;
  /** Point and spot lights' maps, their pool of views (made as needed) and what this frame granted. */
  private readonly locals: LocalFollowed[] = [];
  private readonly localViews: ClusterViewId[] = [];
  private readonly localStates: LocalViewState[] = [];
  private localUsed = 0;
  private localFrame = -1;
  /**
   * What the local maps see: where still casters came or went since the last frame asked (`noted`, its first
   * `notedCount` numbers, copied in), and the movers. Written by index, never emptied: V8 gives an emptied array's
   * storage back, and the next push grows a new one (W1-A).
   */
  private readonly noted: number[] = [];
  private notedCount = 0;
  private readonly local: { readonly changes: number[]; changeCount: number; readonly movers: number[] } = { changes: [], changeCount: 0, movers: this.moverBoxes };
  private boxesFrame = -1;
  /** The pixel error the local faces cull with (the cascades' `follow` sets it; one texel over the tier's LOD bias). */
  private localError = 1;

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
    this.depth = new ClusterDepthDraw(device, SLOTS + LOCAL_VIEWS);
  }

  /** The cluster culling the casters are drawn from (ADR 0782 T25: the virtual shadow maps cull views of their own in it). */
  get clusterScene(): ClusterScene {
    return this.culling;
  }

  /**
   * The opaque shadow bin of still casters, or of `moving` ones (null while no surface uses one): what the virtual shadow
   * maps' cluster pairs draw (T25).
   */
  opaqueBin(moving: boolean): ClusterBinId | null {
    return this.opaque[moving ? 1 : 0]?.id ?? null;
  }

  /** Whether the instances are uploaded each frame (some view draws clusters): only then may their bins be drawn. */
  get uploading(): boolean {
    return this.active && !this.disposed;
  }

  /** Where the casters' boxes also go from now on (null: nowhere): the virtual shadow maps' invalidation (T25). */
  setCasterBoxes(boxes: ClusterCasterBoxes | null): void {
    this.boxes = boxes;
  }

  /**
   * Whether cluster casters are drawn into a cascaded map: one is followed, its culling recorded and its pipelines made.
   * While false, instances cast their classic levels everywhere.
   */
  get casting(): boolean {
    for (const f of this.followed) if (this.draws(f)) return true;
    return false;
  }

  /**
   * Whether cluster casters are drawn into `generator`'s cascades this frame (known once its map bound): then the classic
   * casters of instances that cast through clusters leave them.
   */
  drawsInto(generator: ClusterShadowCascades): boolean {
    for (const f of this.followed) if (f.generator === generator) return this.draws(f);
    return false;
  }

  /**
   * Whether the cluster draws upload their instances each frame (some view draws clusters). While not, nothing is drawn
   * into the maps: what the instances last uploaded may be stale.
   */
  setActive(active: boolean): void {
    this.active = active;
  }

  /**
   * The shadow bin of a surface drawn with `material`, by casters standing still or by `moving` ones (counted:
   * `releaseShadowBin` each). `NO_BIN` when it casts no shadow (blended), null when its clip can't be drawn from
   * clusters (the instance casts classic), or when full.
   */
  shadowBin(material: Material, moving = false): ClusterBinId | null {
    const queue = queueOfMaterial(material);
    if (queue !== "opaque" && queue !== "cutout") return NO_BIN;
    const texture = queue === "cutout" ? material.getAlphaTestTexture() : null;
    if (texture && texture.coordinatesIndex !== 0) return null;
    // Under virtual shadow maps a cluster caster is drawn opaque (ADR 0782 T25 has no cutout cluster pairs yet): a cutout
    // surface keeps its instance's classic caster.
    if (queue === "cutout" && Graphics.tier.virtualShadows && this.scene.getEngine().isWebGPU) return null;
    const k = moving ? 1 : 0;
    let bin = texture ? this.cutouts[k]!.get(material) : this.opaque[k];
    if (!bin) {
      const id = this.culling.addBin();
      if (id === null) return null;
      const cutout = texture ? { view: null, sampler: null, uvMatrix: texture.getTextureMatrix().m, cutoff: 0 } : null;
      bin = { id, moving, refs: 0, material: texture ? material : null, texture, cutout };
      if (texture) this.cutouts[k]!.set(material, bin);
      else this.opaque[k] = bin;
      this.bins.push(bin);
    }
    bin.refs++;
    return bin.id;
  }

  /** A surface drawn with `material`, which `shadowBin` gave a bin (not `NO_BIN` or null), no longer casts from it. */
  releaseShadowBin(material: Material, moving = false): void {
    const k = moving ? 1 : 0;
    const bin = this.cutouts[k]!.get(material) ?? this.opaque[k];
    if (!bin || --bin.refs > 0) return;
    this.culling.removeBin(bin.id);
    this.bins.splice(this.bins.indexOf(bin), 1);
    if (bin.material) {
      this.cutouts[k]!.delete(bin.material);
      if (!this.cutouts[1 - k]!.has(bin.material)) this.depth.forget(bin.material);
    } else this.opaque[k] = null;
  }

  /** A still cluster caster came or went at world box `box` (six numbers from `o`): the kept cascades it reaches redraw. */
  note(box: ArrayLike<number>, o = 0): void {
    this.boxes?.(box, o, false);
    this.notedCount = noteInto(this.noted, this.notedCount, box, o);
    const c = this.changed;
    if (c.length && c[0] === EVERYWHERE[0]) return;
    // Past that many (or with no kept cascade asking), the box that holds everything.
    if (c.length >= MOST_CHANGES * 6) {
      c.length = 0;
      for (const n of EVERYWHERE) c.push(n);
      return;
    }
    for (let i = 0; i < 6; i++) c.push(box[o + i]!);
  }

  /** The cluster movers are noted anew (`mover`), once a frame before the maps draw. */
  clearMovers(): void {
    this.moverBoxes.length = 0;
  }

  /** A moving cluster caster stands at world box `box` this frame: drawn in kept cascades' movers passes, and taken away next frame. */
  mover(box: ArrayLike<number>): void {
    this.boxes?.(box, 0, true);
    for (let i = 0; i < 6; i++) this.moverBoxes.push(box[i]!);
  }

  /**
   * Add to `out` the boxes where still cluster casters came or went since the last call (ADR 0741). Once a frame; a map
   * no longer followed (its generator was made anew) lets its views and slots go.
   */
  changes(out: Sink<number>): void {
    for (let i = this.followed.length - 1; i >= 0; i--) {
      const f = this.followed[i]!;
      if (this.frame - f.usedAt > FOLLOW_FRAMES) this.unfollow(f.generator);
    }
    if (this.missed) {
      this.missed = false;
      for (const n of EVERYWHERE) out.push(n);
    }
    // Indexed, and emptied only when it holds something (W1-A): `for…of` made an iterator whenever V8 didn't inline around it.
    const changed = this.changed;
    for (let i = 0; i < changed.length; i++) out.push(changed[i]!);
    if (changed.length) changed.length = 0;
    this.frame++;
  }

  /**
   * Each frame, for each cascaded map: draw cluster casters into its cascades, culled with the error at `settings.pixelError`
   * shadow texels and, where `settings.minSize` > 0, only those big enough from `eye` (ADR 0710). `kept` says which pass of a kept
   * cascade is drawn and takes the cluster movers (null: every pass draws whole). False when the scene has no room for its
   * views.
   */
  follow(generator: ClusterShadowCascades, eye: ArrayLike<number> | null, settings: ClusterShadowFollow, kept: ClusterKeptCascades | null): boolean {
    if (this.disposed || this.culling.lost) return false;
    let f: Followed | undefined;
    for (let i = 0; i < this.followed.length; i++) if (this.followed[i]!.generator === generator) f = this.followed[i];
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
    f.minSize = eye ? settings.minSize : 0;
    f.pixelError = this.localError = settings.pixelError;
    f.kept = kept;
    if (kept && kept.moreMovers !== f.movers) kept.moreMovers = f.movers;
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
    if (f.kept?.moreMovers === f.movers) f.kept.moreMovers = null;
    for (const v of f.views) this.culling.removeView(v);
    this.followed.splice(i, 1);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (attached.get(this.scene) === this) attached.delete(this.scene);
    for (const f of [...this.followed]) this.unfollow(f.generator);
    for (const v of this.localViews) this.culling.removeView(v);
    this.localViews.length = 0;
    this.locals.length = 0;
    for (const b of this.bins) this.culling.removeBin(b.id);
    this.bins.length = 0;
    for (const c of this.cutouts) c.clear();
    this.opaque[0] = this.opaque[1] = null;
    this.depth.dispose();
  }

  /** `LocalShadowClusters`: this frame's boxes; the first ask of a frame takes what was noted since the last. */
  frameBoxes(frame: number): LocalClusterBoxes {
    if (frame !== this.boxesFrame) {
      this.boxesFrame = frame;
      const changes = this.local.changes, noted = this.noted, n = this.notedCount;
      for (let i = 0; i < n; i++) {
        if (i < changes.length) changes[i] = noted[i]!;
        else changes.push(noted[i]!);
      }
      this.local.changeCount = n;
      this.notedCount = 0;
      // A map no longer asked about (its light went, or stopped casting) lets go of its passes.
      const locals = this.locals;
      for (let i = locals.length - 1; i >= 0; i--) if (frame - locals[i]!.usedAt > FOLLOW_FRAMES) locals.splice(i, 1);
    }
    return this.local;
  }

  /** `LocalShadowClusters`: a spot light's PCF or PCSS map, or a point light's distance cube, its pipelines made. */
  canDraw(generator: ClusterShadowLocal): boolean {
    if (!this.active || this.disposed || this.culling.lost || this.bins.length === 0) return false;
    const map = generator.getShadowMap();
    const engine = map?.getScene()?.getEngine() as (AbstractEngine & EngineInternals) | undefined;
    if (!map || !engine) return false;
    const cube = map.isCube;
    const filter = generator.filter;
    if (cube ? filter !== FILTER_POISSON && filter !== FILTER_NONE : filter !== FILTER_PCF && filter !== FILTER_PCSS) return false;
    const depth = resourceOf(map.depthStencilTexture);
    const colour = cube ? resourceOf(map.getInternalTexture()) : null;
    if (!depth || (cube && !colour)) return false;
    let f = this.localOf(generator);
    if (!f) this.locals.push((f = localFollowed(generator)));
    f.usedAt = this.boxesFrame;
    const t = f.target, m = f.movers;
    t.format = m.format = depth.format;
    t.reverseDepth = m.reverseDepth = engine.useReverseDepthBuffer;
    t.distance = m.distance = colour ? colour.format : undefined;
    this.depth.prepare(t);
    if (cube) this.depth.prepare(m);
    if (f.map !== map || f.depth !== depth || f.colour !== colour) attachFaces(f, map, depth, colour);
    return this.depth.ready(t) && (!cube || this.depth.ready(m));
  }

  /** `LocalShadowClusters`: faces of the map whose cluster draws were missed, forgotten once asked. */
  missedFaces(generator: ClusterShadowLocal): number {
    const f = this.localOf(generator);
    if (!f) return 0;
    const missed = f.missed;
    f.missed = 0;
    return missed;
  }

  /** `LocalShadowClusters`: a view from the pool for each face drawn this frame; none when there aren't enough. */
  claim(generator: ClusterShadowLocal, frame: number, drawing: readonly boolean[]): boolean {
    const f = this.localOf(generator);
    if (!f) return false;
    if (frame !== this.localFrame) {
      this.localFrame = frame;
      this.localUsed = 0;
    }
    let count = 0;
    for (let face = 0; face < drawing.length; face++) if (drawing[face]) count++;
    f.grantedAt = frame;
    f.faceView.fill(-1);
    if (this.localUsed + count > LOCAL_VIEWS) return false;
    while (this.localViews.length < this.localUsed + count) {
      const id = this.culling.addView("shadow");
      if (id === null) return false;
      this.localViews.push(id);
      const six = new Float32Array(24);
      this.localStates.push({ planes: six, six, clip: new Float32Array(16), eye: new Float32Array(3), orthographic: false, pixelScale: 1, pixelError: 1, near: 0.1, minSize: 0, layers: ALL_LAYERS, pyramid: null });
    }
    for (let face = 0; face < drawing.length; face++) if (drawing[face]) f.faceView[face] = this.localUsed++;
    return true;
  }

  /**
   * `LocalShadowClusters`: Babylon is about to draw face `face` (the generator has set its matrices): the face's view is
   * culled, once a frame, before Babylon's pass on it begins, and its depth values set.
   */
  beforeFace(generator: ClusterShadowLocal, face: number): void {
    const f = this.localOf(generator);
    const engine = f?.map?.getScene()?.getEngine() as (AbstractEngine & EngineInternals) | undefined;
    if (!f || !engine || f.grantedAt !== engine.frameId || f.culledAt[face] === engine.frameId) return;
    const v = f.faceView[face] ?? -1;
    if (v < 0) return;
    f.culledAt[face] = engine.frameId;
    const internals = generator as unknown as LocalInternals;
    const transform = generator.getTransformMatrix().m, projection = internals._projectionMatrix.m;
    const p = internals._cachedPosition;
    const camera = internals._getCamera(), light = generator.getLight();
    const minZ = light.getDepthMinZ(camera as never), maxZ = light.getDepthMaxZ(camera as never);
    const s = this.localStates[v]!;
    s.clip.set(transform as ArrayLike<number>);
    s.eye[0] = p.x;
    s.eye[1] = p.y;
    s.eye[2] = p.z;
    // Pixels per unit of error at distance 1; the error divides by the distance from the light, no nearer than its near.
    const size = f.map!.getRenderSize(), scale = Math.abs(projection[5]!);
    s.pixelScale = (size * scale) / 2;
    s.pixelError = this.localError;
    s.near = Math.max(minZ, 1e-3);
    // Padded by the normal bias's reach and two texels at the far side (a texel there is the widest).
    PAD[0] = Math.abs(generator.normalBias) + (PAD_TEXELS * 2 * maxZ) / Math.max(size * scale, 1e-6);
    cascadePlanes(transform, false, engine.useReverseDepthBuffer, s.six); // all six: no depth clamping
    const st = this.localDepth;
    st.viewProjection = transform;
    st.lightDirection[0] = p.x;
    st.lightDirection[1] = p.y;
    st.lightDirection[2] = p.z;
    st.bias = generator.bias;
    st.normalBias = generator.normalBias;
    st.depthValues[0] = minZ;
    st.depthValues[1] = minZ + maxZ;
    this.depth.setSlot(SLOTS + v, this.localDepth);
    this.culling.setView(this.localViews[v]!, s as unknown as ClusterViewState);
    engine._endCurrentRenderPass();
    this.culling.encodeEarly(engine._renderEncoder as unknown as GpuEncoder, this.localViews[v]!);
  }

  /**
   * `LocalShadowClusters`: Babylon's pass on face `face` ended, having drawn `which` casters: the face's bins drawn after
   * it, in a pass of their own on the face (its depth, and a cube's colour), a kept cube face's movers blended by the minimum.
   */
  afterFace(generator: ClusterShadowLocal, face: number, which: LocalClusterCasters): void {
    const f = this.localOf(generator);
    const engine = f?.map?.getScene()?.getEngine() as (AbstractEngine & EngineInternals) | undefined;
    if (!f || !engine || f.culledAt[face] !== engine.frameId || this.bins.length === 0) return;
    const v = f.faceView[face] ?? -1;
    if (v < 0) return;
    const target = which === "moving" ? f.movers : f.target;
    engine._endCurrentRenderPass();
    const pass = engine._renderEncoder.beginRenderPass(f.passes[face]!);
    const view = this.localViews[v]!, buffers = this.culling.buffers, bins = this.bins;
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i]!;
      if (which !== "all" && bin.moving !== (which === "moving")) continue;
      const cutout = bin.cutout ? this.cutoutOf(bin) : null;
      if (bin.cutout && !cutout) {
        f.missed |= 1 << face; // its texture is loading: the face is drawn again when it's there
        continue;
      }
      this.depth.draw(pass, target, SLOTS + v, buffers, this.culling.argsOffset(view, bin.id), bin.material, cutout);
    }
    pass.end();
  }

  private localOf(generator: ClusterShadowLocal): LocalFollowed | null {
    const locals = this.locals;
    for (let i = 0; i < locals.length; i++) if (locals[i]!.generator === generator) return locals[i]!;
    return null;
  }

  private add(generator: ClusterShadowCascades): Followed | null {
    const used = new Set(this.followed.map((f) => f.slot));
    let slot = 0;
    while (used.has(slot)) slot += 4;
    if (slot + generator.numCascades > SLOTS) return null;
    const f: Followed = {
      movers: (layer, out) => this.moversInto(f, layer, out),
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
      drawing: false,
      culledAt: -1,
      usedAt: this.frame,
      kept: null,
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
    const engine = f.map?.getScene()?.getEngine() as (AbstractEngine & EngineInternals) | undefined;
    if (engine && f.culledAt === engine.frameId && f.live) return; // bound again this frame: culled already
    if (engine) f.culledAt = engine.frameId;
    this.record(f, engine);
    this.culled(f);
  }

  private record(f: Followed, engine: (AbstractEngine & EngineInternals) | undefined): void {
    const g = f.generator, map = f.map;
    f.live = false;
    const texture = (map?.depthStencilTexture?._hardwareTexture as { underlyingResource?: { format: string; createView(d: object): unknown } | null } | null | undefined)?.underlyingResource;
    // Only the filters that read the depth attachment (the engine's sun uses PCF or PCSS, ADR 0688).
    if (!this.active || !engine || !texture || this.culling.lost || (g.filter !== FILTER_PCF && g.filter !== FILTER_PCSS)) return;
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
      PAD[0] = (PAD_TEXELS * height) / g.mapSize + Math.abs(g.normalBias);
      const count = cascadePlanes(transform.m, t.depthClamp, t.reverseDepth, s.six);
      s.planes = count === 6 ? s.six : s.five; // the culling reads the count from the length
      this.culling.setView(f.views[i]!, s);
    }
    engine._endCurrentRenderPass();
    for (let i = 0; i < n; i++) this.culling.encodeEarly(engine._renderEncoder as unknown as GpuEncoder, f.views[i]!);
    f.live = n === g.numCascades;
  }

  /** Whether cluster casters are drawn into `f` this frame: culled for every cascade, with its pipelines made. */
  private draws(f: Followed): boolean {
    return this.active && f.live && this.depth.ready(f.target);
  }

  /**
   * After a culling: cluster casters start or stop being drawn into `f` (pipelines made, the views stop drawing
   * clusters), so the classic casters of their instances come back or go: every kept cascade redraws.
   */
  private culled(f: Followed): void {
    const drawing = this.draws(f);
    if (drawing !== f.drawing && this.bins.length) this.missed = true;
    f.drawing = drawing;
  }

  /** The cluster movers' boxes that reach cascade `layer` of `f` (its planes as culled this frame) into `out`. */
  private moversInto(f: Followed, layer: number, out: number[]): void {
    if (!this.draws(f) || layer >= f.states.length) return;
    const planes = f.states[layer]!.planes, boxes = this.moverBoxes;
    for (let o = 0; o < boxes.length; o += 6) {
      if (!boxInPlanes(boxes, o, planes)) continue;
      for (let i = 0; i < 6; i++) out.push(boxes[o + i]!);
    }
  }

  /**
   * Draw the bins of the layer Babylon just drew: in a kept cascade's "still" pass the still casters' bins, in its
   * "moving" pass the movers', otherwise both.
   */
  private draw(f: Followed): void {
    const map = f.map as (ClusterShadowMap & { _currentLayer?: number }) | null;
    if (!map || this.bins.length === 0 || !this.draws(f)) return; // the classic casters cast instead
    const layer = map._currentLayer ?? 0;
    const target = f.target;
    if (layer >= f.views.length) {
      this.missed = true; // a kept cascade drawn without them: drawn again next frame
      return;
    }
    const wanted = f.kept?.wanted() ?? "all";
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
      if (wanted !== "all" && bin.moving !== (wanted === "moving")) continue;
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

/** A texture's WebGPU resource (format and views), or null. */
function resourceOf(texture: InternalTexture | null | undefined): { format: string; createView(d: object): unknown } | null {
  return (texture?._hardwareTexture as { underlyingResource?: { format: string; createView(d: object): unknown } | null } | null | undefined)?.underlyingResource ?? null;
}

/** `f`'s faces' passes on `map`'s new textures: a layer of the depth (each face's, when it has six) and of the colour. */
function attachFaces(f: LocalFollowed, map: ClusterShadowLocalMap, depth: { format: string; createView(d: object): unknown }, colour: { createView(d: object): unknown } | null): void {
  f.map = map;
  f.depth = depth;
  f.colour = colour;
  const stencil = depth.format.includes("stencil");
  const layered = map.isCube && !!map.depthStencilTexture?.isCube;
  const at = (texture: { createView(d: object): unknown }, layer: number) => texture.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 });
  for (let face = 0; face < (map.isCube ? 6 : 1); face++) {
    const pass = f.passes[face]!;
    pass.depthStencilAttachment = { view: at(depth, layered ? face : 0), depthLoadOp: "load", depthStoreOp: "store", ...(stencil ? { stencilLoadOp: "load" as const, stencilStoreOp: "store" as const } : {}) };
    pass.colorAttachments = colour ? [{ view: at(colour, face), loadOp: "load", storeOp: "store" }] : [];
  }
}

function localFollowed(generator: ClusterShadowLocal): LocalFollowed {
  const passes: LocalFollowed["passes"] = [];
  for (let face = 0; face < 6; face++) passes.push({ colorAttachments: [], depthStencilAttachment: { view: null, depthLoadOp: "load", depthStoreOp: "store" } });
  return {
    generator,
    map: null,
    target: { format: "", depthClamp: false, reverseDepth: false, distance: undefined, minBlend: false },
    movers: { format: "", depthClamp: false, reverseDepth: false, distance: undefined, minBlend: true },
    depth: null,
    colour: null,
    passes,
    faceView: [-1, -1, -1, -1, -1, -1],
    culledAt: [-1, -1, -1, -1, -1, -1],
    grantedAt: -1,
    missed: 0,
    usedAt: -1,
  };
}

/**
 * Write box `box[o]` (six numbers) into `c` after its first `count` numbers, by index; past `MOST_CHANGES`, the box that
 * holds everything instead. Returns the new count.
 */
function noteInto(c: number[], count: number, box: ArrayLike<number>, o: number): number {
  if (count && c[0] === EVERYWHERE[0]) return count;
  const whole = count >= MOST_CHANGES * 6;
  const at = whole ? 0 : count;
  for (let i = 0; i < 6; i++) {
    const n = whole ? EVERYWHERE[i]! : box[o + i]!;
    if (at + i < c.length) c[at + i] = n;
    else c.push(n);
  }
  return at + 6;
}

/** `cascadePlanes`' padding, handed over in a typed array: a fractional argument to a call V8 doesn't inline is boxed (W1-A). */
const PAD = new Float64Array(1);

/**
 * The inward planes of a cascade or a light's face from its world-to-clip matrix `m` (Babylon's array: clip row r is
 * `m[r], m[4 + r], m[8 + r], m[12 + r]`; WebGPU's z from 0 to w), normalised and moved `PAD[0]` outwards, into `out`:
 * the four sides (x ≥ -w, x ≤ w, y ≥ -w, y ≤ w), the far side, and the near (light) side unless the depth is clamped,
 * which draws what lies before it too. Returns the count. Reversed depth puts the near side at z = w.
 */
function cascadePlanes(m: ArrayLike<number>, clamped: boolean, reversed: boolean, out: Float32Array): number {
  const pad = PAD[0]!;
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
    const len = Math.sqrt(a * a + b * b + c * c) || 1; // a three-argument `Math.hypot` boxes (CPU pass 4)
    out[n * 4] = a / len;
    out[n * 4 + 1] = b / len;
    out[n * 4 + 2] = c / len;
    out[n * 4 + 3] = d / len + pad;
    n++;
  }
  return n;
}

/** Whether the world AABB at `box[o]` reaches the inside of every plane (4 numbers each): its furthest corner along each. */
function boxInPlanes(box: ArrayLike<number>, o: number, planes: ArrayLike<number>): boolean {
  for (let p = 0; p < planes.length; p += 4) {
    const a = planes[p]!, b = planes[p + 1]!, c = planes[p + 2]!;
    const x = a >= 0 ? box[o + 3]! : box[o]!, y = b >= 0 ? box[o + 4]! : box[o + 1]!, z = c >= 0 ? box[o + 5]! : box[o + 2]!;
    if (a * x + b * y + c * z + planes[p + 3]! < 0) return false;
  }
  return true;
}
