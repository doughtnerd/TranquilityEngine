// ADR 0548 on the Babylon fallback: the World gate (`backend.worlds`). A gated World's voices ease to silence over the ramp
// and pause in place; voices it starts meanwhile wait; lifting the gate resumes them and eases back; a voice paused by
// itself stays paused; the unload fade eases the World's voices out and stops them. Over the Babylon mocks.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mixer } from "../../../engine/audio/mixer";
import { parseAudioSettings } from "../../../engine/audio/settings";
import { babylonMock, makeFakeContext } from "../testing/babylonMocks";
import { setAudioBackend, type PlayRequest } from "./backend";
import { BabylonBackend } from "./babylonBackend";

vi.mock("@babylonjs/core/AudioV2/webAudio/webAudioEngine", async () => (await import("../testing/babylonMocks")).webAudioEngineModule);

const WORLD = 3;
const OTHER = 4;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0));
}

const req = (world: number, extra: Partial<PlayRequest> = {}): PlayRequest => ({ path: "a.wav", url: "asset://a.wav", loop: true, stream: false, bus: "Master", world, ...extra });

const live: BabylonBackend[] = [];
function rig(): BabylonBackend {
  const context = makeFakeContext("running");
  const backend = new BabylonBackend({ createContext: () => context as unknown as AudioContext, unlockTarget: new EventTarget(), hostContext: () => null });
  live.push(backend);
  backend.configureBuses(mixer);
  backend.applyMix(mixer.resolveAll());
  return backend;
}
const sound = (i: number) => babylonMock.engine.sounds[i]!;

beforeEach(() => {
  babylonMock.reset();
  mixer.configure(parseAudioSettings({ buses: [{ name: "Master" }] }).settings);
});
afterEach(() => {
  vi.useRealTimers();
  setAudioBackend(null);
  for (const b of live.splice(0)) b.dispose();
  vi.restoreAllMocks();
});

describe("the World gate on the Babylon fallback (ADR 0548)", () => {
  it("eases a gated World's voices to silence and pauses them in place; lifting the gate resumes and eases back", async () => {
    const backend = rig();
    const own = backend.play(req(WORLD, { volume: 0.5 }))!;
    const other = backend.play(req(OTHER))!;
    await flush();
    vi.useFakeTimers();
    backend.worlds!.setGated(WORLD, true, 0.3);
    expect(sound(0).ramps.at(-1)).toEqual({ value: 0, duration: 0.3 });
    expect(sound(0).pauses).toBe(0); // still easing out
    vi.advanceTimersByTime(300);
    expect(sound(0).pauses).toBe(1);
    expect(sound(0).state).toBe("paused");
    expect(sound(1).pauses).toBe(0);
    expect(own.playing).toBe(true);

    backend.worlds!.setGated(WORLD, false, 0.005);
    expect(sound(0).resumes).toBe(1);
    expect(sound(0).ramps.at(-1)).toEqual({ value: 0.5, duration: 0.005 });
    expect(other.playing).toBe(true);
  });

  it("keeps a voice paused by itself paused, and holds voices it starts until the gate lifts", async () => {
    const backend = rig();
    const own = backend.play(req(WORLD))!;
    await flush();
    own.pause();
    backend.worlds!.setGated(WORLD, true, 0.005);
    const late = backend.play(req(WORLD))!;
    await flush();
    expect(sound(1).plays).toHaveLength(0);
    expect(late.playing).toBe(true);

    backend.worlds!.setGated(WORLD, false, 0.005);
    expect(sound(1).plays).toHaveLength(1);
    expect(sound(0).resumes).toBe(0); // its own pause stands
    own.resume();
    expect(sound(0).resumes).toBe(1);
  });

  it("a voice's own resume waits while its World is gated", async () => {
    const backend = rig();
    const v = backend.play(req(WORLD))!;
    await flush();
    vi.useFakeTimers();
    v.pause();
    backend.worlds!.setGated(WORLD, true, 0.005);
    v.resume();
    expect(sound(0).resumes).toBe(0);
    backend.worlds!.setGated(WORLD, false, 0.005);
    expect(sound(0).resumes).toBe(1);
  });

  it("fades a World's voices out and stops them when it unloads", async () => {
    const backend = rig();
    const v = backend.play(req(WORLD))!;
    const other = backend.play(req(OTHER))!;
    await flush();
    vi.useFakeTimers();
    backend.worlds!.fadeOut(WORLD, 0.05);
    expect(v.playing).toBe(false);
    expect(sound(0).ramps.at(-1)).toEqual({ value: 0, duration: 0.05 });
    expect(sound(0).stops).toHaveLength(0); // nothing stops before the fade ends
    vi.advanceTimersByTime(50);
    expect(sound(0).stops).toHaveLength(1);
    expect(other.playing).toBe(true);
  });
});
