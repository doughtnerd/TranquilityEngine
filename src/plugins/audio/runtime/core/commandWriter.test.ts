// A1.4 (lead): the command writer (api-and-models §4.2).
import { describe, expect, it } from "vitest";
import {
  ASAP,
  BATCH_MAX_BYTES,
  Kind,
  Op,
  PLAY_FLAGS_MIXED,
  readBatchHeader,
  readEnvelope,
  readFade,
  readPlay,
  readAutomate,
  readGen,
  AUTO_TARGET_GEN,
  AUTO_TARGET_LOG,
  GEN_CLIP_ID_FIRST,
  GEN_KIND_OSCILLATOR,
  readBusAutomate,
  readCurves,
  readParam,
  readRecordHead,
  readSetLoop,
  readStop,
  SET_LOOP_FLAGS_LOOPING,
  type Play,
} from "../wire.generated";
import { createBatchPool, type BufferPool } from "./bufferPool";
import {
  AUTOMATION_GLOBAL,
  GEN_MASK_ALL,
  generatorTarget,
  CommandWriter,
  type AutomationBinding,
  type BatchPort,
  type PlayArgs,
} from "./commandWriter";
import { CORE_CURVE_KEYS } from "./curvesRecord";
import { VoiceState, VoiceTable } from "./voiceTable";

/** The writer's staging area: four full batches. */
const STAGING_BYTES = 4 * BATCH_MAX_BYTES;

function rig(sampleRate = 48_000) {
  const pool: BufferPool = createBatchPool();
  const posted: ArrayBuffer[] = [];
  let seq = 100;
  const port: BatchPort = {
    batchPool: pool,
    nextSeq: () => seq++,
    post: (b) => posted.push(b),
  };
  return { writer: new CommandWriter(port, sampleRate), pool, posted };
}

const play = (voiceId: number): PlayArgs => ({ voiceId, clip: 7, bus: 1, flags: PLAY_FLAGS_MIXED, group: 0, gain: 0.5, pitch: 1, dirX: 0, dirY: 0, dirZ: -1, lpHz: 24000, score: 1, startOffsetFrames: 0 });

/** The records of one posted batch, in order. */
function records(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const env = readEnvelope(view, 0);
  const header = readBatchHeader(view, 0);
  const out: { op: number; voiceId: number; frameOffset: number; off: number }[] = [];
  let off = 32;
  for (let i = 0; i < header.count; i++) {
    const head = readRecordHead(view, off);
    out.push({ op: head.opcode, voiceId: head.voiceId, frameOffset: head.frameOffset, off });
    off += head.words * 4;
  }
  expect(off).toBe(16 + env.bodyBytes);
  return { env, header, records: out, view };
}

describe("CommandWriter (§4.2)", () => {
  it("records round-trip through the generated readers, asap records keep the 0xFFFFFFFF sentinel", () => {
    const { writer, posted } = rig();
    writer.play(play(5));
    writer.stop(5, 0.5);
    writer.fade(5, 0.25, 1);
    expect(writer.flush(1000)).toBe(1);
    const b = records(posted[0]!);
    expect(b.env.kind).toBe(Kind.BATCH);
    expect(b.header.count).toBe(3);
    expect(b.header.firstFrame).toBe(1000);
    expect(b.records.map((r) => r.op)).toEqual([Op.PLAY, Op.STOP, Op.FADE]);
    expect(b.records.every((r) => r.frameOffset === ASAP)).toBe(true);
    const p: Play = readPlay(b.view, b.records[0]!.off);
    expect(p).toMatchObject({ voiceId: 5, clip: 7, bus: 1, gain: 0.5, pitch: 1, dirZ: -1, lpHz: 24000 });
    expect(readStop(b.view, b.records[1]!.off).fadeFrames).toBe(24_000);
    const f = readFade(b.view, b.records[2]!.off);
    expect(f.target).toBeCloseTo(0.25);
    expect(f.frames).toBe(48_000);
  });

  it("a stamped record's frameOffset is its frame minus firstFrame; the header's firstFrame is the earliest stamp", () => {
    const { writer, posted } = rig();
    writer.play(play(1), 5_000);
    writer.play(play(2), 4_000);
    writer.flush(10_000);
    const b = records(posted[0]!);
    expect(b.header.firstFrame).toBe(4_000);
    expect(b.records.map((r) => [r.voiceId, r.frameOffset])).toEqual([
      [2, 0],
      [1, 1_000],
    ]);
  });

  it("the header's firstFrame is the earliest stamp even when it is later than the estimate", () => {
    const { writer, posted } = rig();
    writer.play(play(1), 12_000);
    writer.play(play(2));
    writer.flush(10_000);
    const b = records(posted[0]!);
    expect(b.header.firstFrame).toBe(12_000);
    // Asap first (stable), then the stamp.
    expect(b.records.map((r) => [r.voiceId, r.frameOffset])).toEqual([
      [2, ASAP],
      [1, 0],
    ]);
  });

  it("records are stable-sorted by frame", () => {
    const { writer, posted } = rig();
    for (const [id, at] of [
      [1, 300],
      [2, 100],
      [3, 100],
      [4, 200],
    ] as const)
      writer.play(play(id), at);
    writer.flush(1_000);
    expect(records(posted[0]!).records.map((r) => r.voiceId)).toEqual([2, 3, 4, 1]);
  });

  it("a full batch carries the excess into the next batch with absolute frames preserved", () => {
    const { writer, posted, pool } = rig();
    const per = Math.floor((BATCH_MAX_BYTES - 32) / 56);
    const n = per + 10;
    for (let i = 0; i < n; i++) writer.play(play(i + 1), 50_000 + i);
    expect(writer.flush(0)).toBe(2);
    const a = records(posted[0]!);
    const b = records(posted[1]!);
    expect(a.records).toHaveLength(per);
    expect(b.records).toHaveLength(10);
    expect(a.header.firstFrame).toBe(50_000);
    expect(b.header.firstFrame).toBe(50_000 + per);
    expect(b.records[0]!.frameOffset).toBe(0);
    expect(b.records.map((r) => r.voiceId)).toEqual(Array.from({ length: 10 }, (_, i) => per + i + 1));
    expect(writer.stats.carried).toBeGreaterThan(0);
    expect(pool.available).toBe(2);
  });

  it("a batch never exceeds 64 KB", () => {
    const { writer, posted } = rig();
    for (let i = 0; i < 2_000; i++) writer.play(play(i + 1));
    writer.flush(0);
    expect(posted.length).toBeGreaterThan(1);
    for (const b of posted) expect(b.byteLength).toBeLessThanOrEqual(BATCH_MAX_BYTES);
  });

  it("an empty pool posts nothing and keeps everything staged", () => {
    const { writer, posted, pool } = rig();
    const held: ArrayBuffer[] = [];
    for (let b = pool.acquire(); b; b = pool.acquire()) held.push(b);
    writer.play(play(1));
    writer.play(play(2), 9_000);
    expect(writer.flush(100)).toBe(0);
    expect(writer.pending).toBe(2);
    expect(writer.stats.poolEmpty).toBe(1);
    pool.release(held[0]!);
    expect(writer.flush(200)).toBe(1);
    expect(writer.pending).toBe(0);
    const b = records(posted[0]!);
    expect(b.records.map((r) => r.voiceId)).toEqual([1, 2]);
    expect(b.header.firstFrame).toBe(9_000);
    expect(b.records[1]!.frameOffset).toBe(0);
  });

  it("pool exhaustion mid-flush leaves the unsent records staged in order with their frames", () => {
    const { writer, posted, pool } = rig();
    const per = Math.floor((BATCH_MAX_BYTES - 32) / 56);
    const held: ArrayBuffer[] = [];
    for (let i = 0; i < 3; i++) held.push(pool.acquire()!); // one buffer left
    for (let i = 0; i < per + 3; i++) writer.play(play(i + 1), 1_000 + i);
    expect(writer.flush(0)).toBe(1);
    expect(writer.pending).toBe(3);
    pool.release(held[0]!);
    expect(writer.flush(0)).toBe(1);
    const b = records(posted[1]!);
    expect(b.records.map((r) => r.voiceId)).toEqual([per + 1, per + 2, per + 3]);
    expect(b.header.firstFrame).toBe(1_000 + per);
  });

  it("a full staging area drops the newest and the next batch carries the overflow flag", () => {
    const { writer, posted } = rig();
    const fit = Math.floor(STAGING_BYTES / 56);
    for (let i = 0; i < fit + 5; i++) writer.play(play(i + 1));
    expect(writer.stats.dropped).toBe(5);
    expect(writer.pending).toBe(fit);
    writer.flush(0);
    const first = posted[0]!;
    expect(readBatchHeader(new DataView(first), 0).flags & 1).toBe(1);
    expect(readBatchHeader(new DataView(posted[1]!), 0).flags & 1).toBe(0);
  });

  it("drainCommands writes STOP and FADE with seconds converted to frames", () => {
    const { writer, posted } = rig(44_100);
    const table = new VoiceTable(4);
    const id = table.allocate(0, 1, 0, VoiceState.PLAYING);
    table.requestFade(id, 0.5, 2);
    table.requestStop(id, 0.1);
    table.drainCommands(writer);
    writer.flush(0);
    const b = records(posted[0]!);
    expect(b.records.map((r) => r.op)).toEqual([Op.FADE, Op.STOP]);
    expect(readFade(b.view, b.records[0]!.off).frames).toBe(88_200);
    expect(readStop(b.view, b.records[1]!.off).fadeFrames).toBe(4_410);
    expect(b.records[0]!.voiceId).toBe(id);
  });

  it("envelope seq comes from the port and bodyBytes matches", () => {
    const { writer, posted } = rig();
    writer.reset(false);
    writer.master(0.5, true, 100);
    writer.flush(0);
    writer.setPaused(1, true);
    writer.flush(0);
    expect(readEnvelope(new DataView(posted[0]!), 0).seq).toBe(100);
    expect(readEnvelope(new DataView(posted[1]!), 0).seq).toBe(101);
    expect(records(posted[0]!).records.map((r) => r.op)).toEqual([Op.RESET, Op.MASTER]);
  });

  it("steady-state flushes recycle the pool and don't grow anything", () => {
    const { writer, posted, pool } = rig();
    for (let round = 0; round < 50; round++) {
      writer.play(play(round + 1));
      writer.flush(round);
      pool.release(posted[round]!);
    }
    expect(pool.available).toBe(4);
    expect(writer.stats.batches).toBe(50);
    expect(writer.pending).toBe(0);
  });
});

describe("CommandWriter automation records (ADR 0158 E2)", () => {
  it("setLoop writes a stamped SET_LOOP; a release clears the looping bit", () => {
    const { writer, posted } = rig();
    writer.play(play(5), 2000);
    writer.setLoop(5, 2000, 4800, 9600, true);
    writer.setLoop(5, 2100, 0, 0, false);
    writer.flush(1000);
    const b = records(posted[0]!);
    expect(b.records.map((r) => r.op)).toEqual([Op.PLAY, Op.SET_LOOP, Op.SET_LOOP]);
    expect(b.header.firstFrame).toBe(2000);
    const loop = readSetLoop(b.view, b.records[1]!.off);
    expect(loop).toMatchObject({ voiceId: 5, frameOffset: 0, loopStartFrame: 4800, loopEndFrame: 9600, flags: SET_LOOP_FLAGS_LOOPING });
    expect(readSetLoop(b.view, b.records[2]!.off)).toMatchObject({ frameOffset: 100, flags: 0 });
  });

  it("automate stays after its stamped PLAY and keeps at most 8 bindings; an empty list clears", () => {
    const { writer, posted } = rig();
    const binding: AutomationBinding = { param: AUTOMATION_GLOBAL | 3, curve: 7, target: 2 /* lowpass */, offset: 0 };
    writer.play(play(9), 500);
    writer.automate(9, 500, [binding, { param: 1, curve: 8, target: 0 /* volume */, offset: 0 }]);
    writer.automate(9, 500, Array.from({ length: 12 }, () => binding));
    writer.automate(9, undefined, []);
    writer.flush(400);
    const b = records(posted[0]!);
    expect(b.records.map((r) => r.op)).toEqual([Op.AUTOMATE, Op.PLAY, Op.AUTOMATE, Op.AUTOMATE]);
    expect(readAutomate(b.view, b.records[0]!.off).bindings).toEqual([]);
    const a = readAutomate(b.view, b.records[2]!.off);
    expect(a.voiceId).toBe(9);
    expect(a.bindings).toEqual([binding, { param: 1, curve: 8, target: 0, offset: 0 }]);
    expect(readAutomate(b.view, b.records[3]!.off).bindings).toHaveLength(8) /* the core's bindings per voice */;
  });

  it("route stamped as its PLAY stays after it (an asap route goes ahead of a stamped PLAY, which would clear it)", () => {
    const { writer, posted } = rig();
    writer.play(play(9), 500);
    writer.route(9, 2, 500);
    writer.play(play(10), 600);
    writer.route(10, 3);
    writer.flush(400);
    const b = records(posted[0]!);
    expect(b.records.map((r) => [r.op, r.voiceId])).toEqual([[Op.ROUTE, 10], [Op.PLAY, 9], [Op.ROUTE, 9], [Op.PLAY, 10]]);
    expect(b.records[2]!.frameOffset).toBe(b.records[1]!.frameOffset);
  });

  it("param writes PARAM asap; a bad seek jumps", () => {
    const { writer, posted } = rig();
    writer.param(3, 1, 0.5, 2);
    writer.param(0, 63, 1, Number.NaN);
    writer.flush(0);
    const b = records(posted[0]!);
    expect(readParam(b.view, b.records[0]!.off)).toEqual({ voiceId: 0, frameOffset: ASAP, group: 3, slot: 1, value: 0.5, seekPerSecond: 2 });
    expect(readParam(b.view, b.records[1]!.off)).toMatchObject({ group: 0, slot: 63, value: 1, seekPerSecond: 0 });
  });

  it("curves writes the engine's curves with their interp codes, split into records that fit a batch", () => {
    const { writer, posted } = rig();
    writer.curves(10, [
      [[0, 0], [1, 1, "smooth"]],
      [[0.5, 0.25, "step"], [2, 3, "easeOut"], [3, 3, "easeIn"]],
      [],
      [[0, 1, "bezier", { in: [0, 0], out: [0.25, -0.5] }], [1, 0, "bezier", { in: [-0.5, 0.125], out: [0, 0], free: true }]],
    ]);
    writer.flush(0);
    const b = records(posted[0]!);
    const c = readCurves(b.view, b.records[0]!.off);
    expect(c.firstCurve).toBe(10);
    expect(c.curves.map((x) => x.keys.map((k) => [k.x, k.y, k.interp]))).toEqual([
      [[0, 0, 0], [1, 1, 2]],
      [[0.5, 0.25, 1], [2, 3, 4], [3, 3, 3]],
      [],
      [[0, 1, 5], [1, 0, 5]],
    ]);
    // ADR 0346: a Bézier key carries its handles; other keys carry zeros.
    expect(c.curves[3]!.keys.map((k) => [k.inDx, k.inDy, k.outDx, k.outDy])).toEqual([[0, 0, 0.25, -0.5], [-0.5, 0.125, 0, 0]]);
    expect(c.curves[1]!.keys.every((k) => k.inDx === 0 && k.inDy === 0 && k.outDx === 0 && k.outDy === 0)).toBe(true);
    // 128 curves of 70 keys (≈ 230 KB): 64 keys each are sent, over several records with consecutive ids.
    const big = rig();
    const long = Array.from({ length: CORE_CURVE_KEYS + 6 }, (_, i) => [i, i] as const);
    big.writer.curves(0, Array.from({ length: 1024 / 8 }, () => long));
    big.writer.flush(0);
    let next = 0;
    for (const buffer of big.posted) {
      const r = records(buffer);
      for (const rec of r.records) {
        const cc = readCurves(r.view, rec.off);
        expect(cc.firstCurve).toBe(next);
        expect(cc.curves.every((x) => x.keys.length === CORE_CURVE_KEYS)).toBe(true);
        next += cc.curves.length;
      }
    }
    expect(next).toBe(1024 / 8);
    expect(big.writer.pending).toBe(0);
    expect(big.writer.stats.dropped).toBe(0);
  });

  it("busAutomate writes BUS_AUTOMATE for the bus index", () => {
    const { writer, posted } = rig();
    writer.busAutomate(2, [{ param: AUTOMATION_GLOBAL, curve: 4, target: 2 /* lowpass */ }]);
    writer.flush(0);
    const b = records(posted[0]!);
    const r = readBusAutomate(b.view, b.records[0]!.off);
    expect(r).toEqual({ voiceId: 2, frameOffset: ASAP, bindings: [{ param: 0x8000, curve: 4, target: 2 }] });
  });
});

describe("CommandWriter generator records (ADR 0360, ABI 5.1)", () => {
  const OSC = GEN_CLIP_ID_FIRST + GEN_KIND_OSCILLATOR;

  it("gen writes the masked parameters in bit order after its stamped PLAY", () => {
    const { writer, posted } = rig();
    writer.play({ ...play(9), clip: OSC }, 500);
    // An oscillator's 10 parameters (catalogue order): waveform saw, white, 330 Hz, 50 %, -9 dB, then its envelope.
    const params = [2, 0, 330, 50, -9, 2, 0, 100, 10, 0.5];
    writer.gen(9, 500, GEN_MASK_ALL, params, 1734);
    // A later change: frequency (2) and level (4) gliding over 960 frames, the seed kept.
    writer.gen(9, undefined, (1 << 2) | (1 << 4), params.map((v, i) => (i === 2 ? 660 : i === 4 ? -3 : v)), 0, 960);
    writer.flush(400);
    const b = records(posted[0]!);
    expect(b.records.map((r) => r.op)).toEqual([Op.GEN, Op.PLAY, Op.GEN]);
    expect(b.records[2]!.frameOffset).toBe(b.records[1]!.frameOffset);
    const first = readGen(b.view, b.records[2]!.off);
    expect(first).toMatchObject({ voiceId: 9, mask: 0x3ff, seed: 1734, rampFrames: 0 });
    expect(Array.from(first.values)).toEqual(params.map((v) => Math.fround(v)));
    const change = readGen(b.view, b.records[0]!.off);
    expect(change).toMatchObject({ frameOffset: ASAP, mask: 0x14, seed: 0, rampFrames: 960 });
    expect(Array.from(change.values)).toEqual([660, -3]);
  });

  it("gen sends only the parameters there are: past the list and past GEN_PARAMS_MAX are dropped", () => {
    const { writer, posted } = rig();
    writer.gen(3, undefined, GEN_MASK_ALL, [1, 2, 3]);
    writer.gen(3, undefined, GEN_MASK_ALL, Array.from({ length: 40 }, (_, i) => i));
    writer.gen(3, undefined, 0, [1, 2, 3]);
    writer.flush(0);
    const b = records(posted[0]!);
    expect(readGen(b.view, b.records[0]!.off)).toMatchObject({ mask: 0b111, values: [1, 2, 3] });
    const full = readGen(b.view, b.records[1]!.off);
    expect(full.mask).toBe(0xffffffff);
    expect(full.values).toHaveLength(32);
    expect(readGen(b.view, b.records[2]!.off)).toMatchObject({ mask: 0, values: [] });
  });

  it("gen's bytes match the wire's vector (GEN_oscillator_frequency_and_level)", () => {
    const { writer, posted } = rig();
    const params = new Array<number>(10).fill(0);
    params[2] = 880;
    params[4] = -6;
    writer.gen(0x0002_0003, undefined, (1 << 2) | (1 << 4), params, 1734, 960);
    writer.flush(0);
    const b = records(posted[0]!);
    const bytes = new Uint8Array(b.view.buffer, b.records[0]!.off, 36);
    const hex = Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe("2100" + "0900" + "03000200" + "ffffffff" + "14000000" + "c6060000" + "c0030000" + "02000000" + "00005c44" + "0000c0c0");
  });

  it("generatorTarget binds a parameter, log2 on request", () => {
    expect(generatorTarget(2, false)).toBe(AUTO_TARGET_GEN | (2 << 8));
    expect(generatorTarget(8, true)).toBe((AUTO_TARGET_GEN | (8 << 8) | AUTO_TARGET_LOG) >>> 0);
    const { writer, posted } = rig();
    writer.automate(4, undefined, [{ param: AUTOMATION_GLOBAL | 1, curve: 3, target: generatorTarget(2, true), offset: 0 }]);
    writer.flush(0);
    const b = records(posted[0]!);
    expect(readAutomate(b.view, b.records[0]!.off).bindings[0]!.target).toBe(generatorTarget(2, true));
  });
});
