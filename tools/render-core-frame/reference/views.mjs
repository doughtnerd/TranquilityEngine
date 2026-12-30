// The scene reference's shadow views (task H6, ruling R107): each map's projection **as the core states it**, ported
// from `native/render/crates/render-plan/src/shadows/` (views.rs, mod.rs, cache.rs; the line numbers are those files'
// at the commit "CM3 wave 1: the briefs"). The capture holds no matrix (nothing public says one), so the reference
// works each view out from what the scene and the held camera say, with the core's stated arithmetic:
//
// - a cascade (views.rs `cascade`): the ball around the camera's slice between two splits (`splits`; lambda 0.8,
//   `shadow_max_z`), from the lens and the splits (`Followed::ball`; radius rounded up to 1/16 m, widened by the guard
//   0.1), the light's look-at, the casters' box and a tenth of the radius beyond it giving the depth range under the
//   depth clamp (min, at least min + 1), the orthographic projection, the texel snap of the world origin; and the
//   cascade cache's placement (cache.rs `place` and `holds`: a kept view stays while its radius, turn, centre slack
//   and depth range hold), so a view kept from an earlier camera pose is the one the reference uses. The ball, the
//   depth range and the placement as fix round 2 of CM3 left them (S2, S3, S4), which is not Babylon's;
// - a plain map (views.rs `fit_directional_shadow`, `plain_view`, as task C22 left them): the box around the camera's
//   frustum out to the shadow distance, drawn as wide as the box (no widening), its centre snapped to the drawn map's
//   texels along the view's own axes, depth 0 to twice the reach, its casters clamped to it as a cascade's (S5);
// - a spot map (views.rs `spot_view` 590, `local_view` 577): from the light along its direction, the cone's whole
//   angle as a square perspective, near 0.05 (mod.rs `LOCAL_SHADOW_NEAR`), far the range;
// - a point face (views.rs `point_face` 605, `POINT_FACES`): a quarter-turn perspective along +X, -X, +Y, -Y, +Z, -Z
//   (the order of a cube's layers in WebGPU), its axes the world's (`POINT_UPS`).
//
// Which casters each view draws (mod.rs 1017 to 1100, `big_enough` 445): a cascade's and a plain map's casters are
// those whose box meets the view's planes (the near plane dropped: `cascade_planes`, views.rs 397) and that are big
// enough (radius over distance from the camera at least the tier's threshold); a cascade's moving list alone also tests
// the camera's shadowed sides (`shadowed_sides`, views.rs 546): its still list and its list of every caster, whose
// layers the cache keeps, test the box alone (R113, render-core `casters/cascades.rs`).
import { HALF_Z, UP, add, dot, fromValues, frustumPlanes, lookAtLH, multiply, normalize, orthoOffCenterLH, perspectiveFovLH, round, scale, sub, transformCoordinates, translation } from "./matrix.mjs";

const f32 = Math.fround;

/** `CASCADE_GUARD` (views.rs 30, cache.rs `GUARD`). */
export const CASCADE_GUARD = 0.1;
/** `DEFAULT_LAMBDA` and the engine's `CASCADE_LAMBDA` (mod.rs). */
export const CASCADE_LAMBDA = 0.8;
/** `LOCAL_SHADOW_NEAR` (mod.rs): a local view's near plane, metres. */
export const LOCAL_SHADOW_NEAR = 0.05;
/** `VIEW_MARGIN` (views.rs 566). */
export const VIEW_MARGIN = 2;
/** `POINT_FACES` (views.rs): a cube's layers in WebGPU's order. */
export const POINT_FACES = Object.freeze([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]);
/** `POINT_UPS` (views.rs): the world axis up each face, so that a stored row grows as a cube lookup's `t` does. */
const POINT_UPS = Object.freeze([[0, 1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0], [0, 1, 0]]);

/** `shadow_max_z` (views.rs 49). */
export function shadowMaxZ(distance, near, far) {
  if (distance >= near && (distance <= far || far === 0)) return distance;
  return far !== 0 ? far : 10000;
}

/** `splits` (views.rs): `[{ prev, brk, farZ, length }]` for `count` cascades; even ones when the near is not above 0. */
export function splits(near, cameraFar, maxZ, lambda, count) {
  const far = cameraFar !== 0 ? cameraFar : maxZ;
  const range0 = far - near;
  const maxDistance = maxZ < far && maxZ >= near ? Math.min((maxZ - near) / (far - near), 1) : 1;
  const minZ = near, maxZZ = near + maxDistance * range0;
  const range = maxZZ - minZ, ratio = maxZZ / minZ;
  const out = [];
  const n = Math.min(4, Math.max(1, count));
  for (let i = 0; i < n; i++) {
    const p = (i + 1) / n;
    const uniform = minZ + range * p, log = minZ > 0 ? minZ * ratio ** p : uniform;
    const d = lambda * (log - uniform) + uniform;
    const prev = i === 0 ? 0 : out[i - 1].brk;
    const brk = (d - near) / range0;
    out.push({ prev, brk, farZ: d, length: (brk - prev) * range0 });
  }
  return out;
}

/**
 * The camera the cascades follow (views.rs `Followed`, 162 to 264), from a held pose: `position`, `rotation` (a unit
 * quaternion), the vertical field of view in degrees, the drawing buffer's aspect, near and far. The view matrix is
 * the engine's (rows right, up, forward of the turned camera, each with minus its dot with the eye in the
 * translation), stored as f32; `sx`, `sy` the projection's scales as f32 (`1 / tan(fov / 2)` over the aspect).
 */
export function followedCamera({ position, rotation, fov, aspect, near = 0.1, far = 1000 }) {
  const q = rotation;
  const turn = (v) => rotateBy(q, v);
  const x = turn([1, 0, 0]), y = turn([0, 1, 0]), z = turn([0, 0, 1]);
  const view = fromValues([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, position), -dot(y, position), -dot(z, position), 1]);
  const sy = 1 / Math.tan((fov * Math.PI) / 180 / 2);
  const e = (i) => view[i];
  const [tx, ty, tz] = [e(12), e(13), e(14)];
  const eye = [-(tx * e(0) + ty * e(1) + tz * e(2)), -(tx * e(4) + ty * e(5) + tz * e(6)), -(tx * e(8) + ty * e(9) + tz * e(10))];
  return { view, eye, near, far, sx: f32(sy / aspect), sy: f32(sy), orthographic: false };
}

function rotateBy(q, v) {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]), ty = 2 * (qz * v[0] - qx * v[2]), tz = 2 * (qx * v[1] - qy * v[0]);
  return [v[0] + qw * tx + (qy * tz - qz * ty), v[1] + qw * ty + (qz * tx - qx * tz), v[2] + qw * tz + (qx * ty - qy * tx)];
}

/** `Followed::projection` (views.rs 212 to 247): `PerspectiveFovLH` from the scales, half-Z, as far as `far`. */
export function cameraProjection(cam, far) {
  const n = cam.near;
  const c = far !== 0 ? (far + n) / (far - n) : 1;
  const d = far !== 0 ? (-2 * far * n) / (far - n) : -2 * n;
  return multiply(fromValues([cam.sx, 0, 0, 0, 0, cam.sy, 0, 0, 0, 0, c, 1, 0, 0, d, 0]), HALF_Z);
}

/** `light_direction` (views.rs 269 to 275). */
export function lightDirection(direction) {
  const d = normalize(direction);
  if (Math.abs(d[1]) === 1) return [d[0], d[1], 1e-13];
  return d;
}

/**
 * `CasterBox::take` (views.rs 122 to 154) over `casters` (`[{ local: [minx, miny, minz, maxx, maxy, maxz], world }]`):
 * the union of each caster's Arvo box, `[lo, hi]`, or null when none casts.
 */
export function casterBox(casters) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const { local: l, world: m } of casters) {
    const c = [(l[0] + l[3]) / 2, (l[1] + l[4]) / 2, (l[2] + l[5]) / 2], e = [(l[3] - l[0]) / 2, (l[4] - l[1]) / 2, (l[5] - l[2]) / 2];
    for (let a = 0; a < 3; a++) {
      const centre = m[a] * c[0] + m[4 + a] * c[1] + m[8 + a] * c[2] + m[12 + a];
      const half = Math.abs(m[a]) * e[0] + Math.abs(m[4 + a]) * e[1] + Math.abs(m[8 + a]) * e[2];
      lo[a] = Math.min(lo[a], centre - half);
      hi[a] = Math.max(hi[a], centre + half);
    }
  }
  return lo[0] <= hi[0] ? [lo, hi] : null;
}

/**
 * `Followed::ball` (views.rs): the ball around the camera's slice `split`, `{ centre, radius }`: centred on the view
 * axis halfway along the slice, through the far plane's corners.
 */
export function ball(cam, split) {
  const half = split.length / 2;
  const forward = [cam.view[2], cam.view[6], cam.view[10]];
  const across = cam.orthographic ? 1 : split.farZ;
  const x = across / cam.sx, y = across / cam.sy;
  return { centre: add(cam.eye, scale(forward, split.farZ - half)), radius: Math.sqrt(x * x + y * y + half * half) };
}

/**
 * `cascade` (views.rs) of the camera `cam` (`followedCamera`'s): `{ view, projection, transform, min, max, centre,
 * casters }`, `casters` the casters' own depths `[nearest, farthest]` in the view, or null.
 */
export function cascade(cam, { split, lightDir, mapSize, casters, pcss = false, guard = true }) {
  const around = ball(cam, split);
  const centre = around.centre, radius = Math.ceil(around.radius * 16) / 16;
  let min = [-radius, -radius, -radius], max = [radius, radius, radius];
  if (guard) {
    min = scale(min, 1 + CASCADE_GUARD);
    max = scale(max, 1 + CASCADE_GUARD);
  }
  const extents = sub(max, min);
  const view = lookAtLH(add(centre, scale(lightDir, min[2])), centre, UP);
  let viewMinZ = 0, viewMaxZ = extents[2], depths = null;
  if (casters) {
    const [lo, hi] = casters;
    let cmin = Number.MAX_VALUE, cmax = -Number.MAX_VALUE;
    for (let k = 0; k < 8; k++) {
      const z = transformCoordinates([k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]], view)[2];
      cmin = Math.min(cmin, z);
      cmax = Math.max(cmax, z);
    }
    depths = [cmin, cmax];
    const margin = radius * CASCADE_GUARD;
    if (cmin > viewMaxZ) {
      // every caster beyond the cascade: the extents stay
    } else if (pcss) viewMinZ = cmin < 0 ? cmin - margin : 0;
    else {
      viewMaxZ = Math.min(cmax + margin, viewMaxZ);
      viewMinZ = Math.max(cmin - margin, viewMinZ);
      viewMaxZ = Math.max(viewMinZ + 1, viewMaxZ);
    }
  }
  let projection = orthoOffCenterLH(min[0], max[0], min[1], max[1], viewMinZ, viewMaxZ);
  min[2] = viewMinZ;
  max[2] = viewMaxZ;
  const origin = scale(transformCoordinates([0, 0, 0], multiply(view, projection)), mapSize / 2);
  const offset = scale(sub([round(origin[0]), round(origin[1]), round(origin[2])], origin), 2 / mapSize);
  projection = multiply(projection, translation(offset[0], offset[1], 0));
  return { view, projection, transform: multiply(view, projection), min, max, centre, casters: depths };
}

/** `cascade_planes` (views.rs 397): the cascade's six planes, its near one replaced by one every point is in front of. */
export function cascadePlanes(transform) {
  const planes = frustumPlanes(transform);
  planes[0] = [0, 0, 0, 1];
  return planes;
}

/** `shadowed_sides` (views.rs 546 to 563): the camera's sides the light does not shine in through, moved out by the margin. */
export function shadowedSides(cam, direction) {
  const planes = frustumPlanes(multiply(cam.view, cameraProjection(cam, cam.far)));
  const out = [];
  for (const p of planes.slice(2, 6)) {
    const len = Math.hypot(p[0], p[1], p[2]);
    if (!(len > 0) || p[0] * direction[0] + p[1] * direction[1] + p[2] * direction[2] > 0) continue;
    out.push([p[0], p[1], p[2], p[3] + VIEW_MARGIN * len]);
  }
  return out;
}

/** `box_in_planes` (mod.rs, before `big_enough`): box `[minx, miny, minz, maxx, maxy, maxz]` has its far corner inside every plane. */
export function boxInPlanes(b, planes) {
  return planes.every((p) => p[0] * (p[0] >= 0 ? b[3] : b[0]) + p[1] * (p[1] >= 0 ? b[4] : b[1]) + p[2] * (p[2] >= 0 ? b[5] : b[2]) + p[3] >= 0);
}

/** `big_enough` (mod.rs 445 to 465): the box's half-diagonal at least `threshold` times its centre's distance from `eye`. */
export function bigEnough(b, eye, threshold) {
  if (!(threshold > 0)) return true;
  const t = f32(threshold);
  const ex = (b[3] - b[0]) * 0.5, ey = (b[4] - b[1]) * 0.5, ez = (b[5] - b[2]) * 0.5;
  const dx = b[0] + ex - f32(eye[0]), dy = b[1] + ey - f32(eye[1]), dz = b[2] + ez - f32(eye[2]);
  return ex * ex + ey * ey + ez * ez >= t * t * (dx * dx + dy * dy + dz * dz);
}

/**
 * `layer_big_enough` (render_plan shadows/mod.rs, R113a): the small-caster rule of a cascade layer that may be kept, a
 * function of the layer and the caster alone: the caster's radius at least `threshold` times the cascade's near split
 * `near` (metres along the view: the row's `split[0]`), in f32 as the core computes it.
 */
export function layerBigEnough(b, near, threshold) {
  if (!(threshold > 0)) return true;
  const least = f32(f32(threshold) * f32(near));
  const ex = f32((b[3] - b[0]) * 0.5), ey = f32((b[4] - b[1]) * 0.5), ez = f32((b[5] - b[2]) * 0.5);
  return f32(f32(f32(ex * ex) + f32(ey * ey)) + f32(ez * ez)) >= f32(least * least);
}

/** `split_of` (mod.rs): cascade `i`'s near split in metres along the camera, as the row holds it (f32). */
export function splitNear(cam, distance, cascades, i) {
  const maxZ = shadowMaxZ(distance, cam.near, cam.far);
  const far = cam.far !== 0 ? cam.far : maxZ;
  return f32(splits(cam.near, cam.far, maxZ, CASCADE_LAMBDA, cascades)[i].prev * (far - cam.near) + cam.near);
}

/**
 * `kernel_texels` (mod.rs 371): the normal bias's texels by softness (PCSS 1.5). The core compares the light table's
 * f32 with the f32 of each boundary (Rust's `softness <= 0.6` on an `f32` is `0.6f32`), so 0.6 itself is medium and
 * 0.15 itself is medium, as ADR 0688 line 58 says; the boundaries here are f32 too.
 */
export function kernelTexels(softness, pcss = false) {
  if (pcss) return 1.5;
  const s = f32(softness);
  return s < f32(0.15) ? 1 : s <= f32(0.6) ? 1.5 : 2;
}

/** `cascade_normal_bias` (mod.rs 385 to 391): the normal bias grown by the kernel's texels at the map's scale. */
export function cascadeNormalBias(normalBias, scaleX, size, texels) {
  const s = Math.abs(scaleX);
  if (!(s > 0) || !(size > 0)) return normalBias;
  return normalBias + (texels * 2) / (s * size);
}

/**
 * `plain_reach` (mod.rs): the distance the plain map's fit takes. The frustum's sphere to the tier's distance, capped
 * at `area` wide, kept the uncapped sphere's centre and so sat ahead of the camera (task C23); the reach is the
 * distance whose sphere is exactly `area` wide when that is nearer, so the map covers the view from the camera out.
 */
export function plainReach(tanV, aspect, distance, area) {
  const d = distance > 1 ? distance : 1;
  const tanH = tanV * (aspect > 0.01 ? aspect : 0.01);
  const k = tanH * tanH + tanV * tanV;
  const c = k >= 1 ? Math.sqrt(k) : (1 + k) / 2;
  const widest = (area > 1 ? area : 1) / 2;
  return c > 0 && d * c > widest ? widest / c : d;
}

/**
 * `fit_directional_shadow` (views.rs): `{ centre, half }`. The snap is on the drawn map's texel (`2 × half / size`:
 * `plainView` draws the box as it is) along `plainView`'s look-at axes (`cross(UP, d)` with `lightDirection`'s nudge).
 */
export function fitDirectionalShadow({ eye, forward, tanV, aspect, distance, maxWidth, direction, mapSize }) {
  const d = Math.max(distance, 1);
  const tanH = tanV * Math.max(aspect, 0.01);
  const k = tanH * tanH + tanV * tanV;
  const along = Math.min(d, (d * (1 + k)) / 2);
  const radius = Math.sqrt(d * d * k + (d - along) * (d - along));
  const widest = Math.max(maxWidth, 1) / 2;
  const half = Math.max(Math.min(radius, widest), 0.5);
  const cx = eye[0] + forward[0] * along, cy = eye[1] + forward[1] * along, cz = eye[2] + forward[2] * along;
  let dl = Math.hypot(direction[0], direction[1], direction[2]);
  if (!(dl !== 0) || Number.isNaN(dl)) dl = 1;
  const [dx, dy] = [direction[0] / dl, direction[1] / dl];
  const dz = Math.abs(dy) === 1 ? 0.0000000000001 : direction[2] / dl;
  let [rx, ry, rz] = [dz, 0, -dx];
  const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (rl !== 0 && !Number.isNaN(rl)) [rx, ry, rz] = [rx / rl, ry / rl, rz / rl];
  else [rx, ry, rz] = [1, 0, 0];
  const [vx, vy, vz] = [dy * rz - dz * ry, dz * rx - dx * rz, dx * ry - dy * rx];
  const texel = (half * 2) / Math.max(mapSize, 1);
  const x = round((cx * rx + cy * ry + cz * rz) / texel) * texel;
  const y = round((cx * vx + cy * vy + cz * vz) / texel) * texel;
  const z = cx * dx + cy * dy + cz * dz;
  return { centre: [rx * x + vx * y + dx * z, ry * x + vy * y + dy * z, rz * x + vz * y + dz * z], half };
}

/** `plain_view` (views.rs): `{ view, projection, transform, direction }`, drawn exactly ±`half` (no widening). */
export function plainView(centre, half, area, direction) {
  const reach = Math.max(half * 2, area / 2);
  const position = sub(centre, scale(direction, reach));
  const dir = lightDirection(direction);
  const view = lookAtLH(position, add(position, dir), UP);
  const projection = orthoOffCenterLH(-half, half, -half, half, 0, reach * 2);
  return { view, projection, transform: multiply(view, projection), direction: dir };
}

/** `local_view` (views.rs): from `position` along `dir`, a square perspective of `fov`. */
function localView(position, dir, fov, minZ, maxZ, up = UP) {
  const view = lookAtLH(position, add(position, dir), up);
  const projection = perspectiveFovLH(fov, 1, minZ, maxZ);
  return { view, projection, transform: multiply(view, projection), direction: dir };
}

/** `spot_view` (views.rs 590). */
export const spotView = (position, direction, angle, minZ, maxZ) => localView(position, lightDirection(direction), angle, minZ, maxZ);
/** `point_face` (views.rs). */
export const pointFace = (position, face, minZ, maxZ) => localView(position, POINT_FACES[face % 6], Math.PI / 2, minZ, maxZ, POINT_UPS[face % 6]);

/**
 * A cascade's cache placement (cache.rs `CachedCascade::place` and `holds`), the view part only: whether the drawn
 * view stays for this frame's `want` (`{ view, centre, radius, near, far, casters, clamped }`, `casters` the depths
 * `cascade` gives), and the view it keeps.
 */
export class CascadePlacement {
  constructor() {
    this.view = null;
    this.radius = 0;
    this.near = 0;
    this.far = 0;
  }

  /** True when the kept view holds `want` (it stays), false when `want` replaces it. */
  place(want) {
    if (this.holds(want)) return true;
    Object.assign(this, { view: want.view, radius: want.radius, near: want.near, far: want.far });
    return false;
  }

  holds(want) {
    const v = this.view;
    if (!v || want.radius !== this.radius) return false;
    for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) if (Math.abs(v[i] - want.view[i]) > 1e-5) return false;
    const [x, y, z] = want.centre;
    const slack = this.radius * CASCADE_GUARD;
    const along = (m, a) => x * m[a] + y * m[4 + a] + z * m[8 + a] + m[12 + a];
    if (Math.abs(along(v, 0)) > slack || Math.abs(along(v, 1)) > slack) return false;
    const depth = along(v, 2), moved = depth - along(want.view, 2);
    const nearest = want.casters ? want.casters[0] + moved : Infinity, farthest = want.casters ? want.casters[1] + moved : -Infinity;
    const near = want.clamped ? Math.max(depth - this.radius, nearest) : Math.min(depth - this.radius, nearest);
    const far = want.clamped ? Math.min(depth + this.radius, farthest) : depth + this.radius;
    return near >= this.near - 1e-3 && far <= this.far + 1e-3;
  }
}
