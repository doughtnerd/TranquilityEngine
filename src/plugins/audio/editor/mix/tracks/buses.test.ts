// ADR 0171/0172 (Pf3c; api-and-models §7): the bus level lanes and the bus gain factors line, over a recorded capture whose
// STATUS blocks carry bus peaks and whose keyframes carry bus rows (a duck on Music from the third keyframe; a bus,
// slot 3 "Ambience", tombstoned from the third keyframe and, in one capture, recycled as "Recycled" by a NAMES record).
import { describe, expect, it } from "vitest";
import type { KeyframeBus } from "../../../runtime/capture/keyframeCodec";
import { assembleCapture, type CaptureRecordInit } from "../../../runtime/capture/assemble";
import { RecordType } from "../../../runtime/capture/format";
import { SAMPLE_HEADER, SAMPLE_META, SAMPLE_RATE, statusBytesWith } from "../../../runtime/capture/testSupport";
import { CaptureSource } from "../profilerSource";
import { captureNames } from "../../../runtime/capture/reader";
import { BLOCKS, FRAMES, KEYFRAME_FRAMES, inProcessWorker } from "../voiceSceneSupport";
import { busTracks } from "./buses";
import type { ProfileSource } from "../profilerSource";
import type { TrackContext } from "./types";

const BUS_LEVEL_TRACK_ID = "buses.level";
const BUS_GAIN_TRACK_ID = "buses.gain";
/** The finest grid step the tracks sample at, seconds. */
const GRID_BASE_S = 0.5;

const TOMBSTONE = 1 << 4;
const metered = 1 << 5;

/** Bus rows at keyframe `k` (0..3): Master at unity, Music authored 0.5 and (from k = 2) duck 0.8, SFX at unity, slot 3 live then tombstoned. */
function busRows(k: number): KeyframeBus[] {
  const unity = Array.from({ length: 10 }, () => 1);
  const row = (slot: number, flags: number, over: Partial<KeyframeBus> = {}): KeyframeBus => ({ slot, gen: 2, flags, lanes: unity, duck: 1, automation: 1, ...over });
  const musicLanes = [...unity];
  musicLanes[0] = 0.5;
  musicLanes[1] = 0.5;
  const dead = [...unity];
  dead[8] = 0;
  dead[9] = 0;
  return [
    row(0, metered),
    row(1, 0, { lanes: musicLanes, duck: k >= 2 ? 0.8 : 1 }),
    row(2, 0),
    k >= 2 ? row(3, TOMBSTONE, { lanes: dead }) : row(3, 0),
  ];
}

/** Peaks of block `i` by slot: Master steady (0.5, 0.25), Music rising on the left, SFX silent, slot 3 quiet until its tombstone. */
function peaksAt(i: number, frame: number): { l: number; r: number }[] {
  return [{ l: 0.5, r: 0.25 }, { l: i / BLOCKS, r: 0.1 }, { l: 0, r: 0 }, { l: frame < KEYFRAME_FRAMES[2]! ? 0.2 : 0, r: 0 }];
}

/** The frame the "Recycled" NAMES record lands at when a capture recycles slot 3 (3.25 s, between two grid points). */
const RECYCLE_FRAME = Math.round(3.25 * SAMPLE_RATE);

function records(recycle = false): CaptureRecordInit[] {
  const out: CaptureRecordInit[] = [];
  let seq = 0;
  out.push({ seq: ++seq, type: RecordType.EPOCH, epoch: 0, frame: 0, payload: { reason: 0, sampleRate: SAMPLE_RATE, limiterLatencyFrames: 64, outputLatencyFrames: 480, timeOffset: 0, perfMs: 1000 } });
  for (let i = 1; i <= BLOCKS; i++) {
    const frame = i * FRAMES;
    const k = KEYFRAME_FRAMES.indexOf(frame);
    if (k >= 0) {
      out.push({
        seq: ++seq, type: RecordType.KEYFRAME, epoch: 0, frame,
        payload: { voices: [], buses: busRows(k), metered: [], events: [], music: [], mix: { slotTableVersion: 1, monitorActive: 0, loudnessPausedMask: 0, targetIndex: 0, snapshotName: 0, masterVolume: 1, hiddenMute: 0 } },
      });
    }
    if (recycle && frame >= RECYCLE_FRAME && frame - FRAMES < RECYCLE_FRAME) out.push({ seq: ++seq, type: RecordType.NAMES, epoch: 0, frame, payload: { table: 1, id: 3, name: "Recycled" } });
    out.push({ seq: ++seq, type: RecordType.STATUS, epoch: 0, frame, payload: statusBytesWith({ currentFrame: frame, peaks: peaksAt(i, frame) }) });
  }
  return out;
}

const NAMES = { buses: { 0: "Master", 1: "Music", 2: "SFX", 3: "Ambience" } };

async function open(names: Record<number, string> = NAMES.buses, recycle = false) {
  const meta = { ...SAMPLE_META, audio: { buses: [{ name: "Master" }, { name: "Music" }, { name: "SFX" }, { name: "Ambience" }] }, names: { ...SAMPLE_META.names, buses: names } };
  const source = await CaptureSource.openFile(assembleCapture(SAMPLE_HEADER, meta, records(recycle), { index: true }).slice().buffer, { worker: inProcessWorker() });
  const ctx: TrackContext = { source };
  const [level, gain] = busTracks(ctx);
  await level!.refresh();
  await gain!.refresh();
  return { source, ctx, level: level!, gain: gain! };
}

/** The meter's scale, written out here: -60 dB is empty, 0 dB full. */
const fill = (peak: number): number => (peak > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(peak) + 60) / 60)) : 0);

/** The STATUS block in force at grid time `t`, as the index of `peaksAt` (block i is at frame i * 768). */
const blockAt = (t: number): number => Math.floor((t * SAMPLE_RATE) / FRAMES);

describe("the bus level lanes", () => {
  it("has a line per bus, each sample the meter scale of the STATUS peak in force", async () => {
    const { source, level } = await open();
    expect(level.track).toMatchObject({ id: BUS_LEVEL_TRACK_ID, kind: "lanes" });
    const lines = level.data()!.lines!;
    expect(lines).toHaveLength(4); // Master, Music, SFX (named, silent) and slot 3 (loud until its tombstone)
    // The grid starts at 0, before the first STATUS (nothing measured there: no sample, never a 0).
    const times = Array.from(lines[0]!.times as ArrayLike<number>);
    expect(times[0]).toBe(GRID_BASE_S);
    expect(times.at(-1)).toBeLessThanOrEqual(source.duration);
    for (const [j, t] of times.entries()) {
      const i = blockAt(t);
      const p = peaksAt(i, i * FRAMES);
      for (let slot = 0; slot < 4; slot++) {
        // the wire carries f32 peaks
        expect(lines[slot]!.values[j]!, `slot ${slot} at ${t}`).toBeCloseTo(fill(Math.max(p[slot]!.l, p[slot]!.r)), 5);
      }
    }
    expect(Array.from(lines[2]!.values as ArrayLike<number>).every((v) => v === 0)).toBe(true);
    expect(lines[1]!.values[times.length - 1]!).toBeGreaterThan(lines[1]!.values[0]!);
    source.close();
  });

  it("names every bus's peak in dB in the tooltip, a tombstone by its last name", async () => {
    const { source, level } = await open();
    const early = level.tooltipAt!(1.2)!.split("\n");
    expect(early).toEqual([
      "Master: peak −6.0 dB", `Music: peak ${(20 * Math.log10(blockAt(1) / BLOCKS > 0.1 ? blockAt(1) / BLOCKS : 0.1)).toFixed(1).replace("-", "−")} dB`,
      "SFX: peak −∞ dB", "Ambience: peak −14.0 dB",
    ]);
    const late = level.tooltipAt!(3.2)!.split("\n");
    expect(late[3]).toBe("Ambience: peak −∞ dB");
    expect(level.tooltipAt!(0.1)).toBeNull();
    source.close();
  });
});

describe("the bus gain factors", () => {
  it("draws each bus's effective gain from the keyframe in force", async () => {
    const { source, gain } = await open();
    expect(gain.track).toMatchObject({ id: BUS_GAIN_TRACK_ID, kind: "line" });
    const lines = gain.data()!.lines!;
    expect(lines).toHaveLength(4);
    const times = Array.from(lines[1]!.times as ArrayLike<number>);
    expect(times[0]).toBe(GRID_BASE_S); // before the first keyframe at 0.016 s there is none
    const music = Array.from(lines[1]!.values as ArrayLike<number>);
    // authored 0.5 throughout; the duck of 0.8 from the third keyframe (2.016 s): 0.5 before, 0.4 after
    expect(music[times.indexOf(2)]).toBeCloseTo(0.5, 6);
    expect(music[times.indexOf(2.5)]).toBeCloseTo(0.4, 6);
    expect(Array.from(lines[0]!.values as ArrayLike<number>).every((v) => v === 1)).toBe(true);
    // the tombstone's product is 0 (its dip lane)
    expect(lines[3]!.values[times.indexOf(3)]!).toBe(0);
    expect(lines[3]!.values[times.indexOf(1)]!).toBe(1);
    source.close();
  });

  it("lists the lanes off unity and the product in the tooltip", async () => {
    const { source, gain } = await open();
    const rows = gain.tooltipAt!(3.2)!.split("\n");
    expect(rows[0]).toBe("Master: product 1.000 (0.0 dB), every lane at unity");
    expect(rows[1]).toBe("Music: product 0.400 (−8.0 dB) = authored −6.0 dB x duck −1.9 dB");
    expect(rows[2]).toBe("SFX: product 1.000 (0.0 dB), every lane at unity");
    expect(rows[3]).toBe("Ambience (removed): product 0.000 (−∞ dB) = dip −∞ dB");
    expect(gain.tooltipAt!(1.2)!.split("\n")[1]).toBe("Music: product 0.500 (−6.0 dB) = authored −6.0 dB");
    expect(gain.tooltipAt!(0.1)).toBeNull();
    source.close();
  });

});

describe("naming (ADR 0260: the capture's name of the slot at the instant)", () => {
  it("names a tombstone by its last name until the slot is recycled, and the recycled slot by its new name after", async () => {
    const { source, level, gain } = await open(NAMES.buses, true);
    expect(gain.tooltipAt!(3.2)!).toContain("Ambience (removed)");
    expect(level.tooltipAt!(3.2)!).toContain("Ambience: peak");
    const late = source.duration - 0.01;
    expect(late).toBeGreaterThan(3.5); // the grid point at 3.5 s is after the recycle
    expect(level.tooltipAt!(late)!).toContain("Recycled: peak");
    expect(captureNames(source.summary).bus(3)).toBe("Recycled");
    source.close();
  });

  it("an unnamed slot reads as \"bus\" and its number", async () => {
    const { source, level } = await open({ 0: "Master", 1: "Music", 2: "SFX" });
    expect(level.tooltipAt!(1.2)!.split("\n")[3]).toBe("bus 3: peak −14.0 dB");
    source.close();
  });
});

describe("the sampler", () => {
  it("doubles the grid step while the capture would need more than 512 samples", async () => {
    /** The seeks the tracks make over a capture of `duration` seconds with nothing in it. */
    const seeksFor = async (duration: number): Promise<number> => {
      let seeks = 0;
      const source = { duration, startSeconds: 0, summary: { meta: { audio: null } }, seek: async () => (seeks++, { status: null, keyframe: null, keyframeSeq: 0 }) } as unknown as ProfileSource;
      const [level, gain] = busTracks({ source });
      await Promise.all([level!.refresh(), gain!.refresh()]);
      return seeks;
    };
    expect(await seeksFor(10)).toBe(21); // every 0.5 s
    expect(await seeksFor(255.5)).toBe(512); // still every 0.5 s: 512 points fit
    expect(await seeksFor(256)).toBe(257); // every 1 s
    expect(await seeksFor(600)).toBe(301); // every 2 s
  });

  it("seeks each grid point once for both tracks: a second refresh does no work", async () => {
    const { source, ctx } = await open();
    let seeks = 0;
    const real = source.seek.bind(source);
    source.seek = (t) => {
      seeks++;
      return real(t);
    };
    const [level, gain] = busTracks(ctx);
    await Promise.all([level!.refresh(), gain!.refresh()]);
    const first = seeks;
    expect(first).toBe(Math.floor(source.duration / GRID_BASE_S) + 1);
    await Promise.all([level!.refresh(), gain!.refresh()]);
    expect(seeks).toBe(first);
    expect(level!.data()!.lines![0]!.times).toHaveLength(first - 1); // the point at 0 is before the first STATUS
    source.close();
  });

  it("has no data for a capture without a STATUS or a keyframe", async () => {
    const bytes = assembleCapture(SAMPLE_HEADER, SAMPLE_META, [{ seq: 1, type: RecordType.EPOCH, epoch: 0, frame: 0, payload: { reason: 0, sampleRate: SAMPLE_RATE, limiterLatencyFrames: 64, outputLatencyFrames: 480, timeOffset: 0, perfMs: 1000 } }], { index: true });
    const source = await CaptureSource.openFile(bytes.slice().buffer, { worker: inProcessWorker() });
    const mods = busTracks({ source });
    for (const m of mods) {
      await m.refresh();
      expect(m.data()).toBeUndefined();
      expect(m.tooltipAt!(0)).toBeNull();
    }
    source.close();
  });
});
