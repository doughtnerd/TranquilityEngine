// What the Profiler's panels read (ADR 0557): the toolbar's counts and where a "Why it played" step opens.
import { describe, expect, it } from "vitest";
import type { ProfilerMessage } from "./messagesModel";
import { countsText, whyRoute } from "./profilerReaders";

const message = (kind: ProfilerMessage["kind"], key: string): ProfilerMessage => ({ key, kind, time: 0, text: key, voice: null, source: "voice", bus: null });

describe("the Profiler's readers", () => {
  it("counts errors and warnings for the toolbar, notes aside", () => {
    expect(countsText([])).toBe("No problems");
    expect(countsText([message("info", "a")])).toBe("No problems");
    expect(countsText([message("error", "a"), message("warning", "b"), message("warning", "c")])).toBe("1 error · 2 warnings");
  });

  it("opens a Why step's bus selected in the Mixer, its playlist, or its screen", () => {
    expect(whyRoute("mixer", "Music")).toEqual({ screen: "mixer", select: "Music" });
    expect(whyRoute("playlists", "audio/a.playlist.json")).toEqual({ screen: "playlists", asset: "audio/a.playlist.json" });
    expect(whyRoute("samples", "skid")).toEqual({ screen: "samples" });
  });
});
