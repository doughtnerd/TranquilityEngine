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

/** A face's list when it keeps what it drew last: nothing is drawn into it, and it isn't cleared. */
const KEEP: AbstractMesh[] = [];

/** How many frames a caster stays a mover after it last moved (half a second at 60 fps). */
export const SETTLE_FRAMES = 30;

/** What the map's render is drawing: everything (no split), a split map's static casters, or its movers. */
const enum Mode {
  All,
  Static,
  Movers,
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
  let copier = copiers.get(engine);
  if (!copier) {
    copiers.set(engine, (copier = new CubeFaceCopy(engine)));
    engine.onDisposeObservable.addOnce(() => copier!.dispose());
  }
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

  /** The map's `getCustomRenderList`: what the face draws in this render, else nothing. */
  readonly list = (face: number): AbstractMesh[] => {
    this.face = face;
    if (this.mode === Mode.Movers) return this.drawMovers[face] ? this.movers[face]!.items : KEEP;
    return this.drawStatic[face] ? this.statics[face]!.items : KEEP;
  };

  /**
   * First of the map's clear observers. A face that keeps what it drew isn't cleared (the generator's clear is
   * skipped). A face drawing its movers is restored from the cache instead, and its movers then blend by the minimum.
   */
  readonly clear = (_engine: unknown, event: EventState): void => {
    const f = this.face;
    if (this.mode !== Mode.Movers) {
      if (!this.drawStatic[f]) event.skipNextObservers = true;
      return;
    }
    event.skipNextObservers = true;
    if (!this.drawMovers[f] || !this.map || !this.cache) return;
    const scene = this.map.getScene()!;
    const engine = scene.getEngine();
    engine.clear(null, false, true, false);
    scene.getTransformMatrix().invertToRef(this.inverse); // the face's own view-projection, just set by the generator
    copierFor(engine).draw(this.cache, this.inverse);
    engine.setDepthBuffer(true);
    engine.setDepthWrite(true);
    engine.setAlphaMode(Constants.ALPHA_MIN, true);
    scene.resetCachedMaterial();
  };

  /** After the generator's own: the face's view-projection, which the cache copy reads. */
  readonly beforeFace = (face: number): void => {
    if (this.split && this.map) this.viewProj[face]!.copyFrom(this.map.getScene()!.getTransformMatrix());
  };

  /** After a face: blending off again. */
  readonly afterFace = (): void => {
    if (this.mode === Mode.Movers && this.map) this.map.getScene()!.getEngine().setAlphaMode(Constants.ALPHA_DISABLE, true);
  };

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
    }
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
      if (!this.split) {
        this.mode = Mode.All;
        render(...args);
        return;
      }
      const scene = map.getScene()!;
      if (this.anyStatic) {
        this.mode = Mode.Static;
        render(...args);
        this.fillCache();
        scene.incrementRenderId();
        scene.resetCachedMaterial();
      }
      if (this.anyMovers) {
        this.mode = Mode.Movers;
        render(...args);
      }
      this.mode = Mode.All;
    };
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
 * Whether a map can keep its static casters in a cache: a point light's cube that holds distances (Poisson or
 * unfiltered; exponential maps don't blend by the minimum) in half float (blendable everywhere; 32-bit float blending
 * is an extension), once the copy's shader is ready.
 */
function canSplit(generator: ShadowGenerator, map: RenderTargetTexture | null, cube: boolean): boolean {
  if (!cube || !map) return false;
  const filter = generator.filter;
  if (filter !== ShadowGenerator.FILTER_POISSONSAMPLING && filter !== ShadowGenerator.FILTER_NONE) return false;
  if (map.getInternalTexture()?.type !== Constants.TEXTURETYPE_HALF_FLOAT) return false;
  return copierFor(map.getScene()!.getEngine()).isReady();
}

const states = new WeakMap<ShadowGenerator, MapState>();

/**
 * The shadow casters as every point and spot light's map reads them: each shown mesh's world bounding sphere and what
 * tells its changes, read from Babylon once a frame rather than once a light (ADR 0733).
 */
export class LocalCasters {
  readonly meshes: AbstractMesh[] = [];
  /** Per mesh: its sphere's centre and radius, its id, matrix flag and instance version, and whether it is animated. */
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
      o += CASTER_NUMBERS;
      if (kept < meshes.length) meshes[kept] = mesh;
      else meshes.push(mesh);
      kept++;
    }
    if (meshes.length !== kept) meshes.length = kept;
    return this;
  }
}
const CASTER_NUMBERS = 8;

/**
 * This frame's casters for a point or spot light's map, and whether it must be drawn: false when every face would draw
 * what it drew last. The map's `getCustomRenderList` hands Babylon, per face, only the casters within reach that the
 * face can see, and nothing for a face that keeps what it drew (ADR 0711), which isn't cleared either. `drawAll` draws
 * every face (the warm-up compiles the shadow-depth variants of every caster).
 */
export function localShadowFrame(generator: ShadowGenerator, light: IShadowLight, casters: LocalCasters, drawAll = false): boolean {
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
  // A map splits once a mover has been in reach (a light with only static casters in reach keeps no cache).
  const splittable = canSplit(generator, map, cube);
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

  const refill = fresh || drawAll || (split && !state.cacheValid);
  const next = state.next, nextLength = state.nextLength;
  for (let f = 0; f < faces; f++) {
    const key = next[f]!;
    key[0] = p.x;
    key[1] = p.y;
    key[2] = p.z;
    key[3] = range;
    key[4] = minZ;
    key[5] = maxZ;
    if (cosHalf > -1) {
      key[6] = ax;
      key[7] = ay;
      key[8] = az;
      key[9] = angle;
      nextLength[f] = 10;
    } else nextLength[f] = 6;
    state.statics[f]!.begin();
    state.movers[f]!.begin();
    state.drawStatic[f] = refill;
  }

  const numbers = casters.numbers;
  for (let i = 0, o = 0; i < casters.meshes.length; i++, o += CASTER_NUMBERS) {
    const r = numbers[o + 3]!;
    const reach = range + r;
    const dx = numbers[o]! - p.x, dy = numbers[o + 1]! - p.y, dz = numbers[o + 2]! - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > reach * reach) continue;
    // Fractional numbers handed to a call V8 doesn't inline are boxed (W1-A): the cone and face tests are written out here.
    if (cosHalf > -1) {
      // Whether the sphere reaches into the cone along unit axis `a` with half angle θ (its sine and cosine): the
      // sphere's centre is within θ plus its angular radius, or the apex is inside it.
      const dist = Math.sqrt(d2);
      const along = dx * ax + dy * ay + dz * az; // distance along the axis
      const across = Math.sqrt(Math.max(0, dist * dist - along * along)); // distance from the axis
      // Rotate the centre by -θ in the (along, across) plane: its distance outside the cone's side, as a signed distance.
      if (dist > r && across * cosHalf - along * sinHalf > r) continue;
    }
    const mesh = casters.meshes[i]!;
    const id = numbers[o + 4]!, flag = numbers[o + 5]!, thin = numbers[o + 6]!, animated = numbers[o + 7] === 1;
    let mover = false;
    if (splittable) {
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
      if (cube) {
        // Whether the sphere reaches into the face looking along axis `k` with `sign`, whose frustum's sides are
        // `faceHalf` from its axis: it is within `r` of the inner side of each of the face's four side planes.
        const k = state.axis[f]!;
        const along = state.sign[f]! * (k === 0 ? dx : k === 1 ? dy : dz);
        const u = Math.abs(k === 0 ? dy : dx), v = Math.abs(k === 2 ? dy : dz);
        if (u * faceCos - along * faceSin > r || v * faceCos - along * faceSin > r) continue;
      }
      if (mover) {
        state.movers[f]!.push(mesh);
        continue;
      }
      state.statics[f]!.push(mesh);
      const key = next[f]!, k = nextLength[f]!;
      key[k] = id;
      key[k + 1] = flag;
      key[k + 2] = thin;
      nextLength[f] = k + 3;
      if (animated) state.drawStatic[f] = true; // no split: an animated caster redraws its faces every frame
    }
  }

  let anyStatic = false, anyMovers = false;
  for (let f = 0; f < faces; f++) {
    const key = next[f]!;
    if (key.length !== nextLength[f]) key.length = nextLength[f]!;
    state.statics[f]!.end();
    state.movers[f]!.end();
    if (!state.drawStatic[f] && !sameNumbers(key, state.keys[f]!)) state.drawStatic[f] = true;
    const has = state.movers[f]!.count > 0;
    state.drawMovers[f] = has || state.hadMovers[f]!;
    state.hadMovers[f] = has;
    anyStatic ||= state.drawStatic[f]!;
    anyMovers ||= state.drawMovers[f]!;
  }
  // Blurred exponential maps blur the whole cube after it draws, so a face kept as it was would be blurred again.
  if (anyStatic && (generator.useBlurExponentialShadowMap || generator.useBlurCloseExponentialShadowMap)) state.drawStatic.fill(true);
  state.anyStatic = anyStatic;
  state.anyMovers = anyMovers;
  state.next = state.keys;
  state.keys = next;
  return anyStatic || anyMovers;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

