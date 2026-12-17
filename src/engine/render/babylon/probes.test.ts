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
import { allocationsIn } from "../../tests/allocationProfile";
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
  // W2-A: a steady frame of the probes (`sync`, then `captures` and each capture's `probeView`, as the renderer's per-view
  // visibility asks) makes nothing in `probes.ts`. Not drawn here (Babylon's NullEngine can't draw a capture's faces),
  // so their captures stay pending: three listed each frame. Before, over these 400 frames: a new list a
  // `captures` (with a record, a position and a key string per capture), a view a `probeView`, and in `sync` a Set, a
  // tuple per probe, a copy of the entries, new lists for the captures and the hits, a centre and a size record per
  // probe, a Vector3 for the capture's position, a hit record per probe and the flattened comparison list.
  it("allocates nothing in a steady frame of sync, captures and probe views (W2-A)", async () => {
    for (const [i, refresh] of (["onLoad", "onLoad", "everyFrame"] as const).entries()) {
      const n = GameObject.create(`probe${i}`);
      n.transform!.position.set(i * 10, 2, 3);
      n.addBehavior(ReflectionProbe, { size: new Vector3(4, 4, 4), refresh });
    }
    const list = [box("everything")];
    const sceneWide = () => list;
    const world = World.require();
    let views = 0;
    const frame = () => {
      engine.step(1 / 60);
      probes.sync(world, sceneWide, true);
      const captures = probes.captures();
      for (let k = 0; k < captures.length; k++) if (probeView(captures[k]!).heightPx > 0) views++;
    };
    for (let i = 0; i < 20000; i++) frame(); // once-a-frame code reaches V8's optimising tier
    const keys = probes.captures().map((c) => c.key);
    expect(new Set(keys).size).toBe(3);
    const version = probes.version;
    views = 0;
    const measure = () => allocationsIn(/render\/babylon\/probes\.ts/, () => {
      for (let i = 0; i < 400; i++) frame();
    });
    let found = await measure();
    for (let i = 0; i < 4 && found.length; i++) {
      await new Promise((r) => setTimeout(r, 50)); // a busy machine optimises later
      for (let j = 0; j < 2000; j++) frame();
      found = await measure();
    }
    expect(found).toEqual([]);
    expect(views).toBeGreaterThanOrEqual(1200);
    expect(probes.captures().map((c) => c.key)).toEqual(keys); // the same captures, the same records
    expect(probes.captures()[0]).toBe(probes.captures()[0]);
    expect(probes.version).toBe(version); // nothing moved: `lookup` answers as before
    expect(probes.state(0)).toEqual({ captured: 3, probes: 3, reflecting: 0 });
  }, 120_000);
});
