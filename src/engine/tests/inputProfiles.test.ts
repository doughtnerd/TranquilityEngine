import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input, InputContext, InputPlayers, Storage, button, defineActions, defineInputContext, type InputContextSpec } from "../index";

// ADR 0339: player input profiles that add and remove mappings and name the action each change is
// for. Driven through Input.inject and PlayerInput, read through prompts, actions, rebind results
// and the files saveBindings writes.

defineActions("test.inputProfiles.Actions", {
  jump: button(),
  crouch: button(),
  fire: button(),
  honk: button(),
  bomb: button("<Keyboard>/b"),
});

const ON_FOOT = "test.inputProfiles.onFoot";
const onFoot: InputContextSpec = {
  name: ON_FOOT,
  mappings: [
    { action: "crouch", control: "<Keyboard>/c" },
    { action: "jump", control: "<Keyboard>/space" },
    { action: "fire", control: "<Keyboard>/f" },
  ],
};
defineInputContext(onFoot);

const DT = 1 / 60;
let engine: Engine;
let padIds: number[] = [];

beforeEach(async () => {
  Input.reset();
  defineInputContext(onFoot);
  engine = await Engine.create({ headless: true });
  GameObject.create("OnFoot").addBehavior(InputContext, { context: ON_FOOT, priority: 10, player: 0 });
  engine.step(DT);
});

afterEach(() => {
  for (const id of padIds) Input.inject.gamepadDisconnected(id);
  padIds = [];
  engine.step(DT);
  Input.inject.releaseAll();
  engine.dispose();
  vi.restoreAllMocks();
});

const p0 = () => InputPlayers.get(0)!;
const step = (frames = 1) => {
  for (let i = 0; i < frames; i++) engine.step(DT);
};
/** Press and release keys, a frame each. */
const tap = (...keys: string[]) => {
  for (const k of keys) Input.inject.keyDown(k);
  step();
  for (const k of keys) Input.inject.keyUp(k);
  step();
};
/** Whether keys pressed together perform an action. */
const performs = (action: string, ...keys: string[]): boolean => {
  for (const k of keys) Input.inject.keyDown(k);
  step();
  const performed = p0().performed(action);
  for (const k of keys) Input.inject.keyUp(k);
  step();
  return performed;
};
const pad = (id: number) => {
  padIds.push(id);
  Input.inject.gamepadConnected({ id, name: `Pad ${id}`, family: "xbox" });
  step();
};
const saved = (profile: string) => Storage.load<Record<string, unknown>>(`input.${profile}.json`, "settings");
const staleWarnings = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("no longer matches"));

describe("adding mappings (ADR 0339)", () => {
  it("adds a mapping for a device the action has none for, in the context that holds the action", async () => {
    pad(3);
    expect(p0().prompt("jump", "xbox")).toBeNull();
    expect(() => p0().rebind("jump", { device: "gamepad" })).toThrow(/add one with \{ add: true \}/);
    const pending = p0().rebind("jump", { add: true, device: "gamepad" });
    Input.inject.keyDown("k"); // another device group: ignored
    step();
    Input.inject.keyUp("k");
    Input.inject.gamepadButton(3, 3, 1); // north
    step();
    expect(await pending).toMatchObject({ canceled: false, control: "<Gamepad>/buttonNorth", conflicts: [] });
    Input.inject.gamepadButton(3, 3, 0);
    step();
    expect(p0().prompt("jump", "xbox")).toMatchObject({ label: "Y", context: ON_FOOT });
    Input.inject.gamepadButton(3, 3, 1);
    step();
    expect(p0().performed("jump")).toBe(true);
    Input.inject.gamepadButton(3, 3, 0);
    step();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("Space"); // the keyboard mapping is untouched

    await p0().saveBindings("added");
    expect(await saved("added")).toEqual({
      format: 2,
      overrides: {},
      additions: { [ON_FOOT]: [{ action: "test.inputProfiles.Actions:jump", control: "<Gamepad>/buttonNorth" }] },
      removals: {},
      accessibility: {},
    });
  });

  it("adds a second key, puts an action with no mappings in the default context, and reports conflicts with added mappings", async () => {
    const second = p0().rebind("fire", { add: true, device: "keyboard" });
    tap("g");
    expect(await second).toMatchObject({ canceled: false, control: "<Keyboard>/g" });
    expect(p0().prompt("fire", "keyboard")!.label).toBe("F"); // the first mapping still names it
    expect(performs("fire", "g")).toBe(true);
    expect(performs("fire", "f")).toBe(true);

    const honk = p0().rebind("honk", { add: true, device: "keyboard" });
    tap("h");
    await honk;
    expect(p0().prompt("honk", "keyboard")).toMatchObject({ label: "H", context: "default" });

    const clash = p0().rebind("jump", { device: "keyboard" });
    tap("g");
    expect((await clash).conflicts).toEqual([`${ON_FOOT}: fire`]);
  });

  it("rebinds an added mapping in place, and adds a chord when asked", async () => {
    const add = p0().rebind("honk", { add: true, device: "keyboard" });
    tap("h");
    await add;
    const change = p0().rebind("honk", { device: "keyboard" });
    tap("j");
    await change;
    expect(p0().prompt("honk", "keyboard")!.label).toBe("J");
    const chord = p0().rebind("crouch", { add: true, device: "keyboard", chord: true, context: ON_FOOT });
    Input.inject.keyDown("control");
    step();
    tap("x");
    Input.inject.keyUp("control");
    step();
    expect(await chord).toMatchObject({ canceled: false, chord: ["<Keyboard>/control", "<Keyboard>/x"] });
    expect(performs("crouch", "control", "x")).toBe(true);
    await p0().saveBindings("chord");
    expect((await saved("chord"))!.additions).toEqual({
      default: [{ action: "test.inputProfiles.Actions:honk", control: "<Keyboard>/j" }],
      [ON_FOOT]: [{ action: "test.inputProfiles.Actions:crouch", composite: "modifier", modifier: ["<Keyboard>/control"], control: "<Keyboard>/x" }],
    });
  });
});

describe("unbinding (ADR 0339)", () => {
  it("removes a context's mapping into removals and deletes an added one outright", async () => {
    pad(4);
    const add = p0().rebind("jump", { add: true, device: "gamepad" });
    Input.inject.gamepadButton(4, 0, 1);
    step();
    await add;
    Input.inject.gamepadButton(4, 0, 0);
    step();

    expect(p0().unbind("jump", { device: "keyboard" })).toBe(true);
    expect(p0().prompt("jump", "keyboard")).toBeNull();
    expect(performs("jump", "space")).toBe(false);
    expect(p0().unbind("jump", { device: "keyboard" })).toBe(false); // nothing left
    expect(p0().prompt("jump", "xbox")!.label).toBe("A");
    await p0().saveBindings("unbound");
    expect(await saved("unbound")).toMatchObject({ additions: { [ON_FOOT]: [{ control: "<Gamepad>/buttonSouth" }] }, removals: { [ON_FOOT]: [{ index: 1, action: "jump" }] } });

    expect(p0().unbind("jump", { device: "gamepad" })).toBe(true);
    expect(p0().prompt("jump", "xbox")).toBeNull();
    await p0().saveBindings("unbound");
    expect(await saved("unbound")).toMatchObject({ additions: {}, removals: { [ON_FOOT]: [{ index: 1, action: "jump" }] } });

    p0().resetBindings();
    step();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("Space");
    await p0().saveBindings("unbound");
    expect(await saved("unbound")).toMatchObject({ overrides: {}, additions: {}, removals: {} });
  });

  it("skips removed mappings in conflict checks, and unbinds in a named context", async () => {
    expect(p0().unbind("bomb", { device: "keyboard", context: ON_FOOT })).toBe(false); // bomb is only in the default context
    expect(p0().unbind("bomb", { device: "keyboard", context: "default" })).toBe(true);
    const r = p0().rebind("jump", { device: "keyboard" });
    tap("b");
    expect((await r).conflicts).toEqual([]);
    expect(() => p0().unbind("nope", { device: "keyboard" })).toThrow(/no action "nope"/);
  });

  it("rebinds a mapping of a named context the player doesn't have active, as unbind removes one (a vehicle's while on foot)", async () => {
    const vehicle = "test.inputProfiles.vehicle";
    defineInputContext({ name: vehicle, mappings: [{ action: "honk", control: "<Keyboard>/h" }] });
    const r = p0().rebind("honk", { device: "keyboard", context: vehicle });
    tap("j");
    expect(await r).toMatchObject({ canceled: false, control: "<Keyboard>/j" });
    GameObject.create("Car").addBehavior(InputContext, { context: vehicle, priority: 20, player: 0 });
    step();
    expect(p0().prompt("honk", "keyboard")).toMatchObject({ label: "J", context: vehicle });
    expect(performs("honk", "j")).toBe(true);
    expect(performs("honk", "h")).toBe(false);
  });

  it("round-trips additions, removals and overrides through save and load", async () => {
    const add = p0().rebind("fire", { add: true, device: "keyboard" });
    tap("g");
    await add;
    p0().unbind("crouch", { device: "keyboard" });
    const change = p0().rebind("jump", { device: "keyboard" });
    tap("k");
    await change;
    await p0().saveBindings("trip");
    expect(await saved("trip")).toMatchObject({
      format: 2,
      overrides: { [`${ON_FOOT}/1/jump/control`]: "<Keyboard>/k" },
      additions: { [ON_FOOT]: [{ action: "test.inputProfiles.Actions:fire", control: "<Keyboard>/g" }] },
      removals: { [ON_FOOT]: [{ index: 0, action: "crouch" }] },
    });
    p0().resetBindings();
    step();
    expect(p0().prompt("crouch", "keyboard")!.label).toBe("C");
    expect(await p0().loadBindings("trip")).toBe(true);
    step();
    expect(p0().prompt("crouch", "keyboard")).toBeNull();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("K");
    expect(performs("fire", "g")).toBe(true);
  });
});

describe("resetting one action (ADR 0656)", () => {
  it("drops only that action's overrides, additions and removals; later additions keep working", async () => {
    pad(5);
    // jump: added on the pad (the first addition), its key replaced; fire: a second key added after it; crouch: removed.
    const add = p0().rebind("jump", { add: true, device: "gamepad" });
    Input.inject.gamepadButton(5, 3, 1);
    step();
    await add;
    Input.inject.gamepadButton(5, 3, 0);
    step();
    const key = p0().rebind("jump", { device: "keyboard" });
    tap("u");
    await key;
    const second = p0().rebind("fire", { add: true, device: "keyboard" });
    tap("g");
    await second;
    const fireKey = p0().rebind("fire", { device: "keyboard" });
    tap("r");
    await fireKey;
    expect(p0().unbind("crouch", { device: "keyboard" })).toBe(true);

    // What a per-action Reset would drop (ADR 0661): an override or addition (jump, fire), a removal (crouch).
    expect(["jump", "fire", "crouch"].map((a) => p0().hasBindingChanges(a))).toEqual([true, true, true]);
    expect(p0().hasBindingChanges()).toBe(true);
    expect(() => p0().hasBindingChanges("nope")).toThrow(/no action "nope"/);

    expect(p0().resetBindings("jump")).toBe(true);
    expect(p0().hasBindingChanges("test.inputProfiles.Actions:jump")).toBe(false);
    expect(p0().hasBindingChanges("fire")).toBe(true);
    step();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("Space");
    expect(p0().prompt("jump", "xbox")).toBeNull();
    expect(performs("fire", "g")).toBe(true); // the addition after jump's moved down and still works
    expect(p0().prompt("fire", "keyboard")!.label).toBe("R");
    expect(p0().prompt("crouch", "keyboard")).toBeNull();
    expect(p0().resetBindings("test.inputProfiles.Actions:jump")).toBe(false); // nothing left to drop
    expect(p0().resetBindings("crouch")).toBe(true);
    expect(p0().hasBindingChanges("crouch")).toBe(false);
    step();
    expect(p0().prompt("crouch", "keyboard")!.label).toBe("C");
    expect(() => p0().resetBindings("nope")).toThrow(/no action "nope"/);

    await p0().saveBindings("reset-one");
    expect(await saved("reset-one")).toEqual({
      format: 2,
      overrides: { [`${ON_FOOT}/2/fire/control`]: "<Keyboard>/r" },
      additions: { [ON_FOOT]: [{ action: "test.inputProfiles.Actions:fire", control: "<Keyboard>/g" }] },
      removals: {},
      accessibility: {},
    });
  });
});

describe("saved profile formats (ADR 0339)", () => {
  it("upgrades a format 1 file on load, giving each override its mapping's action, and saves format 2", async () => {
    await Storage.save("input.legacy.json", { format: 1, overrides: { [`${ON_FOOT}/1/control`]: "<Keyboard>/k", [`${ON_FOOT}/9/control`]: "<Keyboard>/z" }, accessibility: { invertY: ["look"] } }, "settings");
    expect(await p0().loadBindings("legacy")).toBe(true);
    step();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("K");
    expect(performs("jump", "k")).toBe(true);
    await p0().saveBindings("legacy");
    expect(await saved("legacy")).toEqual({
      format: 2,
      overrides: { [`${ON_FOOT}/1/jump/control`]: "<Keyboard>/k" }, // the override past the context's end is dropped
      additions: {},
      removals: {},
      accessibility: { invertY: ["look"] },
    });
  });

  it("resets saved changes whose mapping no longer targets their action, with one warning per context", async () => {
    await Storage.save(
      "input.stale.json",
      {
        format: 2,
        overrides: { [`${ON_FOOT}/1/jump/control`]: "<Keyboard>/k", [`${ON_FOOT}/2/fire/control`]: "<Keyboard>/g" },
        additions: {},
        removals: { [ON_FOOT]: [{ index: 0, action: "crouch" }] },
        accessibility: {},
      },
      "settings",
    );
    // A game update reorders the context: jump first, then crouch, then fire.
    defineInputContext({ ...onFoot, mappings: [onFoot.mappings[1], onFoot.mappings[0], onFoot.mappings[2]] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await p0().loadBindings("stale")).toBe(true);
    step();
    expect(staleWarnings(warn)).toEqual([`[myco] Saved binding for "crouch" in "${ON_FOOT}" no longer matches the context; it was reset.`]);
    expect(p0().prompt("jump", "keyboard")!.label).toBe("Space"); // not K on crouch's mapping
    expect(p0().prompt("crouch", "keyboard")!.label).toBe("C"); // the removal was for index 0, now jump: dropped too
    expect(p0().prompt("fire", "keyboard")!.label).toBe("G"); // fire is still at index 2
    step(3);
    expect(staleWarnings(warn)).toHaveLength(1);
    await p0().saveBindings("stale");
    expect(await saved("stale")).toMatchObject({ overrides: { [`${ON_FOOT}/2/fire/control`]: "<Keyboard>/g" }, removals: {} });
  });
});

describe("saved accessibility settings", () => {
  it("leaves out settings of the wrong shape, with one warning, and keeps the rest and the bindings working", async () => {
    await Storage.save(
      "input.badA11y.json",
      {
        format: 2,
        overrides: {},
        additions: {},
        removals: {},
        // A hand-edited file: a name instead of a list, a dead zone that isn't a number, a repeat without an interval.
        accessibility: { holdToToggle: "jump", deadzone: "lots", repeat: { delay: 0.2 }, invertY: ["look"], sensitivity: { look: 2 } },
      },
      "settings",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await p0().loadBindings("badA11y")).toBe(true);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      "[myco] Saved input accessibility settings were ignored: holdToToggle must be a list of action names. deadzone (lots) must be a number of at least 0. repeat.interval (undefined) must be a number of seconds above 0.",
    ]);
    expect(p0().accessibility).toEqual({ invertY: ["look"], sensitivity: { look: 2 } });
    expect(performs("jump", "space")).toBe(true); // evaluation doesn't throw on the bad list
    expect(p0().held("jump")).toBe(false); // and jump isn't hold-to-toggle
  });

  it("refuses a file of a newer format with a warning, keeping the bindings (ADR 0587, 0631)", async () => {
    await Storage.save("input.future.json", { format: 3, overrides: { [`${ON_FOOT}/1/jump/control`]: "<Keyboard>/k" }, accessibility: { invertY: ["look"] } }, "settings");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await p0().loadBindings("future")).toBe(false);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(["[myco] input.future.json is format 3, newer than this version of Myco reads (2); update the game to load it."]);
    step();
    expect(p0().prompt("jump", "keyboard")!.label).toBe("Space");
    expect(p0().accessibility).toEqual({});
  });

  it("refuses settings of the wrong shape when set, as a saved file's are left out", () => {
    expect(() => (p0().accessibility = { deadzone: Number.NaN })).toThrow(/deadzone \(NaN\)/);
    expect(() => (p0().accessibility = { invertY: "look" as unknown as string[] })).toThrow(/invertY must be a list/);
    expect(() => (p0().accessibility = { sensitivity: { look: Infinity } })).toThrow(/sensitivity/);
    expect(p0().accessibility).toEqual({});
  });
});
