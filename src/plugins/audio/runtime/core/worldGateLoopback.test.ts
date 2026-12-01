// ADR 0615 end to end on the core backend over the loopback host (the real wasm, clip registry, shell and coreBackend):
// the World gate (`backend.worlds`). The clip is a ramp (sample k = floor(k / 3) / 32767), so the output says which clip
// frame is playing: a gated World's looping voice fades out over 5 ms, holds silent (its playhead doesn't move) and reads
// "paused" in `Audio.debug()`; when the gate lifts it continues from the frame it held. A voice paused by itself stays
// paused; one started while gated waits; a long ramp eases out; the unload fade stops the World's voices over 50 ms.
import { afterEach, describe, expect, it } from "vitest";
import { loopbackAudio, closeLoopbackAudio } from "../testing";

/** Frames a voice must lead before selection promotes it (selection.ts). */
const DWELL_FRAMES = 3;
const STEP = 3;
const CLIP_FRAMES = 96_000;
/** The pause and promote fade: 5 ms at 48 kHz. */
const FADE = 240;
const TOL = 1e-6;
const WORLD = 7;
const OTHER = 9;

const clipAt = (k: number): number => Math.floor(k / STEP) / 32768;
const rampAt = (a: number, b: number, n: number, k: number): number => (k + 1 >= n ? b : a + ((b - a) * (k + 1)) / n);

async function rig() {
  const ramp = Float32Array.from({ length: CLIP_FRAMES }, (_, k) => Math.floor(k / STEP) / 32767);
  const audio = await loopbackAudio({ mixer: "own", preset: { maxLogical: 16, maxMixed: 8, limiterLookaheadMs: 0 }, decode: () => ({ channelData: [ramp] }), dt: 0.003 });
  if (!audio) return null;
  const { backend } = audio;
  const out: number[] = [];
  const step = async (n: number) => {
    for (let f = 0; f < n; f++) for (const s of (await audio.step()).left) out.push(s);
  };
  return { backend, step, out };
}

function expectFrames(out: number[], from: number, n: number, want: (k: number) => number, what: string): void {
  for (let k = 0; k < n; k++) {
    const got = out[from + k]!;
    if (Math.abs(got - want(k)) > TOL) expect.fail(`${what}: frame ${k} (output ${from + k}): ${got}, expected ${want(k)}`);
  }
}

const req = (world: number, extra: object = {}) => ({ path: "ramp.wav", url: "ramp.wav", loop: true, stream: false, bus: "SFX", world, ...extra });

afterEach(closeLoopbackAudio);

describe("the World gate on the core (ADR 0615)", () => {
  it("pauses a gated World's looping voice in place and continues it from there when the gate lifts", async (ctx) => {
    const r = await rig();
    if (!r) return ctx.skip();
    const { backend, step, out } = r;
    const voice = backend.play(req(WORLD))!;
    await step(6);
    const first = out.findIndex((s) => s !== 0);
    expect(first).toBeGreaterThan(0);
    const start = first - STEP;
    expect(backend.debug().voices[0]!.state).toBe("playing");

    backend.worlds!.setGated(WORLD, true, 0.005);
    const gatedAt = out.length;
    await step(DWELL_FRAMES + 20); // far past the fade: a voice keeping time would move on 40,000+ frames
    let tail = gatedAt;
    while (Math.abs(out[tail]! - clipAt(tail - start)) <= TOL) tail++;
    expectFrames(out, tail, FADE, (k) => clipAt(tail - start + k) * rampAt(1, 0, FADE, k), "fade-out");
    expectFrames(out, tail + FADE, out.length - tail - FADE, () => 0, "gated");
    const held = tail - start + FADE;
    expect(voice.playing).toBe(true);
    const row = backend.debug().voices[0]!;
    expect(row.state).toBe("paused");
    expect(backend.debug().counters.mixedVoices).toBe(0); // it holds no mixed voice while gated

    backend.worlds!.setGated(WORLD, false, 0.005);
    const liftedAt = out.length;
    await step(DWELL_FRAMES + 4);
    const onset = out.findIndex((s, j) => j >= liftedAt && s !== 0);
    expect(onset).toBeGreaterThanOrEqual(liftedAt);
    expectFrames(out, onset, 2_000, (k) => clipAt(held + k) * rampAt(0, 1, FADE, k), "resumed");
    expect(backend.debug().voices[0]!.state).toBe("playing");
    backend.dispose();
  });

  it("leaves other Worlds alone, keeps a voice paused by itself paused, and holds voices it starts until it lifts", async (ctx) => {
    const r = await rig();
    if (!r) return ctx.skip();
    const { backend, step } = r;
    const own = backend.play(req(WORLD, { volume: 0.5 }))!;
    const other = backend.play(req(OTHER, { volume: 0.25 }))!;
    await step(6);
    own.pause();
    await step(2);
    backend.worlds!.setGated(WORLD, true, 0.005);
    const late = backend.play(req(WORLD))!;
    await step(DWELL_FRAMES + 4);
    const state = (v: { id?: number }) => backend.debug().voices.find((row) => row.id === v.id)!.state;
    expect(state(own)).toBe("paused");
    expect(state(late)).toBe("paused");
    expect(state(other)).toBe("playing");

    backend.worlds!.setGated(WORLD, false, 0.005);
    await step(DWELL_FRAMES + 4);
    expect(state(own)).toBe("paused"); // its own pause stands
    expect(state(late)).toBe("playing");
    expect(state(other)).toBe("playing");
    own.resume();
    await step(DWELL_FRAMES + 4);
    expect(state(own)).toBe("playing");
    backend.dispose();
  });

  it("holds a voice whose stamped resume was on its way when the gate came, until the gate lifts", async (ctx) => {
    const r = await rig();
    if (!r) return ctx.skip();
    const { backend, step, out } = r;
    const clock = backend.clock!;
    const voice = backend.play(req(WORLD))!;
    await step(6);
    voice.pause();
    await step(DWELL_FRAMES + 4);
    const state = () => backend.debug().voices.find((row) => row.id === voice.id)!.state;
    expect(state()).toBe("paused");
    voice.resume(clock.horizon()! + 0.02); // a script's resume(at), ~1,000 frames ahead: stamped on the core
    backend.worlds!.setGated(WORLD, true, 0.005); // the World is paused before the resume lands
    const gatedAt = out.length;
    await step(DWELL_FRAMES + 20); // far past the stamped resume
    expect(out.slice(gatedAt).every((s) => s === 0)).toBe(true); // it never sounds inside the paused World
    expect(state()).toBe("paused");

    backend.worlds!.setGated(WORLD, false, 0.005);
    const liftedAt = out.length;
    await step(DWELL_FRAMES + 4);
    expect(state()).toBe("playing"); // the resume it asked for, once the World plays
    expect(out.slice(liftedAt).some((s) => s !== 0)).toBe(true);
    backend.dispose();
  });

  it("eases out over a long ramp before it holds", async (ctx) => {
    const r = await rig();
    if (!r) return ctx.skip();
    const { backend, step, out } = r;
    backend.play(req(WORLD));
    await step(10);
    backend.worlds!.setGated(WORLD, true, 0.2); // 9,600 frames
    const gatedAt = out.length;
    await step(8); // ~4,000 frames in: still sounding, quieter than the clip
    const mid = out.length - 1;
    expect(out[mid]!).toBeGreaterThan(0);
    expect(out[mid]!).toBeLessThan(clipAt(mid - gatedAt + 1000));
    expect(backend.debug().voices[0]!.state).not.toBe("paused");
    await step(20);
    expect(out.slice(-2_000).every((s) => s === 0)).toBe(true);
    expect(backend.debug().voices[0]!.state).toBe("paused");
    backend.dispose();
  });

  it("fades a World's voices out over 50 ms and stops them when it unloads", async (ctx) => {
    const r = await rig();
    if (!r) return ctx.skip();
    const { backend, step, out } = r;
    const voice = backend.play(req(WORLD))!;
    const other = backend.play(req(OTHER, { volume: 0 }))!;
    await step(10);
    const before = out.length;
    backend.worlds!.fadeOut(WORLD, 0.05);
    expect(voice.playing).toBe(false); // stopping
    await step(3); // ~1,500 frames: inside the fade, still sounding
    expect(out.slice(before).some((s) => s !== 0)).toBe(true);
    await step(10);
    expect(out.slice(-1_000).every((s) => s === 0)).toBe(true);
    expect(backend.debug().voices.some((row) => row.id === voice.id)).toBe(false);
    expect(other.playing).toBe(true);
    backend.dispose();
  });
});
