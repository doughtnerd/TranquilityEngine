// K114: a still room's diffuse, simulated with the kernels' own rules (the KSL run as JavaScript): the screen probes of a
// wall under a ceiling with a small bright panel in it, traced, filtered and gathered frame after frame as
// `probeTrace.ts`, `probeFilter.ts`, `gather.ts` and `gatherHistory.ts` do, over a light known in closed form. The picture
// must stand still at the light's true value, a surface just uncovered must not be dark, and a light that goes out must
// be gone. (The kernels' texts themselves run in `native/render/crates/render-shader/tests/kernels_gi.rs`.)
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { GATHER_RULES } from "./gather";
import { GATHER_HISTORY_RULES, GI_HISTORY_FRAMES, GI_WORLD_PROBE_SAMPLE } from "./gatherHistory";
import { octDecode, octTexelDirection, octTexelSolidAngle } from "./octahedral";
import { PROBE_FILTER_RULES } from "./probeFilter";
import { PROBE_RAY_RULES } from "./probeRayMath";
import { SCREEN_PROBE_RULES } from "./screenProbes";
import { GI_WORLD_RULES } from "./worldRules";

const rules = shaderSource(GI_WORLD_RULES, SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES).js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const hash = f<(x: number) => number>("giHash");
const probeJitter = f<(cell: number, frame: number, pixels: number) => number[]>("giProbeJitter");
const gatherJitter = f<(pixel: number, frame: number, pixels: number) => number[]>("giGatherJitter");
const planeWeight = f<(p: number[], n: number[], q: number[], depth: number) => number>("giPlaneWeight");
const spread = f<(key: number, frame: number) => number[]>("giSpread");
const rayShare = f<(cosine: number, solidAngle: number) => number>("giRayShare");
const rayWorth = f<(share: number) => boolean>("giRayWorth");
const facing = f<(cosine: number) => boolean>("giRayFacing");
const raysOfTexel = f<(worth: boolean, before: number, brighter: number, asked: number, rays: number) => number>("giRaysOfTexel");
const rayPlace = f<(k: number, count: number, u: number[]) => number[]>("giRayPlace");
const pack = f<(c: number[]) => number>("giPackRadiance");
const unpack = f<(w: number) => number[]>("giUnpackRadiance");
const angleWeight = f<(cos: number) => number>("giFilterAngleWeight");
const ownWeight = f<(told: boolean) => number>("giFilterOwnWeight");
const historyWeight = f<(frames: number, max: number, counts: number) => number>("giHistoryWeight");

type V = readonly [number, number, number];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

// The octahedral map's 64 texels: directions, solid angles, and what the wall takes of each one's light.
const N = 8;
const TEXELS = Array.from({ length: N * N }, (_, t) => {
  const x = t % N, y = Math.floor(t / N), d = [...octTexelDirection(x, y, N, [0, 0, 0])] as unknown as V, solidAngle = octTexelSolidAngle(x, y, N);
  return { d, solidAngle, faces: facing(-d[2]), share: rayShare(-d[2], solidAngle) };
});
const unitOf = (light: number) => pack([light, light, light]);

// gi3d's back wall (z = 5, facing the room) seen from 9.4 m: a pixel is 13.6 mm of it. The panel hangs 0.1 m under the
// ceiling at 3.5 m, 1.3 m off the wall and more; what else a ray meets is the room's walls, one dim light.
const WALL_NORMAL: V = [0, 0, -1];
const DEPTH = 9.4;
const PIXEL = 0.0136;
const PANEL = { y: 3.4, top: 3.5, x: [-0.3, 1.1], z: [2.7, 3.7], light: 12 } as const;
const ROOM = 0.2;
const CEILING = 3.5;
/** The pixel row a wall seen up to the ceiling begins at: the middle of its first row of probe cells (as in gi3d). */
const EDGE = 8;

/** Where a ray from the wall ends, and whether that is on the panel, which stands along metres to the right. */
function leaves(o: V, d: V, along: number): { distance: number; panel: boolean } {
  if (d[2] >= 0) return { distance: 0.01, panel: false };
  const t = d[1] > 1e-6 ? (PANEL.y - o[1]) / d[1] : -1;
  const x = o[0] + d[0] * t, z = o[2] + d[2] * t;
  if (t > 0 && x > PANEL.x[0] + along && x < PANEL.x[1] + along && z > PANEL.z[0] && z < PANEL.z[1]) return { distance: t, panel: true };
  // (the edge it shows the wall, which is all that the wall's top sees)
  const e = (PANEL.z[1] - o[2]) / d[2], ex = o[0] + d[0] * e, ey = o[1] + d[1] * e;
  if (e > 0 && ex > PANEL.x[0] + along && ex < PANEL.x[1] + along && ey > PANEL.y && ey < PANEL.top) return { distance: e, panel: true };
  const far = Math.min(-10 / d[2], d[1] > 0 ? Math.max(CEILING - o[1], 0.01) / d[1] : -o[1] / Math.min(d[1], -1e-6), 100);
  return { distance: Math.max(far, 0.01), panel: false };
}

/** Each texel's mean light seen from p, the panel at a share of its light: what no number of rays could better. */
function everyDirection(p: V, panel: number, along: number): { light: number; distance: number }[] {
  const steps = 8;
  return TEXELS.map((_, t) => {
    let light = 0, distance = 1e4;
    for (let k = 0; k < steps * steps; k++) {
      const u = (t % N) + ((k % steps) + 0.5) / steps, v = Math.floor(t / N) + (Math.floor(k / steps) + 0.5) / steps;
      const d = [...octDecode((u / N) * 2 - 1, (v / N) * 2 - 1, [0, 0, 0])] as unknown as V;
      const hit = leaves(p, d, along);
      light += hit.panel ? PANEL.light * panel : ROOM;
      distance = Math.min(distance, hit.distance);
    }
    return { light: light / (steps * steps), distance };
  });
}

interface Probe {
  p: V;
  /** Packed radiance (one grey light), whether a ray told it, its nearest hit's distance; the filtered light. */
  raw: number[]; told: boolean[]; distance: number[]; filtered: number[];
  /** What the filtered light gives the wall. */
  light: number;
}

/** The wall's probes and some of its pixels, over frames. */
class Wall {
  /** Cells of probes, across and down. */
  private readonly cells: readonly [number, number];
  probes: (Probe | null)[] = [];
  readonly pixels: { px: number; py: number; light: number; frames: number; shown: number; seen: number }[] = [];
  frame = 0;
  panel = 1;
  /** How far along the ceiling the panel stands, metres. */
  along = 0;
  /** Whether the probe of a cell lands on this wall this frame, not on something in front of it. */
  onSurface: (cell: number, frame: number) => boolean = () => true;

  /** rays: a probe's rays a frame, or every direction's exact light (what the passes come to without noise). */
  constructor(private readonly rays: number | "every", private readonly edge = false, wide = false) {
    this.cells = [wide ? 17 : 7, 4];
    if (edge) this.onSurface = (cell, frame) => cell >= this.cells[0] || probeJitter(cell, frame, 16)[1]! >= EDGE;
    for (let py = edge ? EDGE : 22; py < (edge ? 30 : 44); py += 5) for (let px = 26; px < (wide ? 250 : 88); px += 5) this.pixels.push({ px, py, light: 0, frames: 0, shown: 0, seen: 0 });
  }

  /** What a pixel shows of the wall: from 15 cm under the ceiling down, or, with its edge, from the ceiling. */
  private at(px: number, py: number): V {
    return [-0.9 + px * PIXEL, this.edge ? CEILING - (py + 0.5 - EDGE) * PIXEL : CEILING - 0.15 - py * PIXEL, 5];
  }

  private trace(cell: number, frame: number, last: (Probe | null)[]): Probe {
    const [cx, cy] = this.cells;
    const [jx, jy] = probeJitter(cell, frame, 16) as [number, number];
    const p = this.at((cell % cx) * 16 + jx, Math.floor(cell / cx) * 16 + jy);
    // giReprojectProbe: the cell's own, else the nearest around.
    let from = last[cell] ?? null;
    if (!from) {
      let best = Infinity;
      for (const other of this.around(cell, last)) {
        const off = other.p.map((v, a) => v - p[a]!), d2 = dot(off, off);
        if (d2 < best) (best = d2), (from = other);
      }
    }
    // Without one the world probes stand in: here, their light is the room's, without the panel.
    const before = TEXELS.map((_, t) => (from ? unpack(from.filtered[t]!)[0]! : ROOM));
    const probe: Probe = { p, raw: [], told: [], distance: [], filtered: [], light: 0 };
    if (this.rays === "every") {
      for (const all of everyDirection(p, this.panel, this.along)) (probe.raw.push(unitOf(all.light)), probe.told.push(true), probe.distance.push(all.distance));
      return probe;
    }
    // giChooseRays
    const rays = this.rays;
    const order = (by: (t: number) => number, of: number[]) => new Map(of.sort((a, b) => by(b) - by(a) || a - b).map((t, k) => [t, k]));
    const worth = TEXELS.map((t) => rayWorth(t.share)), asked = worth.filter(Boolean).length;
    const ahead = order((t) => TEXELS[t]!.share, TEXELS.map((_, t) => t));
    const brighter = order((t) => TEXELS[t]!.share * before[t]!, TEXELS.flatMap((_, t) => (worth[t] && ahead.get(t)! < rays ? [t] : [])));
    let ray = 0;
    TEXELS.forEach((_, t) => {
      const count = raysOfTexel(worth[t]!, ahead.get(t)!, brighter.get(t) ?? asked, asked, rays);
      let light = 0, distance = 1e4;
      for (let k = 0; k < count; k++, ray++) {
        const [u, v] = rayPlace(k, count, spread((cell * 64 + t) * 4 + k, frame)) as [number, number];
        const d = [...octDecode((((t % N) + u) / N) * 2 - 1, ((Math.floor(t / N) + v) / N) * 2 - 1, [0, 0, 0])] as unknown as V;
        const hit = leaves(p, d, this.along);
        light += (hit.panel ? PANEL.light * this.panel : ROOM) / count;
        distance = Math.min(distance, hit.distance);
      }
      probe.raw.push(unitOf(count ? light : before[t]!));
      probe.told.push(count > 0);
      probe.distance.push(distance);
    });
    expect(ray).toBeLessThanOrEqual(rays);
    return probe;
  }

  /** The probes of the 3 × 3 cells about one. */
  private around(cell: number, of: (Probe | null)[]): Probe[] {
    const [cx, cy] = this.cells;
    return Array.from({ length: 9 }, (_, k) => {
      const x = (cell % cx) + (k % 3) - 1, y = Math.floor(cell / cx) + Math.floor(k / 3) - 1;
      return x >= 0 && y >= 0 && x < cx && y < cy ? of[x + y * cx] : null;
    }).filter((other) => !!other);
  }

  /** giFilterTexel over every probe, three times, each pass from what the one before left in all of them. */
  private filter(): void {
    const near = this.probes.map((probe, cell) => (probe ? this.around(cell, this.probes).filter((q) => q !== probe).map((other) => ({ other, w: planeWeight([...probe.p], [...WALL_NORMAL], [...other.p], DEPTH) })) : []));
    for (const pass of [0, 1, 2]) {
      const next = this.probes.map((probe, cell) => probe && TEXELS.map((texel, t) => {
        let weight = ownWeight(texel.faces && (probe.told[t]! || pass > 0)), sum = unpack(probe.raw[t]!)[0]! * weight;
        if (texel.faces) for (const { other, w } of near[cell]!) {
          if (!pass && !other.told[t]) continue;
          const reach = probe.told[t] ? Math.min(other.distance[t]!, probe.distance[t]!) : other.distance[t]!;
          const seen = other.p.map((v, a) => v + texel.d[a]! * reach - probe.p[a]!);
          const ww = w * angleWeight(dot(seen, texel.d) / Math.sqrt(dot(seen, seen)));
          (sum += unpack(other.raw[t]!)[0]! * ww), (weight += ww);
        }
        return unitOf(sum / weight);
      }));
      this.probes.forEach((probe, cell) => probe && (pass < 2 ? (probe.raw = next[cell]!) : (probe.filtered = next[cell]!)));
    }
    for (const probe of this.probes) if (probe) probe.light = TEXELS.reduce((a, texel, t) => a + (unpack(probe.filtered[t]!)[0]! * texel.share) / Math.PI, 0);
  }

  step(): void {
    const [cx, cy] = this.cells;
    const frame = this.frame++, last = this.probes;
    this.probes = Array.from({ length: cx * cy }, (_, cell) => (this.onSurface(cell, frame) ? this.trace(cell, frame, last) : null));
    this.filter();
    for (const s of this.pixels) {
      const { light, counts } = this.gather(s.px, s.py, frame), w = historyWeight(s.frames, GI_HISTORY_FRAMES, counts);
      s.light = s.light * w + light * (1 - w);
      s.frames = Math.min(s.frames + counts, GI_HISTORY_FRAMES);
      // What the anti-aliasing shows of it: a mean of sixteen frames (`shaders/temporal/resolve.wgsl`).
      s.shown += (s.light - s.shown) / Math.min(++s.seen, 16);
    }
  }

  private gather(px: number, py: number, frame: number): { light: number; counts: number } {
    const [jx, jy] = gatherJitter(px + py * 1280, frame, 16) as [number, number];
    const gx = (px + jx - 8) / 16, gy = (py + jy - 8) / 16, bx = Math.floor(gx), by = Math.floor(gy);
    let light = 0, weight = 0;
    for (let k = 0; k < 4; k++) {
      const probe = this.probes[bx + (k & 1) + (by + (k >> 1)) * this.cells[0]];
      const w = (k & 1 ? gx - bx : 1 - gx + bx) * (k >> 1 ? gy - by : 1 - gy + by);
      if (probe) (light += probe.light * w), (weight += w);
    }
    if (weight <= 0) return { light: ROOM, counts: GI_WORLD_PROBE_SAMPLE };
    return { light: light / weight, counts: 1 };
  }

  run(frames: number, each: (frame: number) => void = () => {}): void {
    for (let k = 0; k < frames; k++) this.step(), each(k);
  }

  get mean(): number {
    return this.pixels.reduce((a, s) => a + s.light, 0) / this.pixels.length;
  }
}

/** A light on the wall's paint (gi3d's, 0.686) as a level of 255 on screen. */
const level = (light: number) => {
  const x = Math.min(Math.max(light * 0.686, 0), 1);
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
};

/** Each pixel's light, and their mean, that the passes come to without noise, over the frames the tests measure. */
function settled(panel: number, frames: number): { at: number[]; mean: number } {
  const wall = new Wall("every"), at = wall.pixels.map(() => 0);
  wall.panel = panel;
  wall.frame = WARM - 8;
  wall.run(8);
  wall.run(frames, () => wall.pixels.forEach((s, i) => (at[i]! += s.light / frames)));
  return { at, mean: at.reduce((a, b) => a + b, 0) / at.length };
}

const WARM = 48;
const FRAMES = 100;
/** Where the runs a test averages start: one run is that run's luck. */
const RUNS = [0, 13, 790, 1567, 2344, 3121];
const median = (v: readonly number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
const average = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;

describe("a wall beside a small bright panel (K114)", () => {
  const lit = settled(1, FRAMES);

  // (What is left after `GI_HISTORY_FRAMES` of a history, as Lumen's: its anti-aliasing hides the rest. ADR 0821.)
  for (const [rays, unrest, swing, off] of [[32, 1.9, 7, 0.06], [64, 1, 4, 0.02]] as const) {
    it(`stands still at its true light with ${rays} rays a probe`, () => {
      const runs = RUNS.map((first) => {
        const wall = new Wall(rays);
        wall.frame = first;
        wall.run(WARM);
        const seen = wall.pixels.map(() => [] as number[]);
        let mean = 0;
        wall.run(FRAMES, () => {
          wall.pixels.forEach((s, i) => seen[i]!.push(level(s.shown)));
          mean += wall.mean / FRAMES;
        });
        const gaps = seen.flatMap((levels) => {
          const middle = average(levels);
          return levels.map((v) => Math.abs(v - middle));
        });
        return { mean, swing: Math.max(...gaps), unrest: Math.sqrt(average(gaps.map((v) => v * v))) };
      });
      expect(average(runs.map((r) => r.unrest))).toBeLessThan(unrest);
      expect(average(runs.map((r) => r.swing))).toBeLessThan(swing);
      expect(Math.abs(average(runs.map((r) => r.mean)) / lit.mean - 1)).toBeLessThan(off);
    }, 120_000);
  }

  it("shows a surface just uncovered near its light, and one the probes land on only some frames without dark ones", () => {
    const wall = new Wall(32);
    // Something stood before the middle of the wall: no probe on it there, and no history.
    const hidden = (cell: number) => cell % 7 === 3;
    const inside = wall.pixels.flatMap((s, i) => (s.px >= 48 && s.px < 64 ? [{ s, light: lit.at[i]! }] : []));
    wall.onSurface = (cell) => !hidden(cell);
    const errors: number[] = [];
    for (let k = 0; k < 5; k++) {
      wall.onSurface = (cell) => !hidden(cell);
      wall.run(k ? 6 : WARM);
      inside.forEach(({ s }) => (s.frames = 0));
      wall.onSurface = () => true;
      wall.run(1, () => inside.forEach(({ s, light }) => errors.push((s.light / light - 1) ** 2)));
    }
    const error = Math.sqrt(errors.reduce((a, b) => a + b, 0) / errors.length);
    // The edge of a ball before the wall: one frame in three the probe of a cell there is on the ball.
    wall.onSurface = (cell, frame) => !hidden(cell) || hash((cell * 31 + frame * 77) >>> 0) > 0.33;
    wall.run(WARM);
    let darkest = Infinity;
    wall.run(FRAMES, () => inside.forEach(({ s, light }) => (darkest = Math.min(darkest, s.light / light))));
    expect(error).toBeLessThan(0.18);
    expect(darkest).toBeGreaterThan(0.75);
  }, 120_000);

  it("follows the panel going out within a quarter of a second, and dimmed to two fifths within half a second", () => {
    for (const [left, checks] of [[0, [[8, 0.45], [16, 0.2], [32, 0.05]]], [0.4, [[16, 0.2], [32, 0.1]]]] as const) {
      const after = settled(left, 32).mean, walls = RUNS.map(() => new Wall(32));
      walls.forEach((wall, i) => ((wall.frame = RUNS[i]!), wall.run(WARM), (wall.panel = left)));
      let frames = 0;
      for (const [at, most] of checks) {
        walls.forEach((wall) => wall.run(at - frames));
        frames = at;
        const share = average(walls.map((wall) => (wall.mean - after) / (lit.mean - after)));
        expect(Math.abs(share), `the light left ${at} frames after the panel went to ${left}`).toBeLessThan(most);
      }
    }
  }, 120_000);

  it("fades evenly where a lamp was some of the light, with no patch that is ahead of the rest (K143)", () => {
    // gi3d's panel, already dimmed to 0.4, goes out: seen a metre beside it, where it gave a wall some of its light.
    const at = (panel: number) => {
      const wall = new Wall("every");
      (wall.along = 1.1), (wall.panel = panel), (wall.frame = WARM - 8), wall.run(24);
      return wall.pixels.map((s) => level(s.light));
    };
    const truth = at(0), before = at(0.4), walls = RUNS.slice(0, 3).map((first) => {
      const wall = new Wall(64);
      (wall.frame = first), (wall.along = 1.1), (wall.panel = 0.4), wall.run(WARM), (wall.panel = 0);
      return wall;
    });
    expect(Math.max(...before.map((v, i) => v - truth[i]!))).toBeGreaterThan(12);
    let frames = 0;
    for (const [until, most, apart] of [[16, 7, 3.5], [32, 4, 2]] as const) {
      walls.forEach((wall) => wall.run(until - frames));
      frames = until;
      const gaps = walls.map((wall) => wall.pixels.map((s, i) => level(s.light) - truth[i]!));
      // On a mean of 32 frames, 10.5 levels of it were left after 16 and 6.5 after 32.
      expect(average(gaps.flat()), `levels left after ${until} frames`).toBeLessThan(most);
      expect(average(gaps.map((g) => Math.max(...g) - Math.min(...g))), `levels apart after ${until} frames`).toBeLessThan(apart);
    }
  }, 120_000);

  it("fades where a lamp was most of the light as it does beside that, with no edge between (K143)", () => {
    const truth = new Wall("every", false, true), walls = RUNS.slice(0, 2).map((first) => {
      const wall = new Wall(64, false, true);
      (wall.frame = first), (wall.along = -0.4), (wall.panel = 0.4), wall.run(WARM), (wall.panel = 0);
      return wall;
    });
    (truth.along = -0.4), (truth.panel = 0), (truth.frame = WARM), truth.run(20);
    const after = truth.pixels.map((s) => level(s.light)), across = truth.pixels.filter((s) => s.py === truth.pixels[0]!.py).length, two = 6;
    let frames = 0;
    for (const [until, most] of [[2, 12], [7, 8], [18, 5]] as const) {
      walls.forEach((wall) => wall.run(until - frames));
      frames = until;
      // The most that is left at one place over what is left two cells beside it (22 levels, 16 and 9 where the probes
      // looked for a change of the light and took it at once).
      const steps = walls.map((wall) => {
        const left = wall.pixels.map((s, i) => level(s.light) - after[i]!);
        return Math.max(...left.map((v, i) => (i % across >= two ? Math.abs(v - left[i - two]!) : 0)));
      });
      expect(average(steps), `the steepest step after ${until} frames`).toBeLessThan(most);
    }
  }, 120_000);

  for (const edge of [false, true]) {
    it(`follows a panel that slides past without smudges, ${edge ? "up to the ceiling" : "below its edge"} (K141)`, () => {
      let worst = 0;
      for (const from of [-1.5, 1.5]) for (const seed of [13, 1567]) {
        const wall = new Wall(32, edge);
        wall.frame = seed;
        wall.along = from;
        wall.run(WARM);
        // A smudge is a pixel that moves apart from those around it. (The light itself moves by up to six levels a frame.)
        const around = wall.pixels.map((a) => wall.pixels.flatMap((b, i) => (Math.abs(b.px - a.px) <= 25 && Math.abs(b.py - a.py) <= 10 ? [i] : [])));
        let before = wall.pixels.map((s) => level(s.light));
        for (let k = 1; k <= 180; k++) {
          wall.along = from * (1 - k / 90); // a metre a second
          wall.step();
          const now = wall.pixels.map((s) => level(s.light)), moved = now.map((v, i) => v - before[i]!);
          worst = Math.max(worst, ...moved.map((v, i) => Math.abs(v - median(around[i]!.map((other) => moved[other]!)))));
          before = now;
        }
      }
      // (Up to 25 levels up to the ceiling where the slide was taken for a change of the light, and patches started again.)
      expect(worst).toBeLessThan(edge ? 13 : 9.5);
    }, 120_000);
  }
});
