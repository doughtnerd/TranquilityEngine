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
 * drew: it gets no casters and isn't cleared. A skinned villager walking past a fire redraws the face it is in, not six
 * faces of every caster in reach.
 */
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { EventState } from "@babylonjs/core/Misc/observable.js";

/** Each mesh's thin-instance version: bumped whenever its instance buffers are rewritten. */
const thinVersions = new WeakMap<AbstractMesh, number>();

/** Note that `mesh`'s thin instances were rewritten (moved, added or removed), so shadow maps that draw it draw again. */
export function markThinInstancesChanged(mesh: AbstractMesh): void {
  thinVersions.set(mesh, (thinVersions.get(mesh) ?? 0) + 1);
}

/** A face's list when it keeps what it drew last: nothing is drawn into it, and it isn't cleared. */
const KEEP: AbstractMesh[] = [];

/**
 * One map's cache: per face (a point light's cube has six, a spot light's map one) what it last drew, its casters this
 * frame, and whether it draws this frame. The map's `getCustomRenderList` and first clear observer read them.
 */
class MapState {
  /** Per face: the light's numbers, then per caster in the face its id, matrix flag and instance version. */
  keys: number[][] = [];
  /** Per face, the same numbers this frame (swapped with `keys`, so no arrays are made per frame). */
  next: number[][] = [];
  readonly casters: AbstractMesh[][] = [];
  dirty: boolean[] = [];
  /** Per face of a cube: the axis it looks along (0 x, 1 y, 2 z) and its sign, from the light's own face directions. */
  axis: number[] = [];
  sign: number[] = [];
  /** The face Babylon is about to draw (its render list is asked for just before the face is cleared). */
  face = 0;
  /** The map the hooks are on: a generator makes a new one when its size or filter changes. */
  map: RenderTargetTexture | null = null;
  /** The map's `getCustomRenderList`: a face's casters when it draws, else nothing. */
  readonly list = (face: number): AbstractMesh[] => {
    this.face = face;
    return this.dirty[face] ? this.casters[face]! : KEEP;
  };
  /** First of the map's clear observers: a face that keeps what it drew isn't cleared (the generator's clear is skipped). */
  readonly clear = (_engine: unknown, event: EventState): void => {
    if (!this.dirty[this.face]) event.skipNextObservers = true;
  };

  constructor(faces: number) {
    for (let f = 0; f < faces; f++) {
      this.keys.push([]);
      this.next.push([]);
      this.casters.push([]);
      this.dirty.push(true);
    }
  }
}

const states = new WeakMap<ShadowGenerator, MapState>();

/**
 * This frame's casters for a point or spot light's map, and whether it must be drawn: false when every face would draw
 * what it drew last. The map's `getCustomRenderList` hands Babylon, per face, only the casters within reach that the
 * face can see, and nothing for a face that keeps what it drew (ADR 0711), which isn't cleared either. `drawAll` draws
 * every face (the warm-up compiles the shadow-depth variants of every caster).
 */
export function localShadowFrame(generator: ShadowGenerator, light: IShadowLight, casters: readonly AbstractMesh[], drawAll = false): boolean {
  // A directional light's map follows the camera: it's drawn every frame, its casters as Babylon chooses.
  if (!(light instanceof PointLight || light instanceof SpotLight)) return true;
  const cube = light.needCube();
  const faces = cube ? 6 : 1;
  let state = states.get(generator);
  let fresh = false;
  if (!state || state.casters.length !== faces) {
    states.set(generator, (state = new MapState(faces)));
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
    state.map = map;
    fresh = true;
    map.getCustomRenderList = state.list as typeof map.getCustomRenderList;
    map.onClearObservable.add(state.clear, undefined, true); // first: it can skip the generator's clear
  }

  const p = light.getAbsolutePosition();
  const range = light.range;
  // A spot light's cone: its axis (unit) and the sine and cosine of its half angle.
  let ax = 0, ay = 0, az = 0, sinHalf = 0, cosHalf = -1, angle = 0;
  if (light instanceof SpotLight) {
    const d = light.direction;
    const len = Math.hypot(d.x, d.y, d.z) || 1;
    ax = d.x / len; ay = d.y / len; az = d.z / len;
    angle = light.angle;
    sinHalf = Math.sin(Math.min(Math.PI / 2, angle / 2));
    cosHalf = Math.cos(Math.min(Math.PI / 2, angle / 2));
  }
  // A cube face's half angle (Babylon's point shadows look through a frustum of `shadowAngle`, a quarter turn).
  const faceHalf = Math.min(Math.PI / 2, (light instanceof PointLight ? light.shadowAngle : Math.PI / 2) / 2);
  const faceSin = Math.sin(faceHalf), faceCos = Math.cos(faceHalf);

  const next = state.next;
  for (let f = 0; f < faces; f++) {
    const key = next[f]!;
    key.length = 0;
    key.push(p.x, p.y, p.z, range);
    if (cosHalf > -1) key.push(ax, ay, az, angle);
    state.casters[f]!.length = 0;
    state.dirty[f] = fresh || drawAll;
  }

  for (const mesh of casters) {
    if (!mesh.isEnabled() || !mesh.isVisible) continue;
    mesh.computeWorldMatrix(); // cached unless it moved
    const sphere = mesh.getBoundingInfo().boundingSphere;
    const c = sphere.centerWorld;
    const r = sphere.radiusWorld;
    const reach = range + r;
    const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > reach * reach) continue;
    if (cosHalf > -1 && !sphereInCone(dx, dy, dz, Math.sqrt(d2), r, ax, ay, az, sinHalf, cosHalf)) continue;
    const animated = !!(mesh.skeleton || mesh.morphTargetManager);
    const id = mesh.uniqueId, flag = mesh.getWorldMatrix().updateFlag, thin = thinVersions.get(mesh) ?? 0;
    for (let f = 0; f < faces; f++) {
      if (cube && !sphereInFace(dx, dy, dz, r, state.axis[f]!, state.sign[f]!, faceSin, faceCos)) continue;
      state.casters[f]!.push(mesh);
      next[f]!.push(id, flag, thin);
      if (animated) state.dirty[f] = true;
    }
  }

  let any = false;
  for (let f = 0; f < faces; f++) {
    if (!state.dirty[f] && !sameNumbers(next[f]!, state.keys[f]!)) state.dirty[f] = true;
    any ||= state.dirty[f]!;
  }
  // Blurred exponential maps blur the whole cube after it draws, so a face kept as it was would be blurred again.
  if (any && (generator.useBlurExponentialShadowMap || generator.useBlurCloseExponentialShadowMap)) state.dirty.fill(true);
  state.next = state.keys;
  state.keys = next;
  return any;
}

/**
 * Whether a sphere (centre `(dx, dy, dz)` from the light, radius `r`) reaches into the cube face looking along axis `k`
 * with `sign`, whose frustum's sides are `half` from its axis (their sine and cosine): it is within `r` of the inner
 * side of each of the face's four side planes.
 */
function sphereInFace(dx: number, dy: number, dz: number, r: number, k: number, sign: number, sinHalf: number, cosHalf: number): boolean {
  const along = sign * (k === 0 ? dx : k === 1 ? dy : dz);
  const u = Math.abs(k === 0 ? dy : dx), v = Math.abs(k === 2 ? dy : dz);
  return u * cosHalf - along * sinHalf <= r && v * cosHalf - along * sinHalf <= r;
}

/**
 * Whether a sphere (centre `(dx, dy, dz)` from the cone's apex, `dist` away, radius `r`) reaches into a cone along unit
 * axis `a` with half angle θ (its sine and cosine): the sphere's centre is within θ plus the sphere's angular radius.
 */
function sphereInCone(dx: number, dy: number, dz: number, dist: number, r: number, ax: number, ay: number, az: number, sinHalf: number, cosHalf: number): boolean {
  if (dist <= r) return true; // the apex is inside the sphere
  const along = dx * ax + dy * ay + dz * az; // distance along the axis
  const across = Math.sqrt(Math.max(0, dist * dist - along * along)); // distance from the axis
  // Rotate the centre by -θ in the (along, across) plane: its distance outside the cone's side, as a signed distance.
  return across * cosHalf - along * sinHalf <= r;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

