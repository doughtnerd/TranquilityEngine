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
 * distance and the eye inside it), as wide as the sphere, at most `maxWidth`.
 */
export function fitDirectionalShadow(o: ShadowFitInput): ShadowFit {
  const d = Math.max(1, o.distance);
  const tanV = Math.tan(Math.max(0.01, o.fovY) / 2), tanH = tanV * Math.max(0.01, o.aspect);
  // The sphere through the far corners (±d·tanH, ±d·tanV, d) whose centre sits on the view axis, no further than d.
  const k = tanH * tanH + tanV * tanV;
  const along = Math.min(d, (d * (1 + k)) / 2);
  const radius = Math.sqrt(d * d * k + (d - along) * (d - along));
  const half = Math.max(0.5, Math.min(radius, Math.max(1, o.maxWidth) / 2));
  const c: [number, number, number] = [o.eye[0] + o.forward[0] * along, o.eye[1] + o.forward[1] * along, o.eye[2] + o.forward[2] * along];
  // Snap across the light's view: its right and up axes (any pair perpendicular to the direction will do, as long as it
  // only depends on the direction), in steps of one texel.
  const [dx, dy, dz] = normalize(o.direction);
  const up: Vec3 = Math.abs(dy) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  const right = normalize(cross(up, [dx, dy, dz]));
  const up2 = cross([dx, dy, dz], right);
  const texel = (half * 2) / Math.max(1, o.mapSize);
  const x = Math.round(dot(c, right) / texel) * texel;
  const y = Math.round(dot(c, up2) / texel) * texel;
  const z = dot(c, [dx, dy, dz]);
  return {
    center: [right[0] * x + up2[0] * y + dx * z, right[1] * x + up2[1] * y + dy * z, right[2] * x + up2[2] * y + dz * z],
    half,
  };
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
