// ADR 0784 §4–§5 (T26, T27): the world update's clipmaps and schedule. Lighting voxels nest in the field's bricks and
// share its corners; a 1 / period share of each clipmap's faces relights a frame; every probe traces on a cut, probes
// that enter with a scroll go first, flagged, each once; then a rotation reaches every probe; a steady frame allocates
// nothing.
import { describe, expect, it } from "vitest";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { VOXEL_CLIPMAP, PROBE_CLIPMAP } from "./layout";
import { GI_PARAMS, GI_RELIGHT_BLOCK, GI_SCHEDULE_ENTERED } from "./worldKernels";
import { VOXEL_PERIODS, WorldSchedule } from "./worldSchedule";

const params = () => {
  const f32 = new Float32Array(GI_PARAMS.WORDS);
  return { f32, u32: new Uint32Array(f32.buffer), i32: new Int32Array(f32.buffer) };
};
const options = { fieldSize: 128, voxelsPerBrick: 3, probeGrid: [4, 2, 4] as [number, number, number], probesPerFrame: 16 };
const fieldOrigins = () => {
  const o = new Int32Array(FIELD_CLIPMAPS * 3);
  for (let k = 0; k < FIELD_CLIPMAPS; k++) o.set([-64, -64, -64], k * 3); // the field's corners, field voxels
  return o;
};
const slots = (s: WorldSchedule) => [...s.schedule.subarray(0, s.scheduled)].map((w) => w & ~GI_SCHEDULE_ENTERED);
const entered = (s: WorldSchedule) => [...s.schedule.subarray(0, s.scheduled)].every((w) => (w & GI_SCHEDULE_ENTERED) !== 0);

describe("GI's world schedule (ADR 0784 §4–§5)", () => {
  it("puts each lighting clipmap on its field clipmap's corner, voxels of 8 / m field voxels", () => {
    const s = new WorldSchedule(options);
    const p = params();
    expect(s.voxelSize).toBe(48);
    s.plan([0, 0, 0], true, 0, fieldOrigins(), p);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const at = GI_PARAMS.VOXEL_CLIPMAPS + k * VOXEL_CLIPMAP.WORDS;
      expect(p.f32[at + VOXEL_CLIPMAP.VOXEL]).toBeCloseTo((s.fieldVoxel(k) * 8) / 3);
      expect(p.i32[at + VOXEL_CLIPMAP.ORIGIN_VOXEL]).toBe(-24); // -64 field voxels = -8 bricks = -24 lighting voxels
      expect(p.f32[at + VOXEL_CLIPMAP.ORIGIN]).toBeCloseTo(-64 * s.fieldVoxel(k));
      expect(p.u32[at + VOXEL_CLIPMAP.PERIOD]).toBe(VOXEL_PERIODS[k]);
    }
    // Before the field's first merge the clipmaps aren't valid and no face relights.
    s.plan([0, 0, 0], false, 1, null, p);
    expect(s.faceTotal).toBe(0);
  });

  it("relights every face once over each clipmap's period, in blocks of neighbouring faces (ADR 0802)", () => {
    const s = new WorldSchedule(options);
    const p = params();
    const faces = 6 * 48 ** 3;
    let lit = 0;
    for (let frame = 0; frame < 32; frame++) {
      s.plan([0, 0, 0], false, frame, fieldOrigins(), p);
      lit += s.faceTotal;
      expect(p.u32[GI_PARAMS.FACE_FIRST + 1]).toBe(Math.ceil((faces / GI_RELIGHT_BLOCK - (frame % 4)) / 4) * GI_RELIGHT_BLOCK);
    }
    expect(lit).toBe(faces * (8 + 4 + 2 + 1));
  });

  it("traces every probe after a cut, entered first and flagged, then rotates through them all", () => {
    const s = new WorldSchedule(options);
    const p = params();
    expect(s.probeTotal).toBe(4 * 32);
    const seen = new Set<number>();
    for (let frame = 0; frame < 8; frame++) {
      s.plan([0, 0, 0], frame === 0, frame, fieldOrigins(), p);
      if (frame < 8) expect(entered(s)).toBe(true);
      for (const x of slots(s)) seen.add(x);
    }
    expect(seen.size).toBe(128);
    s.plan([0, 0, 0], false, 8, fieldOrigins(), p);
    expect(entered(s)).toBe(false);
    expect(slots(s)).toEqual([...Array(16).keys()]);
    s.plan([0, 0, 0], false, 9, fieldOrigins(), p);
    expect(slots(s)).toEqual([...Array(16).keys()].map((i) => i + 16));
  });

  it("lists the probes a scroll brings in, each once, before the rotation", () => {
    const s = new WorldSchedule(options);
    const p = params();
    for (let frame = 0; frame < 9; frame++) s.plan([0, 0, 0], frame === 0, frame, fieldOrigins(), p);
    const spacing = s.probeSpacing[0]!;
    const before = p.i32[GI_PARAMS.PROBE_CLIPMAPS + PROBE_CLIPMAP.ORIGIN_PROBE]!;
    // One spacing along x and z at once: clipmap 0 brings in a slab of 2 × 4 along x and one of 4 × 2 along z (the
    // corner column in both, listed once): 8 + 8 − 2 = 14 probes.
    s.plan([spacing, 0, spacing], false, 9, fieldOrigins(), p);
    expect(p.i32[GI_PARAMS.PROBE_CLIPMAPS + PROBE_CLIPMAP.ORIGIN_PROBE]).toBe(before + 1);
    expect(entered(s)).toBe(true);
    expect(s.scrolled).toBe(true);
    const got = slots(s);
    expect(new Set(got).size).toBe(got.length);
    expect(got.every((x) => x < 32)).toBe(true); // clipmap 0 only: the others' spacing is larger
    expect(got).toHaveLength(14);
  });
});

describe("a render origin rebase (ADR 0786 §3.2, T17)", () => {
  const settle = (grid: [number, number, number]) => {
    const s = new WorldSchedule({ ...options, probeGrid: grid });
    const p = params();
    s.plan([600, 3, -200], true, 0, fieldOrigins(), p);
    for (let i = 0; i < 8 && entered(s); i++) s.plan([600, 3, -200], false, i + 1, fieldOrigins(), p);
    return { s, p };
  };

  it("moves the probe clipmaps' integer origins with the space, keeping every probe in its slot", () => {
    const { s, p } = settle([4, 2, 4]);
    const before = Array.from(s.probeOrigins);
    const version = s.version;
    s.rebase(1024, 0, -1024);
    s.plan([600 - 1024, 3, -200 + 1024], false, 20, fieldOrigins(), p);
    expect(entered(s) && s.scheduled > 0 ? slots(s) : []).toEqual([]);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const n = Math.round(1024 / s.probeSpacing[k]!);
      expect(Array.from(s.probeOrigins.subarray(k * 3, k * 3 + 3))).toEqual([before[k * 3]! - n, before[k * 3 + 1]!, before[k * 3 + 2]! + n]);
      const at = GI_PARAMS.PROBE_CLIPMAPS + k * PROBE_CLIPMAP.WORDS;
      expect(p.i32[at + PROBE_CLIPMAP.ORIGIN_PROBE]).toBe(before[k * 3]! - n);
    }
    expect(s.scrolled).toBe(true); // the probe volumes' boxes move
    expect(s.version).toBeGreaterThan(version);
  });

  it("re-traces a clipmap whose grid doesn't divide the move", () => {
    const { s, p } = settle([3, 2, 3]);
    s.rebase(1024, 0, 0);
    s.plan([600 - 1024, 3, -200], false, 20, fieldOrigins(), p);
    expect(entered(s)).toBe(true);
    expect(s.scheduled).toBe(16); // probesPerFrame, the first of every clipmap's 18 probes
  });
});
