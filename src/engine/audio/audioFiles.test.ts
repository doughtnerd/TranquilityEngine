// ADR 0479: one list of sound file extensions, and the sample and lossless rules on it.
import { describe, expect, it } from "vitest";
import { AUDIO_EXTENSIONS, isAudioPath, isFlatRender, isLosslessAudio, isSamplePath, withoutAudioExtension } from "./audioFiles";

describe("sound files", () => {
  it("are the decoder's containers and AIFF, by extension in any case", () => {
    expect(AUDIO_EXTENSIONS).toEqual([".wav", ".wave", ".flac", ".aif", ".aiff", ".aifc", ".mp3", ".ogg", ".oga", ".opus", ".m4a", ".aac"]);
    for (const p of ["a/b.WAV", "b.wave", "c.opus", "d.aif", "e.Oga", "f.aac"]) expect(isAudioPath(p)).toBe(true);
    for (const p of ["a.webm", "a.caf", "a.mp4", "a.wav.meta.json", "wav", "a/b.png"]) expect(isAudioPath(p)).toBe(false);
  });

  it("lossless: WAV, FLAC and AIFF", () => {
    expect(["a.wav", "a.WAVE", "a.flac", "a.aif", "a.aiff", "a.aifc"].every(isLosslessAudio)).toBe(true);
    expect(["a.mp3", "a.ogg", "a.opus", "a.m4a", "a.aac", "a.png"].some(isLosslessAudio)).toBe(false);
  });

  it("strip their extension, and leave other names alone", () => {
    expect(withoutAudioExtension("hit_01.Opus")).toBe("hit_01");
    expect(withoutAudioExtension("x.playlist.json")).toBe("x.playlist.json");
  });
});

describe("samples", () => {
  it("are sound files and derived samples, not flattened renders or sidecars", () => {
    expect(["fx/door.wav", "fx/door.sample.json", "fx/hum.OPUS"].every(isSamplePath)).toBe(true);
    expect(isFlatRender("fx/door.flat1.wav")).toBe(true);
    expect(["fx/door.flat1.wav", "fx/door.wav.meta.json", "fx/door.sample.json.meta.json", "a.playlist.json"].some(isSamplePath)).toBe(false);
  });
});
