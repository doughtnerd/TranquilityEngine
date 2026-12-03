import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Engine,
  GameObject,
  PresentationSystemGroup,
  SimulationSystemGroup,
  SystemGroup,
  Transform,
  defineComponent,
  defineSystem,
  f32,
  system,
  systemGroup,
  updateAfter,
  updateBefore,
  updateInGroup,
  type ISystem,
  type Query,
  type RunChildren,
  type SystemState,
} from "../index";
import { _undefineSystem } from "../core/systems";
import { World } from "../core/World";

const Speed = defineComponent("test.groups.Speed", { v: f32 });
const Zone = defineComponent("test.groups.Zone", { pull: f32 });

/** Each test's systems run in the default World and Worlds tagged "groups". */
const WORLDS = ["default", "groups"];
const log: string[] = [];
const defined: string[] = [];
afterEach(() => {
  for (const id of defined.splice(0).reverse()) _undefineSystem(id);
  log.length = 0;
  vi.restoreAllMocks();
});

async function world() {
  const engine = await Engine.create({ headless: true });
  return { engine, world: engine.world };
}

describe("class systems (ADR 0679)", () => {
  it("get one instance per World, any number of cached queries, and the same SystemState in every hook", async () => {
    const instances: object[] = [];
    defined.push("test.groups.Pull");
    @system("test.groups.Pull", { worlds: WORLDS })
    class Pull implements ISystem {
      private movers!: Query;
      private zones!: Query;
      private seen: SystemState | null = null;
      onCreate(state: SystemState): void {
        instances.push(this);
        this.seen = state;
        this.movers = state.query(Transform, Speed);
        this.zones = state.query(Zone);
        expect(state.query(Transform, Speed)).toBe(this.movers); // cached by terms
      }
      onUpdate(state: SystemState): void {
        expect(state).toBe(this.seen);
        let pull = 0;
        for (const z of this.zones) pull += (z.zone as { pull: number }).pull;
        for (const m of this.movers) (m.speed as { v: number }).v += pull;
        log.push(`${state.world.name} ${this.movers.rows().count}`);
      }
    }
    void Pull;
    const { engine, world: w } = await world();
    engine.createWorld({ name: "H", tags: WORLDS });
    const mover = World._runIn(w, () => GameObject.create("M"));
    mover.addData(Speed, { v: 0 });
    World._runIn(w, () => GameObject.create("Z")).addData(Zone, { pull: 2 });
    engine.step(1 / 60);
    expect(instances).toHaveLength(2);
    expect(instances[0]).not.toBe(instances[1]);
    expect(mover.getData(Speed)!.v).toBe(2);
    expect(log).toContain(`${w.name} 1`);
    expect(log).toContain("H 0");
    engine.dispose();
  });

  it("register after every decorator, in any order, so placement written above or below @system counts", async () => {
    defined.push("test.groups.First", "test.groups.Second");
    @updateInGroup(PresentationSystemGroup)
    @system("test.groups.Second", { worlds: WORLDS })
    @updateAfter("test.groups.First")
    class Second implements ISystem {
      onUpdate(): void {
        log.push("second");
      }
    }
    @system("test.groups.First", { worlds: WORLDS })
    @updateInGroup(PresentationSystemGroup)
    class First implements ISystem {
      onUpdate(): void {
        log.push("first");
      }
    }
    void [First, Second];
    const { engine, world: w } = await world();
    const order = w.scheduler.order(PresentationSystemGroup);
    expect(order.indexOf("test.groups.First")).toBeLessThan(order.indexOf("test.groups.Second"));
    engine.step(1 / 60);
    expect(log).toEqual(["first", "second"]);
    engine.dispose();
  });
});

describe("update groups (ADR 0679)", () => {
  it("run their children through their own onUpdate, which may skip or repeat them", async () => {
    defined.push("test.groups.Twice", "test.groups.Inner");
    let enabled = true;
    @systemGroup("test.groups.Twice", { worlds: WORLDS })
    @updateInGroup(SimulationSystemGroup)
    class Twice extends SystemGroup {
      override onUpdate(_state: SystemState, runChildren: RunChildren): void {
        if (!enabled) return;
        runChildren();
        runChildren(null, 0.5);
      }
    }
    defineSystem({ name: "test.groups.Inner", group: Twice, worlds: WORLDS, onUpdate: (_rows, state) => void log.push(`inner ${state.dt}`) });
    const { engine } = await world();
    engine.step(1 / 60);
    expect(log).toEqual([`inner ${1 / 60}`, "inner 0.5"]);
    log.length = 0;
    enabled = false;
    engine.step(1 / 60);
    expect(log).toEqual([]);
    engine.dispose();
  });

  it("switch off everything inside when disabled, and a disabled system stays created", async () => {
    defined.push("test.groups.Off", "test.groups.InOff", "test.groups.Toggle");
    @systemGroup("test.groups.Off", { worlds: WORLDS })
    class Off extends SystemGroup {}
    let toggle: SystemState | null = null;
    let offGroup: SystemState | null = null;
    defineSystem({ name: "test.groups.InOff", group: Off, worlds: WORLDS, onUpdate: () => void log.push("in off") });
    defineSystem({
      name: "test.groups.Toggle",
      worlds: WORLDS,
      before: [Off],
      onCreate: (state) => void (toggle = state),
      onUpdate: () => void log.push("toggle"),
      onDestroy: () => void log.push("toggle destroyed"),
    });
    @system("test.groups.OffWatcher", { worlds: WORLDS })
    @updateBefore("test.groups.Toggle")
    class OffWatcher implements ISystem {
      onUpdate(state: SystemState): void {
        offGroup ??= state;
      }
    }
    defined.push("test.groups.OffWatcher");
    void OffWatcher;
    const { engine, world: w } = await world();
    engine.step(1 / 60);
    expect(log).toEqual(["toggle", "in off"]);
    log.length = 0;
    toggle!.enabled = false;
    engine.step(1 / 60);
    expect(log).toEqual(["in off"]);
    expect(w.systemNames()).toContain("test.groups.Toggle");
    w.removeSystem("test.groups.Off"); // a group out takes its systems with it
    log.length = 0;
    engine.step(1 / 60);
    expect(log).toEqual([]);
    expect(w.systemNames()).not.toContain("test.groups.InOff");
    expect(offGroup).not.toBeNull();
    engine.dispose();
  });

  it("order siblings only: naming a system in another group is ignored with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    defined.push("test.groups.Late", "test.groups.Early");
    defineSystem({ name: "test.groups.Late", group: PresentationSystemGroup, worlds: WORLDS, onUpdate: () => void log.push("late") });
    defineSystem({ name: "test.groups.Early", worlds: WORLDS, after: ["test.groups.Late"], onUpdate: () => void log.push("early") });
    const { engine } = await world();
    engine.step(1 / 60);
    expect(log).toEqual(["early", "late"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`System "test.groups.Early" orders against "test.groups.Late", which is in another group`));
    engine.dispose();
  });

  it("put a system whose group isn't defined in the simulation group, with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    defined.push("test.groups.Lost");
    defineSystem({ name: "test.groups.Lost", group: "test.groups.Nowhere", worlds: WORLDS, onUpdate: () => void log.push("lost") });
    const { engine, world: w } = await world();
    engine.step(1 / 60);
    expect(log).toEqual(["lost"]);
    expect(w.scheduler.order(SimulationSystemGroup)).toContain("test.groups.Lost");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"test.groups.Nowhere", which isn't defined`));
    engine.dispose();
  });

  it("list a World's groups and systems as a tree, roots in frame order", async () => {
    const { engine, world: w } = await world();
    const tree = w.scheduler.tree();
    expect(tree.map((t) => t.id)).toEqual(["engine.InitializationSystemGroup", "engine.FixedStepSimulationSystemGroup", "engine.SimulationSystemGroup", "engine.PresentationSystemGroup"]);
    expect(tree[0].children.find((c) => c.id === "engine.InputSystemGroup")?.kind).toBe("group");
    expect(tree[1].children.find((c) => c.id === "engine.PredictedSimulationSystemGroup")?.kind).toBe("group");
    expect(tree[3].children.find((c) => c.id === "engine.UISystemGroup")?.children.map((c) => c.id)).toContain("engine.UIHostFlush");
    engine.dispose();
  });

  it("refuse the old phase and predicted options, naming the group that replaced them", () => {
    expect(() => defineSystem({ name: "test.groups.Old", phase: "update", onUpdate() {} } as never)).toThrow(/replaced by `group`/);
  });
});

describe("the scheduler's dependencies (ADR 0679)", () => {
  it("core's system modules import nothing from networking: the predicted group is net's", () => {
    const dir = join(__dirname, "../core");
    const modules = readdirSync(dir).filter((f) => /^(system|scheduler|query)\w*\.ts$/.test(f) && !f.includes(".test."));
    expect(modules).toEqual(expect.arrayContaining(["systems.ts", "scheduler.ts", "systemCatalog.ts", "systemGroups.ts"]));
    for (const f of modules) expect(readFileSync(join(dir, f), "utf8"), f).not.toMatch(/from "\.\.\/net\//);
  });
});
