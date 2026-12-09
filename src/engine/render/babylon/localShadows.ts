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
 */
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";

/** Each mesh's thin-instance version: bumped whenever its instance buffers are rewritten. */
const thinVersions = new WeakMap<AbstractMesh, number>();

/** Note that `mesh`'s thin instances were rewritten (moved, added or removed), so shadow maps that draw it draw again. */
export function markThinInstancesChanged(mesh: AbstractMesh): void {
  thinVersions.set(mesh, (thinVersions.get(mesh) ?? 0) + 1);
}

/** One map's cache: what it last drew, and its casters within reach (its render list, handed to Babylon by `list`). */
class MapState {
  /** The light's numbers, then per caster within reach its id, matrix flag and instance version. */
  key: number[] = [];
  readonly casters: AbstractMesh[] = [];
  /** The map's `getCustomRenderList`: the same casters for every face. */
  readonly list = (): AbstractMesh[] => this.casters;
}

const states = new WeakMap<ShadowGenerator, MapState>();

/**
 * This frame's casters for a point or spot light's map, and whether it must be drawn: false when it would draw what it
 * drew last. The map's `getCustomRenderList` hands Babylon only the casters within reach.
 */
export function localShadowFrame(generator: ShadowGenerator, light: IShadowLight, casters: readonly AbstractMesh[]): boolean {
  // A directional light's map follows the camera: it's drawn every frame, its casters as Babylon chooses.
  if (!(light instanceof PointLight || light instanceof SpotLight)) return true;
  let state = states.get(generator);
  const fresh = !state;
  if (!state) states.set(generator, (state = new MapState()));
  const map = generator.getShadowMap();
  if (map && map.getCustomRenderList !== state.list) map.getCustomRenderList = state.list as typeof map.getCustomRenderList;

  const key: number[] = [];
  const p = light.getAbsolutePosition();
  const range = light.range;
  key.push(p.x, p.y, p.z, range);
  // A spot light's cone: its axis (unit) and the sine and cosine of its half angle.
  let ax = 0, ay = 0, az = 0, sinHalf = 0, cosHalf = -1;
  if (light instanceof SpotLight) {
    const d = light.direction;
    const len = Math.hypot(d.x, d.y, d.z) || 1;
    ax = d.x / len; ay = d.y / len; az = d.z / len;
    sinHalf = Math.sin(Math.min(Math.PI / 2, light.angle / 2));
    cosHalf = Math.cos(Math.min(Math.PI / 2, light.angle / 2));
    key.push(ax, ay, az, light.angle);
  }

  const within = state.casters;
  within.length = 0;
  let animated = false;
  for (const mesh of casters) {
    if (!mesh.isEnabled() || !mesh.isVisible) continue;
    mesh.computeWorldMatrix(); // cached unless it moved
    const sphere = mesh.getBoundingInfo().boundingSphere;
    const c = sphere.centerWorld;
    const reach = range + sphere.radiusWorld;
    const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > reach * reach) continue;
    if (cosHalf > -1 && !sphereInCone(dx, dy, dz, Math.sqrt(d2), sphere.radiusWorld, ax, ay, az, sinHalf, cosHalf)) continue;
    within.push(mesh);
    key.push(mesh.uniqueId, mesh.getWorldMatrix().updateFlag, thinVersions.get(mesh) ?? 0);
    if (mesh.skeleton || mesh.morphTargetManager) animated = true;
  }
  const same = !fresh && !animated && sameNumbers(key, state.key);
  state.key = key;
  return !same;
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

