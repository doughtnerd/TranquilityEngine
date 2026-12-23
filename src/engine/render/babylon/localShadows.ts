/**
 * Point and spot lights' shadow maps (ADR 0702): each draws only the casters within the light's reach, and only when
 * something it would draw changed, as Unreal caches the shadow maps of movable lights whose casters didn't move and
 * Unity HDRP updates shadows on demand. Before, every such map drew every caster in the scene (a point light: six
 * times) every frame, half the tech demo's frame time.
 *
 * A map is drawn again when its generator is new, the light moved, turned or changed its reach, or a caster within
 * reach changed: came or went, moved (its world matrix's `updateFlag`), was shown or hidden, had its thin instances
 * rewritten (`markThinInstancesChanged`), or is animated by a skeleton or morph targets (drawn every frame, as Unreal
 * draws movable casters every frame). Otherwise the map keeps what it drew last. Vertex animation done in a shader
 * (wind) isn't seen: such casters' point and spot shadows hold still between other changes.
 *
 * ADR 0711: a point light's six cube faces are decided one by one. Each face gets only the casters its frustum reaches
 * (Babylon draws a cube map's whole render list into every face), and a face whose casters didn't change keeps what it
 * drew: it gets no casters and isn't cleared.
 *
 * ADR 0711 §2, as Unreal caches movable lights' static casters: a caster that is animated, or moved within the last
 * `SETTLE_FRAMES` frames, is a mover; the rest are static. Each face's static casters are drawn into the map only when
 * they change, then copied into a cache cube (`cubeFaceCopy.ts`); a face with movers is restored from the cache each
 * frame and only its movers are drawn over it, blended by the minimum (the map holds distances: the nearer wins, so no
 * depth buffer needs restoring). A villager walking past a fire costs one copy and the villager's own draws per face it
 * is in. Only maps that hold blendable distances split this way (point lights' Poisson or unfiltered maps in half
 * float); others draw a face's movers with its static casters, as above.
 *
 * ADR 0781 wave 5: with a scene's cluster casters (`LocalShadowClusters`, `clusterShadows.ts`) a map whose kind they can
 * draw (a spot light's PCF or PCSS map, a point light's distance cube) has them drawn into each face it draws, after
 * Babylon's casters, and the classic casters of instances that cast through clusters leave its lists (the expander's
 * sources without them, ADR 0542 §3). Where still cluster casters came or went, and where moving ones stand, count as
 * the classic casters' changes and movers do. A frame that can't have a culling view for every face it draws draws the
 * map classic.
 *
 * ADR 0821 gap 23: a caster that stands for many (a mesh batch's casters source, ADR 0542 §3: one Babylon mesh for every
 * instance of a model in the scene) is neither tested nor keyed as a mesh. Its bounds are the scene's, so every light
 * reached it and drew every instance, and its instance version changes when any instance moves anywhere, so no map
 * kept what it drew. A frame's `LocalBatchCasters` say instead where still instances came, went or changed and where
 * moving ones stand; a face is drawn again where one of those reaches it, and a face that draws lists, in each such
 * caster's place, the expander's own mesh for that face: the instances inside the light's reach, the cone's or the
 * cube face's sides (`CascadeExpander.beginReach` and `expand`, as a cascade's `begin`). A split face keeps its still instances
 * and draws its moving ones over them. An instance animated in a shader (wind, a crossfade's dither) counts as
 * moving there, so unlike a mesh of that kind it redraws the faces it is in every frame.
 *
 * ADR 0816 §3: a warm-up draw (`warmDraws.ts`) is drawn into every face of every map, whatever the light reaches, so its
 * shadow-depth pipeline for each kind of light is made while the warm-up runs and not when a caster first comes within
 * reach. Where the light's own tests leave it out it can't cover a texel, so it is no part of what a face keeps: a
 * face drawn this frame lists it with its casters, and a face that keeps what it drew lists the frame's warm-up draws
 * alone and isn't cleared. Where the tests pass it counts as any caster (the face is drawn again when it goes). It is
 * never a mover: gone in a few frames, it starts no split and keeps no cache.
 *
 * A caster drawn as a mover is drawn with another pipeline than as a static caster (on WebGPU the blend is part of a
 * pipeline's key, `webgpuCacheRenderPipeline.js`), so a map of the kind that splits (`couldSplit`) draws the frame's
 * warm-up draws once more in a mover's state, whether it has split or not: every face lists them alone, isn't cleared and
 * blends by the minimum. Nothing is restored first, so the map needs no cache for it: a pipeline follows the target's
 * formats and sample count (the map's own, which the movers are drawn into), the blend and depth state and the
 * caster's shader and vertex layout, not what the face holds. To a face the draw can do no more than the static casters'
 * render does with the same draws: where one covers a texel, the nearer distance stays.
 */
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { EventState } from "@babylonjs/core/Misc/observable.js";
import { CubeFaceCopy } from "./cubeFaceCopy";
import { Refill } from "./refill";
import { casterListId, type CascadeExpander, type ReachPlane } from "./shadowCulling";
import { isWarmDraw } from "./warmDraws";

/** Each mesh's thin-instance version: bumped whenever its instance buffers are rewritten. */
const thinVersions = new WeakMap<AbstractMesh, number>();

/** Note that `mesh`'s thin instances were rewritten (moved, added or removed), so shadow maps that draw it draw again. */
export function markThinInstancesChanged(mesh: AbstractMesh): void {
  thinVersions.set(mesh, (thinVersions.get(mesh) ?? 0) + 1);
}

/** How many times `mesh`'s thin instances were marked as changed. */
export function thinInstancesVersion(mesh: AbstractMesh): number {
  return thinVersions.get(mesh) ?? 0;
}

/** Which cluster casters a face's draw takes: with every caster, a kept face's static ones, or its movers. */
export type LocalClusterCasters = "all" | "still" | "moving";

/** A frame's cluster caster boxes, six numbers each (min x, y, z, max x, y, z). */
export interface LocalClusterBoxes {
  /** Where still cluster casters came, went or changed since the last frame: the first `changeCount` numbers. */
  readonly changes: readonly number[];
  readonly changeCount: number;
  /** Where moving ones stand this frame. */
  readonly movers: readonly number[];
}

/**
 * The scene's cluster casters in point and spot lights' maps (ADR 0781 wave 5), as `localShadowFrame` and a map's hooks
 * drive them (`ClusterShadows` is one).
 */
export interface LocalShadowClusters {
  /** This frame's boxes (`frame`: the engine's frame id); asked first, once or more a frame. */
  frameBoxes(frame: number): LocalClusterBoxes;
  /** Whether cluster casters can be drawn into `generator`'s map (its kind, its pipelines made, something to draw). */
  canDraw(generator: ShadowGenerator): boolean;
  /** The faces (a bit each) whose cluster casters weren't all drawn last time, forgotten once asked. */
  missedFaces(generator: ShadowGenerator): number;
  /** A culling view for each face with `drawing[face]` this frame: false (and none) when there aren't that many left. */
  claim(generator: ShadowGenerator, frame: number, drawing: readonly boolean[]): boolean;
  /** Babylon is about to draw face `face` of the map, its matrices set: its cluster casters are culled (once a frame). */
  beforeFace(generator: ShadowGenerator, face: number): void;
  /** Babylon drew face `face` with `which` casters: the face's cluster casters of that kind are drawn into it. */
  afterFace(generator: ShadowGenerator, face: number, which: LocalClusterCasters): void;
}

/**
 * The casters that stand for many (ADR 0821 gap 23), as a frame hands them to every point and spot light's map: what
 * expands them, and the frame's boxes (six numbers each: min x, y, z, max x, y, z).
 */
export interface LocalBatchCasters {
  readonly expander: CascadeExpander;
  /** Where still ones came, went or changed since the frame before. */
  readonly changes: readonly number[];
  /** Where moving ones stand this frame. */
  readonly movers: readonly number[];
  /** One more each frame the changes are read: a map that missed a frame's draws every face. */
  readonly serial: number;
}

/** A plane kept from frame to frame and set in place: plain fields, so setting one allocates nothing. */
interface SetPlane {
  normal: { x: number; y: number; z: number };
  d: number;
}

/** The planes of a face's reach: the box around the light's range (six), then the cone's or the cube face's sides (four). */
const REACH_PLANES = 10;

/** A face's list when it keeps what it drew last: nothing is drawn into it, and it isn't cleared. */
const KEEP: AbstractMesh[] = [];

/** How many frames a caster stays a mover after it last moved (half a second at 60 fps). */
export const SETTLE_FRAMES = 30;

/**
 * What the map's render is drawing: everything (no split), a split map's static casters, its movers, or the frame's
 * warm-up draws in a mover's state (ADR 0816 §3).
 */
const enum Mode {
  All,
  Static,
  Movers,
  WarmMovers,
}

/** When a caster last moved, for one map: its matrix flag and instance version, and the map's frame it last changed. */
interface Motion {
  flag: number;
  thin: number;
  frame: number;
}

/** Each engine's cube face copier, made on first use. */
const copiers = new WeakMap<AbstractEngine, CubeFaceCopy>();

function copierFor(engine: AbstractEngine): CubeFaceCopy {
  return copiers.get(engine) ?? makeCopier(engine);
}

/**
 * Its own function: asked every frame by every map of the kind that splits, `copierFor` allocated a context (40 bytes) on
 * each call while it held the closure below, wherever V8 didn't inline it.
 */
function makeCopier(engine: AbstractEngine): CubeFaceCopy {
  const copier = new CubeFaceCopy(engine);
  copiers.set(engine, copier);
  engine.onDisposeObservable.addOnce(() => copier.dispose());
  return copier;
}

/**
 * One map's cache: per face (a point light's cube has six, a spot light's map one) what it last drew, its casters this
 * frame, and whether it draws this frame. The map's `getCustomRenderList`, first clear observer and `render` read them.
 */
class MapState {
  /** Per face: the light's numbers, then per static caster in the face its id, matrix flag and instance version. */
  keys: number[][] = [];
  /**
   * Per face, the same numbers this frame (swapped with `keys`, so no arrays are made per frame), written by index:
   * `nextLength` counts them, and each is cut once at the end of the frame.
   */
  next: number[][] = [];
  readonly nextLength: number[] = [];
  /**
   * Per face, its static casters (every caster when the map doesn't split) and its movers, refilled in place: emptied
   * with `length = 0` and pushed again, V8 gave their storage back and grew new ones every frame (W1-A, `refill.ts`).
   */
  readonly statics: Refill<AbstractMesh>[] = [];
  readonly movers: Refill<AbstractMesh>[] = [];
  /** Per face: its static casters are drawn this frame; its movers are (the face restored from the cache first). */
  readonly drawStatic: boolean[] = [];
  readonly drawMovers: boolean[] = [];
  /** Per face: it had movers last frame (drawn again once more, so their shadows go when they leave). */
  readonly hadMovers: boolean[] = [];
  /** Per face of a cube: the axis it looks along (0 x, 1 y, 2 z) and its sign, from the light's own face directions. */
  axis: number[] = [];
  sign: number[] = [];
  /** Per face, the view-projection it was last drawn with, for copying it into the cache. */
  readonly viewProj: Matrix[] = [];
  readonly inverse = new Matrix();
  readonly motion = new WeakMap<AbstractMesh, Motion>();
  /** This map's frame count (one call of `localShadowFrame` a frame). */
  frame = 0;
  /** Whether the map splits movers from static casters this frame, and whether the cache holds every face's statics. */
  split = false;
  /** A mover has been within reach: the map splits from the next frame on. */
  sawMovers = false;
  cacheValid = false;
  cache: RenderTargetTexture | null = null;
  mode = Mode.All;
  anyStatic = false;
  anyMovers = false;
  /** The face Babylon is about to draw (its render list is asked for just before the face is cleared). */
  face = 0;
  /** The map the hooks are on: a generator makes a new one when its size or filter changes. */
  map: RenderTargetTexture | null = null;
  generator: ShadowGenerator | null = null;
  /** The cluster casters drawn into the map this frame (ADR 0781 wave 5), or null: classic only. */
  clusters: LocalShadowClusters | null = null;
  /** The map's own render is running (its hooks also fire while Babylon checks it's ready). */
  rendering = false;
  /** Per face: cluster movers reached it last frame (a face that doesn't split draws once more, so their shadows go). */
  readonly hadClusterMovers: boolean[] = [];
  /** Per face, whether it draws this frame (for claiming views), refilled in place. */
  readonly drawing: boolean[] = [];
  /** Per face: cluster movers reach it this frame. */
  readonly clusterMovers: boolean[] = [];
  /** The light's position, range, cone (axis, sine, cosine) and cube faces' sine and cosine, for `facesReached`. */
  readonly reach = new Float64Array(11);
  /** What the expander hands for one caster, after a first slot that stays (see its use). */
  readonly substitute: (AbstractMesh | null)[] = [null];
  /** This frame's casters that stand for many (ADR 0821 gap 23), refilled in place. */
  readonly batch = new Refill<AbstractMesh>();
  /** Per face: moving ones of them reach it this frame, and did last frame. */
  readonly batchMovers: boolean[] = [];
  readonly hadBatchMovers: boolean[] = [];
  /** The frame of `LocalBatchCasters` it last saw (-1: none yet). */
  serial = -1;
  /** Its caster list for the expander (`casterListId`; 0: not asked for yet): a layer is a face. */
  listId = 0;
  /** A face's reach as planes, set in place before the expander is asked. */
  readonly planes: SetPlane[] = [];
  /** The frame's warm-up draws (ADR 0816 §3): what a face that keeps what it drew still lists, over it. */
  readonly warm = new Refill<AbstractMesh>();
  /** The frame's warm-up draws are drawn once more in a mover's state: the map is of the kind that splits. */
  warmMovers = false;

  /**
   * The map's `getCustomRenderList`: what the face draws in this render. A face that keeps what it drew lists nothing
   * but the frame's warm-up draws (with its static casters' render; none on most frames). In a mover's state every face
   * lists them alone.
   */
  readonly list = (face: number): AbstractMesh[] => {
    this.face = face;
    if (this.mode === Mode.WarmMovers) return this.warm.items;
    if (this.mode === Mode.Movers) return this.drawMovers[face] ? this.movers[face]!.items : KEEP;
    return this.drawStatic[face] ? this.statics[face]!.items : this.warm.items;
  };

  /**
   * First of the map's clear observers. A face that keeps what it drew isn't cleared (the generator's clear is
   * skipped). A face drawing its movers is restored from the cache instead, and its movers then blend by the minimum.
   * The warm-up's draws in a mover's state blend the same way over the face as it is: nothing is cleared or restored.
   */
  readonly clear = (_engine: unknown, event: EventState): void => {
    const f = this.face;
    if (this.mode === Mode.All || this.mode === Mode.Static) {
      if (!this.drawStatic[f]) event.skipNextObservers = true;
      return;
    }
    event.skipNextObservers = true;
    if (!this.map) return;
    const scene = this.map.getScene()!;
    const engine = scene.getEngine();
    if (this.mode === Mode.Movers) {
      if (!this.drawMovers[f] || !this.cache) return;
      engine.clear(null, false, true, false);
      scene.getTransformMatrix().invertToRef(this.inverse); // the face's own view-projection, just set by the generator
      copierFor(engine).draw(this.cache, this.inverse);
    } else {
      // No copy: the one state it leaves that the casters' draws don't set again, so the pipeline is the movers'.
      engine.stencilState.stencilTest = false;
    }
    engine.setDepthBuffer(true);
    engine.setDepthWrite(true);
    engine.setAlphaMode(Constants.ALPHA_MIN, true);
    scene.resetCachedMaterial();
  };

  /** After the generator's own: the face's view-projection, which the cache copy reads; the face's cluster casters culled. */
  readonly beforeFace = (face: number): void => {
    if (this.split && this.map) this.viewProj[face]!.copyFrom(this.map.getScene()!.getTransformMatrix());
    if (this.rendering && this.clusters && this.drawsFace(face)) this.clusters.beforeFace(this.generator!, face);
  };

  /** After a face: its cluster casters of the casters drawn, then blending off again. */
  readonly afterFace = (face: number): void => {
    if (this.rendering && this.clusters && this.drawsFace(face)) this.clusters.afterFace(this.generator!, face, this.mode === Mode.All ? "all" : this.mode === Mode.Static ? "still" : "moving");
    if ((this.mode === Mode.Movers || this.mode === Mode.WarmMovers) && this.map) this.map.getScene()!.getEngine().setAlphaMode(Constants.ALPHA_DISABLE, true);
  };

  /** Whether face `face` is drawn in this render (its casters, or its movers over the cache): never for warm-up draws alone. */
  private drawsFace(face: number): boolean {
    if (this.mode === Mode.WarmMovers) return false;
    return this.mode === Mode.Movers ? this.drawMovers[face]! : this.drawStatic[face]!;
  }

  constructor(faces: number) {
    for (let f = 0; f < faces; f++) {
      this.keys.push([]);
      this.next.push([]);
      this.nextLength.push(0);
      this.statics.push(new Refill());
      this.movers.push(new Refill());
      this.drawStatic.push(true);
      this.drawMovers.push(false);
      this.hadMovers.push(false);
      this.viewProj.push(new Matrix());
      this.hadClusterMovers.push(false);
      this.drawing.push(false);
      this.clusterMovers.push(false);
      this.batchMovers.push(false);
      this.hadBatchMovers.push(false);
    }
    // Fractions from the start, so the fields hold doubles and a later store changes no shape.
    for (let i = 0; i < REACH_PLANES; i++) this.planes.push({ normal: { x: 0.5, y: 0.5, z: 0.5 }, d: 0.5 });
  }

  /** Put the hooks on a new map, and its render: a split map draws its static casters, fills the cache, then its movers. */
  hook(map: RenderTargetTexture): void {
    this.disposeCache();
    this.map = map;
    map.getCustomRenderList = this.list as typeof map.getCustomRenderList;
    map.onClearObservable.add(this.clear, undefined, true); // first: it can skip the generator's clear
    map.onBeforeRenderObservable.add(this.beforeFace);
    map.onAfterRenderObservable.add(this.afterFace);
    map.onDisposeObservable.addOnce(() => this.disposeCache());
    const render = map.render.bind(map);
    map.render = (...args: Parameters<typeof render>): void => {
      this.rendering = true;
      try {
        this.renderSplit(render, args);
      } finally {
        this.rendering = false;
      }
    };
  }

  /**
   * The map's render: a split map draws its static casters, fills the cache, then its movers. A map of the kind that
   * splits then draws the frame's warm-up draws in a mover's state (ADR 0816 §3).
   */
  private renderSplit(render: (...args: Parameters<RenderTargetTexture["render"]>) => void, args: Parameters<RenderTargetTexture["render"]>): void {
    const scene = this.map!.getScene()!;
    if (!this.split) {
      this.mode = Mode.All;
      render(...args);
    } else {
      // Warm-up draws go with the static casters' render (no blend: the pipeline a face's first whole draw needs).
      if (this.anyStatic || this.warm.count > 0) {
        this.mode = Mode.Static;
        render(...args);
        if (this.anyStatic) this.fillCache();
        scene.incrementRenderId();
        scene.resetCachedMaterial();
      }
      if (this.anyMovers) {
        this.mode = Mode.Movers;
        render(...args);
      }
    }
    if (this.warmMovers) {
      scene.incrementRenderId(); // a submesh is drawn once a render id
      scene.resetCachedMaterial();
      this.mode = Mode.WarmMovers;
      render(...args);
    }
    this.mode = Mode.All;
  }

  /** Copy the faces whose static casters were just drawn into the cache. */
  private fillCache(): void {
    const map = this.map!;
    const scene = map.getScene()!;
    const engine = scene.getEngine();
    const size = map.getRenderSize();
    if (!this.cache || this.cache.getRenderSize() !== size) {
      this.disposeCache();
      const texture = map.getInternalTexture()!;
      this.cache = new RenderTargetTexture(`${map.name}_static`, size, scene, false, true, texture.type, true, Constants.TEXTURE_NEAREST_SAMPLINGMODE, false, false, false, texture.format);
    }
    const target = this.cache.renderTarget!;
    const copier = copierFor(engine);
    for (let f = 0; f < 6; f++) {
      if (!this.drawStatic[f]) continue;
      engine.bindFramebuffer(target, f);
      this.viewProj[f]!.invertToRef(this.inverse);
      copier.draw(map, this.inverse);
      engine.unBindFramebuffer(target, true);
    }
    engine.setDepthBuffer(true);
    engine.setDepthWrite(true);
    this.cacheValid = true;
  }

  disposeCache(): void {
    this.cache?.dispose();
    this.cache = null;
    this.cacheValid = false;
  }
}

/**
 * Whether a map is of the kind that keeps its static casters in a cache: a point light's cube that holds distances
 * (Poisson or unfiltered; exponential maps don't blend by the minimum) in half float (blendable everywhere; 32-bit
 * float blending is an extension). Such a map draws its movers with a pipeline of their own.
 */
function couldSplit(generator: ShadowGenerator, map: RenderTargetTexture | null, cube: boolean): boolean {
  if (!cube || !map) return false;
  const filter = generator.filter;
  if (filter !== ShadowGenerator.FILTER_POISSONSAMPLING && filter !== ShadowGenerator.FILTER_NONE) return false;
  return map.getInternalTexture()?.type === Constants.TEXTURETYPE_HALF_FLOAT;
}

const states = new WeakMap<ShadowGenerator, MapState>();

/**
 * The shadow casters as every point and spot light's map reads them: each shown mesh's world bounding sphere and what
 * tells its changes, read from Babylon once a frame rather than once a light (ADR 0733).
 */
export class LocalCasters {
  readonly meshes: AbstractMesh[] = [];
  /**
   * Per mesh: its sphere's centre and radius, its id, matrix flag and instance version, whether it is animated, and
   * whether it is a warm-up draw (ADR 0816 §3: asked once a frame here, not once a light).
   */
  numbers = new Float64Array(CASTER_NUMBERS * 64);

  /**
   * Read this frame's `casters`, dropping hidden ones. `meshes` is written by index and cut once at the end: emptied with
   * `length = 0` and pushed again, V8 gave its storage back and grew a new one every frame (CPU pass 4, `refill.ts`).
   */
  read(casters: readonly AbstractMesh[]): this {
    const meshes = this.meshes;
    if (this.numbers.length < casters.length * CASTER_NUMBERS) this.numbers = new Float64Array(casters.length * CASTER_NUMBERS * 2);
    const n = this.numbers;
    let o = 0, kept = 0;
    for (let i = 0; i < casters.length; i++) {
      const mesh = casters[i]!;
      if (!mesh.isEnabled() || !mesh.isVisible) continue;
      mesh.computeWorldMatrix(); // cached unless it moved
      const sphere = mesh.getBoundingInfo().boundingSphere;
      const c = sphere.centerWorld;
      n[o] = c.x;
      n[o + 1] = c.y;
      n[o + 2] = c.z;
      n[o + 3] = sphere.radiusWorld;
      n[o + 4] = mesh.uniqueId;
      n[o + 5] = mesh.getWorldMatrix().updateFlag;
      n[o + 6] = thinInstancesVersion(mesh);
      n[o + 7] = mesh.skeleton || mesh.morphTargetManager ? 1 : 0;
      n[o + 8] = isWarmDraw(mesh) ? 1 : 0;
      o += CASTER_NUMBERS;
      if (kept < meshes.length) meshes[kept] = mesh;
      else meshes.push(mesh);
      kept++;
    }
    if (meshes.length !== kept) meshes.length = kept;
    return this;
  }
}
const CASTER_NUMBERS = 9;

/**
 * This frame's casters for a point or spot light's map, and whether it must be drawn: false when every face would draw
 * what it drew last. The map's `getCustomRenderList` hands Babylon, per face, only the casters within reach that the
 * face can see, and nothing for a face that keeps what it drew (ADR 0711), which isn't cleared either. `drawAll` draws
 * every face (the warm-up compiles the shadow-depth variants of every caster). `clusters` (ADR 0781 wave 5): the scene's
 * cluster casters, drawn into the map when they can be. `batches` (ADR 0821 gap 23): the casters that stand for many
 * and this frame's news of them; each is listed, in a face that draws, as its instances within that face's reach, and
 * while the cluster casters are drawn without the instances that cast through them. Warm-up draws among `casters` are listed in every face whatever the light reaches
 * (ADR 0816 §3), and the map is drawn while there are any: with its casters, and where it is of the kind that splits once
 * more in a mover's state.
 */
export function localShadowFrame(generator: ShadowGenerator, light: IShadowLight, casters: LocalCasters, drawAll = false, clusters: LocalShadowClusters | null = null, batches: LocalBatchCasters | null = null): boolean {
  // A directional light's map follows the camera: it's drawn every frame, its casters as Babylon chooses.
  if (!(light instanceof PointLight || light instanceof SpotLight)) return true;
  const cube = light.needCube();
  const faces = cube ? 6 : 1;
  let state = states.get(generator);
  let fresh = false;
  if (!state || state.statics.length !== faces) {
    states.set(generator, (state = new MapState(faces)));
    state.generator = generator;
    fresh = true;
    if (cube) {
      for (let f = 0; f < 6; f++) {
        const d = light.getShadowDirection(f); // Babylon's own face order (its ±Y faces are swapped)
        const k = Math.abs(d.x) > 0.5 ? 0 : Math.abs(d.y) > 0.5 ? 1 : 2;
        state.axis.push(k);
        state.sign.push(Math.sign(k === 0 ? d.x : k === 1 ? d.y : d.z));
      }
    }
  }
  const map = generator.getShadowMap();
  if (map && state.map !== map) {
    state.hook(map);
    fresh = true;
  }
  state.frame++;
  // The batches' changes are told once: a map that wasn't asked the frame before (its light was off) missed some.
  const expander = batches ? batches.expander : null;
  const missed = !!batches && state.serial !== batches.serial - 1;
  state.serial = batches ? batches.serial : -1;
  // A map of the kind that splits can once the copy's shader is ready, and does once a mover has been in reach (a light
  // with only static casters in reach keeps no cache).
  const splits = couldSplit(generator, map, cube);
  const splittable = splits && copierFor(map!.getScene()!.getEngine()).isReady();
  const split = splittable && state.sawMovers;
  if (split !== state.split) state.cacheValid = false;
  state.split = split;

  const p = light.getAbsolutePosition();
  const range = light.range;
  // The distances the map's values are scaled by (a camera's near and far when the light sets none).
  const camera = map?.getScene()?.activeCamera ?? null;
  const minZ = light.getDepthMinZ(camera as never), maxZ = light.getDepthMaxZ(camera as never);
  // A spot light's cone: its axis (unit) and the sine and cosine of its half angle.
  let ax = 0, ay = 0, az = 0, sinHalf = 0, cosHalf = -1, angle = 0;
  if (light instanceof SpotLight) {
    const d = light.direction;
    const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z) || 1; // three-argument `Math.hypot` boxes (CPU pass 4)
    ax = d.x / len; ay = d.y / len; az = d.z / len;
    angle = light.angle;
    sinHalf = Math.sin(Math.min(Math.PI / 2, angle / 2));
    cosHalf = Math.cos(Math.min(Math.PI / 2, angle / 2));
  }
  // A cube face's half angle (Babylon's point shadows look through a frustum of `shadowAngle`, a quarter turn).
  const faceHalf = Math.min(Math.PI / 2, (light instanceof PointLight ? light.shadowAngle : Math.PI / 2) / 2);
  const faceSin = Math.sin(faceHalf), faceCos = Math.cos(faceHalf);

  // ADR 0781 wave 5: the cluster casters, when the map's kind can take them; the frame's boxes asked for first.
  const frameId = map?.getScene()?.getEngine().frameId ?? 0;
  const boxes = clusters ? clusters.frameBoxes(frameId) : null;
  let clustered = !!clusters && clusters.canDraw(generator);
  const missedClusters = clustered ? clusters!.missedFaces(generator) : 0;
  const reach = state.reach;
  reach[0] = p.x; reach[1] = p.y; reach[2] = p.z; reach[3] = range;
  reach[4] = ax; reach[5] = ay; reach[6] = az; reach[7] = sinHalf; reach[8] = cosHalf; reach[9] = faceSin; reach[10] = faceCos;

  const refill = fresh || drawAll || missed || (split && !state.cacheValid);
  const next = state.next, nextLength = state.nextLength;
  // Decided with the cluster casters, then once more without them when the frame can't have their views.
  for (;;) {
    for (let f = 0; f < faces; f++) {
      const key = next[f]!;
      key[0] = p.x;
      key[1] = p.y;
      key[2] = p.z;
      key[3] = range;
      key[4] = minZ;
      key[5] = maxZ;
      key[6] = clustered ? 1 : 0; // a map that starts or stops drawing them draws every face
      if (cosHalf > -1) {
        key[7] = ax;
        key[8] = ay;
        key[9] = az;
        key[10] = angle;
        nextLength[f] = 11;
      } else nextLength[f] = 7;
      state.statics[f]!.begin();
      state.movers[f]!.begin();
      state.drawStatic[f] = refill || (clustered && (missedClusters & (1 << f)) !== 0);
      state.drawMovers[f] = false;
      state.batchMovers[f] = false;
    }
    state.warm.begin();
    state.batch.begin();

    const numbers = casters.numbers;
    for (let i = 0, o = 0; i < casters.meshes.length; i++, o += CASTER_NUMBERS) {
      // ADR 0821 gap 23: one that stands for many is listed by its instances within reach, below.
      if (expander && expander.claims(casters.meshes[i]!)) {
        state.batch.push(casters.meshes[i]!);
        continue;
      }
      const r = numbers[o + 3]!;
      const reachR = range + r;
      const dx = numbers[o]! - p.x, dy = numbers[o + 1]! - p.y, dz = numbers[o + 2]! - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      // ADR 0816 §3: a warm-up draw goes on where the light's tests leave it out (`reached` false), into every face.
      const warm = numbers[o + 8] === 1;
      let reached = true;
      if (d2 > reachR * reachR) {
        if (!warm) continue;
        reached = false;
      }
      // Fractional numbers handed to a call V8 doesn't inline are boxed (W1-A): the cone and face tests are written out here.
      if (reached && cosHalf > -1) {
        // Whether the sphere reaches into the cone along unit axis `a` with half angle θ (its sine and cosine): the
        // sphere's centre is within θ plus its angular radius, or the apex is inside it.
        const dist = Math.sqrt(d2);
        const along = dx * ax + dy * ay + dz * az; // distance along the axis
        const across = Math.sqrt(Math.max(0, dist * dist - along * along)); // distance from the axis
        // Rotate the centre by -θ in the (along, across) plane: its distance outside the cone's side, as a signed distance.
        if (dist > r && across * cosHalf - along * sinHalf > r) {
          if (!warm) continue;
          reached = false;
        }
      }
      const mesh = casters.meshes[i]!;
      if (warm) state.warm.push(mesh);
      const id = numbers[o + 4]!, flag = numbers[o + 5]!, thin = numbers[o + 6]!, animated = numbers[o + 7] === 1;
      // Drawn as itself, or not at all while it casts through the cluster casters drawn into this map.
      let drawn: AbstractMesh | null = mesh;
      let version = 0;
      if (clustered && expander) {
        if (expander.castsThroughClusters(mesh, 0)) drawn = null;
        version = expander.clusterVersion(mesh);
      }
      let mover = false;
      // A warm-up draw is no mover: gone in a few frames, it mustn't make a map keep a cache of its static casters.
      if (splittable && !warm) {
        let motion = state.motion.get(mesh);
        // Never moved: as long ago as settling takes (a small integer; a -Infinity field was loaded boxed while unoptimised).
        if (!motion) state.motion.set(mesh, (motion = { flag, thin, frame: state.frame - SETTLE_FRAMES }));
        else if (motion.flag !== flag || motion.thin !== thin) {
          motion.flag = flag;
          motion.thin = thin;
          motion.frame = state.frame;
        }
        const moving = animated || state.frame - motion.frame < SETTLE_FRAMES;
        if (moving) state.sawMovers = true;
        mover = split && moving;
      }
      for (let f = 0; f < faces; f++) {
        let inFace = reached;
        if (inFace && cube) {
          // Whether the sphere reaches into the face looking along axis `k` with `sign`, whose frustum's sides are
          // `faceHalf` from its axis: it is within `r` of the inner side of each of the face's four side planes.
          const k = state.axis[f]!;
          const along = state.sign[f]! * (k === 0 ? dx : k === 1 ? dy : dz);
          const u = Math.abs(k === 0 ? dy : dx), v = Math.abs(k === 2 ? dy : dz);
          inFace = !(u * faceCos - along * faceSin > r || v * faceCos - along * faceSin > r);
        }
        if (!inFace) {
          // Only a warm-up draw gets this far: drawn with the face when the face draws, never one of its keys (it covers
          // no texel here, so the face is the same with it and without).
          if (warm) state.statics[f]!.push(mesh);
          continue;
        }
        if (mover) {
          if (drawn) state.movers[f]!.push(drawn);
          continue;
        }
        if (drawn) state.statics[f]!.push(drawn);
        const key = next[f]!, k = nextLength[f]!;
        key[k] = id;
        key[k + 1] = flag;
        key[k + 2] = thin;
        key[k + 3] = version; // which of its instances cast through clusters (0 without them)
        nextLength[f] = k + 4;
        if (animated) state.drawStatic[f] = true; // no split: an animated caster redraws its faces every frame
      }
    }

    // The cluster casters: where still ones came or went redraws the faces it reaches; moving ones are movers.
    if (clustered) {
      const changes = boxes!.changes, changeCount = boxes!.changeCount;
      for (let o = 0; o < changeCount; o += 6) {
        const reached = facesReached(state, changes, o, faces);
        for (let f = 0; f < faces; f++) if (reached & (1 << f)) state.drawStatic[f] = true;
      }
      const moving = boxes!.movers;
      for (let f = 0; f < faces; f++) state.clusterMovers[f] = false;
      for (let o = 0; o < moving.length; o += 6) {
        const reached = facesReached(state, moving, o, faces);
        if (!reached) continue;
        if (splittable) state.sawMovers = true;
        for (let f = 0; f < faces; f++) if (reached & (1 << f)) state.clusterMovers[f] = true;
      }
    }

    // ADR 0821 gap 23: the casters that stand for many, the same way: where still instances came, went or changed
    // redraws the faces it reaches, and moving ones are movers of the faces they stand in.
    if (batches && state.batch.count > 0) {
      const changes = batches.changes;
      for (let o = 0; o < changes.length; o += 6) {
        const reached = facesReached(state, changes, o, faces);
        for (let f = 0; f < faces; f++) if (reached & (1 << f)) state.drawStatic[f] = true;
      }
      const moving = batches.movers;
      for (let o = 0; o < moving.length; o += 6) {
        const reached = facesReached(state, moving, o, faces);
        if (!reached) continue;
        if (splittable) state.sawMovers = true;
        for (let f = 0; f < faces; f++) if (reached & (1 << f)) state.batchMovers[f] = true;
      }
    }

    for (let f = 0; f < faces; f++) {
      const key = next[f]!;
      if (key.length !== nextLength[f]) key.length = nextLength[f]!;
      if (!state.drawStatic[f] && !sameNumbers(key, state.keys[f]!)) state.drawStatic[f] = true;
      const clusterMoved = clustered && state.clusterMovers[f]!;
      const batchMoved = state.batchMovers[f]!;
      const has = state.movers[f]!.count > 0 || (split && (clusterMoved || batchMoved));
      state.drawMovers[f] = has || state.hadMovers[f]!;
      // A face that doesn't split draws its cluster movers and its batches' moving instances with the rest, and once
      // more after they left.
      if (!split && ((clustered && (clusterMoved || state.hadClusterMovers[f]!)) || batchMoved || state.hadBatchMovers[f]!)) state.drawStatic[f] = true;
    }
    // Blurred exponential maps blur the whole cube after it draws, so a face kept as it was would be blurred again
    // (the map draws for the frame's warm-up draws too).
    let anyStatic = state.warm.count > 0;
    for (let f = 0; f < faces; f++) anyStatic ||= state.drawStatic[f]!;
    if (anyStatic && (generator.useBlurExponentialShadowMap || generator.useBlurCloseExponentialShadowMap)) state.drawStatic.fill(true);
    if (!clustered) break;
    // A view for each face drawn: else the frame is decided again without the cluster casters.
    for (let f = 0; f < faces; f++) state.drawing[f] = state.drawStatic[f]! || state.drawMovers[f]!;
    if (clusters!.claim(generator, frameId, state.drawing)) break;
    clustered = false;
  }

  // ADR 0821 gap 23: each face that draws lists, for a caster that stands for many, the expander's mesh of its
  // instances within the face's reach (none: nothing). A split face's still ones, and its moving ones over them.
  if (expander && state.batch.count > 0) {
    const sources = state.batch.items, n = state.batch.count;
    const planes = state.planes as readonly ReachPlane[];
    // Cut back to its first slot, never emptied: V8 gives an emptied array's storage back, and a push grows a new one (W1-A).
    const sub = state.substitute;
    for (let f = 0; f < faces; f++) {
      const still = state.drawStatic[f]!, moving = split && state.drawMovers[f]! && state.batchMovers[f]!;
      if (!still && !moving) continue;
      if (state.listId === 0) state.listId = casterListId();
      reachPlanes(state, f, cube);
      if (still) {
        expander.beginReach(state.listId, f, split ? "still" : "all", planes, clustered);
        const list = state.statics[f]!;
        for (let i = 0; i < n; i++) {
          sub.length = 1;
          expander.expand(sources[i]!, sub as AbstractMesh[]);
          for (let j = 1; j < sub.length; j++) list.push(sub[j]!);
        }
      }
      if (moving) {
        expander.beginReach(state.listId, f, "moving", planes, clustered);
        const list = state.movers[f]!;
        for (let i = 0; i < n; i++) {
          sub.length = 1;
          expander.expand(sources[i]!, sub as AbstractMesh[]);
          for (let j = 1; j < sub.length; j++) list.push(sub[j]!);
        }
      }
    }
    sub.length = 1;
  }

  let anyStatic = false, anyMovers = false;
  for (let f = 0; f < faces; f++) {
    state.statics[f]!.end();
    state.movers[f]!.end();
    const has = state.movers[f]!.count > 0 || (split && ((clustered && state.clusterMovers[f]!) || state.batchMovers[f]!));
    state.hadMovers[f] = has;
    state.hadClusterMovers[f] = clustered && state.clusterMovers[f]!;
    state.hadBatchMovers[f] = state.batchMovers[f]!;
    anyStatic ||= state.drawStatic[f]!;
    anyMovers ||= state.drawMovers[f]!;
  }
  state.warm.end();
  // ADR 0816 §3: a mover's pipeline for each warm-up draw, whether the map has split or not (and before it can).
  state.warmMovers = splits && state.warm.count > 0;
  state.clusters = clustered ? clusters : null;
  state.anyStatic = anyStatic;
  state.anyMovers = anyMovers;
  state.next = state.keys;
  state.keys = next;
  // Warm-up draws are drawn over a map that keeps every face.
  return anyStatic || anyMovers || state.warm.count > 0;
}

/**
 * Set `state.planes` to face `face`'s reach (ADR 0821 gap 23), from `state.reach`: the box around the light's range,
 * then four sides. A spot light's are the square pyramid around its cone (each touches the cone along one line); a cube
 * face's are its frustum's. What is inside them and outside the light's own reach is drawn, and lit by nothing.
 */
function reachPlanes(state: MapState, face: number, cube: boolean): void {
  const q = state.reach, planes = state.planes;
  const px = q[0]!, py = q[1]!, pz = q[2]!, range = q[3]!;
  setPlane(planes[0]!, 1, 0, 0, range - px);
  setPlane(planes[1]!, -1, 0, 0, range + px);
  setPlane(planes[2]!, 0, 1, 0, range - py);
  setPlane(planes[3]!, 0, -1, 0, range + py);
  setPlane(planes[4]!, 0, 0, 1, range - pz);
  setPlane(planes[5]!, 0, 0, -1, range + pz);
  // The axis the sides lean on (unit), two unit directions across it, and the sine and cosine of the sides' half angle.
  let ax: number, ay: number, az: number, ux: number, uy: number, uz: number, vx: number, vy: number, vz: number, sin: number, cos: number;
  if (cube) {
    const k = state.axis[face]!, s = state.sign[face]!;
    ax = k === 0 ? s : 0; ay = k === 1 ? s : 0; az = k === 2 ? s : 0;
    ux = k === 0 ? 0 : 1; uy = k === 0 ? 1 : 0; uz = 0;
    vx = 0; vy = k === 2 ? 1 : 0; vz = k === 2 ? 0 : 1;
    sin = q[9]!; cos = q[10]!;
  } else {
    ax = q[4]!; ay = q[5]!; az = q[6]!;
    sin = q[7]!; cos = q[8]!;
    // Across the axis: the world axis it leans on least, crossed with it, then the two crossed.
    const ox = Math.abs(ax) < 0.9 ? 1 : 0, oy = 1 - ox;
    ux = ay * 0 - az * oy; uy = az * ox - ax * 0; uz = ax * oy - ay * ox;
    const len = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    ux /= len; uy /= len; uz /= len;
    vx = ay * uz - az * uy; vy = az * ux - ax * uz; vz = ax * uy - ay * ux;
  }
  // A side's inward normal is the axis by the sine, less (or plus) the direction across by the cosine; it passes through the light.
  for (let i = 0; i < 4; i++) {
    const wx = i < 2 ? ux : vx, wy = i < 2 ? uy : vy, wz = i < 2 ? uz : vz, s = i % 2 === 0 ? -cos : cos;
    const nx = ax * sin + wx * s, ny = ay * sin + wy * s, nz = az * sin + wz * s;
    setPlane(planes[6 + i]!, nx, ny, nz, -(nx * px + ny * py + nz * pz));
  }
}

function setPlane(plane: SetPlane, x: number, y: number, z: number, d: number): void {
  const n = plane.normal;
  n.x = x;
  n.y = y;
  n.z = z;
  plane.d = d;
}

/**
 * The faces (a bit each) of `state`'s light that the box at `boxes[o]` (six numbers) reaches, through its bounding
 * sphere, as the casters' own tests: within reach, the cone, each cube face. Its numbers read from `state.reach`, a
 * typed array, so none is boxed on the way in (W1-A).
 */
function facesReached(state: MapState, boxes: readonly number[], o: number, faces: number): number {
  const q = state.reach;
  const cx = (boxes[o]! + boxes[o + 3]!) / 2, cy = (boxes[o + 1]! + boxes[o + 4]!) / 2, cz = (boxes[o + 2]! + boxes[o + 5]!) / 2;
  const ex = (boxes[o + 3]! - boxes[o]!) / 2, ey = (boxes[o + 4]! - boxes[o + 1]!) / 2, ez = (boxes[o + 5]! - boxes[o + 2]!) / 2;
  const r = Math.sqrt(ex * ex + ey * ey + ez * ez);
  const dx = cx - q[0]!, dy = cy - q[1]!, dz = cz - q[2]!;
  const d2 = dx * dx + dy * dy + dz * dz;
  const reach = q[3]! + r;
  if (d2 > reach * reach) return 0;
  const cosHalf = q[8]!;
  if (cosHalf > -1) {
    const dist = Math.sqrt(d2);
    const along = dx * q[4]! + dy * q[5]! + dz * q[6]!;
    const across = Math.sqrt(Math.max(0, dist * dist - along * along));
    if (dist > r && across * cosHalf - along * q[7]! > r) return 0;
  }
  if (faces === 1) return 1;
  const faceSin = q[9]!, faceCos = q[10]!;
  let mask = 0;
  for (let f = 0; f < faces; f++) {
    const k = state.axis[f]!;
    const along = state.sign[f]! * (k === 0 ? dx : k === 1 ? dy : dz);
    const u = Math.abs(k === 0 ? dy : dx), v = Math.abs(k === 2 ? dy : dz);
    if (u * faceCos - along * faceSin > r || v * faceCos - along * faceSin > r) continue;
    mask |= 1 << f;
  }
  return mask;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

