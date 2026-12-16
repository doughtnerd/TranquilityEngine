/**
 * The trace library's march (ADR 0784 §3), written once in KSL (`FIELD_TRACE_KSL`) and run both on the GPU, where
 * `traceShader.ts` gives it the clipmap textures, and in JavaScript (`fieldTraceJs`), where a `FieldTraceHost` gives it
 * clipmaps held in arrays: the JavaScript march the library is tested against on analytic scenes. Renderer-neutral, no
 * Babylon. Internal: not public API.
 *
 * **What the march reads** is six primitives, each language's own (the WGSL ones are in `traceShader.ts`, the
 * JavaScript ones below): `fieldCount()` clipmaps in use, `fieldVoxelOf(k)`, `fieldHolds(k, p, margin)` (clipmap `k` is
 * valid and its valid box holds `p` with `margin` voxels to spare), `fieldSampleOf(k, level, p)` (the distance in
 * metres at `p` from mip `level` of clipmap `k`, filtered), `fieldStepCap()` and `fieldCoarseFrom()`.
 *
 * **The march** (Lumen p. 43, 49–51; Godot `sdfgi_integrate.glsl:206-235`, MIT):
 * - Clipmap by clipmap: each step reads the finest clipmap whose valid box holds the point with a voxel to spare
 *   (`fieldClipmapFor`). A point no clipmap holds has left the field (or crossed bricks not yet valid): a radiance ray
 *   reads the sky there, a shadow ray is unknown.
 * - **Coarse first:** mip 1 (twice the voxel, a band of 8 voxels) is read where its filter footprint is valid. Where it
 *   says the surface is more than `FIELD_COARSE_SKIP` voxels away, the step is that less `FIELD_COARSE_SAFETY` voxels
 *   (trilinear filtering of distances can overshoot by up to the coarse voxel's half diagonal at a convex edge), and the
 *   fine level isn't read. Else mip 0 is read (a band of 4 voxels). Past `fieldCoarseFrom()` along the ray only mip 2 is
 *   read (§3's lever for long shadow rays; off by default).
 * - **A step is never under half a voxel** (`FIELD_MIN_STEP`); a sample at or under the expanded surface is a hit, and
 *   the hit is moved back by how far under it the sample was.
 * - **Expand** (Lumen p. 49–51): the surface is grown by up to `expand` voxels, growing linearly from zero at the origin
 *   (`min(expand × voxel, t)`) so contact isn't lost; reflection rays pass the most they allow. A shadow ray also fades
 *   it out before its goal (`min(…, length − t)`), so the surface it ends on doesn't block it.
 * - **Soft shadows** (Unreal's distance-field soft shadows): a shadow ray's openness is the smallest
 *   `surface / (coneTan × t)` it saw, clamped to 0..1; `blocked` is one less that.
 * - **Answers:** a radiance ray is `KV4(t, hit, steps, how)` with `how` 0 hit, 1 left the field, 2 ran out of steps or
 *   passed `maxT`. A shadow ray is `KV4(blocked, known, steps, how)` with `how` 0 reached its goal (or hit), 1 left the
 *   field (unknown), 2 ran out of steps (known: a ray that marched every step without a hit is taken as open, as
 *   Unreal's distance-field shadows do).
 */
import { shaderSource, type KslValue, type ShaderSource } from "../shaderSource/shaderSource";
import { FIELD_CLIPMAPS } from "./layout";

/** The smallest step, in voxels of the clipmap read. */
export const FIELD_MIN_STEP = 0.5;
/** Voxels a point must be inside a valid box for the fine level (mip 0) to be read there. */
export const FIELD_FINE_MARGIN = 1;
/** Voxels a point must be inside a valid box for mip 1 (its filter reaches a coarse voxel, two fine ones). */
export const FIELD_COARSE_MARGIN = 2;
/** Mip 1 skips empty space where it says the surface is more than this many (fine) voxels away. */
export const FIELD_COARSE_SKIP = 5;
/** Voxels taken off a mip-1 step (its filter's overshoot at convex edges). */
export const FIELD_COARSE_SAFETY = 1;
/** "No surface near" (outside the field). */
export const FIELD_FAR = 1.0e9;

/** How a ray ended (`FieldTraceHit.how`, `FieldTraceShadow.how`). */
export const TRACE_END = { HIT: 0, LEFT: 1, STEPS: 2 } as const;

/** The march, in KSL: the trace library's body in both languages. Needs the six primitives (see the header). */
export const FIELD_TRACE_KSL: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, FIELD_MIN_STEP) = ${FIELD_MIN_STEP.toFixed(1)};
CONST(KF, FIELD_FINE_MARGIN) = ${FIELD_FINE_MARGIN.toFixed(1)};
CONST(KF, FIELD_COARSE_MARGIN) = ${FIELD_COARSE_MARGIN.toFixed(1)};
CONST(KF, FIELD_COARSE_SKIP) = ${FIELD_COARSE_SKIP.toFixed(1)};
CONST(KF, FIELD_COARSE_SAFETY) = ${FIELD_COARSE_SAFETY.toFixed(1)};
CONST(KF, FIELD_FAR_DISTANCE) = 1.0e9;

// The finest clipmap whose valid box holds p with margin voxels to spare, or fieldCount() for none.
FN(KU, fieldClipmapFor, KV3 p, KF margin) {
  for (VAR(KU, k) = 0u; k < fieldCount(); k++) {
    if (fieldHolds(k, p, margin)) {
      return k;
    }
  }
  return fieldCount();
}

// The distance a march step may trust at p in clipmap k, t along the ray: mip 2 past fieldCoarseFrom(), else mip 1
// where it says the surface is far, else mip 0.
FN(KF, fieldStepDistance, KU k, KV3 p, KF t, KF voxel) {
  if (t > fieldCoarseFrom()) {
    return fieldSampleOf(k, 2u, p);
  }
  if (fieldHolds(k, p, FIELD_COARSE_MARGIN)) {
    VAR(KF, coarse) = fieldSampleOf(k, 1u, p);
    if (coarse > FIELD_COARSE_SKIP * voxel) {
      return coarse - FIELD_COARSE_SAFETY * voxel;
    }
  }
  return fieldSampleOf(k, 0u, p);
}

// The expand at t along a ray of length len (Lumen p. 49-51): up to expand voxels, growing from zero at the origin and,
// for a shadow ray (fade true), shrinking to zero at its goal.
FN(KF, fieldExpandAt, KF expand, KF voxel, KF t, KF len, KB fade) {
  VAR(KF, grow) = min(expand * voxel, t);
  if (fade) {
    grow = min(grow, max(len - t, 0.0));
  }
  return max(grow, 0.0);
}

// How open a shadow ray's cone is at a sample surface metres from the expanded surface, t along it (0 shut, 1 open).
FN(KF, fieldConeOpen, KF surface, KF t, KF coneTan) {
  if (coneTan <= 0.0) {
    return 1.0;
  }
  return clamp(surface / max(coneTan * t, 1.0e-4), 0.0, 1.0);
}

// The distance to the nearest surface at p, metres, from the finest valid clipmap; FIELD_FAR_DISTANCE outside the field.
FN(KF, fieldDistanceAt, KV3 p) {
  VAR(KU, k) = fieldClipmapFor(p, FIELD_FINE_MARGIN);
  if (k >= fieldCount()) {
    return FIELD_FAR_DISTANCE;
  }
  return fieldSampleOf(k, 0u, p);
}

// The voxel of the clipmap fieldDistanceAt reads at p; 0 outside the field.
FN(KF, fieldVoxelAt, KV3 p) {
  VAR(KU, k) = fieldClipmapFor(p, FIELD_FINE_MARGIN);
  if (k >= fieldCount()) {
    return 0.0;
  }
  return fieldVoxelOf(k);
}

// The surface normal near p from 6 taps a voxel apart; straight up where the field is flat or absent.
FN(KV3, fieldNormalAt, KV3 p) {
  VAR(KU, k) = fieldClipmapFor(p, FIELD_FINE_MARGIN + 1.0);
  if (k >= fieldCount()) {
    return KV3(0.0, 1.0, 0.0);
  }
  VAR(KF, e) = fieldVoxelOf(k);
  VAR(KV3, n) = KV3(
    fieldSampleOf(k, 0u, p + KV3(e, 0.0, 0.0)) - fieldSampleOf(k, 0u, p - KV3(e, 0.0, 0.0)),
    fieldSampleOf(k, 0u, p + KV3(0.0, e, 0.0)) - fieldSampleOf(k, 0u, p - KV3(0.0, e, 0.0)),
    fieldSampleOf(k, 0u, p + KV3(0.0, 0.0, e)) - fieldSampleOf(k, 0u, p - KV3(0.0, 0.0, e)));
  VAR(KF, len) = length(n);
  if (len <= 1.0e-6) {
    return KV3(0.0, 1.0, 0.0);
  }
  return n / len;
}

// A radiance ray from origin along dir (unit) up to maxT: KV4(t, hit 1 or 0, steps, how).
FN(KV4, fieldMarchHit, KV3 origin, KV3 dir, KF maxT, KF expand) {
  VAR(KF, t) = 0.0;
  VAR(KU, steps) = 0u;
  VAR(KU, cap) = fieldStepCap();
  for (VAR(KU, i) = 0u; i < cap; i++) {
    if (t >= maxT) {
      return KV4(maxT, 0.0, KF(steps), 2.0);
    }
    VAR(KV3, p) = origin + dir * t;
    VAR(KU, k) = fieldClipmapFor(p, FIELD_FINE_MARGIN);
    if (k >= fieldCount()) {
      return KV4(t, 0.0, KF(steps), 1.0);
    }
    steps = steps + 1u;
    VAR(KF, voxel) = fieldVoxelOf(k);
    VAR(KF, surface) = fieldStepDistance(k, p, t, voxel) - fieldExpandAt(expand, voxel, t, maxT, false);
    if (surface <= 0.0) {
      return KV4(max(t + surface, 0.0), 1.0, KF(steps), 0.0);
    }
    t = t + max(surface, FIELD_MIN_STEP * voxel);
  }
  return KV4(min(t, maxT), 0.0, KF(steps), 2.0);
}

// A shadow ray from origin to goal through a cone of coneTan: KV4(blocked 0..1, known 1 or 0, steps, how).
FN(KV4, fieldMarchShadow, KV3 origin, KV3 goal, KF coneTan, KF expand) {
  VAR(KV3, delta) = goal - origin;
  VAR(KF, len) = length(delta);
  if (len <= 0.0) {
    return KV4(0.0, 1.0, 0.0, 0.0);
  }
  VAR(KV3, dir) = delta / len;
  VAR(KF, t) = 0.0;
  VAR(KF, open) = 1.0;
  VAR(KU, steps) = 0u;
  VAR(KU, cap) = fieldStepCap();
  for (VAR(KU, i) = 0u; i < cap; i++) {
    if (t >= len) {
      return KV4(1.0 - open, 1.0, KF(steps), 0.0);
    }
    VAR(KV3, p) = origin + dir * t;
    VAR(KU, k) = fieldClipmapFor(p, FIELD_FINE_MARGIN);
    if (k >= fieldCount()) {
      return KV4(1.0 - open, 0.0, KF(steps), 1.0);
    }
    steps = steps + 1u;
    VAR(KF, voxel) = fieldVoxelOf(k);
    VAR(KF, surface) = fieldStepDistance(k, p, t, voxel) - fieldExpandAt(expand, voxel, t, len, true);
    if (surface <= 0.0) {
      return KV4(1.0, 1.0, KF(steps), 0.0);
    }
    open = min(open, fieldConeOpen(surface, t, coneTan));
    t = t + max(surface, FIELD_MIN_STEP * voxel);
  }
  return KV4(1.0 - open, 1.0, KF(steps), 2.0);
}
`);

/**
 * The JavaScript primitives, in KSL: uniforms the host fills, and `fieldSampleOf` through two texture reads (KSL's only
 * call out to JavaScript takes a 2D coordinate, so the point goes in two halves, `fieldAtXY` then `fieldAtZ`, read in
 * that order).
 */
const JS_PRIMITIVES = /* KSL */ `
UNIFORM(KU, fieldClipmapCount);
UNIFORM(KU, fieldSteps);
UNIFORM(KF, fieldCoarseDistance);
UNIFORM(KV4, fieldVoxels);
TEXTURE2D(fieldAtXY);
TEXTURE2D(fieldAtZ);
TEXTURE2D(fieldBox);

FN(KU, fieldCount) {
  return UNI(fieldClipmapCount);
}

FN(KU, fieldStepCap) {
  return UNI(fieldSteps);
}

FN(KF, fieldCoarseFrom) {
  return UNI(fieldCoarseDistance);
}

FN(KF, fieldVoxelOf, KU k) {
  if (k == 0u) {
    return UNI(fieldVoxels).x;
  }
  if (k == 1u) {
    return UNI(fieldVoxels).y;
  }
  if (k == 2u) {
    return UNI(fieldVoxels).z;
  }
  return UNI(fieldVoxels).w;
}

FN(KB, fieldHolds, KU k, KV3 p, KF margin) {
  VAR(KV4, xy) = KTEX(fieldAtXY, KV2(p.x, p.y));
  return KTEX(fieldBox, KV2(p.z, KF(k) * 16.0 + margin)).x + xy.x * 0.0 > 0.5;
}

FN(KF, fieldSampleOf, KU k, KU level, KV3 p) {
  VAR(KV4, xy) = KTEX(fieldAtXY, KV2(p.x, p.y));
  return KTEX(fieldAtZ, KV2(p.z, KF(k * 4u + level))).x + xy.x * 0.0;
}
`;

/** Clipmaps as the JavaScript march reads them (the GPU's textures and uniform block, in arrays). */
export interface FieldTraceHost {
  /** Clipmaps in use (at most `FIELD_CLIPMAPS`). */
  readonly clipmapCount: number;
  /** The most steps a ray takes. */
  readonly steps: number;
  /** Past this distance along a ray only mip 2 is read. */
  readonly coarseDistance: number;
  /** Clipmap `k`'s voxel, metres. */
  voxel(k: number): number;
  /** Whether clipmap `k` is valid and its valid box holds (x, y, z) with `margin` of its voxels to spare. */
  holds(k: number, x: number, y: number, z: number, margin: number): boolean;
  /** The filtered distance in metres at (x, y, z) from mip `level` of clipmap `k`. */
  sample(k: number, level: number, x: number, y: number, z: number): number;
}

/** A radiance ray's answer. */
export interface FieldTraceHit {
  t: number;
  hit: boolean;
  steps: number;
  how: number;
}

/** A shadow ray's answer. */
export interface FieldTraceShadow {
  blocked: number;
  known: boolean;
  steps: number;
  how: number;
}

/** The trace library run in JavaScript over a host's clipmaps: the very march the GPU runs. */
export interface FieldTraceJs {
  distance(p: readonly number[]): number;
  voxelSize(p: readonly number[]): number;
  normal(p: readonly number[]): number[];
  hit(origin: readonly number[], dir: readonly number[], maxT: number, expand: number): FieldTraceHit;
  shadow(origin: readonly number[], goal: readonly number[], coneTan: number, expand: number): FieldTraceShadow;
}

/** The march of `FIELD_TRACE_KSL` over `host` (a test's or a tool's: compiles once per call; allocates per ray). */
export function fieldTraceJs(host: FieldTraceHost): FieldTraceJs {
  let x = 0, y = 0;
  const voxels = [0, 0, 0, 0];
  for (let k = 0; k < FIELD_CLIPMAPS; k++) voxels[k] = k < host.clipmapCount ? host.voxel(k) : 0;
  const program = shaderSource(JS_PRIMITIVES, FIELD_TRACE_KSL).js({
    uniforms: { fieldClipmapCount: host.clipmapCount, fieldSteps: host.steps, fieldCoarseDistance: host.coarseDistance, fieldVoxels: voxels },
    textures: {
      fieldAtXY: (uv) => {
        x = uv[0]!;
        y = uv[1]!;
        return [0, 0, 0, 0];
      },
      fieldAtZ: (uv) => {
        const code = Math.round(uv[1]!);
        return [host.sample(code >> 2, code & 3, x, y, uv[0]!), 0, 0, 0];
      },
      fieldBox: (uv) => {
        const k = Math.floor((uv[1]! + 0.5) / 16);
        return [host.holds(k, x, y, uv[0]!, uv[1]! - k * 16) ? 1 : 0, 0, 0, 0];
      },
    },
  });
  const fn = (name: string) => program.fn(name) as (...a: KslValue[]) => KslValue;
  const distance = fn("fieldDistanceAt"), voxel = fn("fieldVoxelAt"), normal = fn("fieldNormalAt");
  const hit = fn("fieldMarchHit"), shadow = fn("fieldMarchShadow");
  return {
    distance: (p) => distance([...p]) as number,
    voxelSize: (p) => voxel([...p]) as number,
    normal: (p) => normal([...p]) as number[],
    hit(origin, dir, maxT, expand) {
      const r = hit([...origin], [...dir], maxT, expand) as number[];
      return { t: r[0]!, hit: r[1]! > 0.5, steps: r[2]!, how: r[3]! };
    },
    shadow(origin, goal, coneTan, expand) {
      const r = shadow([...origin], [...goal], coneTan, expand) as number[];
      return { blocked: r[0]!, known: r[1]! > 0.5, steps: r[2]!, how: r[3]! };
    },
  };
}

/**
 * A texture's filtered read with `repeat` addressing, as the GPU's linear sampler gives it: `bytes` holds `n`³ `r8unorm`
 * texels (x fastest), read at (x, y, z) in texels (a texel's centre is at its index + 0.5), each axis wrapping. Returns
 * the normalised value (0..1). Used by hosts that hold clipmaps as bytes (`fieldTraceJs`' callers).
 */
export function sampleRepeatTrilinear(bytes: Uint8Array, n: number, x: number, y: number, z: number): number {
  const fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const w = (v: number) => ((v % n) + n) % n;
  const at = (i: number, j: number, k: number) => bytes[w(x0 + i) + w(y0 + j) * n + w(z0 + k) * n * n]! / 255;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(lerp(at(0, 0, 0), at(1, 0, 0), tx), lerp(at(0, 1, 0), at(1, 1, 0), tx), ty),
    lerp(lerp(at(0, 0, 1), at(1, 0, 1), tx), lerp(at(0, 1, 1), at(1, 1, 1), tx), ty),
    tz,
  );
}
