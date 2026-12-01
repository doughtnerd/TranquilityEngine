// ADR 0660: a script's `Audio.play` and `Audio.playOneShot` in a World with no audio component carry that World's key (they ask
// for its audio service, as says and lines do, ADR 0646), so its unload reaches them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Audio, Engine, GameBehavior, type AudioHandle, type AudioPlaylistHandle } from "../../../myco";
import { behavior } from "../../../engine/core/registry";
import { setAudioBackend } from "./backend";
import { endAudioSession, makeFakeBackend } from "./testing";
import "./index";

const fake = makeFakeBackend();
let engine: Engine | null = null;

const plays: { playlist: AudioPlaylistHandle | null; oneShot: AudioHandle | null } = { playlist: null, oneShot: null };
@behavior("test.ScriptPlayWorldMenu")
class MenuPlays extends GameBehavior {
  start(): void {
    plays.playlist = Audio.play("music.wav");
    plays.oneShot = Audio.playOneShot("click.wav");
  }
}
void MenuPlays;

beforeEach(() => {
  fake.clear();
  fake.ready = true;
  fake.advanceTo(0);
  setAudioBackend(fake);
  endAudioSession();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  engine?.dispose();
  engine = null;
  vi.restoreAllMocks();
  endAudioSession();
  setAudioBackend(null);
});

describe("a script's plays in a World with no audio component (ADR 0660)", () => {
  it("carry the World's key, and its unload stops the playlist", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [{ id: "m", name: "Menu", components: [{ type: "test.ScriptPlayWorldMenu", data: {} }] }] },
      "music.wav": "data:,",
      "click.wav": "data:,",
    }));
    engine = await Engine.create({ audioOnly: true, bootstrap: { worlds: [{ name: "Main" }, { name: "Menu" }] } });
    const menu = engine.findWorld("Menu")!;
    await menu.load("s.json");
    engine.step(1 / 60);
    engine.step(1 / 60);
    const music = fake.voices.find((v) => v.request.path === "music.wav");
    const click = fake.voices.find((v) => v.request.path === "click.wav");
    expect(music?.request.world).toBeGreaterThan(0); // the Menu World's key, not 0
    expect(click?.request.world).toBe(music!.request.world);
    expect(plays.playlist!.playing).toBe(true);
    await menu.unload();
    fake.advanceTo(0.2);
    engine.step(1 / 60);
    engine.step(1 / 60);
    expect(plays.playlist!.playing).toBe(false);
    expect(music!.stopped).toBe(true);
  });

  it("an AudioZone, the scene's only audio component, plays under its World's key", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({
      "z.json": { format: "myco.scene@1", nodes: [{ id: "z", name: "Wind", components: [{ type: "engine.Transform", data: {} }, { type: "engine.AudioZone", data: { sound: "wind.wav" } }] }] },
      "wind.wav": "data:,",
    }));
    engine = await Engine.create({ audioOnly: true, bootstrap: { worlds: [{ name: "Main" }, { name: "Field" }] } });
    await engine.findWorld("Field")!.load("z.json");
    for (let i = 0; i < 3; i++) engine.step(1 / 60);
    const wind = fake.voices.find((v) => v.request.path === "wind.wav");
    expect(wind?.request.world).toBeGreaterThan(0);
  });
});
