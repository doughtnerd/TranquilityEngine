/**
 * Where a directional light's single shadow map goes when a camera draws the view and the tier has no cascades
 * (ADR 0719), as Unity fits its one cascade: around the slice of the camera's frustum out to the tier's shadow
 * distance, capped by the Light's `shadowArea`, with its centre snapped to whole shadow texels in the light's view so
 * the shadows don't shimmer as the camera moves.
 *
 * Plain numbers in and out (no renderer types): the Babylon rig hands it the camera and the light and sets the box.
 */

/** A 3-vector as plain numbers. */
export type Vec3 = readonly [number, number, number];

export interface ShadowFitInput {
  /** The camera's position and unit forward direction (world space). */
  eye: Vec3;
  forward: Vec3;
  /** The camera's vertical field of view in radians, and its width over height. */
  fovY: number;
  aspect: number;
  /** How far shadows reach from the camera, in metres (the tier's `shadowDistance`). */
  distance: number;
  /** The widest box allowed, in metres (the Light's `shadowArea`). */
  maxWidth: number;
  /** The light's unit direction (the way its light travels). */
  direction: Vec3;
  /** The shadow map's size in texels. */
  mapSize: number;
}

export interface ShadowFit {
  /** The box's centre (world space), snapped to whole texels across the light's view. */
  center: [number, number, number];
  /** Half the box's width and height, in metres. */
  half: number;
}

/**
 * The box: centred on the bounding sphere of the camera's frustum from its eye out to `distance` (its corners at that
 * distance and the eye inside it), as wide as the sphere, at most `maxWidth`. Written into `out` when given (the
 * lighting rig's, each frame: W1-A, the owner's zero-allocation goal), else into a new fit. Plain numbers throughout: no
 * arrays are made, and no three-argument `Math.hypot` (V8 boxes its arguments).
 */
export function fitDirectionalShadow(o: ShadowFitInput, out: ShadowFit = { center: [0, 0, 0], half: 0 }): ShadowFit {
  const d = Math.max(1, o.distance);
  const tanV = Math.tan(Math.max(0.01, o.fovY) / 2), tanH = tanV * Math.max(0.01, o.aspect);
  // The sphere through the far corners (±d·tanH, ±d·tanV, d) whose centre sits on the view axis, no further than d.
  const k = tanH * tanH + tanV * tanV;
  const along = Math.min(d, (d * (1 + k)) / 2);
  const radius = Math.sqrt(d * d * k + (d - along) * (d - along));
  const half = Math.max(0.5, Math.min(radius, Math.max(1, o.maxWidth) / 2));
  const eye = o.eye, forward = o.forward;
  const cx = eye[0] + forward[0] * along, cy = eye[1] + forward[1] * along, cz = eye[2] + forward[2] * along;
  // Snap across the light's view: its right and up axes (any pair perpendicular to the direction will do, as long as it
  // only depends on the direction), in steps of one texel.
  const direction = o.direction;
  const dl = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]) || 1;
  const dx = direction[0] / dl, dy = direction[1] / dl, dz = direction[2] / dl;
  const ux = 0, uy = Math.abs(dy) > 0.999 ? 0 : 1, uz = Math.abs(dy) > 0.999 ? 1 : 0;
  // right = normalize(up × d), up2 = d × right
  let rx = uy * dz - uz * dy, ry = uz * dx - ux * dz, rz = ux * dy - uy * dx;
  const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  const vx = dy * rz - dz * ry, vy = dz * rx - dx * rz, vz = dx * ry - dy * rx;
  const texel = (half * 2) / Math.max(1, o.mapSize);
  const x = Math.round((cx * rx + cy * ry + cz * rz) / texel) * texel;
  const y = Math.round((cx * vx + cy * vy + cz * vz) / texel) * texel;
  const z = cx * dx + cy * dy + cz * dz;
  const center = out.center;
  center[0] = rx * x + vx * y + dx * z;
  center[1] = ry * x + vy * y + dy * z;
  center[2] = rz * x + vz * y + dz * z;
  out.half = half;
  return out;
}
