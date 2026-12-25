// ADR 0827 §6.2 (render core stages, task A13): what the engine's material plugins of list A13 give Babylon. For every plugin
// class of the list, in the options its tests and callers use, the entries of `getCustomCode` for both stages (vertex,
// fragment) and both languages (WGSL, GLSL), in the order they are given, and what `getUniforms` and `getSamplers` declare.
// Moving a plugin's code into a `SlotContribution` (`slotContribution()`, `MycoMaterialPlugin` composing Babylon's entries
// from it) must leave all of it byte for byte as it was: this test passed before the move, on the unmodified source, and
// is the acceptance for it. Babylon composes its shaders from exactly these entries (and the plugins' order, which
// `slotInjection.test.ts` checks for four plugins), so the shader text is identical when they are.
//
// The expected text is in `materialPluginCodeA13/<case>.json`, one file a case. It was written from the unmodified source by
// `npx vitest run src/engine/render/babylon/materialPluginCodeA13.test.ts -u` (vitest's file snapshots; a case with no file
// writes it on its first run). Regenerate only to record a change of code that is meant: a move must not change a file.
// `getUniforms` is recorded without its empty `vertex`/`fragment` strings (Babylon reads them as absent).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { UnregisterAllMaterialPlugins } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { World } from "../../core/World";
import { Color as EngineColor } from "../../core/math";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { defaultBlock } from "../../scene/particleBlocks";
import type { ContextKind, GraphInputValue, ParticleGraph, ParticleGraphSystem } from "../../scene/particleGraph";
import { newGraphId, systemTemplate } from "../../scene/particleGraphFormat";
import { nullEngine } from "../../tests/pbrShaderSource";
import { Graphics } from "../Graphics";
import type { ParticleCommand, ParticleSystem } from "../components";
import { WaterSurface } from "../water/WaterSurface";
import { MycoAreaShapePlugin } from "./areaLightShapes";
import { MycoBabylonShaderFixes } from "./babylonShaderFixes";
import { MycoCloudShadowPlugin } from "./cloudShadowMaterial";
import { MycoDecalPlugin } from "./decals";
import { MycoDecalSurfacePlugin } from "./decalSurface";
import { MycoDepthPrepassAlphaPlugin } from "./depthPrepassAlpha";
import { MycoOverdrawPlugin } from "./overdrawView";
import { MycoParallaxPlugin } from "./parallax";
import { BabylonParticles } from "./particles";
import { BabylonWater } from "./water";
import { MycoWindPlugin, type DetailShaderState } from "./terrain/detailMaterial";
import { TerrainMaterialPlugin, type TerrainShaderState } from "./terrain/terrainMaterial";

/** Entries of one `getCustomCode` call, in the order Babylon gets them, or null. */
type Entries = [string, string][] | null;

interface Captured {
  code: { wgsl: { vertex: Entries; fragment: Entries }; glsl: { vertex: Entries; fragment: Entries } };
  uniforms: { wgsl: unknown; glsl: unknown };
  samplers: string[];
}

const LANGUAGES = { wgsl: ShaderLanguage.WGSL, glsl: ShaderLanguage.GLSL } as const;

/** What `plugin` gives Babylon, through Babylon's own plugin API. */
function capture(plugin: MaterialPluginBase): Captured {
  const entries = (stage: string, language: ShaderLanguage): Entries => {
    const code = plugin.getCustomCode(stage, language);
    return code ? Object.entries(code) : null;
  };
  const uniforms = (language: ShaderLanguage): unknown => {
    const { ubo, vertex, fragment, ...rest } = (plugin.getUniforms(language) ?? {}) as { ubo?: unknown[]; vertex?: string; fragment?: string };
    return { ubo: ubo ?? [], ...(vertex ? { vertex } : {}), ...(fragment ? { fragment } : {}), ...rest };
  };
  const samplers: string[] = [];
  plugin.getSamplers(samplers);
  return {
    code: {
      wgsl: { vertex: entries("vertex", LANGUAGES.wgsl), fragment: entries("fragment", LANGUAGES.wgsl) },
      glsl: { vertex: entries("vertex", LANGUAGES.glsl), fragment: entries("fragment", LANGUAGES.glsl) },
    },
    uniforms: { wgsl: uniforms(LANGUAGES.wgsl), glsl: uniforms(LANGUAGES.glsl) },
    samplers,
  };
}

/** `plugin`'s capture against the case's file. */
const matches = (name: string, plugin: MaterialPluginBase): Promise<void> => expect(`${JSON.stringify(capture(plugin), null, 1)}\n`).toMatchFileSnapshot(`./materialPluginCodeA13/${name}.json`);

describe("the plugins of list A13 give Babylon this code (ADR 0827 §6.2)", () => {
  const engine = nullEngine("wgsl");
  const scene = new Scene(engine);
  /** A fresh PBR material carrying none of Babylon's registered plugins (the engine's always-on plugins are dropped first). */
  const pbr = (): PBRMaterial => {
    UnregisterAllMaterialPlugins();
    return new PBRMaterial("m", scene);
  };
  afterAll(() => {
    scene.dispose();
    engine.dispose();
  });

  describe("Babylon's shader fixes", () => {
    it("fixes", () => matches("fixes", new MycoBabylonShaderFixes(pbr())));
  });

  describe("area lights' shapes", () => {
    for (const ubo of [true, false]) {
      it(`shapes, ${ubo ? "with" : "without"} uniform buffers`, () => {
        const m = pbr();
        Object.defineProperty(engine, "supportsUniformBuffers", { value: ubo, configurable: true });
        return matches(`areaShapes-${ubo ? "ubo" : "flat"}`, new MycoAreaShapePlugin(m));
      });
    }
  });

  describe("cloud shadows, depth prepass cut, overdraw", () => {
    it("cloud shadows", () => matches("cloudShadows", new MycoCloudShadowPlugin(pbr())));
    it("depth prepass alpha", () => matches("depthPrepassAlpha", new MycoDepthPrepassAlphaPlugin(pbr())));
    it("overdraw on a PBR material", () => matches("overdrawPbr", new MycoOverdrawPlugin(pbr())));
    it("overdraw on a standard material", () => {
      UnregisterAllMaterialPlugins();
      return matches("overdrawStandard", new MycoOverdrawPlugin(new StandardMaterial("s", scene)));
    });
  });

  describe("decals", () => {
    for (const blend of ["alpha", "multiply", "additive"] as const) it(`decal, ${blend}`, () => matches(`decal-${blend}`, new MycoDecalPlugin(pbr() as Material, blend, null, { affects: { albedo: false, normal: true, mask: true }, normalBlend: 0.5 })));
    it("decal surface read", () => matches("decalSurface", new MycoDecalSurfacePlugin(pbr())));
  });

  describe("parallax", () => {
    it("before it compiled (the fewest steps)", () => matches("parallax-fresh", new MycoParallaxPlugin(pbr())));
    for (const tier of ["Low", "Ultra"] as const) {
      it(`occlusion on tier ${tier}`, () => {
        const before = Graphics.quality;
        try {
          Graphics._apply(tier);
          const plugin = new MycoParallaxPlugin(pbr());
          plugin.mode = "occlusion";
          const defines = new MaterialDefines();
          (defines as unknown as Record<string, unknown>).BUMP = true;
          plugin.prepareDefines(defines as never, scene);
          return matches(`parallax-${tier}`, plugin);
        } finally {
          Graphics._apply(before);
        }
      });
    }
  });

  describe("terrain", () => {
    const texture = {} as never;
    const terrain = (): TerrainShaderState => ({ size: [64, 64, 30, 65], info: [1, 0.7, 1, 1], layers: [[1, 1, 1, 8]], heights: texture, splat0: texture, splat1: texture, albedo: texture, normal: texture });
    it("terrain surface", () => matches("terrain-surface", new TerrainMaterialPlugin(pbr(), terrain())));
    it("terrain shadow depth (vertex only)", () => matches("terrain-depth", new TerrainMaterialPlugin(pbr(), terrain(), true)));
    it("detail wind", () => {
      const four: [number, number, number, number] = [0, 0, 0, 0];
      const state: DetailShaderState = { frame: { eye: four, wind: four, windB: four, prevEye: four, prevWind: four }, a: four, b: four, healthy: four, dry: four };
      return matches("detail-wind", new MycoWindPlugin(pbr(), state));
    });
  });
});

describe("the plugins built by their hosts give Babylon this code (ADR 0827 §6.2)", () => {
  describe("water", () => {
    let plugin: MaterialPluginBase;
    let teardown: () => void;
    beforeAll(async () => {
      Assets.clearSources();
      Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
      const myco = await Engine.create({ headless: true });
      await SceneManager.load("s.json");
      const babylon = nullEngine("wgsl");
      const scene = new Scene(babylon);
      const water = new BabylonWater(scene);
      const w = GameObject.create("sea").addBehavior(WaterSurface);
      myco.step(1 / 60);
      water.sync(myco.world as unknown as World, [w]);
      const mesh = scene.meshes.find((m) => m.name === "myco-water")!;
      plugin = (mesh.material as PBRMaterial).pluginManager!.getPlugin("MycoWater") as MaterialPluginBase;
      teardown = () => {
        water.dispose();
        scene.dispose();
        babylon.dispose();
        myco.dispose();
      };
    });
    afterAll(() => teardown());
    it("water", () => matches("water", plugin));
  });

  describe("kernel particles drawn with a material", () => {
    const graph = (material: string, opts: { trail?: boolean; blending?: "alpha" | "additive" } = {}): ParticleGraph => {
      const g: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
      const sys = systemTemplate(g, "empty", [0, 0]);
      g.systems.push(sys);
      sys.settings.simulation = "gpu";
      sys.settings.capacity = 64;
      const add = (c: ContextKind, sys: ParticleGraphSystem, type: string, inputs: Record<string, GraphInputValue>): void => {
        const b = defaultBlock(type, newGraphId(g, "b"));
        Object.assign(b.inputs, inputs);
        sys[c].blocks.push(b);
      };
      add("spawn", sys, "spawn.rate", { rate: 60 });
      add("initialize", sys, "init.lifetime", { lifetime: 1 });
      sys.output.settings.material = material;
      sys.output.settings.blending = opts.blending ?? "alpha";
      if (opts.trail) sys.extraOutputs = [{ type: "trail", settings: { ...sys.output.settings, material: "materials/fx.material.json", trailLength: 8 }, blocks: [] }];
      return g;
    };
    const system = (g: ParticleGraph): ParticleSystem =>
      ({
        isActiveAndEnabled: true,
        effect: "",
        embeddedEffect: JSON.parse(JSON.stringify(g)),
        overrides: {},
        playOnAwake: true,
        timeScale: 1,
        tint: EngineColor.white,
        emissionScale: 1,
        destroyOnFinish: false,
        seed: 3,
        _commands: [] as ParticleCommand[],
        _state: { playing: false, paused: false, time: 0, count: 0, alive: false },
        node: { name: "Fx" },
      }) as unknown as ParticleSystem;

    it("an alpha-blended output (sorted)", () => withPlugins(graph("materials/fx.material.json"), (p) => matches("kernel-alpha", p[0]!)));
    it("an additive output", () => withPlugins(graph("materials/fx.material.json", { blending: "additive" }), (p) => matches("kernel-additive", p[0]!)));
    it("a trail output", () => withPlugins(graph("", { trail: true }), (p) => matches("kernel-trail", p[0]!)));

    /** Runs `body` with the kernel draws' plugins while their host is alive. */
    async function withPlugins(g: ParticleGraph, body: (plugins: MaterialPluginBase[]) => Promise<void>): Promise<void> {
      const babylon = new NullEngine(); // the JavaScript executor: a WebGL-style engine
      const scene = new Scene(babylon);
      const camera = new TargetCamera("camera", new Vector3(0, 0, 10), scene);
      camera.setTarget(Vector3.Zero());
      scene.activeCamera = camera;
      const base = new PBRMaterial("fx", scene);
      const player = new BabylonParticles({
        scene,
        particlePreview: () => null,
        worldMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        texture: () => Promise.reject(new Error("no textures")),
        tierScale: () => 1,
        kernelExecutors: ["js"],
        material: () => base,
        materialCopy: (_path, name) => {
          const m = base.clone(name);
          return { material: m, dispose: () => m.dispose() };
        },
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const c = system(g);
        for (let i = 0; i < 5; i++) player.sync([c], 1 / 30, 1 / 30);
        const found = (scene.meshes as Mesh[])
          .filter((m) => m.name.startsWith("particles:Fx:"))
          .map((m) => (m.material as PBRMaterial).pluginManager?.getPlugin("MycoKernelParticles") as MaterialPluginBase | undefined)
          .filter((p): p is MaterialPluginBase => !!p);
        expect(found.length).toBeGreaterThan(0);
        await body(found);
      } finally {
        warn.mockRestore();
        player.dispose();
        scene.dispose();
        babylon.dispose();
      }
    }
  });
});
