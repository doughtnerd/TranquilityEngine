// K129: lights that go out and come back before a wall, without a GPU, through the passes of `patch.testSupport.ts`. The
// wall is the fixture `manylights3d`'s back wall at 1280 × 720 (48 small coloured lights half a metre before it, 1.5 cm a
// pixel), the lights go in one frame. What the filter keeps must be the light that is left, in the frame the others go and
// after it: nothing of theirs, no colour neither had, and no more noise than before in what did not change. Also for
// lights that cast shadows, whose share of a pixel nobody tells, and for a shadow, which nobody tells of at all.
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS } from "../lights/manyLightRules";
import { luminance, PIXELS, playPatch, THRESHOLD, WIDTH as W, type Patch } from "./patch.testSupport";

const COLORS = [[1, 0.95, 0.85], [1, 0.55, 0.3], [0.45, 0.7, 1], [0.6, 1, 0.6], [1, 0.45, 0.7]];
/** The fixture's wall lights that reach the patch: where on the wall, metres, and their light. */
const LIGHTS = Array.from({ length: 48 }, (_, i) => ({ x: -2.625 + (i % 8) * 0.75, y: 0.35 + (i >> 3) * 0.55, color: COLORS[(i * 3 + (i >> 3)) % 5]!.map((c) => c * 0.7) })).filter((l) => Math.abs(l.x - 0.2) < 1.6 && Math.abs(l.y - 1.6) < 1.6);
const ALL = LIGHTS.map((_, i) => i);
const light = Array.from({ length: PIXELS }, (_, i) => LIGHTS.map(({ x, y, color }) => {
  const dx = 0.05 + (i % W) * 0.015 - x, dy = 1.5 + Math.floor(i / W) * 0.015 - y, d2 = dx * dx + dy * dy + 0.25;
  const lit = (Math.max(0, 1 - (d2 / 1.96) ** 2) ** 2 / d2) * (0.5 / Math.sqrt(d2)) / Math.PI;
  return lit * luminance(color) < THRESHOLD ? [0, 0, 0] : color.map((c) => c * lit);
}));

const WARM = 64;
interface Left {
  /** By frame after the change: how far the kept light is off what it should be, rms and worst, as a share of the brighter of before and after. */
  rms: number[];
  worst: number[];
  /** The rms of what is over that is no share of the light that changed: a colour neither picture had. */
  stray: number[];
  /** The rms error in the frame before the change. */
  before: number;
}

/** Plays `frames` frames after the lights became `now`; `visible` as the patch's. */
function change(was: readonly number[], now: readonly number[], frames: number, visible?: Patch["visible"]): Left {
  const sum = (on: readonly number[], f: number) => light.map((at, i) => on.reduce((a, l) => a.map((v, j) => v + at[l]![j]! * (visible?.(i, l, f) ?? 1)), [0, 0, 0]));
  const first = sum(was, 0), then = sum(now, WARM), out: Left = { rms: [], worst: [], stray: [], before: 0 };
  playPatch({ light, post: () => false, visible }, MANY_LIGHTS_TIERS.medium, 0, WARM + frames, (f) => (f < WARM ? was : now), ({ frame, kept }) => {
    if (frame < WARM - 1) return;
    let square = 0, worst = 0, stray = 0;
    kept.forEach(({ color }, i) => {
      const a = first[i]!, b = then[i]!, whole = Math.max(luminance(a), luminance(b)), to = frame < WARM ? a : b;
      const over = color.map((v, j) => v - to[j]!), gone = a.map((v, j) => v - b[j]!), share = luminance(gone) === 0 ? 0 : luminance(over) / luminance(gone);
      const error = Math.abs(luminance(over)) / whole;
      square += error ** 2 / PIXELS;
      worst = Math.max(worst, error);
      stray += (Math.max(...over.map((v, j) => Math.abs(v - share * gone[j]!))) / whole) ** 2 / PIXELS;
    });
    if (frame < WARM) return void (out.before = Math.sqrt(square));
    out.rms.push(Math.sqrt(square));
    out.worst.push(worst);
    out.stray.push(Math.sqrt(stray));
  });
  return out;
}

/** Something stands before one light in three. */
const posts = (_: number, l: number): number => (l % 3 === 0 ? 0 : 1);

const most = (...of: readonly number[][]): number => Math.max(...of.flat());

describe("lights that go out", { timeout: 60_000 }, () => {
  it("leave nothing when all go: no light, and no colour", () => {
    const left = change(ALL, [], 7);
    expect(most(left.rms, left.stray)).toBeLessThan(0.005);
    expect(most(left.worst)).toBeLessThan(0.01);
  });
  it("leave what the others give when half go, as smooth as it was", () => {
    const left = change(ALL, ALL.filter((l) => l % 2 === 1), 7);
    expect(most(left.rms)).toBeLessThan(0.012);
    expect(most(left.worst)).toBeLessThan(0.05);
  });
  it("change nothing else when one goes", () => {
    const left = change(ALL, ALL.filter((l) => l !== 9), 7);
    expect(most(left.rms)).toBeLessThan(1.3 * left.before);
  });
  it("leave nothing when they cast shadows, whose share of a pixel nobody tells", () => {
    const left = change(ALL, [], 7, posts);
    expect(most(left.rms, left.stray)).toBeLessThan(0.01);
  });
  it("leave little more noise than there was when half of those that cast shadows go", () => {
    const left = change(ALL, ALL.filter((l) => l % 2 === 1), 7, posts);
    expect(most(left.rms)).toBeLessThan(1.5 * left.before);
  });
});

describe("lights that come", { timeout: 60_000 }, () => {
  it("are there in their frame, and the others as they were", () => {
    const back = change(ALL.filter((l) => l % 2 === 1), ALL, 7), dark = change([], ALL, 7);
    expect(most(back.rms, dark.rms)).toBeLessThan(0.05);
    expect(most(back.worst, dark.worst)).toBeLessThan(0.1);
  });
});

describe("a shadow, which nobody tells of", { timeout: 60_000 }, () => {
  it("fades without a colour the light never had", () => {
    const left = change(ALL, ALL, 7, (_, l, f) => (f >= WARM && l % 2 === 0 ? 0 : 1));
    expect(most(left.stray)).toBeLessThan(0.045);
  });
  it("is whole in its frame where no light is left", () => {
    const left = change(ALL, ALL, 7, (_, __, f) => (f >= WARM ? 0 : 1));
    expect(most(left.rms, left.stray)).toBeLessThan(0.01);
  });
});
