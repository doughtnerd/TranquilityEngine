/**
 * The Gerstner wave sum (ADR 0072), in one place for both the GPU and the CPU.
 *
 * - `packWaves` turns a surface's wave list, `waveScale` and the water clock into a flat array
 *   of per-wave constants: direction, wave number, amplitude and phase. Time is folded into the
 *   phase here (wrapped to one period, in doubles), so the shader never multiplies a large time
 *   by a frequency in 32-bit floats.
 * - `GERSTNER_SHADER` is the wave sum written once, in KSL (`render/shaderSource`, ADR 0250), reading
 *   the packed waves as vec4 uniforms (`waveUniforms`): Babylon's water plugin
 *   (`render/babylon/water.ts`) compiles it to WGSL and GLSL, and tests run the same text as
 *   JavaScript to prove the sampler below computes what the shader computes.
 * - `gerstner` is that sum in TypeScript for the CPU, and `sampleWaves` inverts the horizontal
 *   displacement so a height can be asked for at a world XZ position. Both also give the water's
 *   velocity (the time derivative of the displacement, ADR 0663).
 * - Shoaling (ADR 0663, 0755): given the depth and the shore distance under a point (`depthMap.ts`), `gerstner`,
 *   `sampleWaves` and `GERSTNER_SHOAL_SHADER` (`mycoGerstnerShoaled`, `mycoWaveBreaking`) grow and sharpen each wave
 *   that feels the bottom (depth under half its wavelength), then cap the whole sum at breaking, fade it out over the
 *   last `maskDepth` m to the shore line and keep its sideways motion inside the water. Deep water far from shore gives
 *   exactly the plain sum.
 *
 * Everything is in the water's local XZ plane (y up). No renderer here: servers sample waves too.
 */
import { fl, shaderSource } from "../shaderSource/shaderSource";
import { deepWaterSpeed } from "./dispersion";

/** One wave of a water surface. */
export interface WaterWave {
  /** Direction of travel in degrees around the up axis: 0 is +X, 90 is +Z. */
  direction: number;
  /** Crest-to-crest distance in world units. */
  wavelength: number;
  /** 0 (flat) to 1 (sharp crests that just fold). The amplitude is `steepness × wavelength / 2π`. */
  steepness: number;
  /** Units per second; 0 uses the deep-water speed √(g·L/2π), and a negative speed runs the wave backward. */
  speed: number;
}

/** Most waves a surface draws; further entries are ignored. */
export const MAX_WAVES = 8;
/** Floats per packed wave: direction x, direction z, wave number k, amplitude, phase. */
export const WAVE_STRIDE = 5;

const TAU = Math.PI * 2;

/** The default `maskDepth` (m): waves fade out over the last 1.5 m of depth to the shore line (ADR 0755). */
export const WAVE_MASK_DEPTH = 1.5;

/** A mask depth that can be used: finite and at least 0 (else the default). */
export function cleanMaskDepth(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(v, 0) : WAVE_MASK_DEPTH;
}

/** A wave list with every field a finite number (scene data may leave some out). */
export function cleanWaves(waves: readonly Partial<WaterWave>[] | null | undefined): WaterWave[] {
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return (waves ?? []).slice(0, MAX_WAVES).map((w) => ({
    direction: num(w?.direction, 0),
    wavelength: Math.max(num(w?.wavelength, 10), 1e-3),
    steepness: Math.min(Math.max(num(w?.steepness, 0.2), 0), 1),
    speed: num(w?.speed, 0),
  }));
}

/**
 * The packed wave constants at `time`: `WAVE_STRIDE` floats per wave, `MAX_WAVES` waves (unused
 * ones zero). `count` is how many are in use. The shader's uniform array and the CPU sampler both
 * read this array, so they see the same waves.
 */
export interface PackedWaves {
  readonly data: Float64Array;
  /** Each wave's angular frequency ω = k·speed (rad/s): how fast its phase moves, for the water's velocity. */
  readonly omega: Float64Array;
  count: number;
  /**
   * Depth (m) over which the waves fade out to nothing at the shore line (ADR 0755, `WaterSurface.waveMaskDepth`); 0:
   * no fade (only the breaking cap). `packWaves` leaves it as it is.
   */
  maskDepth: number;
}

export function createPackedWaves(): PackedWaves {
  return { data: new Float64Array(MAX_WAVES * WAVE_STRIDE), omega: new Float64Array(MAX_WAVES), count: 0, maskDepth: WAVE_MASK_DEPTH };
}

/** Pack `waves` scaled by `waveScale` at water time `time` (seconds) into `out`. */
export function packWaves(waves: readonly WaterWave[], waveScale: number, time: number, out: PackedWaves = createPackedWaves()): PackedWaves {
  const d = out.data;
  d.fill(0);
  out.omega.fill(0);
  const n = Math.min(waves.length, MAX_WAVES);
  const scale = Number.isFinite(waveScale) ? Math.max(waveScale, 0) : 1;
  for (let i = 0; i < n; i++) {
    const w = waves[i];
    const k = TAU / Math.max(w.wavelength, 1e-3);
    const speed = w.speed !== 0 ? w.speed : deepWaterSpeed(w.wavelength);
    const a = (scale * Math.min(Math.max(w.steepness, 0), 1)) / k;
    const rad = (w.direction * Math.PI) / 180;
    // Phase = k·c·t, wrapped to [0, 2π) in doubles.
    let phase = (k * speed * time) % TAU;
    if (phase < 0) phase += TAU;
    const o = i * WAVE_STRIDE;
    d[o] = Math.cos(rad);
    d[o + 1] = Math.sin(rad);
    d[o + 2] = k;
    d[o + 3] = a;
    d[o + 4] = phase;
    out.omega[i] = k * speed;
  }
  out.count = n;
  return out;
}

/** The largest height the waves can reach above (or below) the rest plane: the sum of amplitudes. */
export function maxAmplitude(packed: PackedWaves): number {
  let a = 0;
  for (let i = 0; i < packed.count; i++) a += packed.data[i * WAVE_STRIDE + 3];
  return a;
}

/** The greatest second derivative the waves' height can have: the sum of amplitude × wave number². */
export function maxCurvature(packed: PackedWaves): number {
  let c = 0;
  for (let i = 0; i < packed.count; i++) c += packed.data[i * WAVE_STRIDE + 3] * packed.data[i * WAVE_STRIDE + 2] ** 2;
  return c;
}

/** The vec4 uniforms holding each wave's direction x, direction z, wave number and amplitude. */
export const WAVE_UNIFORMS: readonly string[] = Array.from({ length: MAX_WAVES }, (_, i) => `mycoWave${i}`);
/** The vec4 uniforms holding the waves' phases, four to a uniform. */
export const PHASE_UNIFORMS: readonly string[] = Array.from({ length: MAX_WAVES / 4 }, (_, i) => `mycoPhase${i}`);

/** The packed waves as the vec4 uniforms `GERSTNER_SHADER` reads (`WAVE_UNIFORMS`, `PHASE_UNIFORMS`), into `out`. */
export function waveUniforms(packed: PackedWaves, out: Record<string, number[]> = {}): Record<string, number[]> {
  const d = packed.data;
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * WAVE_STRIDE;
    const w = (out[WAVE_UNIFORMS[i]] ??= [0, 0, 0, 0]);
    w[0] = d[o];
    w[1] = d[o + 1];
    w[2] = d[o + 2];
    w[3] = d[o + 3];
    (out[PHASE_UNIFORMS[i >> 2]] ??= [0, 0, 0, 0])[i & 3] = d[o + 4];
  }
  return out;
}

const PH = PHASE_UNIFORMS.flatMap((u) => ["x", "y", "z", "w"].map((c) => `UNI(${u}).${c}`));

/**
 * The wave sum in KSL: `mycoGerstner(px, pz, count)` at rest position (px, pz) over the first `count`
 * waves of the uniforms, returning a matrix whose columns are the displacement, the tangent (∂P/∂x)
 * and the binormal (∂P/∂z); the normal is binormal × tangent and the Jacobian `tx·bz − tz·bx`.
 */
export const GERSTNER_SHADER = shaderSource(/* KSL */ `
${[...WAVE_UNIFORMS, ...PHASE_UNIFORMS].map((u) => `UNIFORM(KV4, ${u});`).join("\n")}
FN(KM3, mycoGerstner, KF px, KF pz, KI count) {
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF[${MAX_WAVES}], ph) = KF[${MAX_WAVES}](${PH.join(", ")});
  VAR(KV3, g) = KV3(0.0);
  VAR(KV3, t) = KV3(1.0, 0.0, 0.0);
  VAR(KV3, b) = KV3(0.0, 0.0, 1.0);
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    VAR(KV4, w) = wv[i];
    VAR(KF, f) = w.z * (w.x * px + w.y * pz) - ph[i];
    VAR(KF, c) = cos(f);
    VAR(KF, s) = sin(f);
    VAR(KF, st) = w.z * w.w;
    g += KV3(w.x * w.w * c, w.w * s, w.y * w.w * c);
    t += KV3(-w.x * w.x * st * s, w.x * st * c, -w.x * w.y * st * s);
    b += KV3(-w.x * w.y * st * s, w.y * st * c, -w.y * w.y * st * s);
  }
  return KM3(g, t, b);
}
`);

/** Breaking index (McCowan): a wave breaks when its height passes this fraction of the depth (H ≤ 0.78 d). */
export const BREAKING_INDEX = 0.78;
/** The most Green's law grows a wave's amplitude in shallow water. */
export const MAX_SHOAL_GROWTH = 2;

/**
 * The shoaled wave sum in KSL (ADR 0663, 0755), over the same uniforms as `GERSTNER_SHADER` (include both, that one
 * first: this one declares no uniforms of its own). See `gerstner`'s `depth` for the rules; each function has a CPU
 * twin there, step for step, so the two give the same numbers:
 * - `mycoShoalGrowth(k, a, depth)`: one wave's amplitude grown by Green's law (`a` where it doesn't feel the bottom);
 * - `mycoShoalSum(count, depth)`: the grown amplitudes summed;
 * - `mycoShoalScale(sum, depth, mask)`: the factor every wave's amplitude is scaled by: the breaking cap on the sum
 *   and the fade over the last `mask` m;
 * - `mycoShoalReach(k, amp, depth, qTarget)`: one wave's horizontal amplitude for vertical amplitude `amp`;
 * - `mycoGerstnerShoaled(px, pz, count, depth, shore, mask)`: `mycoGerstner` with the waves shoaled over `depth`
 *   (the depth map's depth at the rest position), their sideways motion held within `shore` (its shore distance); the
 *   same matrix of displacement, tangent, binormal. Where `depth` is at least half of every wavelength and `mask`,
 *   the sum is under the cap and `shore` is further than the waves move (or "no map" values such as
 *   `DEEP_WATER_DEPTH` and `FAR_FROM_SHORE`) it is `mycoGerstner`;
 * - `mycoWaveBreaking(count, depth)`: the breaking amount 0–1 there (the grown sum's excess over `0.39 d`, as a
 *   fraction of `0.39 d`); 0 in deep water. It doesn't depend on the position.
 */
export const GERSTNER_SHOAL_SHADER = shaderSource(/* KSL */ `
FN(KF, mycoShoalGrowth, KF k, KF a, KF depth) {
  VAR(KF, d0) = ${fl(Math.PI)} / max(k, 1e-6);
  if (depth >= d0) {
    return a;
  }
  return a * min(pow(d0 / max(max(depth, 0.0), 1e-4), 0.25), ${fl(MAX_SHOAL_GROWTH)});
}
FN(KF, mycoShoalSum, KI count, KF depth) {
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF, sum) = 0.0;
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    sum += mycoShoalGrowth(wv[i].z, wv[i].w, depth);
  }
  return sum;
}
FN(KF, mycoShoalScale, KF sum, KF depth, KF mask) {
  VAR(KF, d) = max(depth, 0.0);
  VAR(KF, cap) = ${fl(BREAKING_INDEX)} * 0.5 * d;
  VAR(KF, s) = 1.0;
  if (sum > cap) {
    s = cap / sum;
  }
  if (d < mask) {
    s = s * smoothstep(0.0, mask, d);
  }
  return s;
}
FN(KF, mycoShoalReach, KF k, KF amp, KF depth, KF qTarget) {
  VAR(KF, d0) = ${fl(Math.PI)} / max(k, 1e-6);
  if (depth >= d0) {
    return amp;
  }
  VAR(KF, d) = max(depth, 0.0);
  VAR(KF, q) = k * amp;
  q = q + max(qTarget - q, 0.0) * (1.0 - d / d0);
  q = min(q, 2.0 * k * amp);
  return q / k;
}
FN(KM3, mycoGerstnerShoaled, KF px, KF pz, KI count, KF depth, KF shore, KF mask) {
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF[${MAX_WAVES}], ph) = KF[${MAX_WAVES}](${PH.join(", ")});
  VAR(KF, qTarget) = 1.0 / KF(max(count, 1));
  VAR(KF, sc) = mycoShoalScale(mycoShoalSum(count, depth), depth, mask);
  VAR(KF, reach) = 0.0;
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    reach += mycoShoalReach(wv[i].z, mycoShoalGrowth(wv[i].z, wv[i].w, depth) * sc, depth, qTarget);
  }
  VAR(KF, room) = max(shore, 0.0);
  VAR(KF, hs) = 1.0;
  if (reach > room) {
    hs = room / reach;
  }
  VAR(KV3, g) = KV3(0.0);
  VAR(KV3, t) = KV3(1.0, 0.0, 0.0);
  VAR(KV3, b) = KV3(0.0, 0.0, 1.0);
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    VAR(KV4, w) = wv[i];
    VAR(KF, va) = mycoShoalGrowth(w.z, w.w, depth) * sc;
    VAR(KF, ha) = mycoShoalReach(w.z, va, depth, qTarget) * hs;
    VAR(KF, f) = w.z * (w.x * px + w.y * pz) - ph[i];
    VAR(KF, c) = cos(f);
    VAR(KF, s) = sin(f);
    VAR(KF, st) = w.z * ha;
    VAR(KF, sv) = w.z * va;
    g += KV3(w.x * ha * c, va * s, w.y * ha * c);
    t += KV3(-w.x * w.x * st * s, w.x * sv * c, -w.x * w.y * st * s);
    b += KV3(-w.x * w.y * st * s, w.y * sv * c, -w.y * w.y * st * s);
  }
  return KM3(g, t, b);
}
FN(KF, mycoWaveBreaking, KI count, KF depth) {
  VAR(KF, cap) = ${fl(BREAKING_INDEX)} * 0.5 * max(depth, 0.0);
  VAR(KF, excess) = mycoShoalSum(count, depth) - cap;
  if (excess <= 0.0) {
    return 0.0;
  }
  return clamp(excess / max(cap, 1e-4), 0.0, 1.0);
}
`);

/** One evaluation of the wave sum at a rest position. */
export interface GerstnerResult {
  /** Displacement from the rest position. */
  dx: number;
  dy: number;
  dz: number;
  /** ∂P/∂x. */
  tx: number;
  ty: number;
  tz: number;
  /** ∂P/∂z. */
  bx: number;
  by: number;
  bz: number;
  /** The water's velocity there: ∂P/∂t (units per second), the orbital motion of the waves. */
  vx: number;
  vy: number;
  vz: number;
  /** The sum of the waves' (shoaled) vertical amplitudes: how far the surface can rise above rest here. */
  amplitude: number;
  /** 0–1: how much the waves break here (shoaling, ADR 0663); 0 in deep water. */
  breaking: number;
}

export function createGerstnerResult(): GerstnerResult {
  return { dx: 0, dy: 0, dz: 0, tx: 1, ty: 0, tz: 0, bx: 0, by: 0, bz: 1, vx: 0, vy: 0, vz: 0, amplitude: 0, breaking: 0 };
}

/**
 * The shoaling of the point in `AT` (depth `AT[2]`, shore distance `AT[3]`), worked out by `shoal` for `gerstnerAt`: each
 * wave's grown vertical amplitude and its horizontal one, and the sums and factors below. Written to arrays, not handed
 * across calls: V8 boxes a number passed to or returned from a call it doesn't inline, seven sums a sample.
 */
const GROWN = new Float64Array(MAX_WAVES);
const REACH = new Float64Array(MAX_WAVES);
const SHOAL = new Float64Array(4);
/** `SHOAL`: the grown sum, the scale every grown amplitude takes, the horizontal scale, the breaking amount. */
const SUM = 0, SCALE = 1, HORIZONTAL = 2, BREAKING = 3;

/**
 * The shoaling (ADR 0663, 0755) at the point in `AT`, into `GROWN`, `REACH` and `SHOAL`, each step as its KSL twin:
 * - `mycoShoalGrowth`: one wave's amplitude grown by Green's law over the depth, `(d₀/d)^¼` with `d₀` half the
 *   wavelength, at most 2×; unchanged where `depth ≥ d₀`. `mycoShoalSum`: the grown amplitudes summed.
 * - `mycoShoalScale`: the factor every grown amplitude is scaled by, the breaking cap on the sum, `sum ≤ 0.39 d`
 *   (`H ≤ 0.78 d`), times the fade `smoothstep(0, mask, d)` over the last `mask` m. Exactly 1 where the sum is under the
 *   cap and `d ≥ mask`.
 * - `mycoShoalReach`: one wave's horizontal amplitude for its scaled vertical one, unchanged where it doesn't feel the
 *   bottom; shallower, its steepness `k × horizontal amplitude` rises from `k × amp` toward `qTarget` (1 over the wave
 *   count, so the summed waves just fold at the waterline, as one wave of steepness 1 does) by `1 − d/d₀`, with the
 *   horizontal motion at most twice the vertical. The horizontal amplitudes are then scaled so their sum is at most the
 *   shore distance.
 * - `mycoWaveBreaking`: how far Green's law took the summed amplitude past `0.39 d`, as a fraction of `0.39 d`, clamped
 *   to 0–1. A sum just over the cap breaks a little; at the waterline (d → 0) the waves break fully.
 */
function shoal(packed: PackedWaves): void {
  const depth = AT[2], shore = AT[3];
  const d = packed.data, n = packed.count;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const k = d[i * WAVE_STRIDE + 2], a = d[i * WAVE_STRIDE + 3];
    const d0 = Math.PI / Math.max(k, 1e-6);
    const grown = depth >= d0 ? a : a * Math.min(Math.pow(d0 / Math.max(Math.max(depth, 0), 1e-4), 0.25), MAX_SHOAL_GROWTH);
    GROWN[i] = grown;
    sum += grown;
  }
  const dd = Math.max(depth, 0);
  const cap = BREAKING_INDEX * 0.5 * dd;
  let sc = 1;
  if (sum > cap) sc = cap / sum;
  const mask = packed.maskDepth;
  if (dd < mask) {
    const t = Math.min(Math.max(dd / mask, 0), 1);
    sc = sc * (t * t * (3 - 2 * t));
  }
  const qTarget = 1 / Math.max(n, 1);
  let reach = 0;
  for (let i = 0; i < n; i++) {
    const k = d[i * WAVE_STRIDE + 2];
    const amp = GROWN[i] * sc;
    const d0 = Math.PI / Math.max(k, 1e-6);
    let horizontal = amp;
    if (depth < d0) {
      let q = k * amp;
      q = q + Math.max(qTarget - q, 0) * (1 - dd / d0);
      q = Math.min(q, 2 * k * amp);
      horizontal = q / k;
    }
    REACH[i] = horizontal;
    reach += horizontal;
  }
  const room = Math.max(shore, 0);
  SHOAL[SUM] = sum;
  SHOAL[SCALE] = sc;
  SHOAL[HORIZONTAL] = reach > room ? room / reach : 1;
  const excess = sum - cap;
  SHOAL[BREAKING] = excess <= 0 ? 0 : Math.min(Math.max(excess / Math.max(cap, 1e-4), 0), 1);
}

/**
 * The wave sum at rest position (px, pz): the CPU twin of `GERSTNER_SHADER`, and with `depth` (the water's depth under
 * the point, `depthMap.ts`) and `shore` (its distance to the shore line, positive in water) of
 * `GERSTNER_SHOAL_SHADER`'s `mycoGerstnerShoaled` and `mycoWaveBreaking` (with `packed.maskDepth` as the mask).
 * Shoaling (ADR 0663, 0755) works on the whole sum, as Unreal's water "wave attenuation" and Crest do, in two passes:
 * 1. every wave that feels the bottom (`depth` under half its wavelength) grows by Green's law, and the grown
 *    amplitudes are summed;
 * 2. every wave is scaled by `min(1, 0.39 d / sum) × smoothstep(0, maskDepth, d)`: the sum never passes breaking
 *    (`H ≤ 0.78 d`, so a trough never reaches the ground) and fades to nothing at the shore line; each wave sharpens
 *    (`shoalReach`); and the horizontal amplitudes are scaled so their sum is at most `shore`, so a wet rest point
 *    never moves past the shore line (the disc of radius `shore` around it is water).
 * The breaking amount comes from the grown sum's excess over the cap. Without `depth`, or where it is at least half of
 * every wavelength and `maskDepth`, the sum is under the cap and `shore` is further than the waves reach, the
 * displacement and derivatives are exactly the plain sum's. The tangents treat the shoaled amplitudes as constant over
 * the point (the depth changes slowly next to a wavelength).
 */
export function gerstner(packed: PackedWaves, px: number, pz: number, out: GerstnerResult = createGerstnerResult(), depth = Infinity, shore = Infinity): GerstnerResult {
  AT[0] = px;
  AT[1] = pz;
  AT[2] = depth;
  AT[3] = shore;
  return gerstnerAt(packed, out);
}

/**
 * Where `gerstnerAt` sums the waves: px, pz, depth, shore. Numbers handed across a call V8 doesn't inline are boxed (one
 * allocation each), and a sample sums the waves up to seven times, so the sampler hands them over here.
 */
const AT = new Float64Array(4);

/** `gerstner` at the point in `AT`. */
function gerstnerAt(packed: PackedWaves, out: GerstnerResult): GerstnerResult {
  const px = AT[0], pz = AT[1];
  const d = packed.data, om = packed.omega;
  shoal(packed);
  const sc = SHOAL[SCALE], hs = SHOAL[HORIZONTAL];
  let gx = 0, gy = 0, gz = 0, tx = 1, ty = 0, tz = 0, bx = 0, by = 0, bz = 1;
  let vx = 0, vy = 0, vz = 0, amplitude = 0;
  for (let i = 0; i < packed.count; i++) {
    const o = i * WAVE_STRIDE;
    const wdx = d[o], wdz = d[o + 1], wk = d[o + 2], wph = d[o + 4];
    const va = GROWN[i] * sc;
    const ha = REACH[i] * hs;
    const wf = wk * (wdx * px + wdz * pz) - wph;
    const wc = Math.cos(wf), ws = Math.sin(wf), wst = wk * ha, wsv = wk * va;
    gx += wdx * ha * wc;
    gy += va * ws;
    gz += wdz * ha * wc;
    tx -= wdx * wdx * wst * ws;
    ty += wdx * wsv * wc;
    tz -= wdx * wdz * wst * ws;
    bx -= wdx * wdz * wst * ws;
    by += wdz * wsv * wc;
    bz -= wdz * wdz * wst * ws;
    // ∂/∂t of the displacement: the phase falls by ω per second.
    const w = om[i];
    vx += wdx * ha * w * ws;
    vy -= va * w * wc;
    vz += wdz * ha * w * ws;
    amplitude += va;
  }
  out.dx = gx; out.dy = gy; out.dz = gz;
  out.tx = tx; out.ty = ty; out.tz = tz;
  out.bx = bx; out.by = by; out.bz = bz;
  out.vx = vx; out.vy = vy; out.vz = vz;
  out.amplitude = amplitude;
  out.breaking = SHOAL[BREAKING];
  return out;
}

/** A surface sample in the water's local space. */
export interface LocalWaterSample {
  /** Height above the rest plane. */
  height: number;
  /** Unit normal. */
  nx: number;
  ny: number;
  nz: number;
  /** The rest position whose displaced vertex lands at the sampled XZ. */
  px: number;
  pz: number;
  /** The water's velocity there (units per second). */
  vx: number;
  vy: number;
  vz: number;
  /** Crest-to-trough height the waves can reach there: twice their summed (shoaled) amplitudes. */
  waveHeight: number;
  /** 0–1: how much the waves break there (0 in deep water). */
  breaking: number;
  /** The depth the waves were shoaled over (at the rest position); Infinity without a depth. */
  depth: number;
}

const tmp = createGerstnerResult();
/**
 * How near (metres) the found point has to land to the one asked for. The rest of the way is taken along the surface's
 * slope there, which is as exact as another step of the search and doesn't cost a whole wave sum (ADR 0746).
 */
const NEAR_ENOUGH = 5e-6;

/**
 * The surface at local (x, z): finds the rest position P whose displaced point lands on (x, z)
 * (Gerstner waves move points sideways too), then reads its height and normal. Iterates
 * P ← P − J⁻¹·(P + D(P) − target) from P = target (Newton's method on the horizontal map, with
 * the analytic Jacobian from the same evaluation), falling back to the plain fixed-point step
 * P ← target − D(P) where the surface folds.
 *
 * `depthAt(px, pz)`, when given, is the water's depth at a local rest position (`sampleDepthMap`):
 * the waves are shoaled over it, read at the rest position as the shader reads it at the vertex.
 * `shoreAt(px, pz)`, when given, is the shore distance there (ADR 0755), read right after `depthAt` at the same point.
 */
export function sampleWaves(packed: PackedWaves, x: number, z: number, iterations = 6, depthAt?: (px: number, pz: number) => number, shoreAt?: (px: number, pz: number) => number): LocalWaterSample {
  const lookup: WaveDepthLookup | null =
    depthAt || shoreAt
      ? {
          px: 0,
          pz: 0,
          depth: 0,
          shore: 0,
          at() {
            this.depth = depthAt ? depthAt(this.px, this.pz) : Infinity;
            this.shore = shoreAt ? shoreAt(this.px, this.pz) : Infinity;
          },
        }
      : null;
  const out: LocalWaterSample = { height: 0, nx: 0, ny: 1, nz: 0, px: x, pz: z, vx: 0, vy: 0, vz: 0, waveHeight: 0, breaking: 0, depth: Infinity };
  return sampleWavesInto(packed, iterations, lookup, out);
}

/**
 * @internal Where `sampleWavesInto` reads the depth and shore distance under a rest position (a depth map): `at()` reads
 * `px`, `pz` and sets `depth` and `shore` (Infinity for none). Fields, not arguments and results, so no number is boxed.
 */
export interface WaveDepthLookup {
  px: number;
  pz: number;
  depth: number;
  shore: number;
  at(): void;
}

/**
 * @internal `sampleWaves` written into `out`, which holds the local (x, z) asked for in `px`, `pz` on entry, with the
 * depth from `lookup` (or none): a sampler called many times a frame (buoyancy, impacts) allocates nothing.
 */
export function sampleWavesInto(packed: PackedWaves, iterations: number, lookup: WaveDepthLookup | null, out: LocalWaterSample): LocalWaterSample {
  const x = out.px, z = out.pz;
  let px = x, pz = z;
  let depth = Infinity, shore = Infinity;
  if (lookup) {
    lookup.px = px;
    lookup.pz = pz;
    lookup.at();
    depth = lookup.depth;
    shore = lookup.shore;
  }
  let settled = false, rise = 0;
  for (let i = 0; i < iterations; i++) {
    AT[0] = px;
    AT[1] = pz;
    AT[2] = depth;
    AT[3] = shore;
    gerstnerAt(packed, tmp);
    const rx = px + tmp.dx - x, rz = pz + tmp.dz - z;
    // ∂(P + D)/∂px = (tx, tz), ∂(P + D)/∂pz = (bx, bz).
    const det = tmp.tx * tmp.bz - tmp.bx * tmp.tz;
    if (det > 0.05) {
      const ax = (tmp.bz * rx - tmp.bx * rz) / det, az = (-tmp.tz * rx + tmp.tx * rz) / det;
      px -= ax;
      pz -= az;
      if (Math.abs(rx) < NEAR_ENOUGH && Math.abs(rz) < NEAR_ENOUGH) {
        settled = true;
        rise = -(tmp.ty * ax + tmp.by * az);
        break;
      }
    } else {
      px = x - tmp.dx;
      pz = z - tmp.dz;
    }
    if (lookup) {
      lookup.px = px;
      lookup.pz = pz;
      lookup.at();
      depth = lookup.depth;
      shore = lookup.shore;
    }
  }
  if (!settled) {
    AT[0] = px;
    AT[1] = pz;
    AT[2] = depth;
    AT[3] = shore;
    gerstnerAt(packed, tmp);
  }
  // normal = binormal × tangent
  let nx = tmp.by * tmp.tz - tmp.bz * tmp.ty;
  let ny = tmp.bz * tmp.tx - tmp.bx * tmp.tz;
  let nz = tmp.bx * tmp.ty - tmp.by * tmp.tx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  out.height = tmp.dy + rise;
  out.nx = nx / len;
  out.ny = ny / len;
  out.nz = nz / len;
  out.px = px;
  out.pz = pz;
  out.vx = tmp.vx;
  out.vy = tmp.vy;
  out.vz = tmp.vz;
  out.waveHeight = 2 * tmp.amplitude;
  out.breaking = tmp.breaking;
  out.depth = depth;
  return out;
}

/** The four-wave preset the editor's Create > Water uses (and a new WaterSurface starts with); mirrored in z with scenes (ADR 0164). */
export const WATER_PRESET: readonly WaterWave[] = [
  { direction: 0, wavelength: 24, steepness: 0.18, speed: 0 },
  { direction: -30, wavelength: 14, steepness: 0.16, speed: 0 },
  { direction: 25, wavelength: 8, steepness: 0.14, speed: 0 },
  { direction: -70, wavelength: 4.5, steepness: 0.1, speed: 0 },
];
