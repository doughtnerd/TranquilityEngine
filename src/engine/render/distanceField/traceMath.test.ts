// ADR 0784 §3: the trace library's march (`FIELD_TRACE_KSL`, the very KSL the GPU compiles) run in JavaScript over
// clipmaps built the way the merge writes them (`MERGE_RULES`' encoding and caps) from analytic scenes, against an exact
// sphere trace of the same scenes: hits and misses, hit distances within a voxel, shadow rays blocked, open, soft and
// unknown, clipmap hand-over, the valid box, and the coarse mip saving steps.
import { describe, expect, it } from "vitest";
import { MERGE_RULES } from "./mergeRules";
import { FIELD_RAY_EXPAND } from "./traceShader";
import { sdBox, sdSphere } from "./shapes";
import { FIELD_COARSE_SKIP, fieldTraceJs, sampleRepeatTrilinear, TRACE_END, type FieldTraceHost } from "./traceMath";

const rules = MERGE_RULES.js();
const encode = rules.fn("fieldEncode") as (m: number, v: number) => number;
const decode = rules.fn("fieldDecode") as (s: number, v: number) => number;
const byteOf = rules.fn("fieldByte") as (s: number) => number;
const cap = rules.fn("fieldLevelCap") as (v: number) => number;

type Sdf = (x: number, y: number, z: number) => number;

/**
 * The scene: a floor slab (top at y = 0, 10 m thick: ground, thicker than the coarsest voxel), a 2 m box centred at (4, 1, 0), a sphere of radius 1 at (-4, 1, 3),
 * and a wall 0.15 m thick at x = 0 (y 0..3, z -9..-3).
 */
const floor: Sdf = (_x, y) => Math.max(y, -10 - y);
const exact: Sdf = (x, y, z) =>
  Math.min(floor(x, y, z), sdBox([(x - 4) / 2, (y - 1) / 2, z / 2]) * 2, sdSphere([(x + 4) / 2, (y - 1) / 2, (z - 3) / 2]) * 2, Math.max(Math.abs(x) - 0.075, Math.abs(y - 1.5) - 1.5, Math.abs(z + 6) - 3));

interface Clipmaps extends FieldTraceHost {
  /** Shrink clipmap k's valid box to [lo, hi) world metres. */
  validate(k: number, lo: number[], hi: number[]): void;
}

/**
 * Clipmaps of `size`³ around `eye` over `sdf`, each level as the merge writes it: the distance at the voxel's centre,
 * capped at the margin, encoded to a byte, stored toroidally.
 */
function buildClipmaps(sdf: Sdf, eye: number[], size: number, voxel0: number, count = 4, steps = 64, coarseDistance = 1e30): Clipmaps {
  const levels: Uint8Array[][] = [];
  const voxels: number[] = [];
  const valid: { lo: number[]; hi: number[] }[] = [];
  for (let k = 0; k < count; k++) {
    const v = voxel0 * 2 ** k;
    voxels.push(v);
    const brick = 8 * v;
    const origin = [0, 1, 2].map((a) => (Math.floor(eye[a]! / brick) - size / 16) * 8); // voxels, as snapOrigin
    valid.push({ lo: origin.map((o) => o * v), hi: origin.map((o) => (o + size) * v) });
    const mips: Uint8Array[] = [];
    for (let m = 0; m < 3; m++) {
      const n = size >> m, vm = v * 2 ** m;
      const bytes = new Uint8Array(n * n * n);
      const om = origin.map((o) => o >> m);
      for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
          for (let x = 0; x < n; x++) {
            const wx = om[0]! + x, wy = om[1]! + y, wz = om[2]! + z;
            const d = Math.min(sdf((wx + 0.5) * vm, (wy + 0.5) * vm, (wz + 0.5) * vm), cap(v));
            const t = (q: number) => ((q % n) + n) % n;
            bytes[t(wx) + t(wy) * n + t(wz) * n * n] = byteOf(encode(d, vm));
          }
      mips.push(bytes);
    }
    levels.push(mips);
  }
  return {
    clipmapCount: count,
    steps,
    coarseDistance,
    voxel: (k) => voxels[k]!,
    holds(k, x, y, z, margin) {
      const b = valid[k]!, m = margin * voxels[k]!;
      return x >= b.lo[0]! + m && y >= b.lo[1]! + m && z >= b.lo[2]! + m && x <= b.hi[0]! - m && y <= b.hi[1]! - m && z <= b.hi[2]! - m;
    },
    sample(k, level, x, y, z) {
      const vm = voxels[k]! * 2 ** level, n = size >> level;
      return decode(sampleRepeatTrilinear(levels[k]![level]!, n, x / vm, y / vm, z / vm), vm);
    },
    validate(k, lo, hi) {
      valid[k] = { lo, hi };
    },
  };
}

/** The exact sphere trace of `sdf`: the first t where it is under 1e-4, or null by maxT. */
function exactHit(sdf: Sdf, o: number[], d: number[], maxT: number): number | null {
  let t = 0;
  for (let i = 0; i < 10000 && t < maxT; i++) {
    const s = sdf(o[0]! + d[0]! * t, o[1]! + d[1]! * t, o[2]! + d[2]! * t);
    if (s < 1e-4) return t;
    t += s;
  }
  return null;
}

const norm = (v: number[]) => {
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
};

const EYE = [0, 2, 0];
const field = buildClipmaps(exact, EYE, 64, 0.2);
const trace = fieldTraceJs(field);

describe("the field's distance, voxel and normal (ADR 0784 §3)", () => {
  it("reads the distance near a surface within a tenth of a voxel, and the band's edge farther away", () => {
    expect(trace.distance([0, 0.3, 2])).toBeCloseTo(0.3, 1);
    expect(Math.abs(trace.distance([4, 2.5, 0]) - exact(4, 2.5, 0))).toBeLessThan(0.05);
    // 4 voxels of 0.2 m is the band: farther surfaces read as at least that.
    expect(trace.distance([0, 1.6, 2])).toBeCloseTo(0.8, 2);
  });

  it("answers far, with no voxel, outside every clipmap", () => {
    expect(trace.distance([1000, 0, 0])).toBe(1e9);
    expect(trace.voxelSize([1000, 0, 0])).toBe(0);
  });

  it("reads the finest clipmap holding the point", () => {
    expect(trace.voxelSize([0, 1, 0])).toBeCloseTo(0.2);
    expect(trace.voxelSize([10, 1, 0])).toBeCloseTo(0.4);
    expect(trace.voxelSize([20, 1, 0])).toBeCloseTo(0.8);
    expect(trace.voxelSize([40, 1, 0])).toBeCloseTo(1.6);
  });

  it("gives the surface's normal from six taps", () => {
    const up = trace.normal([1, 0.2, 2]);
    expect(up[1]).toBeGreaterThan(0.99);
    const side = trace.normal([5.2, 1, 0]);
    expect(side[0]).toBeGreaterThan(0.95);
    const sphere = trace.normal([-4, 1, 1.7]);
    expect(sphere[2]).toBeLessThan(-0.9);
  });
});

describe("radiance rays against an exact march (ADR 0784 §3)", () => {
  const rays: [number[], number[]][] = [];
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    rays.push([[0, 2, 0], norm([Math.cos(a), -0.35 + 0.3 * Math.sin(i * 1.7), Math.sin(a)])]);
  }
  rays.push([[0, 1, 2], [1, 0, 0]], [[0, 1, 2], [-1, 0, 0.1]], [[0, 0.5, -2], [0, 0, -1]]);

  it("hits between the scene grown and shrunk by a voxel, and mostly within a voxel and a half of the exact hit", () => {
    // A field of voxel v can't resolve a ray clipping less than a voxel of a corner: the trace must hit no earlier than
    // the scene grown by 1.5 v does, and no later than the scene shrunk by v does (plus 1.5 v); a miss only where the
    // shrunk scene misses too. Half a voxel of expand, as reflection rays pass, keeps the sub-voxel wall.
    let hits = 0, tight = 0;
    for (const [o, d] of rays) {
      const want = exactHit(exact, o, d, 40);
      const got = trace.hit(o, d, 40, 0.5);
      const at = (t: number) => o.map((c, a) => c + d[a]! * t);
      const v = Math.max(trace.voxelSize(at(want ?? 0)), trace.voxelSize(at(got.t))) || 1.6;
      const grown = exactHit((x, y, z) => exact(x, y, z) - 1.5 * v, o, d, 40);
      const shrunk = exactHit((x, y, z) => exact(x, y, z) + v, o, d, 40);
      const label = `ray ${d.map((c) => c.toFixed(2))}: ${got.hit ? got.t : "miss"} against ${want}`;
      if (!got.hit) {
        expect(shrunk, label).toBeNull();
        continue;
      }
      expect(grown, label).not.toBeNull();
      expect(got.t, label).toBeGreaterThanOrEqual(grown! - 1e-3);
      if (shrunk !== null) expect(got.t, label).toBeLessThanOrEqual(shrunk + 1.5 * v);
      if (want === null) continue;
      // Without the expand (whose grown surface a grazing ray meets early), the hit is the exact one.
      const bare = trace.hit(o, d, 40, 0);
      // (Not counted: the 0.15 m wall, thinner than a voxel, which only the expand keeps, and hits at the ray's end.)
      const onWall = Math.abs(at(want)[0]!) < 0.2 && at(want)[2]! < -2.9;
      if (onWall || want > 38) continue;
      hits++;
      if (bare.hit && Math.abs(bare.t - want) < 1.5 * v) tight++;

    }
    expect(hits).toBeGreaterThan(30);
    // Two rays clip the box's edges by less than a voxel: the field rounds those off (the sandwich above still holds).
    expect(tight).toBeGreaterThanOrEqual(hits - 2);
  });

  it("doesn't step through a wall thinner than a voxel", () => {
    // The wall is 0.15 m thick (three quarters of a 0.2 m voxel) at x = 0, from z = -9 to -3.
    for (const z of [-4, -5.5, -7]) {
      const got = trace.hit([-3, 1.5, z], [1, 0, 0], 10, 0.5);
      expect(got.hit).toBe(true);
      expect(got.t).toBeGreaterThan(2.6);
      expect(got.t).toBeLessThan(3.1);
    }
  });

  it("hands over from clipmap to clipmap, and leaves the field to the sky", () => {
    const up = trace.hit([0, 1, 0], [0, 1, 0], 500, 0);
    expect(up.hit).toBe(false);
    expect(up.how).toBe(TRACE_END.LEFT);
    // Clipmap 3 spans 102.4 m: the ray leaves it about 50 m up.
    expect(up.t).toBeGreaterThan(40);
    expect(up.t).toBeLessThan(60);
    // A far floor hit, read from a coarse clipmap.
    const far = trace.hit([0, 2, 20], norm([1, -0.05, 0]), 100, 0);
    expect(far.hit).toBe(true);
    expect(Math.abs(far.t - 2 / Math.sin(Math.atan(0.05)))).toBeLessThan(2);
  });

  it("stops at maxT and when the steps run out", () => {
    const short = trace.hit([0, 2, 0], [0, -1, 0], 1, 0);
    expect(short).toMatchObject({ hit: false, how: TRACE_END.STEPS, t: 1 });
    const few = fieldTraceJs({ ...field, steps: 3 }).hit([0, 1, 0], [0, 1, 0], 500, 0);
    expect(few).toMatchObject({ hit: false, how: TRACE_END.STEPS, steps: 3 });
  });

  it("skips empty space on mip 1: fewer steps than the fine band alone would take", () => {
    // Straight up from the floor through 6 m of empty clipmap 0: the fine band alone takes 4 voxels (0.8 m) a step.
    const got = trace.hit([0, 0.5, 2], [0, 1, 0], 6, 0);
    expect(got.hit).toBe(false);
    expect(got.steps).toBeLessThan(6 / 0.8);
    expect(FIELD_COARSE_SKIP).toBeGreaterThan(4);
  });

  it("grows the surface by the expand, from zero at the origin", () => {
    // A ray grazing the floor 0.05 m above it: no hit without expand, a hit with half a voxel of it once far enough.
    const o = [0, 0.05, 2], d = [1, 0, 0];
    expect(trace.hit(o, d, 3, 0).hit).toBe(false);
    const grown = trace.hit(o, d, 3, 0.5);
    expect(grown.hit).toBe(true);
    expect(grown.t).toBeGreaterThan(0.04);
  });
});

describe("shadow rays (ADR 0783 §8 through ADR 0784 §3)", () => {
  it("is blocked through the box and open above it", () => {
    const through = trace.shadow([4, 1, -4], [4, 1, 4], 0, 0.5);
    expect(through).toMatchObject({ blocked: 1, known: true });
    const above = trace.shadow([4, 3, -4], [4, 3, 4], 0, 0.5);
    expect(above).toMatchObject({ blocked: 0, known: true, how: TRACE_END.HIT });
  });

  it("darkens softly with a cone when passing close", () => {
    // 0.4 m above the box's top (y = 2) over 8 m: the cone sees the box.
    const soft = trace.shadow([4, 2.4, -4], [4, 2.4, 4], 0.2, 0);
    expect(soft.known).toBe(true);
    expect(soft.blocked).toBeGreaterThan(0.2);
    expect(soft.blocked).toBeLessThan(1);
    const sharp = trace.shadow([4, 2.4, -4], [4, 2.4, 4], 0, 0);
    expect(sharp.blocked).toBe(0);
  });

  it("isn't blocked by the surface it ends on", () => {
    // From above the floor to a point on it: the expand fades out before the goal.
    const toFloor = trace.shadow([1, 2, 1], [1, 0.01, 1], 0, 0.5);
    expect(toFloor).toMatchObject({ blocked: 0, known: true });
  });

  it("is unknown when it leaves the field, or crosses where no clipmap is valid", () => {
    const out = trace.shadow([0, 2, 0], [0, 300, 0], 0, 0.5);
    expect(out.known).toBe(false);
    expect(out.how).toBe(TRACE_END.LEFT);
    const partial = buildClipmaps(exact, EYE, 64, 0.2, 1);
    partial.validate(0, [-6.4, -6.4, -6.4], [0, 6.4, 6.4]);
    const half = fieldTraceJs(partial);
    expect(half.shadow([-3, 1, 2], [3, 1, 2], 0, 0.5).known).toBe(false);
    expect(half.shadow([-5, 1, 2], [-1, 1, 2], 0, 0.5).known).toBe(true);
  });

  it("goes nowhere for a zero-length ray", () => {
    expect(trace.shadow([1, 1, 1], [1, 1, 1], 0, 0.5)).toMatchObject({ blocked: 0, known: true, steps: 0 });
  });
});

describe("the far lever: only mip 2 past the coarse distance", () => {
  it("still finds a far floor, in fewer steps", () => {
    const far = buildClipmaps(exact, EYE, 64, 0.2, 4, 64, 4);
    const d = norm([1, -0.08, 0.3]);
    const coarse = fieldTraceJs(far).hit([0, 2, 0], d, 80, 0);
    const fine = trace.hit([0, 2, 0], d, 80, 0);
    expect(coarse.hit).toBe(true);
    expect(Math.abs(coarse.t - fine.t)).toBeLessThan(2.5);
    expect(coarse.steps).toBeLessThanOrEqual(fine.steps);
  });
});

describe("a sheet one voxel thick (ADR 0784 §3's radiance expand)", () => {
  // A built-in plane on a voxel boundary (y = 0 at 0.2 m voxels), half a voxel thick each side as the merge writes
  // sheets: the voxel centres either side read exactly zero, which the byte rounds up to just above it.
  const voxel = 0.2;
  const sheet: Sdf = (_x, y) => Math.abs(y) - voxel / 2;
  const field = buildClipmaps(sheet, [0, 1, 0], 64, voxel);
  const js = fieldTraceJs(field);
  const down = [0, -Math.SQRT1_2, Math.SQRT1_2];

  it("reads just above zero on it everywhere", () => {
    for (const y of [-0.1, -0.05, 0, 0.05, 0.1]) expect(js.distance([0.3, y, 0.3])).toBeGreaterThan(0);
  });

  it("is missed by a ray that doesn't expand surfaces, and hit by one that grows them half a voxel", () => {
    expect(js.hit([0, 1, 0], down, 4, 0).hit).toBe(false);
    const hit = js.hit([0, 1, 0], down, 4, FIELD_RAY_EXPAND);
    expect(hit.hit).toBe(true);
    // On the grown surface: the sheet's half voxel plus the expand's, a voxel above y = 0, met at 45°.
    expect(hit.t).toBeCloseTo((1 - voxel) * Math.SQRT2, 1);
  });
});

