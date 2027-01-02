// K114: a still room's diffuse, simulated with the kernels' own rules (the KSL run as JavaScript): the screen probes of a
// wall under a ceiling with a small bright panel in it, traced, remembered, filtered and gathered frame after frame as
// `probeTrace.ts`, `probeFilter.ts`, `gather.ts` and `gatherHistory.ts` do, over a light known in closed form. The picture
// must stand still at the light's true value, a surface just uncovered must not be dark, and a light that goes out must
// be gone. (The kernels' texts themselves run in `native/render/crates/render-shader/tests/kernels_gi.rs`.)
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { GATHER_RULES } from "./gather";
import { GATHER_HISTORY_RULES, GI_HISTORY_FRAMES, GI_WORLD_PROBE_SAMPLE } from "./gatherHistory";
import { octBorderSource, octDecode, octTexelDirection, octTexelSolidAngle } from "./octahedral";
import { PROBE_FILTER_RULES } from "./probeFilter";
import { PROBE_MEMORY_RULES } from "./probeMemory";
import { GI_RAY_GUIDE, PROBE_RAY_RULES } from "./probeRayMath";
import { SCREEN_PROBE_RULES } from "./screenProbes";
import { GI_WORLD_RULES } from "./worldRules";

const rules = shaderSource(GI_WORLD_RULES, SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_MEMORY_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES).js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const hash = f<(x: number) => number>("giHash");
const probeJitter = f<(cell: number, frame: number, pixels: number) => number[]>("giProbeJitter");
const gatherJitter = f<(pixel: number, frame: number, pixels: number) => number[]>("giGatherJitter");
const planeWeight = f<(p: number[], n: number[], q: number[], depth: number) => number>("giPlaneWeight");
const importance = f<(cosine: number, luminance: number, solidAngle: number) => number>("giRayImportance");
const facing = f<(cosine: number) => boolean>("giRayFacing");
const pdf = f<(importance: number, sum: number, facing: boolean, count: number, guide: number) => number>("giRayPdf");
const stratum = f<(r: number, n: number, u: number) => number>("giRayStratum");
const guideLuminance = f<(own: number, around: number) => number>("giGuideLuminance");
const texelMemory = f<(rays: number, change: number, borrowed: boolean) => number>("giTexelMemory");
const texelShare = f<(memory: number, rays: number) => number>("giTexelShare");
const dither = f<(c: number[], u: number) => number[]>("giDitherRadiance");
const pack = f<(c: number[]) => number>("giPackRadiance");
const unpack = f<(w: number) => number[]>("giUnpackRadiance");
const knownShare = f<(rays: number) => number>("giKnownShare");
const sumShare = f<(change: number) => number>("giSumShare");
const pictureChange = f<(change: number, drift: number, maxFrames: number) => number>("giPictureChange");
const shownLight = f<(shown: number, light: number, change: number, maxFrames: number) => number>("giShownLight");
const lightChange = f<(now: number, memory: number, squares: number[], probes: number, smoothed: boolean) => number>("giLightChange");
const lightDrift = f<(now: number, shown: number, squares: number[], probes: number, maxFrames: number) => number>("giLightDrift");
const angleWeight = f<(cos: number) => number>("giFilterAngleWeight");
const ownWeight = f<(facing: boolean) => number>("giFilterOwnWeight");
const historyFrames = f<(frames: number, max: number, change: number) => number>("giHistoryFrames");
const historyWeight = f<(frames: number, max: number, counts: number) => number>("giHistoryWeight");

type V = readonly [number, number, number];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

// The octahedral map's 64 texels: directions, solid angles, and the nine texels about each (itself among them).
const N = 8;
const TEXELS = Array.from({ length: N * N }, (_, t) => {
  const x = t % N, y = Math.floor(t / N);
  const around = Array.from({ length: 9 }, (_, k) => {
    const [i, j] = octBorderSource(x + (k % 3), y + Math.floor(k / 3), N, [0, 0]);
    return i - 1 + (j - 1) * N;
  });
  return { d: [...octTexelDirection(x, y, N, [0, 0, 0])] as unknown as V, solidAngle: octTexelSolidAngle(x, y, N), around };
});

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
  /** Packed radiance (one grey light), the rays its mean holds, the last hit's distance; the filtered light. */
  raw: number[]; rays: number[]; distance: number[]; filtered: number[];
  now: number; memory: number; smoothNow: number; smoothMemory: number;
  /** Its own light, and what the pixels' histories show of it (under 0: nothing yet). */
  own: number; shown: number;
  change: number; drift: number; known: number; light: number;
}

/** The wall's probes and some of its pixels, over frames. */
class Wall {
  /** Cells of probes, across and down. */
  private readonly cells: readonly [number, number];
  probes: (Probe | null)[] = [];
  readonly pixels: { px: number; py: number; light: number; frames: number; shown: number }[] = [];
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
    for (let py = edge ? EDGE : 22; py < (edge ? 30 : 44); py += 5) for (let px = 26; px < (wide ? 250 : 88); px += 5) this.pixels.push({ px, py, light: 0, frames: 0, shown: 0 });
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
    let from = last[cell] ?? null, borrowed = false;
    if (!from) {
      let best = Infinity;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const x = (cell % cx) + i, y = Math.floor(cell / cx) + j, other = x >= 0 && y >= 0 && x < cx && y < cy ? last[x + y * cx] : null;
        if (!other) continue;
        const off = other.p.map((v, a) => v - p[a]!), d2 = dot(off, off);
        if (d2 < best) (best = d2), (from = other), (borrowed = true);
      }
    }
    // Without a memory the world probes stand in: here, their light is the room's, without the panel.
    const glow = TEXELS.map((_, t) => (from ? from.filtered[t]! : ROOM));
    const chances = TEXELS.map((t) => importance(dot(t.d, WALL_NORMAL), 1, t.solidAngle));
    const wanted = TEXELS.map((t, k) => chances[k]! * guideLuminance(glow[k]!, Math.max(...t.around.map((a) => glow[a]!))));
    const sum = wanted.reduce((a, b) => a + b, 0), faces = TEXELS.map((t) => facing(dot(t.d, WALL_NORMAL)));
    const count = faces.filter(Boolean).length;
    let running = 0;
    const cdf = wanted.map((w, k) => (running += pdf(w, sum, faces[k]!, count, GI_RAY_GUIDE)));
    const seed = cell * 7919 + frame * 104729;
    const found = TEXELS.map(() => ({ light: 0, rays: 0, distance: 1e4 }));
    const rays = this.rays === "every" ? 0 : this.rays;
    if (!rays) everyDirection(p, this.panel, this.along).forEach((all, t) => (found[t] = { ...all, rays: 1 }));
    for (let r = 0; r < rays; r++) {
      const x = stratum(r, rays, hash((seed * 64 + r) >>> 0));
      let t = cdf.findIndex((c) => x < c);
      if (t < 0) t = faces.lastIndexOf(true);
      const u = hash((seed + r * 3 + 1) >>> 0), v = hash((seed + r * 3 + 2) >>> 0);
      const d = [...octDecode((((t % N) + u) / N) * 2 - 1, ((Math.floor(t / N) + v) / N) * 2 - 1, [0, 0, 0])] as unknown as V;
      const hit = leaves(p, d, this.along);
      found[t]!.light += hit.panel ? PANEL.light * this.panel : ROOM;
      found[t]!.rays++;
      found[t]!.distance = Math.min(found[t]!.distance, hit.distance);
    }
    const probe: Probe = { p, raw: [], rays: [], distance: [], filtered: [], now: 0, memory: 0, smoothNow: 0, smoothMemory: 0, own: 0, shown: -1, change: 0, drift: 0, known: 0, light: 0 };
    const change = from?.change ?? 0;
    for (let t = 0; t < 64; t++) {
      const remembered = from ? unpack(from.raw[t]!)[0]! : ROOM, held = from?.rays[t] ?? 0;
      if (found[t]!.rays > 0) {
        const now = found[t]!.light / found[t]!.rays, kept = held > 0 ? texelMemory(held, change, borrowed) : 0;
        if (held > 0 && !borrowed) (probe.now += now * chances[t]!), (probe.memory += remembered * chances[t]!);
        const light = remembered + (now - remembered) * texelShare(kept, found[t]!.rays);
        probe.raw.push(pack(dither([light, light, light], hash(((seed ^ 0x5bd1e995) + t) >>> 0))));
        probe.rays.push(Math.min(Math.round(kept + found[t]!.rays), 16));
        probe.distance.push(found[t]!.distance);
      } else {
        probe.raw.push(held > 0 ? from!.raw[t]! : pack([ROOM, ROOM, ROOM]));
        probe.rays.push(borrowed ? Math.min(held, 4) : held);
        probe.distance.push(from && held > 0 ? from.distance[t]! : 1e4);
      }
    }
    const share = from ? sumShare(change) : 1;
    probe.smoothNow = (from?.smoothNow ?? 0) + (probe.now - (from?.smoothNow ?? 0)) * share;
    probe.smoothMemory = (from?.smoothMemory ?? 0) + (probe.memory - (from?.smoothMemory ?? 0)) * share;
    probe.own = TEXELS.reduce((a, texel, t) => a + unpack(probe.raw[t]!)[0]! * Math.max(dot(texel.d, WALL_NORMAL), 0) * texel.solidAngle, 0);
    if (from && !borrowed) probe.shown = shownLight(from.shown, from.own, from.drift, GI_HISTORY_FRAMES);
    return probe;
  }

  private filter(cell: number): void {
    const [cx, cy] = this.cells;
    const probe = this.probes[cell]!;
    const around: { other: Probe; w: number }[] = [];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const x = (cell % cx) + i, y = Math.floor(cell / cx) + j, other = x >= 0 && y >= 0 && x < cx && y < cy ? this.probes[x + y * cx] : null;
      if (other) around.push({ other, w: planeWeight([...probe.p], [...WALL_NORMAL], [...other.p], DEPTH) });
    }
    const pooled = (now: (q: Probe) => number, memory: (q: Probe) => number, rule: (now: number, memory: number, squares: number[], probes: number) => number) => {
      let a = 0, b = 0, w1 = 0, w2 = 0;
      const squares = [0, 0, 0];
      for (const { other, w } of around) {
        const x = now(other), y = memory(other);
        if (y < 0 || x + y <= 0) continue;
        (a += x * w), (b += y * w), (w1 += w), (w2 += w * w);
        [(x - y) ** 2, (x - y) * y, y * y].forEach((v, k) => (squares[k]! += v * w));
      }
      return w1 > 0 ? rule(a / w1, b / w1, squares.map((v) => v / w1), (w1 * w1) / w2) : 0;
    };
    probe.change = Math.max(pooled((q) => q.now, (q) => q.memory, (a, b, c, d) => lightChange(a, b, c, d, false)), pooled((q) => q.smoothNow, (q) => q.smoothMemory, (a, b, c, d) => lightChange(a, b, c, d, true)));
    probe.drift = pictureChange(probe.change, pooled((q) => q.own, (q) => q.shown, (a, b, c, d) => lightDrift(a, b, c, d, GI_HISTORY_FRAMES)), GI_HISTORY_FRAMES);
    let told = 0, all = 0, light = 0;
    TEXELS.forEach((texel, t) => {
      const cosine = dot(texel.d, WALL_NORMAL), faces = facing(cosine);
      let weight = ownWeight(faces), sum = unpack(probe.raw[t]!)[0]! * weight;
      if (faces) for (const { other, w } of around) {
        if (other === probe) continue;
        const seen = other.p.map((v, a) => v + texel.d[a]! * other.distance[t]! - probe.p[a]!);
        const ww = w * angleWeight(dot(seen, texel.d) / Math.sqrt(dot(seen, seen)));
        (sum += unpack(other.raw[t]!)[0]! * ww), (weight += ww);
      }
      probe.filtered[t] = sum / weight;
      const c = Math.max(cosine, 0) * texel.solidAngle;
      (told += c * knownShare(probe.rays[t]!)), (all += c), (light += (probe.filtered[t]! * c) / Math.PI);
    });
    probe.known = told / all;
    probe.light = light;
  }

  step(): void {
    const [cx, cy] = this.cells;
    const frame = this.frame++, last = this.probes;
    this.probes = Array.from({ length: cx * cy }, (_, cell) => (this.onSurface(cell, frame) ? this.trace(cell, frame, last) : null));
    for (let cell = 0; cell < cx * cy; cell++) if (this.probes[cell]) this.filter(cell);
    for (const s of this.pixels) {
      const { light, known, change } = this.gather(s.px, s.py, frame);
      const kept = historyFrames(s.frames, GI_HISTORY_FRAMES, change), w = historyWeight(kept, GI_HISTORY_FRAMES, known);
      s.light = s.light * w + light * (1 - w);
      s.frames = Math.min(kept + known, GI_HISTORY_FRAMES);
      // What TAA shows of it.
      s.shown = this.frame === 1 ? s.light : s.shown * 0.9 + s.light * 0.1;
    }
  }

  private gather(px: number, py: number, frame: number): { light: number; known: number; change: number } {
    const [jx, jy] = gatherJitter(px + py * 1280, frame, 16) as [number, number];
    const gx = (px + jx - 8) / 16, gy = (py + jy - 8) / 16, bx = Math.floor(gx), by = Math.floor(gy);
    let light = 0, known = 0, change = 0, weight = 0;
    for (let k = 0; k < 4; k++) {
      const probe = this.probes[bx + (k & 1) + (by + (k >> 1)) * this.cells[0]];
      const w = (k & 1 ? gx - bx : 1 - gx + bx) * (k >> 1 ? gy - by : 1 - gy + by);
      if (probe) (light += probe.light * w), (known += probe.known * w), (change += probe.drift * w), (weight += w);
    }
    if (weight <= 0) return { light: ROOM, known: GI_WORLD_PROBE_SAMPLE, change: 0 };
    return { light: light / weight, known: Math.max(known / weight, GI_WORLD_PROBE_SAMPLE), change: change / weight };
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

  for (const rays of [32, 64]) {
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
      // On the kernels before K114 the swing's mean square root was 1.1 levels with either.
      expect(average(runs.map((r) => r.unrest))).toBeLessThan(0.78);
      expect(average(runs.map((r) => r.swing))).toBeLessThan(5);
      expect(Math.abs(average(runs.map((r) => r.mean)) / lit.mean - 1)).toBeLessThan(0.03);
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
    expect(error).toBeLessThan(0.15);
    expect(darkest).toBeGreaterThan(0.88);
  }, 120_000);

  it("follows the panel going out within a quarter of a second, and dimmed to two fifths within half a second", () => {
    for (const [left, checks] of [[0, [[8, 0.4], [16, 0.2], [32, 0.05]]], [0.4, [[16, 0.2], [32, 0.1]]]] as const) {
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
      // Before, 10.5 levels of it were left after 16 frames, 7 apart between one place and another, and 6.5 after 32.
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
      // The most that is left at one place over what is left two cells beside it: 22 levels where the change was found and
      // taken at once, then 16, then 9.
      const steps = walls.map((wall) => {
        const left = wall.pixels.map((s, i) => level(s.light) - after[i]!);
        return Math.max(...left.map((v, i) => (i % across >= two ? Math.abs(v - left[i - two]!) : 0)));
      });
      expect(average(steps), `the steepest step after ${until} frames`).toBeLessThan(most);
    }
  }, 120_000);

  for (const edge of [false, true]) {
    it(`follows a panel that slides past without smudges, ${edge ? "up to the ceiling" : "below its edge"} (K141)`, () => {
      let jumps = 0, frames = 0, worst = 0;
      for (const from of [-1.5, 1.5]) for (const seed of [13, 1567]) {
        const wall = new Wall(32, edge);
        wall.frame = seed;
        wall.along = from;
        wall.run(WARM);
        // A smudge is a pixel that moves apart from those around it. (The light itself moves by up to six levels a frame.)
        const around = wall.pixels.map((a) => wall.pixels.flatMap((b, i) => (Math.abs(b.px - a.px) <= 25 && Math.abs(b.py - a.py) <= 10 ? [i] : [])));
        let before = wall.pixels.map((s) => level(s.light));
        for (let k = 1; k <= 180; k++, frames++) {
          wall.along = from * (1 - k / 90); // a metre a second
          wall.step();
          const now = wall.pixels.map((s) => level(s.light)), moved = now.map((v, i) => v - before[i]!);
          const jump = Math.max(...moved.map((v, i) => Math.abs(v - median(around[i]!.map((other) => moved[other]!)))));
          if (jump > 2) jumps++;
          worst = Math.max(worst, jump);
          before = now;
        }
      }
      // Each took the slide for a change of the light and started patches again from one frame: up to the ceiling a pixel
      // jumped by up to 25 levels, and by more than two in a twentieth of the frames.
      expect(worst).toBeLessThan(4);
      expect(jumps / frames).toBeLessThan(edge ? 0.02 : 0.005);
    }, 120_000);
  }
});
