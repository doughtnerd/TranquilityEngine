/**
 * Swash (ADR 0765): each wave that reaches a beach runs up it as a thin sheet and drains back, so the waterline
 * advances and retreats in time with the incoming waves. Written once in KSL (`SWASH_SHADER`, ADR 0250) with its CPU
 * twin (`swashLevel`) step for step, so buoyancy floats on the run-up that is drawn.
 *
 * The water near a shore (from the baked depth map's shore distance, `depthMap.ts`) is raised by a run-up level that
 * follows the arrival of the dominant wave's crests at the shore line:
 * - **Timing:** the phase of the surface's dominant wave (the largest amplitude) at the point's foot on the shore line
 *   (the rest position moved along the shore distance's gradient by the shore distance), so crests sweep along a beach
 *   as they meet it at an angle, and every point of one stretch of swash rises and falls together. A cycle starts when
 *   the wave's open-sea crest reaches the shore line, give or take a slow along-shore wobble (`SWASH_JITTER` of a cycle,
 *   ADR 0772): real swash never runs up a beach as one straight line.
 * - **Profile:** a fast advance (the first `SWASH_UPRUSH` of the wave's period, easing to a stop at the top, as the
 *   sheet runs out of momentum) and a slower retreat (the rest, starting slowly and draining faster: backwash).
 * - **Extent:** the full level over the beach out to `reach` metres inland of the shore line (then fading to nothing
 *   over another half `reach`), and fading out to sea over `reach`. Ground higher than the level stays dry: the raised
 *   water meets the real terrain wherever its height reaches, so the drawn waterline is where the level crosses the
 *   beach and the sheet thins toward it. `reach` grows with the run-up height (`swashReach`).
 * - **Foam** (`mycoSwashFoamCover`) rides the thin leading edge, strongest while the sheet advances. Behind it
 *   (`mycoSwashFoam`, ADR 0772) lies the foam the breaking wave made: born where the bore and then the sheet's edge pass
 *   a point and decaying from there (`SWASH_FOAM_DECAY` per cycle), so it rises with each run-up, lingers and thins to
 *   lace as the sheet drains. `mycoSwashDrift` is how far up the beach the sheet has carried its foam, to move the
 *   foam's pattern with the water.
 *
 * The run-up moves the surface up and down only; its slope is left out of the normal (it is a few centimetres over
 * metres), on the GPU and the CPU alike. Everything is in the water's local XZ plane (y up). No renderer here.
 */
import { fl, shaderSource } from "../shaderSource/shaderSource";
import { MAX_WAVES, PHASE_UNIFORMS, WAVE_STRIDE, WAVE_UNIFORMS, type PackedWaves } from "./gerstner";

/** A new surface's run-up height (m above rest level) at `waveScale` 1: about 5 m up a 1:25 beach. */
export const SWASH_HEIGHT = 0.2;
/** The share of a swash cycle the sheet takes to run up; it drains back over the rest. */
export const SWASH_UPRUSH = 0.3;
/** Metres of reach (inland of the shore line, and out to sea) per metre of run-up height, beyond `SWASH_REACH_MIN`. */
export const SWASH_REACH_PER_METRE = 50;
/** How thick the sheet is (m) where its leading-edge foam ends, per metre of run-up height, and at least. */
const SWASH_FOAM_PER_METRE = 0.1;
const SWASH_FOAM_MIN = 0.012;
/** The least reach (m), so short run-ups still cover a coarse map's shore line. */
export const SWASH_REACH_MIN = 4;
/** How far (cycles, either way) the swash's timing wobbles along a shore (ADR 0772). */
export const SWASH_JITTER = 0.12;
/** The wobble's two along-shore waves: wave numbers (rad/m) in local x and z, and a phase. */
const JITTER_A = [0.083, 0.061, 0] as const;
const JITTER_B = [-0.037, 0.129, 2.1] as const;
/** How fast the breaking wave's foam decays behind the swash front: e-folds per swash cycle (ADR 0772). */
export const SWASH_FOAM_DECAY = 3;
/** Metres the sheet carries its foam up the beach at the top of a run-up, per metre of run-up height (a 1:25 beach). */
export const SWASH_DRIFT_PER_METRE = 25;

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/** A run-up height that can be used: finite and at least 0 (else the default). */
export function cleanSwash(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(v, 0) : SWASH_HEIGHT;
}

/** How far (m) a run-up of `height` reaches inland of the shore line (and fades out to sea). */
export function swashReach(height: number): number {
  return SWASH_REACH_PER_METRE * height + SWASH_REACH_MIN;
}

/**
 * The `mycoRunup` uniform for a surface: (run-up height m, the dominant wave's index, reach m, the direction its
 * phase moves: 1, or -1 for a wave running backward). `height` is the surface's `swash`; it is scaled by `waveScale`
 * (calm water runs up nothing, a storm further). Without waves, or at height 0, it is all zeros: no run-up.
 */
export function swashUniform(packed: PackedWaves, height: number, waveScale: number, out: number[] = [0, 0, 0, 0]): number[] {
  UNIFORM_OF.swash = height;
  UNIFORM_OF.waveScale = waveScale;
  return swashUniformOf(packed, UNIFORM_OF, out);
}

/** Where `swashUniform` hands its numbers on. */
const UNIFORM_OF = { swash: 0.5, waveScale: 0.5 };

/**
 * @internal `swashUniform` for the surface `of` (its `swash` and `waveScale`): handed in fields, since V8 boxes a number
 * passed across a call it doesn't inline (a sampler works it out for every sample).
 */
export function swashUniformOf(packed: PackedWaves, of: { readonly swash: number; readonly waveScale: number }, out: number[]): number[] {
  const height = of.swash, waveScale = of.waveScale;
  const scale = Number.isFinite(waveScale) ? Math.max(waveScale, 0) : 1;
  const h = cleanSwash(height) * scale;
  let best = -1, amp = 0;
  for (let i = 0; i < packed.count; i++) {
    const a = packed.data[i * WAVE_STRIDE + 3];
    if (a > amp) { amp = a; best = i; }
  }
  if (best < 0 || !(h > 0)) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return out;
  }
  out[0] = h;
  out[1] = best;
  out[2] = swashReach(h);
  out[3] = packed.omega[best] < 0 ? -1 : 1;
  return out;
}

const PH = PHASE_UNIFORMS.flatMap((u) => ["x", "y", "z", "w"].map((c) => `UNI(${u}).${c}`));

/**
 * The run-up in KSL, over the wave uniforms of `GERSTNER_SHADER` (include that first) and its own `mycoRunup`
 * (`swashUniform`):
 * - `mycoSwashProfile(theta)`: the sheet's height (0–1) through a cycle (0–1);
 * - `mycoSwashCycle(p)`: the dominant wave's cycle at p, unwrapped (whole as its crest passes);
 * - `mycoSwashJitter(foot)`: the timing's along-shore wobble (cycles) at a foot on the shore line;
 * - `mycoSwashTheta(rest, shore, seaward)`: where in its cycle the swash at a rest position is;
 * - `mycoSwashWeight(shore, reach)`: how much of the run-up a point gets for its shore distance;
 * - `mycoSwashLevel(rest, site)`: the run-up level (m) at a rest position, with `site` as `mycoShoreAt` gives it
 *   (depth, shore distance, seaward direction); 0 with the run-up off and far from shore;
 * - `mycoSwashFoamCover(sheet, level, theta)`: foam cover (0–1) along the sheet's leading edge, for a sheet `sheet` m
 *   thick (the level plus the depth there: negative on dry ground);
 * - `mycoSwashFoam(rest, site, theta, width)`: the breaking wave's foam cover (0–1) behind the edge, decaying with the
 *   time since the bore or the sheet's edge passed (out to `width` m out to sea);
 * - `mycoSwashDrift(theta)`: how far (m) the sheet has carried its foam up the beach.
 */
export const SWASH_SHADER = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoRunup);
FN(KF, mycoSwashProfile, KF theta) {
  VAR(KF, t) = fract(theta);
  if (t < ${fl(SWASH_UPRUSH)}) {
    return sin(t * ${fl(HALF_PI / SWASH_UPRUSH)});
  }
  VAR(KF, u) = (t - ${fl(SWASH_UPRUSH)}) * ${fl(1 / (1 - SWASH_UPRUSH))};
  return 1.0 - u * u;
}
FN(KF, mycoSwashCycle, KV2 p) {
  // The dominant wave's cycle at local p, unwrapped: a whole number as its open-sea crest passes p.
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF[${MAX_WAVES}], ph) = KF[${MAX_WAVES}](${PH.join(", ")});
  VAR(KI, wave) = KI(UNI(mycoRunup).y + 0.5);
  VAR(KV4, w) = KV4(0.0);
  VAR(KF, q) = 0.0;
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i == wave) {
      w = wv[i];
      q = ph[i];
    }
  }
  VAR(KF, f) = w.z * (w.x * p.x + w.y * p.y) - q;
  return UNI(mycoRunup).w * (${fl(HALF_PI)} - f) * ${fl(1 / TAU)};
}
FN(KF, mycoSwashJitter, KV2 foot) {
  // The along-shore wobble of the timing (cycles) at a foot on the shore line: two slow sines, under 100 m long.
  return ${fl(SWASH_JITTER)} * (0.6 * sin(dot(foot, KV2(${fl(JITTER_A[0])}, ${fl(JITTER_A[1])}))) + 0.4 * sin(dot(foot, KV2(${fl(JITTER_B[0])}, ${fl(JITTER_B[1])})) + ${fl(JITTER_B[2])}));
}
FN(KF, mycoSwashTheta, KV2 rest, KF shore, KV2 seaward) {
  VAR(KV2, foot) = rest - seaward * shore;
  return fract(mycoSwashCycle(foot) + mycoSwashJitter(foot));
}
FN(KF, mycoSwashWeight, KF shore, KF reach) {
  if (shore >= 0.0) {
    return 1.0 - smoothstep(0.0, reach, shore);
  }
  return 1.0 - smoothstep(reach, reach * 1.5, -shore);
}
FN(KF, mycoSwashLevel, KV2 rest, KV4 site) {
  VAR(KV4, sw) = UNI(mycoRunup);
  if (sw.x <= 0.0) {
    return 0.0;
  }
  VAR(KF, wgt) = mycoSwashWeight(site.y, sw.z);
  if (wgt <= 0.0) {
    return 0.0;
  }
  return sw.x * wgt * mycoSwashProfile(mycoSwashTheta(rest, site.y, KV2(site.z, site.w)));
}
FN(KF, mycoSwashFoamCover, KF sheet, KF level, KF theta) {
  VAR(KF, h) = UNI(mycoRunup).x;
  if (h <= 0.0 || level <= 0.0) {
    return 0.0;
  }
  // A lace a few centimetres of sheet deep (half a metre to a metre up a 1:25 to 1:50 beach), not the whole sheet.
  VAR(KF, width) = max(${fl(SWASH_FOAM_MIN)}, ${fl(SWASH_FOAM_PER_METRE)} * h);
  VAR(KF, edge) = 1.0 - smoothstep(width * 0.3, width, abs(sheet));
  VAR(KF, t) = fract(theta);
  VAR(KF, strength) = 1.0;
  if (t >= ${fl(SWASH_UPRUSH)}) {
    strength = 1.0 - 0.6 * (t - ${fl(SWASH_UPRUSH)}) * ${fl(1 / (1 - SWASH_UPRUSH))};
  }
  return edge * strength;
}
FN(KF, mycoSwashFoam, KV2 rest, KV4 site, KF theta, KF width) {
  // Cover (0–1) of the breaking wave's foam (ADR 0772): full where the bore (out to sea, out to width m) or the
  // sheet's edge (up the beach) has just passed, decaying with the time since. site as mycoShoreAt gives it; theta:
  // mycoSwashTheta here.
  VAR(KV4, sw) = UNI(mycoRunup);
  if (sw.x <= 0.0) {
    return 0.0;
  }
  VAR(KF, age) = 0.0;
  VAR(KF, extent) = 1.0;
  if (site.y >= 0.0) {
    // Out to sea the foam is the bore's: it passed here when the open-sea crest did, the wobble as at the foot.
    if (width <= 0.0) {
      return 0.0;
    }
    extent = 1.0 - smoothstep(0.0, width, site.y);
    VAR(KV2, foot) = rest - KV2(site.z, site.w) * site.y;
    age = fract(mycoSwashCycle(rest) + mycoSwashJitter(foot));
  } else {
    // Up the beach the sheet's edge reaches here once the run-up has climbed the bed's height (-depth): early in the
    // uprush low down, at its top high up; never above the run-up's reach.
    VAR(KF, top) = sw.x * mycoSwashWeight(site.y, sw.z);
    if (top <= 0.0) {
      return 0.0;
    }
    VAR(KF, r) = max(-site.x / top, 0.0);
    if (r >= 1.0) {
      return 0.0;
    }
    age = fract(theta - asin(r) * ${fl(SWASH_UPRUSH / HALF_PI)});
  }
  return extent * exp(-age * ${fl(SWASH_FOAM_DECAY)});
}
FN(KF, mycoSwashDrift, KF theta) {
  // How far (m) the sheet has carried its foam up the beach at theta: the foam's pattern moves with the water.
  return mycoSwashProfile(theta) * UNI(mycoRunup).x * ${fl(SWASH_DRIFT_PER_METRE)};
}
`);

/** The run-up at a point: its level and how fast it is rising. */
export interface SwashResult {
  /** Metres above the rest level the water is raised by. */
  level: number;
  /** d level / dt (m/s). */
  rate: number;
}

const fract = (x: number) => x - Math.floor(x);

/** The timing's along-shore wobble (KSL `mycoSwashJitter`) at a foot (fx, fz). */
function swashJitter(fx: number, fz: number): number {
  const a = Math.sin(JITTER_A[0] * fx + JITTER_A[1] * fz + JITTER_A[2]);
  const b = Math.sin(JITTER_B[0] * fx + JITTER_B[1] * fz + JITTER_B[2]);
  return SWASH_JITTER * (0.6 * a + 0.4 * b);
}

/** The profile (KSL `mycoSwashProfile`) and its slope d/dθ. */
function profile(theta: number): { p: number; dp: number } {
  const t = fract(theta);
  if (t < SWASH_UPRUSH) {
    const k = HALF_PI / SWASH_UPRUSH;
    return { p: Math.sin(t * k), dp: Math.cos(t * k) * k };
  }
  const k = 1 / (1 - SWASH_UPRUSH);
  const u = (t - SWASH_UPRUSH) * k;
  return { p: 1 - u * u, dp: -2 * u * k };
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * The run-up at local rest position (rx, rz) (the CPU twin of `mycoSwashLevel`): `uniform` is `swashUniform`'s, `shore`
 * the shore distance there and (sx, sz) the seaward direction (as `sampleShoreSite` reads them, which is what the shader
 * reads). With the run-up off or far from shore: level and rate 0.
 */
export function swashLevel(packed: PackedWaves, uniform: readonly number[], rx: number, rz: number, shore: number, sx: number, sz: number, out: SwashResult = { level: 0, rate: 0 }): SwashResult {
  LEVEL_AT.px = rx;
  LEVEL_AT.pz = rz;
  LEVEL_SITE.shore = shore;
  LEVEL_SITE.sx = sx;
  LEVEL_SITE.sz = sz;
  return swashLevelAt(packed, uniform, LEVEL_AT, LEVEL_SITE, out);
}

/** Where `swashLevel` hands its point and site on. */
const LEVEL_AT = { px: 0.5, pz: 0.5 };
const LEVEL_SITE = { shore: 0.5, sx: 0.5, sz: 0.5 };

/**
 * @internal `swashLevel` at the rest position in `at` (`px`, `pz`) with the shore distance and seaward direction in
 * `site` (as `sampleShoreSiteAt` writes them): handed in fields, since V8 boxes a number passed across a call.
 */
export function swashLevelAt(packed: PackedWaves, uniform: readonly number[], at: { readonly px: number; readonly pz: number }, site: { readonly shore: number; readonly sx: number; readonly sz: number }, out: SwashResult): SwashResult {
  const rx = at.px, rz = at.pz, shore = site.shore, sx = site.sx, sz = site.sz;
  out.level = 0;
  out.rate = 0;
  const h = uniform[0];
  if (!(h > 0)) return out;
  const reach = uniform[2];
  const wgt = shore >= 0 ? 1 - smoothstep(0, reach, shore) : 1 - smoothstep(reach, reach * 1.5, -shore);
  if (wgt <= 0) return out;
  const i = Math.floor(uniform[1] + 0.5);
  const o = i * WAVE_STRIDE, d = packed.data;
  const fx = rx - sx * shore, fz = rz - sz * shore;
  const f = d[o + 2] * (d[o] * fx + d[o + 1] * fz) - d[o + 4];
  const sign = uniform[3];
  const theta = fract((sign * (HALF_PI - f)) / TAU + swashJitter(fx, fz));
  const { p, dp } = profile(theta);
  out.level = h * wgt * p;
  // θ moves by sign·ω/2π a second (the phase f falls by ω a second).
  out.rate = h * wgt * dp * ((sign * packed.omega[i]) / TAU);
  return out;
}
