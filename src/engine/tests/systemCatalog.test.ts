import { describe, expect, it } from "vitest";
import { Engine, GameBehavior, GameObject, defineSystem } from "../index";
import { World } from "../core/World";
import { _undefineSystem, listSystemCatalog } from "../core/systems";
import { worldsMatch } from "../core/worlds";

// ADR 0032, T2 in docs/architecture/worlds-and-netcode-plan.md.

const runs: string[] = [];
const counting = (name: string, worlds: string[]) =>
  defineSystem({ name, worlds, onUpdate: (_rows, state) => void runs.push(`${name}@${state.world.name}`) });

counting("test.cat.Somewhere", ["somewhere"]);
counting("test.cat.Default", ["default"]);

const world = (name: string, tags: string[]) => new World("runtime", {}, { name, tags });

describe("the system catalog (T2)", () => {
  it("lists built-ins for every World and defined systems with their filters", () => {
    const catalog = listSystemCatalog();
    expect(catalog.find((s) => s.name === "engine.UpdateScripts")).toEqual({ name: "engine.UpdateScripts", kind: "system", group: "engine.SimulationSystemGroup", root: "engine.SimulationSystemGroup", worlds: ["*"], builtin: true });
    expect(catalog.find((s) => s.name === "engine.PhysicsStep")).toMatchObject({ builtin: true, worlds: ["*"] });
    expect(catalog.find((s) => s.name === "test.cat.Somewhere")).toMatchObject({ name: "test.cat.Somewhere", kind: "system", worlds: ["somewhere"], builtin: false });
    const builtins = catalog.map((s) => s.builtin);
    expect(builtins).toEqual([...builtins].sort((x, y) => Number(y) - Number(x))); // built-ins first
  });

  it("matches a \"*\" filter against any tags", () => {
    expect(worldsMatch(["*"], ["server"])).toBe(true);
    expect(worldsMatch(["*"], [])).toBe(true);
    expect(worldsMatch(["client", "*"], ["editor"])).toBe(true);
  });

  it("defineSystem only registers; a World runs the catalog systems its tags select", () => {
    const a = world("A", ["somewhere"]);
    const b = world("B", ["elsewhere"]);
    expect(a.systemNames()).toContain("test.cat.Somewhere");
    expect(b.systemNames()).not.toContain("test.cat.Somewhere");
    expect(b.systemNames()).not.toContain("test.cat.Default");
  });

  it("a system added to one World doesn't run in another", () => {
    const a = world("A", ["elsewhere"]);
    const b = world("B", ["elsewhere"]);
    a.addSystem("test.cat.Somewhere");
    runs.length = 0;
    a.scheduler.run("update", 1 / 60);
    b.scheduler.run("update", 1 / 60);
    expect(runs).toEqual(["test.cat.Somewhere@A"]);
    expect(b.systemNames()).not.toContain("test.cat.Somewhere");
  });

  it("removes systems by name, even ones the tags select; adding and removing are idempotent", () => {
    const a = world("A", ["somewhere"]);
    a.removeSystem("test.cat.Somewhere");
    a.removeSystem("test.cat.Somewhere");
    expect(a.systemNames()).not.toContain("test.cat.Somewhere");
    a.addSystem("test.cat.Somewhere");
    a.addSystem("test.cat.Somewhere");
    expect(a.systemNames().filter((n) => n === "test.cat.Somewhere")).toHaveLength(1);
  });

  it("throws for names that aren't in the catalog", () => {
    expect(() => world("A", ["default"]).addSystem("test.cat.Nope")).toThrow(/Unknown system "test.cat.Nope"/);
  });

  it("built-in engine systems are catalog entries a World can leave out", async () => {
    const editor = new World("editor");
    expect(editor.systemNames()).toEqual(expect.arrayContaining(["engine.FixedUpdateScripts", "engine.PhysicsPush", "engine.UpdateScripts", "engine.LateUpdateScripts"]));
    expect(editor.systemNames()).not.toContain("test.cat.Default"); // game systems stay out of the Editor World
    // Physics entries do nothing in a World without a physics world.
    expect(() => editor.scheduler.run("fixedUpdate", 1 / 60)).not.toThrow();

    const engine = await Engine.create({ headless: true });
    let updates = 0;
    class Counter extends GameBehavior {
      update() {
        updates++;
      }
    }
    GameObject.create("c").addBehavior(Counter);
    engine.step(1 / 60);
    expect(updates).toBe(1);
    engine.world.removeSystem("engine.UpdateScripts");
    engine.step(1 / 60);
    expect(updates).toBe(1);
    expect(engine.world.systemNames()).not.toContain("engine.UpdateScripts");
    engine.world.addSystem("engine.UpdateScripts");
    engine.step(1 / 60);
    expect(updates).toBe(2);
    engine.dispose();
  });

  it("systems defined after a World exists join it if its tags match, and leave when undefined", () => {
    const late = world("Late", ["late"]);
    const other = world("Other", ["default"]);
    const removed = world("Removed", ["late"]);
    removed.removeSystem("test.cat.Late");
    expect(late.systemNames()).not.toContain("test.cat.Late");
    counting("test.cat.Late", ["late"]);
    expect(late.systemNames()).toContain("test.cat.Late");
    expect(other.systemNames()).not.toContain("test.cat.Late");
    expect(removed.systemNames()).not.toContain("test.cat.Late");
    _undefineSystem("test.cat.Late");
    expect(late.systemNames()).not.toContain("test.cat.Late");
  });

  it("orders each World's members with after/before, built-ins first by default", () => {
    defineSystem({ name: "test.cat.Before", worlds: ["ordered"], before: ["engine.UpdateScripts"], onUpdate() {} });
    defineSystem({ name: "test.cat.After", worlds: ["ordered"], after: ["test.cat.Missing"], onUpdate() {} });
    expect(world("O", ["ordered"]).scheduler.order("update")).toEqual(["engine.NetReceive", "engine.Lobby", "engine.ReplicationReceive", "engine.ReplicationInterpolate", "engine.PredictionSmooth", "engine.CameraViewOffsets", "engine.UIEventDispatch", "engine.InputFrame", "engine.UIHostEvents", "engine.UIScreensBack", "engine.UIHostFrame", "engine.UIControlMapper", "test.cat.Before", "engine.UpdateScripts", "crowds.Step", "test.cat.After"]);
  });

  it("the default World keeps today's system order", async () => {
    const engine = await Engine.create({ headless: true });
    // The network systems (ADR 0033) are in every World but do nothing in one that isn't networked.
    // Buoyancy (ADR 0072) runs before the 3D push and does nothing without Buoyancy components.
    // The 3D physics systems (ADR 0045) do nothing in a World without 3D physics.
    // The physics and navigation systems come from first-party plugins (ADR 0135): 2D and 3D physics
    // each restore their interpolated bodies before the fixedUpdate scripts.
    // The physics restores still run before the fixedUpdate scripts; adding the ragdoll systems (ADR 0375) moved them after
    // the network tick systems, which they don't depend on.
    // The animation systems (ADR 0370, 0372) do nothing in a World without Animators, tweens or timelines.
    // The predicted group (ADR 0679) runs after fixed-step scripts and navigation, before the fixed animation step and the
    // physics pushes; its replay restorer is a no-op outside re-simulation.
    // The UI systems (ADR 0423) do nothing in a World without UI views; the screen stack's cancel check (ADR 0668) nothing
    // without screens. The Crowds plugin steps crowds after the update scripts (ADR 0786 §4), nothing without a Crowd.
    expect(engine.world.scheduler.order("fixedUpdate")).toEqual(["engine.NetReceiveTick", "engine.NetInputTick", "engine.PhysicsRestoreInterpolated", "engine.Physics3DRestoreInterpolated", "engine.InputTick", "engine.PredictionTick", "engine.InputNetSend", "engine.InputNetApply", "engine.InputTickEventScripts", "engine.FixedUpdateScripts", "engine.NavSync", "engine.NavStep", "engine.NavWriteBack", "engine.InputNetReplay", "animation.PredictedRootMotion", "animation.FixedEvaluate", "ragdoll.Drive", "engine.PhysicsPush", "engine.PhysicsStep", "engine.PhysicsWriteBack", "engine.PhysicsEvents", "engine.Buoyancy", "engine.Physics3DPush", "engine.Physics3DStep", "engine.Physics3DWriteBack", "ragdoll.ReadBack", "engine.Physics3DEvents"]);
    // The input systems (ADR 0335–0337) do nothing in a World without input devices or action sets;
    // UI navigation (ADR 0340) does nothing without a focused element or laid-out UI.
    expect(engine.world.scheduler.order("input")).toEqual(["engine.InputDevices", "engine.InputPairing", "engine.InputRebind", "engine.InputEvaluate", "engine.UINavigation", "engine.InputEventScripts", "water.DepthMaps", "terrain.Data"]);
    expect(engine.world.scheduler.order("update")).toEqual(["engine.NetReceive", "engine.Lobby", "engine.ReplicationReceive", "engine.ReplicationInterpolate", "engine.PredictionSmooth", "engine.CameraViewOffsets", "engine.UIEventDispatch", "engine.InputFrame", "engine.UIHostEvents", "engine.UIScreensBack", "engine.UIHostFrame", "engine.UIControlMapper", "engine.UpdateScripts", "crowds.Step", "test.cat.Default"]);
    // Camera view offsets are zeroed before the update scripts (ADR 0436).
    // The Lines plugin samples trails, the Decals plugin ages spawned decals and the Camera Shake plugin sends and
    // sums impulses after late scripts (ADR 0395, 0396, 0436). Buoyancy bodies and the Water plugin push the frame's
    // water footprints after late scripts too, and do nothing in a World that draws no water (ADR 0663).
    expect(engine.world.scheduler.order("lateUpdate")).toEqual(["animation.Timeline", "animation.Gather", "animation.Evaluate", "animation.Apply", "engine.LateUpdateScripts", "engine.NetInputSend", "engine.ReplicationSend", "engine.NetSend", "engine.UIViewBind", "engine.UIHostFlush", "engine.UIHostSync", "engine.UIMedia", "engine.UIAnimation", "engine.BuoyancyWater", "water.Disturbers", "water.Events", "lines.Trails", "decals.Pool", "cameraShake.Sources", "cameraShake.Listen", "engine.AudioZones", "engine.Audio"]);
    engine.dispose();
  });
});
