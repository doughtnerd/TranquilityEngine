// K128: where a mirror's reflection was last frame, by the kernel's own rules (the KSL run as JavaScript), against where
// it truly was: the point of the mirror that showed the same hit to last frame's eye. Read from beside that place every
// frame, the history smears the reflection while the camera moves.
import { describe, expect, it } from "vitest";
import { MIRROR_IMAGE } from "../mirrorImage";
import { GI_REFLECTION_FRAMES } from "./gatherHistory";

const rules = MIRROR_IMAGE.js();
const curvature = rules.fn("mirrorCurvature") as unknown as (normalStep: number[], positionStep: number[]) => number;
const imageDistance = rules.fn("mirrorImageDistance") as unknown as (distance: number, curvature: number, cosine: number) => number;

type V = readonly number[];
const add = (a: V, b: V) => a.map((x, i) => x + b[i]!);
const sub = (a: V, b: V) => a.map((x, i) => x - b[i]!);
const mul = (a: V, s: number) => a.map((x) => x * s);
const dot = (a: V, b: V) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);
const length = (a: V) => Math.sqrt(dot(a, a));
const unit = (a: V) => mul(a, 1 / length(a));

/** gi3d's: the picture is 720 pixels high and 60° tall, its eye looks along +z and slides 0.4 m a second along x. */
const FOCAL = 360 / Math.tan(Math.PI / 6);
const EYE: V = [0, 1.8, -4.4], BEFORE: V = [-0.4 / 60, 1.8, -4.4];
const pixel = (p: V, eye: V) => [(FOCAL * (p[0]! - eye[0]!)) / (p[2]! - eye[2]!), (-FOCAL * (p[1]! - eye[1]!)) / (p[2]! - eye[2]!)];
const ray = (px: V) => unit([px[0]! / FOCAL, -px[1]! / FOCAL, 1]);
/** What a reflected ray meets: the room's walls. */
const room = (p: V, d: V) => Math.min(...[[-3, 3], [0, 3.5], [-5, 5]].map(([lo, hi], k) => (Math.abs(d[k]!) < 1e-9 ? Infinity : ((d[k]! > 0 ? hi! : lo!) - p[k]!) / d[k]!)));

interface Mirror {
  hit(eye: V, d: V): V | null;
  normal(p: V): V;
  nearest(p: V): V;
}
const ball = (centre: V, radius: number): Mirror => ({
  hit(eye, d) {
    const o = sub(eye, centre), b = dot(o, d), q = b * b - dot(o, o) + radius * radius;
    return q < 0 ? null : add(eye, mul(d, -b - Math.sqrt(q)));
  },
  normal: (p) => unit(sub(p, centre)),
  nearest: (p) => add(centre, mul(unit(sub(p, centre)), radius)),
});
const floor: Mirror = { hit: (eye, d) => (d[1]! < 0 ? add(eye, mul(d, -eye[1]! / d[1]!)) : null), normal: () => [0, 1, 0], nearest: (p) => [p[0]!, 0, p[2]!] };

/** The point of the mirror that shows h to eye: the shortest way from one to the other by it (Fermat). */
function shows(mirror: Mirror, h: V, eye: V, from: V): V {
  let p = from;
  for (let k = 0; k < 4000; k++) p = mirror.nearest(add(p, mul(add(unit(sub(eye, p)), unit(sub(h, p))), 0.05)));
  return p;
}

/** The pixels the history is read beside its place, a frame: [the middle one, the worst in ten], of the pixels given. */
function beside(mirror: Mirror, pixels: readonly V[], bulges: boolean): [number, number] {
  const off: number[] = [];
  for (const px of pixels) {
    const d = ray(px), p = mirror.hit(EYE, d);
    if (!p) continue;
    const n = mirror.normal(p), cosine = -dot(d, n);
    if (cosine < 0.25) continue;
    const r = add(d, mul(n, 2 * cosine)), distance = room(p, r), h = add(p, mul(r, distance));
    const truth = pixel(shows(mirror, h, BEFORE, p), BEFORE);
    const way = unit(sub(pixel(add(p, mul(d, distance)), BEFORE), pixel(p, BEFORE))).map((x) => Math.round(x * 2));
    const ends = [-1, 1].map((side) => mirror.hit(EYE, ray(add(px, mul(way, side)))) ?? p);
    const bulge = curvature(sub(mirror.normal(ends[1]!), mirror.normal(ends[0]!)), sub(ends[1]!, ends[0]!));
    off.push(length(sub(pixel(add(p, mul(d, imageDistance(distance, bulges ? bulge : 0, cosine))), BEFORE), truth)));
  }
  off.sort((a, b) => a - b);
  expect(off.length).toBeGreaterThan(200);
  return [off[off.length >> 1]!, off[Math.floor(off.length * 0.9)]!];
}

const around = (centre: V, reach: number, step: number): V[] => {
  const c = pixel(centre, EYE), out: V[] = [];
  for (let y = -reach; y <= reach; y += step) for (let x = -reach; x <= reach; x += step) out.push([c[0]! + x, c[1]! + y]);
  return out;
};

describe("a reflection's place last frame (K128)", () => {
  it("is found on a ball while the camera slides, so its history does not smear", () => {
    const centre: V = [1.3, 1.25, 1.2], pixels = around(centre, 54, 5);
    const flat = beside(ball(centre, 0.45), pixels, false), found = beside(ball(centre, 0.45), pixels, true);
    // (over the frames a history holds: some 6 pixels in the middle and 11 in the worst tenth as a flat mirror)
    expect(flat[0] * GI_REFLECTION_FRAMES).toBeGreaterThan(4);
    expect(found[0] * GI_REFLECTION_FRAMES).toBeLessThan(0.5);
    expect(found[1] * GI_REFLECTION_FRAMES).toBeLessThan(1.5);
  });

  it("is a flat mirror's on a flat mirror", () => {
    const [middle, worst] = beside(floor, around([0, 0, 0], 150, 15), true);
    expect(middle).toBeLessThan(1e-3);
    expect(worst).toBeLessThan(1e-3);
  });

  it("takes a bowl for a flat mirror, and an image never stands farther than what it shows", () => {
    expect(imageDistance(2, -3, 1)).toBe(2);
    for (const bulge of [0, 0.1, 2, 100]) for (const cosine of [0, 0.3, 1]) {
      expect(imageDistance(2, bulge, cosine)).toBeLessThanOrEqual(2);
      expect(imageDistance(2, bulge, cosine)).toBeGreaterThan(0);
    }
  });
});
