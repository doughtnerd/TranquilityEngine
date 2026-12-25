// ADR 0827 stage (a), task A1: the Babylon adapter for the plugin-facing render interface (`featureHost.ts`). Every
// plugin feature the engine registers loads through it into a renderer on Babylon's NullEngine and syncs; a factory
// written against the interface gets a `RenderHost` whose neutral services reach the renderer's own; the services not
// built yet say which task builds them.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { defineRenderFeature, type RenderFeature, type RenderFeatureFactory, type RenderHost, type RenderWarmFactory } from "../feature";
import type { DrawableId, MaterialId, MeshId, PassId } from "../feature/ids";
import type { LightingContribution } from "./lighting";
import { _registeredRenderFeatures, type RenderFeatureSpec } from "../renderFeatures";
import type { WarmContent } from "../../scene/warmUp";
import { Camera } from "../components";
import { BabylonRenderer } from "./BabylonRenderer";
import type { BabylonFeature, BabylonFeatureFactory, BabylonFeatureHost, BabylonWarmFactory } from "./feature";
import { BabylonRenderHost, buildFeature, buildWarm } from "./featureHost";
import type { PluginFeature } from "./featureSet";

/** The plugin features `registerRenderFeature` adds (ADR 0135): every one must load through the adapter. */
const PLUGIN_FEATURES = ["decals", "lightProbeVolumes", "lights2dVolumes", "lines", "meshes", "particles", "skinnedSprites", "skinning", "sky", "sprites", "terrain", "tilemaps", "ui", "water"];

const EFFECTS: WarmContent = { meshes: [], effects: ["fx.particles.json"], worldUI: false };

/** A canvas whose 2D context draws nothing: Node has none, and the UI feature's GUI texture needs one (as `babylonUI.test.ts`). */
function fakeCanvas(width: number, height: number) {
  const ctx: Record<string, unknown> = { font: "16px sans-serif", canvas: null, measureText: (s: string) => ({ width: s.length * 8 }) };
  for (const m of ["save", "restore", "clearRect", "fillRect", "scale", "translate", "rotate", "beginPath", "closePath", "clip", "fill", "stroke", "fillText", "strokeText", "drawImage", "setTransform", "moveTo", "lineTo", "arc", "rect"]) ctx[m] = () => undefined;
  const canvas = { width, height, getContext: () => ctx, style: {}, toDataURL: () => "" };
  ctx.canvas = canvas;
  return canvas;
}

describe("the Babylon adapter for the render interface (ADR 0827 A1)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;
  const spec = (name: string): RenderFeatureSpec => ({ name, phase: "content", types: [], lazy: false });
  const plugged = (s: RenderFeatureSpec, factory: BabylonFeatureFactory): PluginFeature => ({ registration: { spec: { ...s, lazy: false }, load: async () => factory }, factory });

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
    (nullEngine as unknown as { createCanvas: typeof fakeCanvas }).createCanvas = fakeCanvas;
  });
  afterEach(() => {
    renderer?.dispose();
    renderer = null;
    nullEngine.dispose();
  });

  /** A renderer on NullEngine whose plugin features are `plugins`, each built through the adapter from the renderer's own host. */
  const renderWith = (plugins: readonly { name: string; spec?: RenderFeatureSpec; factory: RenderFeatureFactory | BabylonFeatureFactory }[]) =>
    (renderer = BabylonRenderer.forThumbnail(
      nullEngine,
      world.settings,
      plugins.map((p) => plugged(p.spec ?? spec(p.name), (host) => buildFeature(p.factory, new BabylonRenderHost(host)))),
      { studio: null },
    ));

  /** The core host the renderer builds plugin features from, as a plugin's factory gets it. */
  const coreHost = (): BabylonFeatureHost => {
    let host: BabylonFeatureHost | null = null;
    renderWith([{ name: "probe", factory: (h: BabylonFeatureHost) => ((host = h), { sync: () => {}, dispose: () => {} }) }]);
    return host!;
  };

  it("loads every registered plugin feature through the adapter, and the renderer syncs them", async () => {
    const registrations = _registeredRenderFeatures().filter((r) => PLUGIN_FEATURES.includes(r.spec.name));
    expect(registrations.map((r) => r.spec.name).sort()).toEqual(PLUGIN_FEATURES);
    const built = new Map<string, BabylonFeature>();
    const factories = await Promise.all(registrations.map(async (r) => ({ name: r.spec.name, spec: r.spec, factory: (await r.load()) as BabylonFeatureFactory })));
    renderWith(
      factories.map(({ name, spec, factory }) => ({
        name,
        spec,
        factory: (host: BabylonFeatureHost) => {
          const feature = factory(host);
          built.set(name, feature);
          return feature;
        },
      })),
    );
    expect([...built.keys()].sort()).toEqual(PLUGIN_FEATURES);
    for (const feature of built.values()) expect(feature.sync).toBeTypeOf("function");
    GameObject.create("thing");
    expect(() => renderer!.sync(world)).not.toThrow(); // every phase syncs each built feature
    expect(renderer!.diagnostics().features).toHaveProperty("sky"); // the Sky plugin's state reaches the diagnostics
  });

  it("hands a factory written against the interface the RenderHost, and one not moved yet the Babylon host", () => {
    const babylonFactory = vi.fn<BabylonFeatureFactory>(() => ({ sync: () => {}, dispose: () => {} }));
    let neutralHost: RenderHost | null = null;
    const neutralFactory = defineRenderFeature<RenderFeatureFactory>((h) => ((neutralHost = h), { sync: () => {}, dispose: () => {} }));
    renderWith([
      { name: "old", factory: babylonFactory },
      { name: "new", factory: neutralFactory },
    ]);
    expect(babylonFactory).toHaveBeenCalledTimes(1);
    expect(babylonFactory.mock.calls[0]![0]).toHaveProperty("scene"); // the Babylon host, as before
    expect(neutralHost).toBeInstanceOf(BabylonRenderHost);
    expect(neutralHost).not.toHaveProperty("scene");
  });

  it("forwards the neutral services to the renderer's own", () => {
    const babylon = coreHost();
    const host = new BabylonRenderHost(babylon);
    expect(host.quads).toBe(babylon.quads);
    expect(host.decals).toBe(babylon.decals);
    expect(host.dynamicMeshes).toBe(babylon.dynamicMeshes);
    expect(host.settings).toBe(world.settings);
    renderer!.setPolicy({ sceneView: true });
    expect(host.policy().sceneView).toBe(true);
    expect(host.world()).toBeNull(); // before the first sync
    renderer!.sync(world);
    expect(host.world()).toBe(world);
    expect(host.viewCamera()).toBe(babylon.viewCamera());
    expect(host.previewRect()).toEqual(babylon.previewRect());
    expect(host.exposure()).toBe(babylon.exposure());
    renderer!.resize(0.5);
    expect(host.pixelGrid().pixelRatio).toBe(0.5);
    expect(host.probes.any).toBe(false);
    expect(host.probes.version).toBe(babylon.probes.version);
  });

  it("contributes to the lighting rig with the sun, the sky's fog and no sky map, reusing one contribution", () => {
    const seen: LightingContribution[] = [];
    const fields: LightingContribution[] = [];
    const host = new BabylonRenderHost({ ...coreHost(), lighting: { contribute: (c) => void (seen.push(c), fields.push({ ...c })) } });
    host.lighting.contribute({ sun: { direction: [0, 1, 0], color: [1, 0.9, 0.8], intensity: 3 }, skyFog: 0.25 });
    host.lighting.contribute({ sun: null, skyEnvironment: null });
    host.lighting.contribute({});
    expect(fields[0]).toMatchObject({ sun: { direction: [0, 1, 0], color: [1, 0.9, 0.8], intensity: 3 }, skyFog: 0.25, skyEnvironment: undefined });
    expect(fields[1]).toMatchObject({ sun: null, skyEnvironment: null, skyFog: undefined });
    expect(fields[2]).toMatchObject({ sun: undefined, skyEnvironment: undefined, skyFog: undefined });
    expect(seen[1]).toBe(seen[0]); // one object every call: a steady frame allocates nothing
    expect(() => host.lighting.contribute({ skyEnvironment: 7 as never })).toThrow(/sky environment.*task A3/);
  });

  it("names the task that builds each service it doesn't offer yet", () => {
    const host = new BabylonRenderHost(coreHost());
    const d = 1 as DrawableId, m = 1 as MeshId, mat = 1 as MaterialId;
    const calls: [() => unknown, string][] = [
      [() => host.drawables.create({ mesh: m, materials: [mat], flags: 0, owner: 0 }), "A3"],
      [() => host.drawables.setMatrix(d, new Float32Array(16)), "A3"],
      [() => host.drawables.setFlags(d, 2, 0), "A3"],
      [() => host.drawables.free(d), "A3"],
      [() => host.meshes.create({ vertexLayout: 0, vertexCount: 0, vertices: new Float32Array(0), indices: new Uint16Array(0), bounds: [0, 0, 0, 0, 0, 0], submeshes: [] }), "A3"],
      [() => host.materials.resolve({ path: "m.material.json" }), "A3"],
      [() => host.textures.create({ kind: "asset", path: "t.png", usage: "color" }), "A3"],
      [() => host.passes.setEnabled(1 as PassId, true), "A3"],
      [() => host.probes.lookup(0, 0, 0), "A3"],
      [() => host.makeBuiltin("meshes", {}), "A3"],
      [() => host.setScreenLayer(() => []), "A3"],
      [() => host.slots.register({ owner: "p", slots: [] }), "A11"],
    ];
    for (const [call, task] of calls) expect(call).toThrow(new RegExp(`isn't available through the render interface on the Babylon backend yet .*task ${task}\\)`));
    expect(() => host.setScreenLayer(null)).not.toThrow();
  });

  it("runs a neutral feature's hooks through the renderer, and refuses hooks that carry drawables or views until they move", () => {
    const node = GameObject.create("drawn");
    const drawer = node.addBehavior(Camera); // the main view, and the Component whose node the drawing reports
    const box = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const sync = vi.fn();
    const feature: RenderFeature = {
      sync,
      drawn: () => [{ component: drawer, shape: { kind: "box", matrix: box }, order: 0, pickable: false }],
      diagnostics: () => ({ count: 2 }),
      warm: (content) => content.effects.map((e) => ({ key: `fx:${String(e)}`, build: () => null })),
      dispose: vi.fn(),
    };
    renderWith([{ name: "neutral", factory: defineRenderFeature<RenderFeatureFactory>(() => feature) }]);
    renderer!.sync(world);
    expect(sync).toHaveBeenCalledWith(world, expect.objectContaining({ view: drawer, viewInfo: null })); // the main view reaches it; its ViewInfo comes with A2
    expect(renderer!.diagnostics().features).toEqual({ neutral: { count: 2 } });
    expect(renderer!.diagnostics().drawn).toEqual([{ node, feature: "neutral", materials: [] }]);
    renderer!.dispose();
    renderer = null;
    expect(feature.dispose).toHaveBeenCalledTimes(1);

    const host = new BabylonRenderHost(coreHost());
    for (const hook of ["casters", "fit", "fitView", "prepareViews", "afterPlan"] as const) {
      const f = { sync: () => {}, dispose: () => {}, [hook]: () => null } as RenderFeature;
      expect(() => buildFeature(defineRenderFeature<RenderFeatureFactory>(() => f), host)).toThrow(new RegExp(`\`${hook}\` hook.*task A2`));
    }
    const drawsDrawables = buildFeature(
      defineRenderFeature<RenderFeatureFactory>(() => ({ sync: () => {}, dispose: () => {}, drawn: () => [{ component: drawer, shape: { kind: "quad", drawable: 1 as DrawableId }, order: 0 }] })),
      host,
    );
    expect(() => [...drawsDrawables.drawn!()]).toThrow(/drawing of drawables.*task A3/);
  });

  it("builds warm factories the same way", () => {
    const host = new BabylonRenderHost(coreHost());
    const neutral = defineRenderFeature<RenderWarmFactory>(() => ({ warm: (c) => c.effects.map((e) => ({ key: `n:${String(e)}`, build: () => null })) }));
    const old: BabylonWarmFactory = (h) => ({ warm: (c) => c.effects.map((e) => ({ key: `o:${String(e)}:${"scene" in h}`, build: () => null })) });
    expect(buildWarm(neutral, host).warm!(EFFECTS).map((w) => ("key" in w ? w.key : null))).toEqual(["n:fx.particles.json"]);
    expect(buildWarm(old, host).warm!(EFFECTS).map((w) => ("key" in w ? w.key : null))).toEqual(["o:fx.particles.json:true"]);
  });
});
