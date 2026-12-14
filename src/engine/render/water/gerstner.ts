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
 * - Shoaling (ADR 0663): given the depth under a point (`depthMap.ts`), `gerstner`, `sampleWaves` and
 *   `GERSTNER_SHOAL_SHADER` (`mycoGerstnerShoaled`, `mycoWaveBreaking`) grow, sharpen and cap each wave
 *   that feels the bottom (depth under half its wavelength). Deep water gives exactly the plain sum.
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
}

export function createPackedWaves(): PackedWaves {
  return { data: new Float64Array(MAX_WAVES * WAVE_STRIDE), omega: new Float64Array(MAX_WAVES), count: 0 };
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
 * The shoaled wave sum in KSL (ADR 0663), over the same uniforms as `GERSTNER_SHADER` (include both,
 * that one first: this one declares no uniforms of its own):
 * - `mycoShoalWave(k, a, depth, qTarget)`: one wave of wave number `k` and amplitude `a` over `depth`,
 *   as (vertical amplitude, horizontal amplitude, excess over the breaking cap); see `gerstner`'s
 *   `depth` for the rules. `qTarget` is 1 / the wave count.
 * - `mycoGerstnerShoaled(px, pz, count, depth)`: `mycoGerstner` with every wave shoaled over `depth`
 *   (the depth map's depth at the rest position); the same matrix of displacement, tangent, binormal.
 *   Where `depth` is at least half of every wavelength (or a large "no map" depth such as
 *   `DEEP_WATER_DEPTH`) it is `mycoGerstner`.
 * - `mycoWaveBreaking(count, depth)`: the breaking amount 0–1 there (the waves' summed excess over
 *   `0.39 d`, as a fraction of `0.39 d`); 0 in deep water. It doesn't depend on the position.
 */
export const GERSTNER_SHOAL_SHADER = shaderSource(/* KSL */ `
FN(KV3, mycoShoalWave, KF k, KF a, KF depth, KF qTarget) {
  VAR(KF, d0) = ${fl(Math.PI)} / max(k, 1e-6);
  if (depth >= d0) {
    return KV3(a, a, 0.0);
  }
  VAR(KF, d) = max(depth, 0.0);
  VAR(KF, amp) = a * min(pow(d0 / max(d, 1e-4), 0.25), ${fl(MAX_SHOAL_GROWTH)});
  VAR(KF, cap) = ${fl(BREAKING_INDEX)} * 0.5 * d;
  VAR(KF, excess) = max(amp - cap, 0.0);
  amp = min(amp, cap);
  VAR(KF, q) = k * amp;
  q = q + max(qTarget - q, 0.0) * (1.0 - d / d0);
  q = min(q, 2.0 * k * amp);
  return KV3(amp, q / k, excess);
}
FN(KM3, mycoGerstnerShoaled, KF px, KF pz, KI count, KF depth) {
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF[${MAX_WAVES}], ph) = KF[${MAX_WAVES}](${PH.join(", ")});
  VAR(KF, qTarget) = 1.0 / KF(max(count, 1));
  VAR(KV3, g) = KV3(0.0);
  VAR(KV3, t) = KV3(1.0, 0.0, 0.0);
  VAR(KV3, b) = KV3(0.0, 0.0, 1.0);
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    VAR(KV4, w) = wv[i];
    VAR(KV3, sh) = mycoShoalWave(w.z, w.w, depth, qTarget);
    VAR(KF, f) = w.z * (w.x * px + w.y * pz) - ph[i];
    VAR(KF, c) = cos(f);
    VAR(KF, s) = sin(f);
    VAR(KF, st) = w.z * sh.y;
    VAR(KF, sv) = w.z * sh.x;
    g += KV3(w.x * sh.y * c, sh.x * s, w.y * sh.y * c);
    t += KV3(-w.x * w.x * st * s, w.x * sv * c, -w.x * w.y * st * s);
    b += KV3(-w.x * w.y * st * s, w.y * sv * c, -w.y * w.y * st * s);
  }
  return KM3(g, t, b);
}
FN(KF, mycoWaveBreaking, KI count, KF depth) {
  VAR(KV4[${MAX_WAVES}], wv) = KV4[${MAX_WAVES}](${WAVE_UNIFORMS.map((u) => `UNI(${u})`).join(", ")});
  VAR(KF, qTarget) = 1.0 / KF(max(count, 1));
  VAR(KF, excess) = 0.0;
  for (VAR(KI, i) = 0; i < ${MAX_WAVES}; i++) {
    if (i >= count) { break; }
    VAR(KV4, w) = wv[i];
    excess += mycoShoalWave(w.z, w.w, depth, qTarget).z;
  }
  if (excess <= 0.0) {
    return 0.0;
  }
  return clamp(excess / max(${fl(BREAKING_INDEX)} * 0.5 * max(depth, 0.0), 1e-4), 0.0, 1.0);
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

// `shoalWave`'s results (module scratch, so the per-wave call allocates nothing).
let shoalAmp = 0, shoalHAmp = 0, shoalExcess = 0;

/**
 * One wave over depth `depth` (the CPU twin of KSL `mycoShoalWave`): its vertical amplitude, its
 * horizontal amplitude and how far Green's law took it over the breaking cap. Where `depth` is at
 * least half the wavelength the wave is unchanged (amplitude both ways `a`, no excess). Shallower:
 * - the amplitude grows by Green's law, `(d₀/d)^¼` with `d₀` = half the wavelength, at most 2×;
 * - it is capped at breaking, `amplitude ≤ 0.39 d` (`H ≤ 0.78 d`), the rest is the excess;
 * - its steepness `k × horizontal amplitude` rises from `k × amplitude` toward `qTarget` (1 over the
 *   wave count, so the summed waves just fold at the waterline, as one wave of steepness 1 does) by
 *   `1 − d/d₀`, with the horizontal motion at most twice the vertical (none on dry ground).
 */
function shoalWave(k: number, a: number, depth: number, qTarget: number): void {
  const d0 = Math.PI / Math.max(k, 1e-6);
  if (depth >= d0) {
    shoalAmp = a; shoalHAmp = a; shoalExcess = 0;
    return;
  }
  const d = Math.max(depth, 0);
  let amp = a * Math.min(Math.pow(d0 / Math.max(d, 1e-4), 0.25), MAX_SHOAL_GROWTH);
  const cap = BREAKING_INDEX * 0.5 * d;
  shoalExcess = Math.max(amp - cap, 0);
  amp = Math.min(amp, cap);
  let q = k * amp;
  q = q + Math.max(qTarget - q, 0) * (1 - d / d0);
  q = Math.min(q, 2 * k * amp);
  shoalAmp = amp;
  shoalHAmp = q / k;
}

/**
 * The breaking amount from the waves' summed excess over the cap at `depth`: the total height Green's
 * law took the shoaling waves past `0.39 d`, as a fraction of `0.39 d`, clamped to 0–1. A small wave
 * just over the cap breaks a little; at the waterline (d → 0) every wave breaks fully.
 */
function breakingAmount(excess: number, depth: number): number {
  return Math.min(Math.max(excess / Math.max(BREAKING_INDEX * 0.5 * Math.max(depth, 0), 1e-4), 0), 1);
}

/**
 * The wave sum at rest position (px, pz): the CPU twin of `GERSTNER_SHADER`, and with `depth` (the
 * water's depth under the point, `depthMap.ts`) of `GERSTNER_SHOAL_SHADER`'s `mycoGerstnerShoaled`
 * and `mycoWaveBreaking`. Without `depth`, or where it is at least half of every wavelength, the
 * displacement and derivatives are exactly the plain sum's. The tangents treat the shoaled amplitudes
 * as constant over the point (the depth changes slowly next to a wavelength).
 */
export function gerstner(packed: PackedWaves, px: number, pz: number, out: GerstnerResult = createGerstnerResult(), depth = Infinity): GerstnerResult {
  const d = packed.data, om = packed.omega;
  const qTarget = 1 / Math.max(packed.count, 1);
  let gx = 0, gy = 0, gz = 0, tx = 1, ty = 0, tz = 0, bx = 0, by = 0, bz = 1;
  let vx = 0, vy = 0, vz = 0, amplitude = 0, excess = 0;
  for (let i = 0; i < packed.count; i++) {
    const o = i * WAVE_STRIDE;
    const wdx = d[o], wdz = d[o + 1], wk = d[o + 2], wa = d[o + 3], wph = d[o + 4];
    shoalWave(wk, wa, depth, qTarget);
    const va = shoalAmp, ha = shoalHAmp;
    excess += shoalExcess;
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
  out.breaking = excess > 0 ? breakingAmount(excess, depth) : 0;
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
 */
export function sampleWaves(packed: PackedWaves, x: number, z: number, iterations = 6, depthAt?: (px: number, pz: number) => number): LocalWaterSample {
  let px = x, pz = z;
  let depth = depthAt ? depthAt(px, pz) : Infinity;
  let settled = false, rise = 0;
  for (let i = 0; i < iterations; i++) {
    gerstner(packed, px, pz, tmp, depth);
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
    if (depthAt) depth = depthAt(px, pz);
  }
  if (!settled) gerstner(packed, px, pz, tmp, depth);
  // normal = binormal × tangent
  let nx = tmp.by * tmp.tz - tmp.bz * tmp.ty;
  let ny = tmp.bz * tmp.tx - tmp.bx * tmp.tz;
  let nz = tmp.bx * tmp.ty - tmp.by * tmp.tx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= len; ny /= len; nz /= len;
  return { height: tmp.dy + rise, nx, ny, nz, px, pz, vx: tmp.vx, vy: tmp.vy, vz: tmp.vz, waveHeight: 2 * tmp.amplitude, breaking: tmp.breaking, depth };
}

/** The four-wave preset the editor's Create > Water uses (and a new WaterSurface starts with); mirrored in z with scenes (ADR 0164). */
export const WATER_PRESET: readonly WaterWave[] = [
  { direction: 0, wavelength: 24, steepness: 0.18, speed: 0 },
  { direction: -30, wavelength: 14, steepness: 0.16, speed: 0 },
  { direction: 25, wavelength: 8, steepness: 0.14, speed: 0 },
  { direction: -70, wavelength: 4.5, steepness: 0.1, speed: 0 },
];
