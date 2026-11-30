/**
 * Cutting a track to a time range (ADR 0371 "Model import": clips cut from a take, `clips.ts`): the track's keys in
 * `from..to`, shifted to start at 0, with keys at both ends so the cut clip samples exactly what the take did there.
 *
 * - **Linear key lists** (bone channels, quat tracks): interpolated keys at both ends (rotations by nlerp, the short
 *   way, as the raw clip writer samples them).
 * - **Engine curves** (`core/curve.ts`): a cut inside a segment splits it without changing its shape (ADR 0573). A step
 *   segment holds its value, a linear one stays linear, and a Bézier, smooth or ease segment is split as the cubic it is
 *   (de Casteljau at the parameter of the cut), so the piece kept is the same curve; the key on the far side of a cut
 *   gets the handle that piece needs. A cut exactly at a key keeps that key with its handles, and past a Bézier last key
 *   the value holds. The one approximation left: a segment cut inside (ease-in, or Bézier) whose far key isn't Bézier
 *   and needs a handle that isn't the flat default, when that key starts a step segment (directly or through linear
 *   keys), which can't take the handle on. An imported curve is never like that (its keys are all Bézier or none).
 * - **Discrete keys**: those before `from` move to 0 (the last of them is the value there), those after `to` go.
 * - **Ranged keys** (events, audio, activation, subclips, control) overlapping the range, clamped into it; markers
 *   inside it.
 *
 * Pure. Internal: not public API.
 */
import { BEZIER_STEPS, curveKeyHandles, curveSegmentCubic, evalCurve, type Curve, type CurveKey } from "../../core/curve";
import type { QuatKey, RangeKey, Track, Vec3Key } from "../tracks";

const lerp = (a: readonly number[], b: readonly number[], u: number) => a.map((v, i) => v + (b[i] - v) * u);

/** Linear keys cut to `from..to` and shifted to start at 0, with interpolated keys at both ends. */
function cutKeys<K extends readonly number[]>(keys: readonly K[], from: number, to: number, quat: boolean): K[] {
  if (!keys.length) return [];
  const at = (t: number): number[] => {
    if (t <= keys[0][0]) return keys[0].slice(1);
    const last = keys[keys.length - 1];
    if (t >= last[0]) return last.slice(1);
    let i = 0;
    while (keys[i + 1][0] <= t) i++;
    const a = keys[i], b = keys[i + 1];
    const u = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
    const av = a.slice(1), bv = b.slice(1);
    if (!quat) return lerp(av, bv, u);
    const dot = av.reduce((s, v, k) => s + v * bv[k], 0);
    const q = lerp(av, dot < 0 ? bv.map((v) => -v) : bv, u);
    const len = Math.hypot(...q) || 1;
    return q.map((v) => v / len);
  };
  const out: number[][] = [[0, ...at(from)]];
  for (const k of keys) if (k[0] > from && k[0] < to) out.push([k[0] - from, ...k.slice(1)]);
  out.push([to - from, ...at(to)]);
  return out as unknown as K[];
}

// --- engine curves ---------------------------------------------------------------------------------------------------

type Cubic = [number, number, number, number, number, number, number, number];
type Handle = readonly [number, number];

/** `-0` as 0 (JSON writes both as 0, and a round trip must compare equal). */
const z = (v: number) => v + 0;

/** The parameter at which a cubic with non-decreasing x reaches `x` (the evaluator's bisection). */
function paramAt(c: Cubic, x: number): number {
  const at = (t: number) => {
    const m = 1 - t;
    return m * m * m * c[0] + 3 * m * m * t * c[2] + 3 * m * t * t * c[4] + t * t * t * c[6];
  };
  let lo = 0, hi = 1;
  for (let i = 0; i < BEZIER_STEPS; i++) {
    const t = (lo + hi) * 0.5;
    if (at(t) < x) lo = t; else hi = t;
  }
  return (lo + hi) * 0.5;
}

/** A cubic split at parameter `t` (de Casteljau): the part before and the part after. */
function split(c: Cubic, t: number): [Cubic, Cubic] {
  const mix = (i: number, j: number, s: number[]) => [s[i] + (s[j] - s[i]) * t, s[i + 1] + (s[j + 1] - s[i + 1]) * t];
  const p = c as number[];
  const [ax, ay] = mix(0, 2, p), [bx, by] = mix(2, 4, p), [cx, cy] = mix(4, 6, p);
  const q = [ax, ay, bx, by, cx, cy];
  const [dx, dy] = mix(0, 2, q), [ex, ey] = mix(2, 4, q);
  const [fx, fy] = mix(0, 2, [dx, dy, ex, ey]);
  return [
    [c[0], c[1], ax, ay, dx, dy, fx, fy],
    [fx, fy, ex, ey, cx, cy, c[6], c[7]],
  ];
}

const bezierKey = (x: number, y: number, into: Handle, out: Handle): CurveKey => [x, y, "bezier", { in: [z(into[0]), z(into[1])], out: [z(out[0]), z(out[1])] }];

/** The out-handle of a last key: nothing follows it, and a key added after it holds its value. */
const HOLD: Handle = [0, 0];

/** The handle `evalCurve` assumes into a key that isn't Bézier, over a segment of `span`. */
const flatHandle = (span: number): Handle => [-span / 3, 0];

const near = (a: Handle, b: Handle, scale: number) => Math.abs(a[0] - b[0]) <= 1e-9 * scale && Math.abs(a[1] - b[1]) <= 1e-9 * Math.max(1, Math.abs(b[1]));

/**
 * Gives key `j` of `keys` the in-handle `into` (a segment from a Bézier key ends through it). A Bézier key takes it as
 * is; a key that isn't takes it as the flat handle when it is one, else becomes Bézier itself, its own segment redrawn
 * as the cubic it is, which may hand a handle on to the next key. A step segment can't be redrawn: the handle is lost.
 */
function giveInHandle(keys: CurveKey[], j: number, into: Handle): void {
  for (;;) {
    const k = keys[j];
    const handles = curveKeyHandles(k);
    if (handles) {
      keys[j] = bezierKey(k[0], k[1], into, handles.out);
      return;
    }
    const span = j > 0 ? k[0] - keys[j - 1][0] : 0;
    if (near(into, flatHandle(span), span)) return;
    const next = keys[j + 1];
    const cubic = next && next[0] > k[0] ? curveSegmentCubic(k, next) : null;
    if (next && !cubic) return; // a step segment: kept as a step
    keys[j] = bezierKey(k[0], k[1], into, cubic ? [cubic[2] - cubic[0], cubic[3] - cubic[1]] : HOLD);
    if (!cubic) return;
    into = [cubic[4] - cubic[6], cubic[5] - cubic[7]];
    j++;
  }
}

/** The segment `[i, i + 1]` of `keys` with `keys[i].x < x < keys[i + 1].x`, or -1 when `x` is at or outside a key. */
function segmentAround(keys: Curve, x: number): number {
  for (let i = 0; i + 1 < keys.length; i++) if (keys[i][0] < x && x < keys[i + 1][0]) return i;
  return -1;
}

/** The curve from `from` on (unshifted): its value at `from` as the first key, the segment there kept in shape. */
function trimFront(curve: Curve, from: number): CurveKey[] {
  let at = -1;
  curve.forEach((k, i) => k[0] === from && (at = i));
  if (at >= 0) return curve.slice(at);
  const after = curve.filter((k) => k[0] > from);
  const i = segmentAround(curve, from);
  if (i < 0) return [[from, evalCurve(curve, from)], ...after];
  const a = curve[i], b = curve[i + 1];
  const cubic = curveSegmentCubic(a, b);
  if (cubic === null || (a[2] ?? "linear") === "linear") return [a[2] === "step" ? [from, a[1], "step"] : [from, evalCurve(curve, from)], ...after];
  const [, right] = split(cubic, paramAt(cubic, from));
  const out: Handle = [right[2] - right[0], right[3] - right[1]];
  const keys: CurveKey[] = [bezierKey(from, right[1], [-out[0], -out[1]], out), ...after];
  giveInHandle(keys, 1, [right[4] - right[6], right[5] - right[7]]);
  return keys;
}

/** The curve up to `to`: its value at `to` as the last key, the segment there kept in shape. */
function trimBack(keys: readonly CurveKey[], to: number): CurveKey[] {
  if (keys.some((k) => k[0] === to)) return keys.filter((k) => k[0] <= to);
  const before = keys.filter((k) => k[0] < to);
  const i = segmentAround(keys, to);
  if (i < 0) {
    // Past the last key the curve holds its value: a Bézier last key's out-handle must not bend the segment added after it.
    const last = before[before.length - 1];
    const handles = last && last[0] < to ? curveKeyHandles(last) : undefined;
    if (handles) before[before.length - 1] = bezierKey(last[0], last[1], handles.in, HOLD);
    return [...before, [to, evalCurve(keys, to)]];
  }
  const c = keys[i], d = keys[i + 1];
  const cubic = curveSegmentCubic(c, d);
  if (cubic === null || (c[2] ?? "linear") === "linear") return [...before, [to, evalCurve(keys, to)]];
  const [left] = split(cubic, paramAt(cubic, to));
  const out: Handle = [left[2] - left[0], left[3] - left[1]];
  const into = curveKeyHandles(c)?.in ?? (i > 0 ? flatHandle(c[0] - keys[i - 1][0]) : [-out[0], -out[1]]);
  const end: Handle = [left[4] - left[6], left[5] - left[7]];
  before[i] = bezierKey(c[0], c[1], into, out);
  return [...before, bezierKey(to, left[7], end, [-end[0], -end[1]])];
}

/** A curve cut to `from..to` and shifted to start at 0 (see the module comment). */
function cutCurve(curve: Curve, from: number, to: number): Curve {
  if (!curve.length) return [];
  return trimBack(trimFront(curve, from), to).map((k) => [z(k[0] - from), ...k.slice(1)] as unknown as CurveKey);
}

// --- tracks ----------------------------------------------------------------------------------------------------------

/** @internal `t` cut to `from..to` (seconds into it) and shifted to start at 0 (see the module comment). */
export function cutTrack(t: Track, from: number, to: number): Track {
  const d = to - from;
  const range = <K extends { time: number; end?: number }>(keys: readonly K[]): K[] =>
    keys.filter((k) => (k.end ?? k.time) >= from && k.time <= to).map((k) => ({ ...k, time: Math.max(0, k.time - from), ...(k.end !== undefined ? { end: Math.min(d, k.end - from) } : {}) }));
  switch (t.kind) {
    case "bone":
      return { ...t, translation: cutKeys<Vec3Key>(t.translation, from, to, false), rotation: cutKeys<QuatKey>(t.rotation, from, to, true), scale: cutKeys<Vec3Key>(t.scale, from, to, false) };
    case "quat":
      return { ...t, keys: cutKeys<QuatKey>(t.keys, from, to, true) };
    case "discrete":
      return { ...t, keys: t.keys.filter((k) => k[0] <= to).map((k) => [Math.max(0, k[0] - from), k[1]] as const) };
    case "activation":
      return { ...t, keys: range<RangeKey>(t.keys) };
    case "event":
      return { ...t, keys: range(t.keys) };
    case "marker":
      return { ...t, keys: t.keys.filter((k) => k.time >= from && k.time <= to).map((k) => ({ ...k, time: k.time - from })) };
    case "audio":
    case "subclip":
    case "control":
      return { ...t, keys: range(t.keys as readonly { time: number; end?: number }[]) } as unknown as Track;
    default:
      return { ...t, curves: t.curves.map((c) => cutCurve(c, from, to)) };
  }
}
