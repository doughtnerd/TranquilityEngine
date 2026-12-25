// ADR 0827 stage (a), task A3: `RenderHost.makeBuiltin` builds the engine's own drawers on the Babylon backend. Each
// key's drawer loads (`loadBuiltin`), is built through the render interface's host in a renderer on Babylon's NullEngine
// under its plugin's registered spec, draws what its components ask for on a sync, lets go of a destroyed component, and
// is disposed with the renderer. Terrain's waits for its shape (task A6).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Component } from "../../core/Component";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Sky } from "../../../plugins/sky/runtime/Sky";
import { uiDrawProvider } from "../../ui/drawProvider";
import { defaultEmitter, PARTICLES_FORMAT, type ParticleEffect } from "../../scene/particles";
import type { ModelMesh } from "../../scene/models";
import { MeshRenderer, ParticleSystem, SpriteRenderer } from "../components";
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature } from "../feature/host";
import type { DrawableId } from "../feature/ids";
import { LightProbeVolume } from "../probeVolume/LightProbeVolume";
import { _registeredRenderFeatures } from "../renderFeatures";
import type { SkinGeometry } from "../skinning/skinData";
import type { SkinnedDraw, SkinnedDraws } from "../skinning/skinnedDraws";
import { WaterSurface } from "../water/WaterSurface";
import { BabylonRenderer } from "./BabylonRenderer";
import { babylonBuiltinOf } from "./builtinFacade";
import { drawableOf, meshOfDrawable } from "./drawableIds";
import type { BabylonFeature, BabylonFeatureHost } from "./feature";
import { BabylonRenderHost } from "./featureHost";
import { loadBuiltin } from "./hostBuiltins";
import { BabylonMeshes } from "./meshes";
import { BabylonProbeVolumes } from "./probeVolumes";
import { BabylonSky } from "./sky/BabylonSky";
import { BabylonSprites } from "./sprites";
import { BabylonUIFeature } from "./uiFeature";
import { WaterFeature } from "./waterFeature";

/** Each builtin key's plugin feature, whose registered spec (phase, component types) the builtin is built under. */
const PLUGIN: Record<Exclude<BuiltinFeatureKey, "terrain">, string> = {
  meshes: "meshes",
  sprites: "sprites",
  skinning: "skinning",
  probeVolumes: "lightProbeVolumes",
  particles: "particles",
  sky: "sky",
  ui: "ui",
  water: "water",
};

/** A canvas whose 2D context draws nothing: Node has none, and the UI drawer's GUI texture needs one. */
function fakeCanvas(width: number, height: number) {
  const ctx: Record<string, unknown> = { font: "16px sans-serif", canvas: null, measureText: (s: string) => ({ width: s.length * 8, actualBoundingBoxAscent: 16, actualBoundingBoxDescent: 0 }) };
  for (const m of ["save", "restore", "clearRect", "fillRect", "scale", "translate", "rotate", "beginPath", "closePath", "clip", "fill", "stroke", "fillText", "strokeText", "drawImage", "setTransform", "moveTo", "lineTo", "arc", "rect"]) ctx[m] = () => undefined;
  const canvas = { width, height, getContext: () => ctx, style: {}, toDataURL: () => "" };
  ctx.canvas = canvas;
  return canvas;
}

const GEOMETRY: SkinGeometry = {
  positions: new Float32Array([1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1]),
  tangents: null,
  skin: { influences: 4, joints: [0, 0, 0, 0, 1, 0, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0] },
  morphTargets: [],
};
const MODEL = { name: "body", materials: [], surfaces: [], data: { positions: GEOMETRY.positions, normals: GEOMETRY.normals, uvs: new Float32Array(4), indices: new Uint32Array([0, 1, 0]), groups: [] } } as unknown as ModelMesh;

const EFFECT: ParticleEffect = { emitters: [{ ...defaultEmitter("E"), startLife: 10, startSpeed: 0, emission: { rateOverTime: 0, rateOverDistance: 0, bursts: [{ time: 0, count: 1, cycles: 1, interval: 0.1, probability: 1 }] } }] };

describe("the engine's drawers built through the render interface (ADR 0827 A3)", () => {
  let nullEngine: NullEngine;
  let engine: Engine;
  let renderer: BabylonRenderer | null = null;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
    (nullEngine as unknown as { createCanvas: typeof fakeCanvas }).createCanvas = fakeCanvas;
  });
  afterEach(() => {
    renderer?.dispose();
    renderer = null;
    nullEngine.dispose();
    Assets.clearSources();
  });

  /**
   * A renderer whose one plugin feature is the builtin `key`, made through a `BabylonRenderHost` under its plugin's spec.
   * The renderer runs the Babylon drawer behind the facade (as the adapter does for a builtin); a feature that isn't a
   * facade (skinning's: the plugin's own over the builtin's port) runs as it is.
   */
  async function rendererOf<K extends Exclude<BuiltinFeatureKey, "terrain">>(key: K, options: BuiltinFeatures[K]): Promise<{ feature: BabylonFeature; host: BabylonRenderHost }> {
    await loadBuiltin(key);
    const spec = _registeredRenderFeatures().find((r) => r.spec.name === PLUGIN[key])!.spec;
    let built: { feature: BabylonFeature; host: BabylonRenderHost } | null = null;
    const factory = (h: BabylonFeatureHost): BabylonFeature => {
      const host = new BabylonRenderHost(h);
      const made = host.makeBuiltin(key, options);
      const feature = babylonBuiltinOf(made) ?? (made as unknown as BabylonFeature);
      built = { feature, host };
      return feature;
    };
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { spec: { ...spec, lazy: false }, load: async () => factory }, factory }], { studio: null });
    return built!;
  }

  /** The names of the nodes the renderer reports drawn. */
  const drawn = (): string[] => renderer!.diagnostics().drawn.map((d) => d.node.name).sort();

  /** Destroy `node` with its `component`, as the render surface does (the renderer lets go of it first), then sync. */
  function destroyAndSync(node: GameObject, component: Component): void {
    renderer!.release(component);
    GameObject.destroy(node);
    engine.step(0);
    renderer!.sync(world);
  }

  it("meshes: draws a MeshRenderer and lets it go when destroyed", async () => {
    const { feature } = await rendererOf("meshes", {});
    expect(feature).toBeInstanceOf(BabylonMeshes);
    const crate = GameObject.create("Crate");
    const r = crate.addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    renderer!.sync(world);
    expect(drawn()).toEqual(["Crate"]);
    destroyAndSync(crate, r);
    expect(drawn()).toEqual([]);
  });

  it("sprites: syncs a SpriteRenderer and lets it go", async () => {
    const { feature } = await rendererOf("sprites", {});
    expect(feature).toBeInstanceOf(BabylonSprites);
    const s = GameObject.create("Sprite");
    const r = s.addBehavior(SpriteRenderer, {});
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(() => destroyAndSync(s, r)).not.toThrow();
  });

  it("water: draws a WaterSurface and lets it go", async () => {
    const { feature } = await rendererOf("water", {});
    expect(feature).toBeInstanceOf(WaterFeature);
    const sea = GameObject.create("Sea");
    const w = sea.addBehavior(WaterSurface, { size: 10 });
    renderer!.sync(world);
    expect(drawn()).toEqual(["Sea"]);
    destroyAndSync(sea, w);
    expect(drawn()).toEqual([]);
  });

  it("particles: draws a ParticleSystem's batches and lets it go", async () => {
    const { feature } = await rendererOf("particles", {});
    const fx = GameObject.create("Fx");
    const p = fx.addBehavior(ParticleSystem, { embeddedEffect: { format: PARTICLES_FORMAT, ...EFFECT } });
    const batches = (): number => renderer!.scene.meshes.filter((m) => m.name.startsWith("particles:Fx:") && !m.isDisposed()).length;
    for (let i = 0; i < 20 && batches() === 0; i++) {
      engine.step(1 / 60);
      renderer!.sync(world);
    }
    expect(batches()).toBeGreaterThan(0);
    expect(feature.diagnostics?.()).toBeDefined();
    destroyAndSync(fx, p);
    expect(batches()).toBe(0);
  });

  it("sky: draws the World's Sky, through the plugin's live sky control", async () => {
    const { feature } = await rendererOf("sky", { liveSky: () => null });
    expect(feature).toBeInstanceOf(BabylonSky);
    const sky = GameObject.create("Sky");
    const k = sky.addBehavior(Sky, {});
    renderer!.sync(world);
    expect(renderer!.diagnostics().features).toHaveProperty("sky"); // the drawer's state, under its feature's name
    expect(() => destroyAndSync(sky, k)).not.toThrow();
  });

  it("probeVolumes: syncs a LightProbeVolume and lets it go", async () => {
    const { feature } = await rendererOf("probeVolumes", {});
    expect(feature).toBeInstanceOf(BabylonProbeVolumes);
    const v = GameObject.create("Volume");
    const l = v.addBehavior(LightProbeVolume, {});
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(() => destroyAndSync(v, l)).not.toThrow();
  });

  it("ui: builds the UI core and syncs", async () => {
    await uiDrawProvider.ready();
    const { feature } = await rendererOf("ui", {});
    expect(feature).toBeInstanceOf(BabylonUIFeature);
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(feature.uiCore?.()).toBeTruthy();
  });

  it("skinning: hands the plugin's feature skinned draws whose meshes are drawable handles, freed after it", async () => {
    let draws: SkinnedDraws<DrawableId> | null = null;
    let draw: SkinnedDraw<DrawableId> | null = null;
    let disposed = 0;
    const plugin = (d: SkinnedDraws<DrawableId>): RenderFeature => {
      draws = d;
      return {
        sync: () => {
          draw ??= d.create({ model: MODEL, geometry: GEOMETRY }, "hero:body");
        },
        dispose: () => {
          disposed++;
          draw?.dispose();
        },
      };
    };
    const { host } = await rendererOf("skinning", { feature: plugin });
    expect(draws!.executor).toBe("js"); // NullEngine: the CPU executor
    renderer!.sync(world);
    const mesh = host.drawables.mesh(draw!.mesh) as Mesh;
    expect(renderer!.scene.meshes).toContain(mesh); // the handle names the draw's own Babylon mesh
    expect(drawableOf(mesh)).toBe(draw!.mesh); // one id whichever side asks (seam T11): casters and drawings resolve it
    expect(meshOfDrawable(draw!.mesh)).toBe(mesh);
    draw!.setEnabled(false);
    expect(mesh.isEnabled()).toBe(false);
    const id = draw!.mesh;
    renderer!.dispose();
    renderer = null;
    expect(disposed).toBe(1);
    expect(mesh.isDisposed()).toBe(true);
    expect(host.drawables.mesh(id)).toBeNull(); // its handle was freed with it
  });

  it("terrain: says which task builds it", async () => {
    let host: BabylonRenderHost | null = null;
    const factory = (h: BabylonFeatureHost): BabylonFeature => ((host = new BabylonRenderHost(h)), { sync: () => {}, dispose: () => {} });
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { spec: { name: "probe", phase: "content", types: [], lazy: false }, load: async () => factory }, factory }], { studio: null });
    await loadBuiltin("terrain"); // nothing to load: resolves
    expect(() => host!.makeBuiltin("terrain", {} as never)).toThrow(/makeBuiltin\("terrain"\).*task A6/);
  });

  it("asks for its drawer to be loaded before a builtin is made", async () => {
    // A fresh module registry: no maker loaded yet.
    const { vi } = await import("vitest");
    vi.resetModules();
    const { makeBuiltinFeature } = await import("./hostBuiltins");
    expect(() => makeBuiltinFeature({} as never, "water", {})).toThrow(/await loadBuiltin\("water"\)/);
  });
});
