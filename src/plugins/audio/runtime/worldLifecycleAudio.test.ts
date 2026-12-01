// ADR 0615 ("Audio follows the lifecycle"): a World's lifecycle gates its sound through the `myco.audio` World service,
// driven through the public handle (`pause`, `resume`, `activate`, `unload`) on audio-only Worlds over the fake backend,
// which records what the service asks of the backend's World gate (`worlds`). What the gate does to voices is the
// backends' own tests' (`core/worldGateLoopback.test.ts`, `babylonWorldGate.test.ts`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine } from "../../../myco";
import { setAudioBackend } from "./backend";
import { endAudioSession, makeFakeBackend } from "./testing";
import "./index";

const fake = makeFakeBackend();
let engine: Engine | null = null;

const ocean = { id: "ocean", name: "Ocean Sound", components: [{ type: "engine.AudioSource", data: { clip: "asset:sea.wav", loop: true, playOnAwake: true } }] };
const files: Record<string, unknown> = {
  "sea.wav": "data:audio/wav;base64,AAAA",
  "scenes/menu.scene.json": { format: "myco.scene@1", nodes: [ocean] },
};

beforeEach(() => {
  fake.clear();
  fake.ready = true;
  setAudioBackend(fake);
  endAudioSession();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
});

afterEach(() => {
  engine?.dispose();
  engine = null;
  vi.restoreAllMocks();
  setAudioBackend(null);
});

async function engineWith(...worlds: { name: string; start?: "held" | "playing" }[]): Promise<Engine> {
  return Engine.create({ audioOnly: true, project: { audio: { buses: [{ name: "Master" }] } }, bootstrap: { worlds: [{ name: "Main" }, ...worlds] } });
}
const steps = (e: Engine, n: number) => {
  for (let i = 0; i < n; i++) e.step(1 / 60);
};
const oceanPlays = () => fake.plays.filter((p) => p.path === "sea.wav");

describe("audio follows the World lifecycle (ADR 0615)", () => {
  it("pausing a World gates its sound with the pause's fade; resuming lifts the gate", async () => {
    engine = await engineWith({ name: "Menu" });
    const menu = engine.findWorld("Menu")!;
    await menu.load("scenes/menu.scene.json");
    steps(engine, 2);
    expect(oceanPlays()).toHaveLength(1);
    const key = oceanPlays()[0]!.world!;
    expect(key).toBeGreaterThan(0);

    menu.pause({ audioFadeMs: 300 });
    expect(fake.gates).toEqual([{ world: key, gated: true, rampSeconds: 0.3 }]);
    steps(engine, 3);
    expect(oceanPlays()).toHaveLength(1); // nothing new starts; the voice is held, not stopped
    expect(fake.voices[0]!.stopped).toBe(false);

    menu.resume();
    expect(fake.gates.at(-1)).toMatchObject({ world: key, gated: false });
    expect(fake.gates).toHaveLength(2);
    menu.pause(); // without a fade: the short ramp
    expect(fake.gates.at(-1)).toEqual({ world: key, gated: true, rampSeconds: 0.005 });
  });

  it("play-on-awake waits while the World is held and starts when it plays", async () => {
    engine = await engineWith({ name: "Match", start: "held" });
    const match = engine.findWorld("Match")!;
    await match.load("scenes/menu.scene.json");
    expect(match.state).toBe("held");
    steps(engine, 3);
    expect(oceanPlays()).toHaveLength(0);

    const activated = match.activate();
    steps(engine, 3);
    await activated;
    expect(match.state).toBe("playing");
    expect(oceanPlays()).toHaveLength(1);
    // the gate the hold asked for (if the service was running then) is lifted by now
    const key = oceanPlays()[0]!.world!;
    const last = fake.gates.filter((g) => g.world === key).at(-1);
    if (last) expect(last.gated).toBe(false);
  });

  it("unload fades the World's sound out, then releases it", async () => {
    engine = await engineWith({ name: "Menu" });
    const menu = engine.findWorld("Menu")!;
    await menu.load("scenes/menu.scene.json");
    steps(engine, 2);
    const voice = fake.voices[0]!;
    const key = oceanPlays()[0]!.world!;

    const unloaded = menu.unload();
    let done = false;
    void unloaded.then(() => (done = true));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.fadeOuts).toEqual([{ world: key, seconds: 0.05 }]);
    // nothing is torn down during the fade: the voice is still there, and unload hasn't resolved
    expect(done).toBe(false);
    expect(voice.stopped).toBe(false);
    await unloaded;
    expect(menu.state).toBe("destroyed");
    expect(voice.stopped).toBe(true); // the teardown after the fade stops it
  });

  it("unloading a paused World keeps its sound gated through the fade (no voice resumes to fade out)", async () => {
    engine = await engineWith({ name: "Menu" });
    const menu = engine.findWorld("Menu")!;
    await menu.load("scenes/menu.scene.json");
    steps(engine, 2);
    const key = oceanPlays()[0]!.world!;
    menu.pause();
    expect(fake.gates).toEqual([{ world: key, gated: true, rampSeconds: 0.005 }]);

    const unloaded = menu.unload();
    expect(menu.state).toBe("unloading");
    // the gate isn't lifted on the way out: lifting it would resume the voices for the length of the fade
    expect(fake.gates).toHaveLength(1);
    expect(fake.fadeOuts).toEqual([{ world: key, seconds: 0.05 }]);
    await unloaded;
    expect(menu.state).toBe("destroyed");
    expect(fake.voices[0]!.stopped).toBe(true);
    // its key's gate goes once the World's voices have stopped, so the next World to take the key isn't gated
    expect(fake.gates.at(-1)).toMatchObject({ world: key, gated: false });
  });
});
