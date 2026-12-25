// ADR 0827 stage (a), task A6: the `terrain` builtin's maker, called with the options the Terrain plugin's own factory
// hands `makeBuiltin("terrain")`. It gives the Terrain plugin's feature (`TerrainBuiltinOptions.feature`) the
// Babylon drawing, the frame's main-view camera and the detail sources, and returns the feature as a facade whose drawer the
// renderer runs: the plugin's `TerrainRenderer` syncs a Terrain, reports its counts, and lets go of it when it is destroyed.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { encodePng } from "../../core/png";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Terrain } from "../../../plugins/terrain/runtime/Terrain";
import { HEIGHT_MAX } from "../../../plugins/terrain/runtime/heightmap";
import { createTerrainFeature } from "../../../plugins/terrain/runtime/terrainFeature";
import { whenTerrainLoaded } from "../../../plugins/terrain/runtime/terrainLoading";
import { Camera } from "../components";
import { _registeredRenderFeatures } from "../renderFeatures";
import { BabylonRenderer } from "./BabylonRenderer";
import { babylonBuiltinOf } from "./builtinFacade";
import { make } from "./builtinTerrain";
import type { TerrainBuiltinOptions } from "../feature";
import type { BabylonFeature, BabylonFeatureHost } from "./feature";
import { BabylonTerrainDrawing } from "./terrain/terrainDrawing";

/** What the plugin's factory hands the host's `terrain` drawer: the factory run over a host that keeps the options. */
function terrainOptions(): TerrainBuiltinOptions {
  let options: TerrainBuiltinOptions | null = null;
  createTerrainFeature({ makeBuiltin: (_key: string, o: TerrainBuiltinOptions) => ((options = o), { sync() {}, dispose() {} }) } as never);
  return options!;
}

const N = 33;

async function heightmapUrl(): Promise<string> {
  const data = new Uint16Array(N * N).fill(Math.round(0.25 * HEIGHT_MAX));
  const png = await encodePng({ width: N, height: N, channels: 1, depth: 16, data });
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

describe("the terrain builtin's maker (ADR 0827 A6)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;
  let engine: Engine;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "terrain/g.terrain.json": { format: "myco.terrain@1", size: [64, 64], height: 30, heightmap: "asset:terrain/g.png", splat: [], layers: [{}] },
        "terrain/g.png": await heightmapUrl(),
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
  });
  afterEach(() => {
    renderer?.dispose();
    renderer = null;
    nullEngine.dispose();
    Assets.clearSources();
  });

  /** A renderer whose one plugin feature is the terrain builtin, made by the maker over the renderer's core host. */
  function rendererOfTerrain(): { drawer: () => BabylonFeature } {
    let drawer: BabylonFeature | null = null;
    const factory = (h: BabylonFeatureHost): BabylonFeature => {
      const made = make({ babylon: h } as never, terrainOptions());
      drawer = babylonBuiltinOf(made);
      return drawer!;
    };
    const spec = _registeredRenderFeatures().find((r) => r.spec.name === "terrain")!.spec;
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { spec: { ...spec, lazy: false }, load: async () => factory }, factory }], { studio: null });
    return { drawer: () => drawer! };
  }

  it("draws a Terrain through the plugin's feature, reports its counts and lets go of it", async () => {
    const { drawer } = rendererOfTerrain();
    GameObject.create("cam").addBehavior(Camera);
    const node = GameObject.create("ground");
    const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/g.terrain.json" });
    await whenTerrainLoaded("terrain/g.terrain.json");
    for (let i = 0; i < 50 && !terrain.loaded; i++) {
      await new Promise((r) => setTimeout(r, 5));
      engine.step(1 / 60);
    }
    renderer!.sync(world);
    expect(renderer!.diagnostics().features.terrain).toMatchObject({ terrains: 1, patches: expect.any(Number) });
    expect(drawer().diagnostics!()).toMatchObject({ terrains: 1 });
    // A steady frame hands back the same counts object: nothing is allocated for it.
    expect(drawer().diagnostics!()).toBe(drawer().diagnostics!());
    renderer!.release(terrain);
    GameObject.destroy(node);
    engine.step(0);
    renderer!.sync(world);
    expect(renderer!.diagnostics().features.terrain).toMatchObject({ terrains: 0 });
  });

  it("hands the plugin's feature a drawing that makes Babylon's terrain objects, and the main view's camera", () => {
    let seen: unknown = null;
    let eye: number[] | null = null;
    const options = terrainOptions();
    const wrapped = { ...options, feature: (d: Parameters<typeof options.feature>[0]) => {
      seen = d.create("t");
      const info = { eye: new Float64Array(3), fovY: 0, orthographic: false, orthoHalfHeight: 0, heightPx: 0 };
      d.view(info);
      eye = Array.from(info.eye);
      return options.feature(d);
    } };
    let drawer: BabylonFeature | null = null;
    const factory = (h: BabylonFeatureHost): BabylonFeature => ((drawer = babylonBuiltinOf(make({ babylon: h } as never, wrapped))), drawer!);
    const spec = _registeredRenderFeatures().find((r) => r.spec.name === "terrain")!.spec;
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { spec: { ...spec, lazy: false }, load: async () => factory }, factory }], { studio: null });
    expect(seen).toBeInstanceOf(BabylonTerrainDrawing);
    expect(eye).toHaveLength(3); // no camera yet in this scene: the view answers without throwing
    (seen as BabylonTerrainDrawing).dispose();
  });
});
