// ADR 0542 §3: each probe capture has a view of its own (selected by distance from the probe at its face resolution,
// nothing off-screen) and draws the render list chosen for it.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import "@babylonjs/core/Materials/standardMaterial.js"; // the default material a capture draws a box with
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Graphics, ReflectionProbe, SceneManager, Vector3 } from "../../index";
import { PROBE_RESOLUTION } from "../probeBoxes";
import { BabylonProbes, probeView } from "./probes";

describe("probe captures' own selections (ADR 0542 §3)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let probes: BabylonProbes;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    probes = new BabylonProbes(scene);
    Graphics.quality = "High";
  });
  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    probes.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  /** A box at the probe (so a capture draws it, ADR 0697 §2). */
  const box = (name: string) => {
    const m = CreateBox(name, {}, scene);
    m.position.set(1, 2, 3);
    m.computeWorldMatrix(true);
    return m;
  };

  it("lists this frame's captures with a probe view each, and captures each with the list chosen for it", () => {
    const n = GameObject.create("probe");
    n.transform!.position.set(1, 2, 3);
    n.addBehavior(ReflectionProbe, { size: new Vector3(4, 4, 4) });
    const sceneWide = [box("everything")];
    engine.step(1 / 60);
    probes.sync(World.require(), () => sceneWide, true);
    const [capture, ...more] = probes.captures();
    expect(more).toEqual([]);
    expect(capture.position).toEqual([1, 2, 3]);
    expect(capture.resolution).toBe(PROBE_RESOLUTION[Graphics.tier.reflectionProbes]);
    const view = probeView(capture);
    expect(view).toMatchObject({ key: capture.key, kind: "probe", position: [1, 2, 3], heightPx: capture.resolution, persistent: false, occlusion: false, projection: "perspective" });
    expect(view.fovY).toBeCloseTo(Math.PI / 2);
    // Every point is inside every plane: a cube capture sees all round.
    for (let p = 0; p < 6; p++) expect(view.planes[p * 4] * 1e6 + view.planes[p * 4 + 1] * -1e6 + view.planes[p * 4 + 2] * 3 + view.planes[p * 4 + 3]).toBeGreaterThanOrEqual(0);
    const chosen = [box("level2")];
    probes.capture(null, (key) => (key === capture.key ? chosen : null));
    const drawn = () => scene.reflectionProbes[0].renderList?.map((m) => m.name);
    expect(drawn()).toEqual(["level2"]); // less what a face can't show (ADR 0697): nothing here
    // Without a list of its own, it captures what `sync` gave it.
    engine.step(1 / 60);
    probes.sync(World.require(), () => sceneWide, true);
    probes.capture(null, () => null);
    expect(drawn()).toEqual(["everything"]);
  });
  it("captures nothing on a tier with probes off, a baked probe whose map is missing included", () => {
    Graphics.quality = "Low";
    expect(Graphics.tier.reflectionProbes).toBe("off");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const refresh of ["onLoad", "baked"] as const) {
        const n = GameObject.create(`probe-${refresh}`);
        n.addBehavior(ReflectionProbe, { size: new Vector3(4, 4, 4), refresh, bakedMap: refresh === "baked" ? "probes/missing.env" : "" });
      }
      engine.step(1 / 60);
      probes.sync(World.require(), () => [box("everything")], true);
      expect(probes.captures()).toEqual([]);
      expect(probes.textures()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
  it("captures again where an onLoad probe is now when it was moved while disabled", () => {
    const n = GameObject.create("probe");
    n.transform!.position.set(1, 2, 3);
    const probe = n.addBehavior(ReflectionProbe, { size: new Vector3(4, 4, 4) });
    const list = [new Mesh("m", scene)];
    const frame = () => {
      engine.step(1 / 60);
      probes.sync(World.require(), () => list, true);
      const views = probes.captures();
      probes.capture(null);
      return views;
    };
    for (let i = 0; i < 4; i++) frame();
    expect(frame()).toEqual([]); // captured: nothing more to draw
    probe.enabled = false;
    n.transform!.position.set(10, 2, 3);
    expect(frame()).toEqual([]);
    probe.enabled = true;
    expect(frame().map((c) => c.position)).toEqual([[10, 2, 3]]);
  });
});
