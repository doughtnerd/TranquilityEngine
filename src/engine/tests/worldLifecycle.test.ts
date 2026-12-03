// ADR 0615: a World's lifecycle (held, activating, playing, paused, unloading, destroyed), through the public handle.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameBehavior, SceneManager, Time, defineSystem, type WorldChange, type WorldHandle } from "../index";
import { _undefineSystem } from "../core/systems";
import { registerComponent } from "../core/registry";
import { _observeWorldLifecycle } from "../core/worldLifecycle";

/** What every Probe saw, in order. */
let log: string[];
/** Milliseconds each Probe's start() takes (to exercise activation's budget). */
let startCost = 0;

class Probe extends GameBehavior {
  awake(): void {
    log.push("awake");
  }
  onEnable(): void {
    log.push("onEnable");
  }
  start(): void {
    const until = performance.now() + startCost;
    while (performance.now() < until) {
      // busy: a start() that takes time
    }
    log.push("start");
  }
  update(): void {
    log.push("update");
  }
  onWorldPause(): void {
    log.push("onWorldPause");
  }
  onWorldResume(): void {
    log.push("onWorldResume");
  }
}
registerComponent("test.lifecycle.Probe", Probe);

const probes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, components: [{ type: "test.lifecycle.Probe", data: {} }] }));
const files: Record<string, unknown> = {
  "scenes/one.scene.json": { format: "myco.scene@1", nodes: probes(1) },
  "scenes/many.scene.json": { format: "myco.scene@1", nodes: probes(12) },
  "scenes/empty.scene.json": { format: "myco.scene@1", nodes: [] },
  // Fails at its swap: an unknown component type (ADR 0574 leaves the loaded scenes as they were).
  "scenes/broken.scene.json": { format: "myco.scene@1", nodes: [{ id: "b", name: "B", components: [{ type: "test.lifecycle.NoSuchType", data: {} }] }] },
};

const SYSTEM = "test.worldLifecycle.counter";
let systemRuns: Record<string, number>;

beforeEach(() => {
  log = [];
  startCost = 0;
  systemRuns = {};
  Assets.addSource(Assets.fromObject(files));
  defineSystem({ name: SYSTEM, phase: "update", worlds: ["*"], onUpdate: (_rows, ctx) => void (systemRuns[ctx.world.name] = (systemRuns[ctx.world.name] ?? 0) + 1) });
});
afterEach(() => {
  _undefineSystem(SYSTEM);
  vi.restoreAllMocks();
});

async function engineWith(...configs: { name: string; tags?: string[]; start?: "held" | "playing"; activationBudgetMs?: number }[]): Promise<Engine> {
  return Engine.create({ headless: true, bootstrap: { worlds: [{ name: "Main" }, ...configs] } });
}
const steps = (engine: Engine, n: number) => {
  for (let i = 0; i < n; i++) engine.step(1 / 60);
};

describe("World lifecycle (ADR 0615)", () => {
  it("holds a load at its swap: awake and onEnable run, start and the systems wait until activate()", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    expect(match.state).toBe("playing");
    const load = match.load("scenes/one.scene.json", { hold: true });
    expect(match.loading).toBe(true);
    expect(match.holdPending).toBe(true);
    await load;
    expect(match.state).toBe("held");
    expect(match.holdPending).toBe(false);
    expect(log).toEqual(["awake", "onEnable"]);
    const before = systemRuns.Match ?? 0;
    steps(engine, 5);
    expect(log).toEqual(["awake", "onEnable"]); // no start(), no update()
    expect(systemRuns.Match ?? 0).toBe(before); // its systems don't step

    const activated = match.activate();
    expect(match.activate()).toBe(activated); // asking again gives the same promise once it's activating
    engine.step(1 / 60);
    await activated;
    expect(match.state).toBe("playing");
    expect(log).toEqual(["awake", "onEnable", "start"]);
    engine.step(1 / 60);
    expect(log.at(-1)).toBe("update");
    expect(systemRuns.Match).toBe(before + 1);
    engine.dispose();
  });

  it("spreads activation's start() calls over frames within its budget", async () => {
    const engine = await engineWith({ name: "Match", activationBudgetMs: 4 });
    const match = engine.findWorld("Match")!;
    await match.load("scenes/many.scene.json", { hold: true });
    startCost = 2; // 12 × 2 ms: at least 4 frames at 4 ms a frame
    let done = false;
    void match.activate().then(() => (done = true));
    let frames = 0;
    while (!done && frames < 50) {
      engine.step(1 / 60);
      await Promise.resolve();
      frames++;
    }
    expect(done).toBe(true);
    expect(log.filter((l) => l === "start")).toHaveLength(12);
    expect(frames).toBeGreaterThanOrEqual(4);
    engine.dispose();
  });

  it("starts held from its config: the first replacing load holds, additive loads join it", async () => {
    const engine = await engineWith({ name: "Match", start: "held" });
    const match = engine.findWorld("Match")!;
    expect(match.holdPending).toBe(true);
    expect(match.state).toBe("playing"); // it plays until then, to learn what to load
    await match.load("scenes/one.scene.json");
    expect(match.state).toBe("held");
    await match.load("scenes/empty.scene.json", { additive: true });
    expect(match.state).toBe("held");
    expect(match.holdPending).toBe(false);
    engine.dispose();
  });

  it("pauses and resumes, telling behaviours; a World paused while held resumes held", async () => {
    const engine = await engineWith({ name: "Menu" });
    const menu = engine.findWorld("Menu")!;
    await menu.load("scenes/one.scene.json");
    steps(engine, 2);
    log = [];
    menu.pause();
    expect(menu.state).toBe("paused");
    expect(log).toEqual(["onWorldPause"]);
    steps(engine, 3);
    expect(log).toEqual(["onWorldPause"]); // nothing runs while paused
    menu.resume();
    expect(log).toEqual(["onWorldPause", "onWorldResume"]);
    engine.step(1 / 60);
    expect(log.at(-1)).toBe("update");

    const held = engine.createWorld({ name: "Held" });
    await held.load("scenes/one.scene.json", { hold: true });
    held.pause();
    expect(() => held.activate()).toThrow(/World "Held" is paused; activate\(\) needs held\. Call resume\(\) first\./);
    held.resume();
    expect(held.state).toBe("held");
    engine.dispose();
  });

  it("refuses illegal calls with what to do, and ignores repeated ones", async () => {
    const engine = await engineWith({ name: "Match" }, { name: "Server", tags: ["server"] });
    const match = engine.findWorld("Match")!;
    match.resume(); // playing: nothing to do
    await expect(match.activate()).resolves.toBeUndefined(); // playing already
    match.pause();
    match.pause();
    expect(match.state).toBe("paused");
    match.resume();
    await match.load("scenes/one.scene.json", { hold: true });
    void match.activate();
    expect(() => match.pause()).toThrow(/World "Match" is activating; pause\(\) needs held, playing or paused\. Await activate\(\) first\./);
    await expect(match.load("scenes/one.scene.json")).rejects.toThrow(/activating/); // load() rejects; it never throws
    engine.step(1 / 60);

    const server = engine.findWorld("Server")!;
    expect(() => server.pause()).toThrow(/server World/);
    await expect(server.load("scenes/one.scene.json", { hold: true })).rejects.toThrow(/server World/);
    expect(() => engine.createWorld({ name: "S2", tags: ["server"], start: "held" })).toThrow(/server World/);
    await expect(match.load("scenes/one.scene.json", { additive: true, hold: true } as never)).rejects.toThrow(/only a replacing load can hold/);
    engine.dispose();
  });

  it("lets the last replacing load win and cancels by signal", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    const first = match.load("scenes/many.scene.json");
    const second = match.load("scenes/one.scene.json");
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await second;
    engine.step(1 / 60);
    expect(log.filter((l) => l === "awake")).toHaveLength(1); // only "one"'s probe came in

    const controller = new AbortController();
    const aborted = match.load("scenes/many.scene.json", { signal: controller.signal });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(log.filter((l) => l === "awake")).toHaveLength(1); // the old scene stays
    await expect(match.whenReady()).rejects.toMatchObject({ name: "AbortError" }); // the latest load failed
    engine.dispose();
  });

  it("whenReady resolves at once with nothing loading, and after the latest load is ready", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    await expect(match.whenReady()).resolves.toBeUndefined();
    const load = match.load("scenes/one.scene.json");
    const ready = match.whenReady();
    expect(match.ready).toBe(false);
    await load;
    await ready;
    expect(match.ready).toBe(true);
    expect(match.loading).toBe(false);
    engine.dispose();
  });

  it("whenReady rejects when the replacing load failed, even if a later additive load succeeded", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replacing = match.load("scenes/broken.scene.json");
    const additive = match.load("scenes/one.scene.json", { additive: true });
    const ready = match.whenReady();
    await expect(replacing).rejects.toThrow();
    await additive;
    await expect(ready).rejects.toThrow(); // the World doesn't have the scene its replacing load asked for
    expect(match.ready).toBe(false);
    await expect(match.whenReady()).rejects.toThrow();
    // A replacing load that succeeds afterwards makes the World ready again.
    await match.load("scenes/empty.scene.json");
    await expect(match.whenReady()).resolves.toBeUndefined();
    expect(match.ready).toBe(true);
    engine.dispose();
  });

  it("unloads: alive at once false, pending loads reject, resolves destroyed; the last World can't", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    const load = match.load("scenes/many.scene.json");
    const ready = match.whenReady();
    const unloaded = match.unload();
    expect(match.alive).toBe(false);
    expect(match.unload()).toBe(unloaded);
    await expect(load).rejects.toMatchObject({ name: "WorldUnloadedError" });
    await expect(ready).rejects.toMatchObject({ name: "WorldUnloadedError" });
    await unloaded;
    expect(match.state).toBe("destroyed");
    expect(engine.findWorld("Match")).toBeNull();
    expect(() => match.pause()).toThrow(/unloaded/);
    expect(() => engine.findWorld("Main")!.unload()).toThrow(/last World/);
    engine.dispose();
  });

  it("two unloads at once never take the Engine's last World: the second is refused before it changes anything", async () => {
    const engine = await engineWith({ name: "Match" });
    const main = engine.findWorld("Main")!, match = engine.findWorld("Match")!;
    const unloading = match.unload();
    expect(() => main.unload()).toThrow(/last World/);
    expect(main.alive).toBe(true);
    expect(main.state).toBe("playing");
    await unloading;
    expect(engine.findWorld("Match")).toBeNull();
    engine.dispose();
  });

  it("destroy() of the only other World while one unloads is refused: the Engine keeps a live World", async () => {
    const engine = await engineWith({ name: "Match" });
    const main = engine.findWorld("Main")!, match = engine.findWorld("Match")!;
    const unloading = match.unload();
    expect(() => main.destroy()).toThrow(/last World/);
    expect(main.alive).toBe(true);
    await unloading; // the unload still completes
    expect(match.state).toBe("destroyed");
    expect(engine.findWorld("Main")).toBe(main);
    engine.dispose();
  });

  it("a change a listener asks for still waits for every listener when an earlier one changed a loading flag", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    const seen: string[] = [];
    let loaded: Promise<void> | null = null;
    match.onChange((c) => {
      // the first listener starts a load: its loading flag is told to the listeners at once, nested in this change
      if (c.state === "paused" && c.previous === "playing" && !loaded) loaded = match.load("scenes/one.scene.json");
    });
    match.onChange((c) => {
      seen.push(`${c.previous}>${c.state}${c.loading ? " loading" : ""}`);
      if (c.state === "paused" && c.previous === "playing" && !c.loading) {
        match.resume(); // asked inside a listener: applies after the listeners have returned
        seen.push(`state now ${match.state}`);
      }
    });
    match.pause();
    expect(seen).toEqual(["paused>paused loading", "playing>paused", "state now paused", "paused>playing loading"]);
    await loaded;
    engine.dispose();
  });

  it("tells onChange listeners after each change, waits for them before a change they ask for, and unsubscribes", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    const changes: WorldChange[] = [];
    const off = match.onChange((c) => {
      changes.push(c);
      if (c.state === "paused" && c.previous === "playing") {
        match.resume(); // asked inside a listener: applies after this one returns
        changes.push({ ...c, state: "playing", previous: "playing" }); // a marker: this listener finished first
      }
    });
    match.pause();
    expect(changes.map((c) => `${c.previous}>${c.state}`)).toEqual(["playing>paused", "playing>playing", "paused>playing"]);
    off();
    match.pause();
    expect(changes).toHaveLength(3);
    engine.dispose();
  });

  it("a listener or observer removed by an earlier one isn't told, and the ones after it aren't skipped (ADR 0635)", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    const told: string[] = [];
    let offSecond: () => void = () => {};
    match.onChange(() => (told.push("first"), offSecond()));
    offSecond = match.onChange(() => told.push("second"));
    // Observers: the first removes itself, which used to skip the one after it.
    const offA: () => void = _observeWorldLifecycle({ onChange: () => (told.push("observer A"), offA()) });
    const offB = _observeWorldLifecycle({ onChange: () => told.push("observer B") });
    try {
      match.pause();
      expect(told).toEqual(["observer A", "observer B", "first"]);
    } finally {
      offA();
      offB();
    }
    engine.dispose();
  });

  it("keeps real time Engine-wide while game time freezes, and zeroes the fixed-step accumulator on resume", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    let seen = { time: 0, real: 0 };
    class Clock extends GameBehavior {
      update(): void {
        seen = { time: Time.time, real: Time.realtimeSinceStartup };
      }
    }
    registerComponent("test.lifecycle.Clock", Clock);
    Assets.addSource(Assets.fromObject({ "scenes/clock.scene.json": { format: "myco.scene@1", nodes: [{ id: "c", name: "C", components: [{ type: "test.lifecycle.Clock", data: {} }] }] } }));
    await match.load("scenes/clock.scene.json");
    steps(engine, 30);
    const before = seen;
    match.pause();
    steps(engine, 60); // a second paused
    match.resume();
    engine.step(1 / 60);
    expect(seen.time - before.time).toBeCloseTo(1 / 60, 5); // game time didn't run while paused
    expect(seen.real - before.real).toBeCloseTo(61 / 60, 5); // real time did
    engine.dispose();
  });

  it("the editor's per-World Step gives a held World an idle frame: what's held doesn't start", async () => {
    const engine = await engineWith({ name: "Match" });
    const match = engine.findWorld("Match")!;
    await match.load("scenes/one.scene.json", { hold: true });
    engine._stepWorld("Match", 1 / 60);
    expect(log).toEqual(["awake", "onEnable"]); // no start(), no update()
    expect(match.state).toBe("held");
    engine.dispose();
  });

  it("an idle-frame observer that throws is contained: the other Worlds still step", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const engine = await engineWith({ name: "Held" }, { name: "Later" });
    const held = engine.findWorld("Held")!;
    await held.load("scenes/empty.scene.json", { hold: true });
    const off = _observeWorldLifecycle({ idleFrame: () => { throw new Error("boom"); } });
    try {
      const before = systemRuns.Later ?? 0;
      steps(engine, 3);
      expect(systemRuns.Later).toBe(before + 3); // created after the held World, still stepped
      expect(error).toHaveBeenCalledTimes(1); // logged once per message
    } finally {
      off();
    }
    engine.dispose();
  });

  it("the editor's freeze stops a World without changing its state or telling its scripts", async () => {
    const engine = await engineWith({ name: "Match" });
    const match: WorldHandle = engine.findWorld("Match")!;
    await match.load("scenes/one.scene.json");
    steps(engine, 2);
    log = [];
    engine._freezeWorld("Match", true);
    steps(engine, 3);
    expect(log).toEqual([]);
    expect(match.state).toBe("playing");
    expect(engine._viewStates().find((v) => v.name === "Match")).toMatchObject({ frozen: true, paused: true, state: "playing" });
    engine._freezeWorld("Match", false);
    engine.step(1 / 60);
    expect(log).toEqual(["update"]);
    engine.dispose();
  });

  it("SceneManager.whenReady is the in-World form", async () => {
    const engine = await engineWith();
    await SceneManager.load("scenes/one.scene.json");
    await expect(SceneManager.whenReady()).resolves.toBeUndefined();
    engine.dispose();
  });
});
