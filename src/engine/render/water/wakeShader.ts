/**
 * The wake shader (ADR 0459, 0663), written once in KSL (ADR 0250): the water's renderer splices it into
 * its fragment shader and its vertex shader. Near the camera wakes are the simulated height field; beyond
 * it, trails along each stern's path (the far LOD), crossfaded over the field's outer tenth. It reads what
 * `wakes.ts` packs:
 * - `mycoWake` (1 while the field is on, else 0; trail wakes in use; the grain's time and the Kelvin waves' time, both
 *   wrapped seamlessly by `wakeTimes`);
 * - `mycoWakeArea` (the field's origin x, z in render space, its side and its cells per side);
 * - `mycoWakeOrigin` (ADR 0786 §3.2): the render origin's x, z modulo `WAKE_NOISE_ORIGIN_PERIOD` (`wakeNoiseOrigin`), so
 *   the grain is anchored to the world, not to render space, and doesn't pop on a rebase;
 * - `mycoWakeTrail`: `MAX_WAKES` rows of `TRAIL_TEXELS` RGBA texels (layout in `wakes.ts`' `trailRow`);
 * - `mycoWakeField`: the height field, RGBA per cell (height, ∂h/∂x, ∂h/∂z, foam).
 * The trail texture is float, read at texel centres; the field is half float, filtered (ADR 0665): one bilinear read.
 *
 * `mycoWakeAt(p)` at render-space (x, z) (the trails are packed relative to the render origin) returns (∂h/∂x, ∂h/∂z, foam, height): the surface's slope to add, the
 * foam to mix in and the wake's height there (the water lightens its crests by it, as it does its own
 * waves'). `mycoWakeHeight(p)` is the field's height, for the vertex (trails don't raise it).
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { MAX_WAKES, TRAIL_HEADER, TRAIL_POINTS, TRAIL_TEXELS, WAKE_FIELD_FADE } from "./wakes";

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);
const deg = (d: number) => (d * Math.PI) / 180;
/** The Kelvin wedge's half-angle (arcsin 1/3 ≈ 19.47°): its tangent. */
const KELVIN_TAN = Math.tan(Math.asin(1 / 3));
/** Divergent crests run about 35° off the path. */
const DIV = deg(35);
/** The bow wave's arms: 32° off the keel. */
const BOW = deg(32);

/** The wake noise repeats every this many cells (see `wakeTimes`). */
const WAKE_NOISE_CELLS = 100;

/** The texture declarations the plugin's samplers need, in both stages (part of `WAKE_SHADER`; a material plugin that omits declarations writes these out itself). */
export const WAKE_TEXTURES = shaderSource(/* KSL */ `
TEXTURE2D(mycoWakeTrail);
TEXTURE2D(mycoWakeField);
`);

export const WAKE_SHADER = shaderSource(WAKE_TEXTURES, /* KSL */ `
UNIFORM(KV4, mycoWake);
UNIFORM(KV4, mycoWakeArea);
UNIFORM(KV4, mycoWakeOrigin);
FN(KF, mycoWakeHash, KV2 cell) {
  // The cell index modulo WAKE_NOISE_CELLS (floored; +0.5 keeps the floor away from a rounding edge), see wakeTimes.
  VAR(KV2, c) = cell - floor((cell + KV2(0.5)) * ${1 / WAKE_NOISE_CELLS}) * ${WAKE_NOISE_CELLS}.0;
  VAR(KV2, p) = fract(c * KV2(127.1, 311.7));
  p = p + KV2(dot(p, p + KV2(19.19)));
  return fract(p.x * p.y);
}
FN(KF, mycoWakeNoise, KV2 p) {
  VAR(KV2, i) = floor(p);
  VAR(KV2, t) = fract(p);
  VAR(KV2, u) = t * t * (3.0 - 2.0 * t);
  VAR(KF, a) = mycoWakeHash(i);
  VAR(KF, b) = mycoWakeHash(i + KV2(1.0, 0.0));
  VAR(KF, c) = mycoWakeHash(i + KV2(0.0, 1.0));
  VAR(KF, d) = mycoWakeHash(i + KV2(1.0, 1.0));
  return a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
}
FN(KF, mycoWakeGrain, KV2 p, KF time) {
  return 0.65 * mycoWakeNoise(p * 1.9 + KV2(time * 0.31, -time * 0.17)) + 0.35 * mycoWakeNoise(p * 4.7 - KV2(time * 0.23, time * 0.41));
}
FN(KV4, mycoTrailTexel, KI wake, KI i) {
  return KTEX(mycoWakeTrail, KV2((KF(i) + 0.5) / ${f(TRAIL_TEXELS)}, (KF(wake) + 0.5) / ${f(MAX_WAKES)}));
}
FN(KV4, mycoTrailWake, KV2 p) {
  VAR(KV4, acc) = KV4(0.0);
  VAR(KI, count) = KI(UNI(mycoWake).y + 0.5);
  VAR(KF, grain) = mycoWakeGrain(p + UNI(mycoWakeOrigin).xy, UNI(mycoWake).z);
  VAR(KF, time) = UNI(mycoWake).w;
  for (VAR(KI, w) = 0; w < ${MAX_WAKES}; w++) {
    if (w >= count) { break; }
    VAR(KV4, bounds) = mycoTrailTexel(w, 2);
    if (length(p - bounds.xy) > bounds.z) { continue; }
    VAR(KV4, head) = mycoTrailTexel(w, 0);
    VAR(KI, n) = KI(head.x + 0.5);
    VAR(KF, width) = head.y;
    // The nearest point of the path: how far across it (signed), how far behind the stern along it, its age and strength.
    VAR(KF, best) = 1e9;
    VAR(KF, across) = 0.0;
    VAR(KF, behind) = 0.0;
    VAR(KF, age) = 1.0;
    VAR(KF, laid) = 0.0;
    VAR(KV2, dir) = KV2(1.0, 0.0);
    VAR(KF, run) = 0.0;
    VAR(KV4, p0) = mycoTrailTexel(w, ${TRAIL_HEADER});
    for (VAR(KI, i) = 1; i < ${TRAIL_POINTS}; i++) {
      if (i >= n) { break; }
      VAR(KV4, p1) = mycoTrailTexel(w, ${TRAIL_HEADER} + i);
      VAR(KV2, seg) = p1.xy - p0.xy;
      VAR(KF, len) = max(length(seg), 1e-4);
      VAR(KV2, t) = seg / len;
      VAR(KF, u) = clamp(dot(p - p0.xy, t) / len, 0.0, 1.0);
      VAR(KV2, q) = p0.xy + seg * u;
      VAR(KF, dist) = length(p - q);
      if (dist < best) {
        best = dist;
        // Signed by side, but the true distance, so water off the path's ends is as far as it really is.
        across = select(-dist, dist, t.x * (p.y - q.y) - t.y * (p.x - q.x) >= 0.0);
        behind = run + len * u;
        age = mix(p0.z, p1.z, u);
        laid = mix(p0.w, p1.w, u);
        dir = t;
      }
      run = run + len;
      p0 = p1;
    }
    if (best < 1e8) {
      // Fading with age, and tapering over the last metres of the path so it never ends in a ring.
      VAR(KF, taper) = smoothstep(0.0, 3.0, run - behind);
      VAR(KF, fade) = (1.0 - age) * taper;
      VAR(KF, side) = abs(across);
      // The foam trail: a band widening with age, torn into streaks along the path (noise stretched
      // along it), thinning out as it ages.
      VAR(KF, halfW) = 0.5 * width * (1.0 + 0.9 * age);
      VAR(KF, band) = 1.0 - smoothstep(halfW * 0.2, halfW, side);
      VAR(KF, streak) = mycoWakeNoise(KV2(behind * 0.35, across * 2.2)) * 0.6 + mycoWakeNoise(KV2(behind * 0.9 + 7.0, across * 4.5)) * 0.4;
      VAR(KF, breakup) = smoothstep(0.3 + 0.35 * age, 0.75 + 0.1 * age, streak * 0.7 + grain * 0.3 + 0.25 * (1.0 - age));
      acc.z = max(acc.z, head.z * laid * fade * clamp(band * breakup, 0.0, 1.0));
      // Kelvin waves: divergent crests inside the wedge (about ${f(Math.round(DIV * 180 / Math.PI))}° off the path), transverse ones nearer the path.
      VAR(KF, wedge) = behind * ${f(KELVIN_TAN)} + 0.5 * width;
      VAR(KF, inWedge) = (1.0 - smoothstep(wedge * 0.75, wedge * 1.1, side)) * smoothstep(0.0, 1.5, behind);
      VAR(KF, amp) = head.w * laid * fade * inWedge;
      VAR(KF, ph) = 2.2 * (side * ${f(Math.cos(DIV))} - behind * ${f(Math.sin(DIV))}) - time * 3.0;
      VAR(KF, div) = amp * 0.18 * 2.2 * cos(ph);
      acc.w = acc.w + amp * 0.18 * sin(ph);
      VAR(KF, inner) = 1.0 - smoothstep(wedge * 0.3, wedge * 0.7, side);
      VAR(KF, tr) = amp * inner * 0.1 * 1.6 * cos(1.6 * behind - time * 2.0);
      acc.w = acc.w + amp * inner * 0.1 * sin(1.6 * behind - time * 2.0);
      VAR(KF, sgn) = select(-1.0, 1.0, across >= 0.0);
      VAR(KF, gAlong) = tr - div * ${f(Math.sin(DIV))};
      VAR(KF, gAcross) = div * ${f(Math.cos(DIV))} * sgn;
      VAR(KV2, g) = dir * gAlong + KV2(-dir.y, dir.x) * gAcross;
      acc = acc + KV4(g, 0.0, 0.0);
    }
    // The bow wave: a V of foam and a raised crest from the stem, its arms as long as the boat is fast.
    VAR(KV4, extra) = mycoTrailTexel(w, 3);
    if (extra.x > 0.01) {
      VAR(KV4, stem) = mycoTrailTexel(w, 1);
      VAR(KV2, rel) = p - stem.xy;
      VAR(KF, back) = -dot(rel, stem.zw);
      VAR(KF, off) = dot(rel, KV2(-stem.w, stem.z));
      VAR(KF, arm) = (abs(off) - max(back, 0.0) * ${f(Math.tan(BOW))}) * ${f(Math.cos(BOW))};
      VAR(KF, on) = smoothstep(-0.4, 0.1, back) * (1.0 - smoothstep(0.6, 1.0, back / max(bounds.w, 0.1)));
      VAR(KF, crest) = exp(-arm * arm / 0.15);
      acc.z = max(acc.z, clamp(head.z * 1.4 * extra.x * on * crest * (0.5 + 0.8 * grain), 0.0, 1.0));
      // The crest's slope: up toward it from both sides, across the arm (outward from the keel).
      VAR(KF, lift) = crest * 0.1 * extra.x * on * head.w;
      acc.w = acc.w + lift;
      VAR(KF, rise) = -2.0 * arm / 0.15 * lift;
      VAR(KF, outward) = select(-1.0, 1.0, off >= 0.0);
      VAR(KV2, normalArm) = KV2(-stem.w, stem.z) * (outward * ${f(Math.cos(BOW))}) - stem.zw * ${f(Math.sin(BOW))};
      acc = acc + KV4(normalArm * rise, 0.0, 0.0);
    }
  }
  return acc;
}
FN(KF, mycoFieldFade, KV2 p) {
  // 1 inside the field, falling to 0 over its outer tenth and beyond it (0 while the field is off): the field's share,
  // the trails' share is the rest.
  if (UNI(mycoWake).x < 0.5) { return 0.0; }
  VAR(KV4, area) = UNI(mycoWakeArea);
  VAR(KF, n) = area.w;
  VAR(KV2, c) = (p - area.xy) / area.z * n - KV2(0.5);
  VAR(KV2, e) = min(c, KV2(n - 1.0) - c) / (n * ${f(WAKE_FIELD_FADE)});
  return clamp(min(e.x, e.y), 0.0, 1.0);
}
FN(KV4, mycoFieldAt, KV2 p) {
  VAR(KV4, area) = UNI(mycoWakeArea);
  VAR(KF, n) = area.w;
  VAR(KV2, c) = (p - area.xy) / area.z * n - KV2(0.5);
  if (UNI(mycoWake).x < 0.5 || c.x < 0.0 || c.y < 0.0 || c.x > n - 1.0 || c.y > n - 1.0) { return KV4(0.0); }
  // One bilinear read between cell centres (the texture filters), faded to still water over the field's outer tenth
  // so its edge never shows (the trails take over there).
  return KTEX(mycoWakeField, (c + KV2(0.5)) / n) * mycoFieldFade(p);
}
FN(KV4, mycoFieldWake, KV2 p) {
  VAR(KV4, v) = mycoFieldAt(p);
  VAR(KF, grain) = mycoWakeGrain(p + UNI(mycoWakeOrigin).xy, UNI(mycoWake).z);
  VAR(KF, foam) = smoothstep(0.12, 0.6, v.w) * smoothstep(0.35, 0.8, grain + 0.35 * v.w);
  // The field's slopes, a little steeper than the simulated water's, so its ripples read from a ship-game camera.
  return KV4(v.y * 1.6, v.z * 1.6, foam, v.x);
}
FN(KV4, mycoWakeAt, KV2 p) {
  // The field (already faded by its share) plus the trails by the rest, so a wake crossing the field's edge is drawn
  // once, crossfading from one to the other without a seam. Inside the field's inner area the trails aren't read.
  VAR(KF, share) = mycoFieldFade(p);
  VAR(KV4, near) = KV4(0.0);
  if (share > 0.0) { near = mycoFieldWake(p); }
  if (share >= 1.0 || UNI(mycoWake).y < 0.5) { return near; }
  return near + mycoTrailWake(p) * (1.0 - share);
}
FN(KF, mycoWakeHeight, KV2 p) {
  return mycoFieldAt(p).x;
}
`);

/** The grain's time wraps here: its drifts (0.31, 0.17, 0.23, 0.41 cells per second) × this are whole `WAKE_NOISE_CELLS`. */
export const WAKE_GRAIN_PERIOD = 10000;
/** The Kelvin waves' time wraps here: their phases advance 3 and 2 radians per second, so × this they are whole turns. */
export const WAKE_WAVE_PERIOD = 2000 * Math.PI;

/**
 * The render origin is folded into the grain's position modulo this (metres): the grain (`mycoWakeGrain`, noise of
 * `p × 1.9` and `p × 4.7` repeating every `WAKE_NOISE_CELLS` cells) repeats every 1,000 m of `p`, and the water's white
 * water reads it at `0.9 × p`, which repeats every 10,000 m. Folding keeps the sum small in 32-bit floats.
 */
export const WAKE_NOISE_ORIGIN_PERIOD = 10000;

/** `mycoWakeOrigin`'s x and y: the render origin's x and z, wrapped (in doubles) at `WAKE_NOISE_ORIGIN_PERIOD`. */
export function wakeNoiseOrigin(x: number, z: number, out: number[]): number[] {
  out[0] = wrap(x, WAKE_NOISE_ORIGIN_PERIOD);
  out[1] = wrap(z, WAKE_NOISE_ORIGIN_PERIOD);
  return out;
}

const wrap = (time: number, period: number): number => {
  if (!Number.isFinite(time)) return 0;
  const t = time % period;
  return t < 0 ? t + period : t;
};

/**
 * The water clock (seconds) as the wake shader reads it (`mycoWake.z`, `.w`): the grain's time and the Kelvin waves'
 * time, each wrapped in doubles at a period where its pattern is back where it started, so the shader never multiplies
 * a large time in 32-bit floats and the wrap doesn't show. (Both read one time wrapped at 10,000 s before wave 31:
 * the waves jumped by a phase of 20,000 rad there.)
 */
export function wakeTimes(time: number): [grain: number, waves: number] {
  return [wrap(time, WAKE_GRAIN_PERIOD), wrap(time, WAKE_WAVE_PERIOD)];
}
