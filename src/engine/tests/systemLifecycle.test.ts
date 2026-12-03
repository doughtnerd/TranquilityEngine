import { afterEach, describe, expect, it, vi } from "vitest";
import { Engine, defineSystem, type SystemDef } from "../index";
import { _undefineSystem } from "../core/systems";
import { _setReplacingRegistrations } from "../core/registry";

/** Each test's systems run only in Worlds tagged "lifecycle", so the default World never creates them. */
const log: string[] = [];
const traced = (name: string, extra: Partial<SystemDef> = {}): SystemDef =>
  defineSystem({
    name,
    phase: "update",
    worlds: ["lifecycle"],
    onCreate: (ctx) => log.push(`create ${name} ${ctx.world.name}`),
    onUpdate: (_rows, ctx) => log.push(`update ${name} ${ctx.world.name}`),
    onDestroy: (ctx) => log.push(`destroy ${name} ${ctx.world.name}`),
    ...extra,
  } as SystemDef);

const defined: string[] = [];
const define = (name: string, extra?: Partial<SystemDef>): SystemDef => {
  defined.push(name);
  return traced(name, extra);
};

afterEach(() => {
  for (const name of defined.splice(0)) _undefineSystem(name);
  log.length = 0;
});

describe("system lifecycle (ADR 0678)", () => {
  it("creates once per World before the first update, and destroys when the World goes, in reverse order", async () => {
    define("test.life.A");
    define("test.life.B", { after: ["test.life.A"] });
    const engine = await Engine.create({ headless: true });
    const one = engine.createWorld({ name: "One", tags: ["lifecycle"] });
    const two = engine.createWorld({ name: "Two", tags: ["lifecycle"] });
    expect(log).toEqual([]); // nothing until the World runs
    engine.step(1 / 60);
    engine.step(1 / 60);
    const ofOne = log.filter((l) => l.endsWith(" One"));
    expect(ofOne).toEqual(["create test.life.A One", "create test.life.B One", "update test.life.A One", "update test.life.B One", "update test.life.A One", "update test.life.B One"]);
    expect(log.filter((l) => l.startsWith("create") && l.endsWith(" Two"))).toHaveLength(2);
    log.length = 0;
    one.destroy();
    expect(log).toEqual(["destroy test.life.B One", "destroy test.life.A One"]);
    log.length = 0;
    two.destroy();
    engine.step(1 / 60);
    expect(log).toEqual(["destroy test.life.B Two", "destroy test.life.A Two"]);
    engine.dispose();
  });

  it("destroys a system removed from a World and creates one added to it", async () => {
    define("test.life.Removed");
    defined.push("test.life.Added");
    defineSystem({ name: "test.life.Added", phase: "update", worlds: ["elsewhere"], onCreate: (ctx) => log.push(`create Added ${ctx.world.name}`), onUpdate() {} });
    const engine = await Engine.create({ headless: true });
    const world = engine.createWorld({ name: "W", tags: ["lifecycle"] });
    engine.step(1 / 60);
    log.length = 0;
    world.removeSystem("test.life.Removed");
    world.addSystem("test.life.Added");
    engine.step(1 / 60);
    expect(log).toEqual(["destroy test.life.Removed W", "create Added W"]);
    engine.dispose();
  });

  it("swaps instances when a script reload replaces a system: the old one's onDestroy, then the new one's onCreate", async () => {
    define("test.life.Reloaded");
    const engine = await Engine.create({ headless: true });
    engine.createWorld({ name: "W", tags: ["lifecycle"] });
    engine.step(1 / 60);
    log.length = 0;
    _setReplacingRegistrations(true);
    try {
      defineSystem({ name: "test.life.Reloaded", phase: "update", worlds: ["lifecycle"], onCreate: () => log.push("create new"), onUpdate: () => log.push("update new") });
    } finally {
      _setReplacingRegistrations(false);
    }
    engine.step(1 / 60);
    expect(log).toEqual(["destroy test.life.Reloaded W", "create new", "update new"]);
    engine.dispose();
  });

  it("contains a throwing onCreate: the error is logged and the system still updates", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    define("test.life.Throws", {
      onCreate: () => {
        throw new Error("boom");
      },
    });
    const engine = await Engine.create({ headless: true });
    engine.createWorld({ name: "W", tags: ["lifecycle"] });
    engine.step(1 / 60);
    expect(error).toHaveBeenCalledWith(`[myco] System "test.life.Throws" threw in onCreate:`, expect.any(Error));
    expect(log).toContain("update test.life.Throws W");
    error.mockRestore();
    engine.dispose();
  });

  it("refuses a system without onUpdate", () => {
    expect(() => defineSystem({ name: "test.life.NoUpdate", phase: "update" } as unknown as SystemDef)).toThrow(/has no onUpdate/);
  });
});
