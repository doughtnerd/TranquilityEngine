import { afterEach, describe, expect, it, vi } from "vitest";
import { Engine, defineSystem } from "../index";
import { _undefineBuiltinSystem, _undefineSystem, defineBuiltinSystem, type BuiltinSystem } from "../core/systems";

// ADR 0582: an engine system that throws is contained like a defined system: logged, and the frame goes on.

const builtins: BuiltinSystem[] = [];
const defined: string[] = [];
const engines: Engine[] = [];

afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  for (const b of builtins.splice(0)) _undefineBuiltinSystem(b);
  for (const name of defined.splice(0)) _undefineSystem(name);
  vi.restoreAllMocks();
});

describe("engine systems that throw (ADR 0582)", () => {
  it("are logged once per message, and every other system keeps running each frame", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let message = "first failure";
    const broken: BuiltinSystem = { name: "engine.test.Broken", phase: "update", onUpdate: () => { throw new Error(message); } };
    builtins.push(broken);
    defineBuiltinSystem(broken);
    let ranAfter = 0;
    let ranLate = 0;
    defined.push("test.errors.After", "test.errors.Late");
    defineSystem({ name: "test.errors.After", phase: "update", after: ["engine.test.Broken"], onUpdate: () => void ranAfter++ });
    defineSystem({ name: "test.errors.Late", phase: "lateUpdate", onUpdate: () => void ranLate++ });
    const engine = await Engine.create({ headless: true });
    engines.push(engine);

    for (let i = 0; i < 3; i++) expect(() => engine.step(1 / 60)).not.toThrow();
    expect(ranAfter).toBe(3);
    expect(ranLate).toBe(3);
    const logs = () => errors.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('Engine system "engine.test.Broken" threw'));
    expect(logs()).toHaveLength(1);
    expect(logs()[0]).toContain("first failure");

    message = "second failure"; // a different error is logged too
    engine.step(1 / 60);
    engine.step(1 / 60);
    expect(logs()).toHaveLength(2);
    expect(logs()[1]).toContain("second failure");
    expect(ranAfter).toBe(5);
  });
});
