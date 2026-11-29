// ADR 0171 amended by 0172 (M5, task G7b; architecture §2.1, §4.1): `capture.ts` wires the backend's keyframe source to the
// recorder and the sink's name interning, drives the keyframe cadence and the event frames of a backend with no STATUS (the
// Babylon fallback) from its audio clock, and lets go of the ring when Play stops. Backends are fakes; time is the frames the
// fake's audio clock has reached, advanced by hand; the fallback's frame pump runs on faked intervals (no wall clock).
import { afterEach, describe, expect, it, vi } from "vitest";
import { Audio } from "../Audio";
import { setAudioBackend, type BackendKeyframe } from "../backend";
import { AUDIO_SERVICE, AudioWorldService } from "../core/service";
import { mixer } from "../../../../engine/audio/mixer";
import type { AudioHost } from "../core/context";
import { makeFakeBackend, type FakeBackend } from "../testing";
import { captureDebug, captureLiveHost, capturePlayStopped, releaseCapture } from "./capture";
import { decodeKeyframe, type KeyframePayload } from "./keyframeCodec";
import { EventKind, RecordType } from "./format";
import { decodeRecordAt, openCapture, openLiveCapture, type CaptureContents } from "./reader";
import { defaultSaveEnv, type SaveEnv } from "./save";
import { SAMPLE_HEADER, SAMPLE_META, statusBytes, type CaptureChunkControl } from "./testSupport";
import { assembleCapture } from "./assemble";

/** The recorder and save chunks are the real ones, wrapped: a 4 MiB ring, each save through the rig's fakes. */
const chunk = vi.hoisted((): CaptureChunkControl => ({ options: {}, recorders: [], saveEnv: null }));
vi.mock("./recorder", async (real) => (await import("./testSupport")).captureRecorderModule(await real(), chunk));
vi.mock("./save", async (real) => (await import("./testSupport")).captureSaveModule(await real(), chunk));

/** The Babylon fallback's frame pump polls every 100 ms (`FRAME_PUMP_MS`): only intervals are faked, so imports still settle. */
const PUMP_MS = 100;
const fakePumpTimers = (): void => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });


/** The ring's owners as `Audio.debug().recorder` reports them: whether a take runs, and the panel holds besides it. */
function captureOwners(): { take: boolean; panels: number } {
  const take = Audio.capture.state === "recording";
  return { take, panels: (captureDebug()?.owners ?? 0) - (take ? 1 : 0) };
}

const MiB = 1024 * 1024;
const RATE = 48_000;
const BLOCK = 768;
const SECOND = Math.ceil(RATE / BLOCK);

type Fake = FakeBackend & { frame: number };

function rig(opts: { babylon?: boolean; keyframe?: boolean } = {}) {
  const fb = makeFakeBackend() as unknown as Fake;
  fb.frame = 0;
  const baseDebug = fb.debug.bind(fb);
  // The core reports STATUS frames (`frame`, moved by `feed`); the fallback reports its audio clock (`time`, moved by `clock`).
  fb.debug = () => {
    const d = baseDebug();
    const frame = opts.babylon ? Math.floor(fb.time * RATE) : fb.frame;
    return { ...d, time: opts.babylon ? fb.time : fb.frame / RATE, sampleRate: RATE, core: { ...d.core, currentFrame: frame } };
  };
  if (opts.babylon) {
    delete (fb as { recorderTap?: unknown }).recorderTap;
    fb.mixCaps = { ...fb.mixCaps, capture: "mainSideOnly" };
  }
  const calls: { table: string; name: string }[] = [];
  let version = 0;
  if (opts.keyframe !== false) {
    (fb as { keyframe?: AudioBackendKeyframe }).keyframe = (nameId, noName = 0xffffffff) => {
      version++;
      const clip = nameId("clips", "jump.ogg");
      calls.push({ table: "clips", name: "jump.ogg" });
      return {
        voices: [{ id: 7, clip, slot: 2, state: 0, priority: 100, reason: 0, gain: 0.5, pitch: 4096, audibility: 0xffff, playheadFrames: version }],
        buses: [], metered: [], eventVoices: new Map([[3, 1]]),
        mix: { slotTableVersion: version, monitorActive: 0, loudnessPausedMask: 0, targetIndex: 0, snapshotName: noName, masterVolume: 1, hiddenMute: 0 },
      } satisfies BackendKeyframe;
    };
  }
  setAudioBackend(fb);
  chunk.options = { ringBytes: 4 * MiB };
  chunk.recorders.length = 0;
  const recorders = chunk.recorders;
  const downloads: { bytes: Uint8Array; fileName: string }[] = [];
  const env: SaveEnv = {
    tauri: false,
    fs: { mkdir: async () => {}, write: async () => {}, list: async () => [], remove: async () => {} },
    storageRoot: async () => "/data/app",
    download: (bytes, fileName) => void downloads.push({ bytes, fileName }),
    compress: defaultSaveEnv().compress,
    now: () => new Date(2026, 10, 13, 10, 15, 0),
  };
  chunk.saveEnv = env;
  const feed = (n: number): void => {
    for (let k = 0; k < n; k++) {
      fb.frame += BLOCK;
      const block = statusBytes(fb.frame);
      const data = block.slice().buffer as ArrayBuffer;
      fb.recorderTap?.(data, block.byteLength, new DataView(data));
    }
  };
  const ringOf = (): CaptureContents => {
    const d = openLiveCapture(assembleCapture({ ...SAMPLE_HEADER, sampleRate: RATE }, SAMPLE_META, []));
    d.appendRecords(recorders[0]!.ring.copyRecords(0).bytes);
    return d.contents;
  };
  return { fb, calls, recorders, downloads, feed, ringOf };
}

type AudioBackendKeyframe = NonNullable<FakeBackend["keyframe"]>;

/** The keyframes of a decoded ring, with their frames. */
function keyframes(c: CaptureContents): { frame: number; payload: KeyframePayload }[] {
  return c.keyframes.map((i) => {
    const r = decodeRecordAt(c, i);
    if (r.kind !== "keyframe") throw new Error("not a keyframe");
    return { frame: r.frame, payload: decodeKeyframe(new DataView(r.payload.buffer, r.payload.byteOffset, r.payload.byteLength), 0, r.payload.byteLength) };
  });
}

afterEach(() => {
  releaseCapture();
  vi.useRealTimers();
  chunk.saveEnv = null;
  setAudioBackend(null);
  vi.restoreAllMocks();
});

describe("the backend's keyframe source reaches the recorder", () => {
  it("the first keyframe and each second's carry the backend's rows, with clip names interned through the sink (one NAMES record)", async () => {
    const r = rig();
    await Audio.capture.start();
    r.feed(2 * SECOND + 2);
    const c = r.ringOf();
    const kfs = keyframes(c);
    expect(kfs.length).toBeGreaterThanOrEqual(3); // the epoch's, then one per second of rendered frames
    for (const k of kfs) {
      expect(k.payload.voices).toHaveLength(1);
      expect(k.payload.voices[0]!.id).toBe(7);
      expect(c.names.clips.get(k.payload.voices[0]!.clip)).toBe("jump.ogg");
      // ADR 0249: the event and music rows are the registries' (composed above the seam); no event instance plays here.
      expect(k.payload.events).toEqual([]);
      expect(k.payload.music).toEqual([]);
    }
    expect(r.calls).toHaveLength(kfs.length); // the source ran once per keyframe
    let names = 0;
    for (let i = 0; i < c.records.count; i++) if (c.records.type[i] === RecordType.NAMES) names++;
    expect(names).toBe(1);
    // Rows differ between keyframes (the source is read each time, not once).
    expect(new Set(kfs.map((k) => k.payload.mix.slotTableVersion)).size).toBe(kfs.length);
  });

  it("a backend with no keyframe member leaves the empty keyframes", async () => {
    const r = rig({ keyframe: false });
    await Audio.capture.start();
    r.feed(SECOND + 2);
    const kfs = keyframes(r.ringOf());
    expect(kfs.length).toBeGreaterThanOrEqual(2);
    for (const k of kfs) expect(k.payload.voices).toHaveLength(0);
  });
});

describe("the Babylon fallback has no STATUS: its audio clock drives the frames", () => {
  it("event frames and the keyframe cadence advance with the clock the pump reports; no STATUS record is written", async () => {
    fakePumpTimers();
    const r = rig({ babylon: true });
    await Audio.capture.start();
    expect(vi.getTimerCount(), "the pump runs").toBe(1);
    const clock = (seconds: number): void => {
      r.fb.advanceTo(seconds);
      vi.advanceTimersByTime(PUMP_MS);
    };
    const sink = r.fb.profileSink!;
    clock(0.5);
    sink.voiceStart(1, "a.wav", 2, 0, 0, 1);
    clock(1.25); // past the first second: a keyframe opens a segment
    sink.voiceStart(2, "b.wav", 2, 0, 0, 1);
    clock(2.5); // and again past the second
    sink.voiceStart(3, "c.wav", 2, 0, 0, 1);
    clock(2.75);
    Audio.capture.stop();
    expect(vi.getTimerCount()).toBe(0); // Held: the pump ends with the recording
    await Audio.capture.save("b");
    const c = await openCapture(r.downloads[0]!.bytes);
    expect(c.mainSideOnly).toBe(true);
    expect(c.keyframes.length).toBe(3); // the epoch's at frame 0, one past 1 s, one past 2 s of the audio clock
    const kfFrames = keyframes(c).map((k) => k.frame);
    expect(kfFrames[0]).toBe(0);
    expect(kfFrames[1]).toBe(Math.floor(1.25 * RATE));
    expect(kfFrames[2]).toBe(Math.floor(2.5 * RATE));
    const starts: number[] = [];
    for (let i = 0; i < c.records.count; i++) {
      if (c.records.type[i] === RecordType.STATUS) throw new Error("a STATUS record in a main-side-only capture");
      const rec = decodeRecordAt(c, i);
      if (rec.kind === "event" && rec.payload.kind === EventKind.voiceStart) starts.push(rec.frame);
    }
    // Each start is stamped with the audio clock's frame as of the pump's last report: strictly later than the one before.
    expect(starts).toEqual([Math.floor(0.5 * RATE), Math.floor(1.25 * RATE), Math.floor(2.5 * RATE)]);
  });

  it("the pump stops when the ring is Held and starts again for a new take", async () => {
    fakePumpTimers();
    const r = rig({ babylon: true });
    await Audio.capture.start();
    r.fb.advanceTo(3);
    vi.advanceTimersByTime(PUMP_MS);
    expect(r.recorders[0]!.newestStatusFrame).toBe(3 * RATE);
    Audio.capture.stop();
    expect(vi.getTimerCount()).toBe(0);
    r.fb.advanceTo(9);
    vi.advanceTimersByTime(10 * PUMP_MS); // Held: nothing reads the clock
    expect(r.recorders[0]!.newestStatusFrame).toBe(3 * RATE);
    await Audio.capture.start();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(PUMP_MS);
    expect(r.recorders[0]!.newestStatusFrame).toBe(9 * RATE);
  });

  it("the core backend runs no pump", async () => {
    fakePumpTimers();
    rig();
    await Audio.capture.start();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Play stops", () => {
  it("a panel's hold alone: the ring is freed, the tap and the sink come off, and the panel's later release does nothing", async () => {
    const r = rig();
    const panel = await captureLiveHost.join();
    expect(captureDebug()?.state).toBe("recording");
    capturePlayStopped();
    expect(captureDebug()).toBeNull();
    expect(captureOwners()).toEqual({ take: false, panels: 0 });
    expect(r.fb.recorderTap).toBeNull();
    expect(r.fb.profileSink).toBeNull();
    expect(() => panel.release()).not.toThrow();
    expect(captureDebug()).toBeNull();
    expect(Audio.capture.state).toBe("idle");
  });

  it("a take running when Play stops is Held: its seconds and its save survive; the next Play stop frees it", async () => {
    const r = rig();
    await Audio.capture.start();
    r.feed(SECOND);
    capturePlayStopped();
    expect(captureDebug()?.state).toBe("held");
    expect(Audio.capture.state).toBe("stopped");
    expect(r.fb.recorderTap).toBeNull();
    await Audio.capture.save("kept");
    expect(r.downloads).toHaveLength(1);
    capturePlayStopped(); // the take outlived one Play stop: this one frees it
    expect(captureDebug()).toBeNull();
    expect(Audio.capture.state).toBe("idle");
    await expect(Audio.capture.save()).rejects.toThrow("nothing recorded: call Audio.capture.start() first");
  });

  it("a take stopped before Play stops is Held the same way; a panel beside a take ends with it", async () => {
    const r = rig();
    const panel = await captureLiveHost.join();
    await Audio.capture.start();
    r.feed(2);
    Audio.capture.stop(); // the panel still holds the ring
    capturePlayStopped();
    expect(captureOwners()).toEqual({ take: false, panels: 0 });
    expect(captureDebug()?.state).toBe("held");
    panel.release(); // the panel's token is dead: it doesn't re-hold or free anything
    expect(captureDebug()?.state).toBe("held");
    await Audio.capture.save();
    expect(r.downloads).toHaveLength(1);
  });

  it("a new take after a kept one is kept again at its own Play stop", async () => {
    const r = rig();
    await Audio.capture.start();
    capturePlayStopped();
    await Audio.capture.start(); // from Held: a new take
    r.feed(2);
    capturePlayStopped();
    expect(captureDebug()?.state).toBe("held");
    await Audio.capture.save();
    expect(r.downloads).toHaveLength(1);
  });

  it("with no ring it does nothing", () => {
    rig();
    expect(() => capturePlayStopped()).not.toThrow();
    expect(captureDebug()).toBeNull();
    expect(Audio.capture.state).toBe("idle");
  });
});

describe("the audio World service lets go of the capture with the last Runtime World", () => {
  /** A host that keeps shares by owner, as `AudioHost` does for the three calls the service makes. */
  function fakeHost() {
    const shares = new Map<number, { key: number; owner: object; released: boolean }>();
    let next = 1;
    const host = {
      closed: false,
      attachWorld(owner: object) {
        const share = { key: next++, owner, released: false };
        shares.set(share.key, share);
        return share;
      },
      releaseWorld(key: number) {
        const s = shares.get(key);
        if (!s) return false;
        s.released = true;
        shares.delete(key);
        return true;
      },
      forEachWorld(fn: (key: number, owner: object) => void) {
        for (const s of shares.values()) fn(s.key, s.owner);
      },
    };
    return host as unknown as AudioHost;
  }
  const world = (kind: string) => ({ kind }) as never;

  it("the editor's World and a Runtime World still running keep the ring; the last Runtime World frees it", async () => {
    rig();
    const host = fakeHost();
    const core = { ready: true, host } as never;
    const editor = new AudioWorldService(world("editor"), core);
    const play1 = new AudioWorldService(world("runtime"), core);
    const play2 = new AudioWorldService(world("runtime"), core);
    await captureLiveHost.join();
    editor.dispose();
    play1.dispose();
    expect(captureDebug()).not.toBeNull(); // play2 is still running
    play2.dispose();
    expect(captureDebug()).toBeNull();
    play2.dispose(); // idempotent: a second dispose changes nothing
    expect(captureDebug()).toBeNull();
  });

  it("on the Babylon fallback (no host, FU3) the last Runtime World's dispose is Play stop: a take is Held once, then freed", async () => {
    const r = rig({ babylon: true });
    const core = { ready: false } as never; // `load` for `audio.backend: "babylon"`: no host
    const editor = new AudioWorldService(world("editor"), core);
    const play1 = new AudioWorldService(world("runtime"), core);
    const play2 = new AudioWorldService(world("runtime"), core);
    await Audio.capture.start();
    play1.dispose();
    expect(captureDebug()?.state).toBe("recording"); // play2 still runs
    play2.dispose();
    expect(captureDebug()?.state).toBe("held");
    expect(Audio.capture.state).toBe("stopped");
    await Audio.capture.save("kept");
    expect(r.downloads).toHaveLength(1);
    editor.dispose();
    expect(captureDebug()?.state).toBe("held"); // the editor's World never ends the capture
    // The next Play: its stop frees the kept take (Held once, as on the core).
    const play3 = new AudioWorldService(world("runtime"), core);
    play3.dispose();
    expect(captureDebug()).toBeNull();
  });

  it("the service runs in a World with a view on either backend; the Babylon variant loads no host", async () => {
    const withView = { render: {} } as never;
    const before = mixer.audioSettings;
    try {
      for (const backend of ["core", "babylon"] as const) {
        mixer.configure({ ...before, backend });
        expect(AUDIO_SERVICE.runsIn!(withView), backend).toBe(true);
        expect(AUDIO_SERVICE.variant!(withView), backend).toBe(backend);
      }
    } finally {
      mixer.configure(before);
    }
    expect(AUDIO_SERVICE.runsIn!({} as never)).toBe(false);
    expect(await AUDIO_SERVICE.load("babylon")).toEqual({ ready: false, reason: 'audio.backend is "babylon"' });
  });

  it("a server or editor World going alone never ends the capture", async () => {
    rig();
    const host = fakeHost();
    const core = { ready: true, host } as never;
    const server = new AudioWorldService(world("server"), core);
    await captureLiveHost.join();
    server.dispose();
    expect(captureDebug()).not.toBeNull();
  });
});
