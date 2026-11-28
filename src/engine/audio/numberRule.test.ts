// ADR 0469: every audio data file reads numbers and curves through the one lenient reader. Each case goes through a
// file format's own parse: a fraction in a whole-number field is rounded with a problem, a fraction past a bound is
// clamped first (and quoted as written), -0 reads as 0, and curves keep at most the core's 64 keys.
import { describe, expect, it } from "vitest";
import { parseAudioSettings } from "./settings";
import { parseSidecarEncoding } from "./encoding/format";
import { parseAudioProject } from "./project/format";
import { AUDIO_PROJECT_FORMAT } from "./project/types";
import { parseOccluderMaterials } from "./occlusionMaterials";
import { parseOcclusionCurves } from "./occlusionCurves";
import { CURVE_KEY_LIMIT } from "./lenientRead";
import { AUDIO_EVENT_FORMAT, parseAudioEvent } from "./migrate/legacy/eventFormat";
import { parseMusicSegment } from "./migrate/legacy/musicFormat";

const keys = (n: number) => Array.from({ length: n }, (_, i) => [i / (n - 1), -i / 10]);

describe("whole numbers (ADR 0469)", () => {
  it("audio settings: a fraction is rounded with a problem; past the top it is clamped first and quoted as written", () => {
    const frac = parseAudioSettings({ music: { rings: 2.5 } });
    expect(frac.settings.music.rings).toBe(3);
    expect(frac.problems).toEqual(["audio.music.rings: must be a whole number; using 3."]);
    const past = parseAudioSettings({ music: { rings: 16.6 } });
    expect(past.settings.music.rings).toBe(16);
    expect(past.problems).toEqual(["audio.music.rings: 16.6 is outside 0..16; using 16."]);
    const zero = parseAudioSettings({ music: { rings: -0 } });
    expect(Object.is(zero.settings.music.rings, 0)).toBe(true);
    expect(zero.problems).toEqual([]);
  });

  it("encoding: prefetchMs rounds a fraction with a problem; past the top it is clamped once", () => {
    const problems: string[] = [];
    expect(parseSidecarEncoding({ prefetchMs: 2.5 }, "enc", problems)).toEqual({ prefetchMs: 3 });
    expect(problems).toEqual(["enc.prefetchMs: must be a whole number; using 3."]);
    const past: string[] = [];
    expect(parseSidecarEncoding({ prefetchMs: 2000.6 }, "enc", past)).toEqual({ prefetchMs: 2000 });
    expect(past).toEqual(["enc.prefetchMs: 2000.6 is outside 0..2000; using 2000."]);
    const zero: string[] = [];
    expect(Object.is(parseSidecarEncoding({ quality: -0 }, "enc", zero)?.quality, 0)).toBe(true);
    expect(zero).toEqual([]);
  });

  it("audio.json: submixes rounds a fraction with a problem; past the top it is clamped first", () => {
    const frac = parseAudioProject({ format: AUDIO_PROJECT_FORMAT, settings: { submixes: 2.5 } });
    expect(frac.project.settings.submixes).toBe(3);
    expect(frac.problems).toContain("settings.submixes: must be a whole number; using 3.");
    const past = parseAudioProject({ format: AUDIO_PROJECT_FORMAT, settings: { submixes: 256.6 } });
    expect(past.project.settings.submixes).toBe(256);
    expect(past.problems).toContain("settings.submixes: 256.6 is outside 0..256; using 256.");
    const zero = parseAudioProject({ format: AUDIO_PROJECT_FORMAT, settings: { dopplerAmount: -0 } });
    expect(Object.is(zero.project.settings.dopplerAmount, 0)).toBe(true);
  });

  it("occluder materials: -0 reads as 0 and a value out of range is clamped with the material's wording", () => {
    const problems: string[] = [];
    const table = parseOccluderMaterials([{ name: "glass", transmissionDb: -0, cutoffHz: 50 }], "m", problems);
    const glass = table.find((m) => m.name === "glass")!;
    expect(Object.is(glass.transmissionDb, 0)).toBe(true);
    expect(glass.cutoffHz).toBe(100);
    expect(problems).toEqual(["m[0].cutoffHz: 50 is outside 100..22000; using 100."]);
  });

  it("legacy migrators keep their silent rounding (their formats' rule) but clamp first", () => {
    const ev = parseAudioEvent({ format: AUDIO_EVENT_FORMAT, root: { type: "clip", clip: "a.ogg" }, priority: 255.6 });
    expect(ev.value.priority).toBe(255);
    expect(ev.problems).toEqual(["priority: 255.6 is outside 0..255; using 255."]);
    const quiet = parseAudioEvent({ format: AUDIO_EVENT_FORMAT, root: { type: "clip", clip: "a.ogg" }, priority: 2.5 });
    expect(quiet.value.priority).toBe(3);
    expect(quiet.problems).toEqual([]);
    const seg = parseMusicSegment({ type: "segment", id: "s", tracks: [{ name: "a", clip: "a.ogg" }], plays: 64.6 });
    expect(seg.value?.plays).toBe(64);
    expect(seg.problems.filter((p) => p.includes("plays"))).toEqual(["segment.plays: 64.6 is outside 1..64; using 64."]);
  });
});

describe("curves keep at most the core's keys (ADR 0469)", () => {
  it("an occlusion curve over the limit keeps the first 64 keys with a problem", () => {
    expect(CURVE_KEY_LIMIT).toBe(64);
    const problems: string[] = [];
    const curves = parseOcclusionCurves({ volume: keys(100) }, "audio.occlusion.curves", problems);
    expect(curves?.volume).toHaveLength(64);
    expect(problems).toEqual(["audio.occlusion.curves.volume: at most 64 keys; the rest are dropped."]);
  });

  it("through the audio settings too", () => {
    const { settings, problems } = parseAudioSettings({ occlusion: { curves: { lowpass: keys(100).map(([x]) => [x, 1000]) } } });
    expect(settings.occlusion.curves?.lowpass).toHaveLength(64);
    expect(problems).toEqual(["audio.occlusion.curves.lowpass: at most 64 keys; the rest are dropped."]);
  });
});
