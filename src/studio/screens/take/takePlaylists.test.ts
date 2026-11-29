// What the Take screen reads from a take's playlists (spec §4.5.3-§4.5.5): how a lane plays, the "In this take" summary,
// a game parameter's "Drives …" line, and the Inspector's property cards (authored against live through the curves).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { registerPluginEffects, unregisterPluginEffects } from "../../../engine/audio/effects/catalogue";
import { parsePluginAudio } from "../../../engine/audio/effects/pluginEffects";
import { defaultEntryUse, emptyPlaylistBody } from "../../../engine/audio/playlist/format";
import type { PlaylistBody } from "../../../engine/audio/playlist/types";
import { effectsLine } from "./takeInspectorModel";
import { drivesText, playlistSummary, playsText, propertyCards, unitText } from "./takePlaylists";

function engine(): PlaylistBody {
  const b = emptyPlaylistBody("layer");
  b.playback = { ...b.playback, plays: "untilStopped" };
  b.volume = -6;
  b.automation = [{ id: "a1", target: "pitch", input: { parameter: "Speed" }, curve: [[0, -3, "easeIn"], [200, 7]], bypass: false }];
  b.entries = [
    { ...defaultEntryUse(), kind: "sample", sample: "audio/engine_low.wav", trim: null, loop: "inherit", curves: { lowpass: { input: { parameter: "Speed" }, curve: [[0, 800], [200, 16000]], bypass: false } } },
    { ...defaultEntryUse(), kind: "sample", sample: "audio/engine_high.wav", trim: null, loop: "inherit", curves: { gain: { input: { parameter: "Rpm" }, curve: [[0, -12], [8000, 0]], bypass: false } } },
  ];
  return b;
}

describe("lane words", () => {
  it("say how the playlist plays", () => {
    expect(playsText(engine(), false)).toBe("until stopped · Layer");
    expect(playsText(emptyPlaylistBody("switch"), true)).toBe("one-shot · sustain · Switch");
    expect(playsText(null, false)).toBe("");
  });

  it("summarise it for In this take", () => {
    const q = emptyPlaylistBody("queue");
    q.entries = [1, 2, 3].map((n) => ({ ...defaultEntryUse(), kind: "sample" as const, sample: `t${n}.wav`, trim: null, loop: "inherit" as const }));
    q.queue = { pick: "roundRobin", avoidRepeat: 0, continuous: null };
    expect(playlistSummary(q)).toBe("3 takes, round robin");
    expect(playlistSummary(engine())).toBe("2 layers");
  });

  it("name what a game parameter drives, per playlist", () => {
    const playlists = [{ label: "engine", body: engine() }, { label: "boost", body: emptyPlaylistBody("clip") }];
    expect(drivesText("Speed", playlists)).toBe("Drives pitch, low-pass on engine");
    expect(drivesText("Rpm", playlists)).toBe("Drives volume on engine");
    expect(drivesText("Surface", playlists)).toBe("");
  });
});

describe("property cards", () => {
  it("put the game's value through the curves: the live value beside the authored one, with the mapping", () => {
    const cards = propertyCards(engine(), (name) => (name === "Speed" ? 100 : name === "Rpm" ? 4000 : null), [{ name: "Speed", min: 0, max: 200, default: 0, seekSpeed: 50 }]);
    expect(cards.map((c) => c.label)).toEqual(["Volume", "Pitch", "engine_low · Low-pass", "engine_high · Volume"]);
    const [volume, pitch, lowpass, gain] = cards;
    expect(volume!.driver).toBeNull();
    expect(volume!.text).toBe("−6.0 dB");
    // ease-in at the middle: −3 + 10 × 0.25 = −0.5 st on top of the authored 0.
    expect(pitch!.live).toBeCloseTo(-0.5, 5);
    expect(pitch!.authored).toBe(0);
    expect(pitch!.driver).toEqual({ parameter: "Speed", mapping: "−3 to +7 st · ease-in · seek 50/s" });
    expect(lowpass!.live).toBeCloseTo(8400, 0);
    expect(lowpass!.driver!.mapping).toBe("800 Hz to 16 kHz · log · seek 50/s");
    expect(gain!.live).toBeCloseTo(-6, 5);
  });

  it("a parameter the take never set leaves the authored value", () => {
    const [, pitch] = propertyCards(engine(), () => null);
    expect(pitch!.live).toBe(0);
    expect(pitch!.driver?.parameter).toBe("Speed");
  });

  it("units read as the prototype writes them", () => {
    expect(unitText(4.2, "st")).toBe("+4.2 st");
    expect(unitText(8200, "Hz")).toBe("8.2 kHz");
    expect(unitText(-6, "dB")).toBe("−6.0 dB");
  });
});

describe("plugin effects (ADR 0352 §4) read by their catalogue entry, as built-ins are", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../../samples/fx-tremolo/plugins/tremolo/plugin.json", import.meta.url), "utf8")) as { name: string; version: string; title: string; audio: unknown };
  const register = () => registerPluginEffects({ plugin: manifest.name, title: manifest.title, version: manifest.version, enabled: true, effects: parsePluginAudio(manifest.audio, manifest, []).effects });
  afterEach(() => unregisterPluginEffects(manifest.name));
  const TREMOLO = { id: "fx4", type: "example.tremolo" as const, on: true, params: {} };

  function wobbly(): PlaylistBody {
    const b = engine();
    b.effects = [TREMOLO];
    b.automation = [...b.automation, { id: "a2", target: "fx:fx4:depth", input: { parameter: "Speed" }, curve: [[0, 0], [200, 100]], bypass: false }];
    return b;
  }

  it("name a registered plugin effect and its parameter by their labels in Drives and the cards, from its defaults", () => {
    register();
    expect(drivesText("Speed", [{ label: "engine", body: wobbly() }])).toBe("Drives pitch, tremolo depth, low-pass on engine");
    const card = propertyCards(wobbly(), (name) => (name === "Speed" ? 100 : null)).find((c) => c.key === "a2")!;
    expect(card.label).toBe("Tremolo depth");
    expect(card.authored).toBe(50);
  });

  it("the Mixer strip's FX line names it by its label, and a missing plugin's by its type", () => {
    register();
    expect(effectsLine([{ id: "fx1", type: "lowpass", on: true, params: {} }, TREMOLO, { ...TREMOLO, id: "fx5", on: false }])).toBe("Low-pass · Tremolo");
    unregisterPluginEffects(manifest.name);
    expect(effectsLine([TREMOLO])).toBe("example.tremolo");
  });
});
