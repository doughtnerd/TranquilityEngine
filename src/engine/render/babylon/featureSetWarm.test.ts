// ADR 0154, ADR 0827 §2.3: the warm path of a lazy render feature. A warm factory written against the render interface
// (`defineRenderFeature`) loads the registration's declared built-in drawers before it builds; a backend's own (unmarked)
// warm factory is the light path and leaves them unloaded, so the UI plugin's warm-up doesn't pull its whole drawer in at
// scene load. "Loaded" is observed as callers see it: a feature built by hand that declares the key and asks
// `makeBuiltin` for it is told the drawer hasn't loaded (`makeBuiltinFeature` throws) until something loads it.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, SceneManager } from "../../index";
import { defineRenderFeature, type BuiltinFeatureKey, type RenderFeature, type RenderFeatureFactory, type RenderWarmFactory } from "../feature/host";
import { _registerRenderFeature, type RenderFeatureSpec } from "../renderFeatures";
import type { WarmContent } from "../../scene/warmUp";
import { BabylonRenderer } from "./BabylonRenderer";
import type { BabylonWarmFactory } from "./feature";
import { loadPluginFeatures } from "./featureSet";

const CONTENT: WarmContent = { meshes: [], effects: [], worldUI: false, decals: [], skinned: [], planar: false } as unknown as WarmContent;

describe("a lazy feature's warm path and its declared built-in drawers (ADR 0154)", () => {
  let nullEngine: NullEngine;
  let world: World;
  const renderers: BabylonRenderer[] = [];
  const unregister: (() => void)[] = [];

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
  });
  afterEach(() => {
    while (unregister.length > 0) unregister.pop()!();
    while (renderers.length > 0) renderers.pop()!.dispose();
    nullEngine.dispose();
    Assets.clearSources();
  });

  /** A lazy feature the World doesn't need, whose spec warms the content, with `loadWarm`; a renderer that has run its warm-up for it. */
  async function warmed(name: string, key: BuiltinFeatureKey, warmFactory: RenderWarmFactory | BabylonWarmFactory, warmRan: () => boolean, warmKeys?: BuiltinFeatureKey[]): Promise<void> {
    const spec: RenderFeatureSpec = { name, phase: "content", types: [], lazy: true, needed: () => false, warms: () => true };
    unregister.push(
      _registerRenderFeature({
        spec,
        builtins: [key],
        ...(warmKeys ? { warmBuiltins: warmKeys } : {}),
        load: async () => (() => ({ sync: () => {}, dispose: () => {} })) as never,
        loadWarm: async () => warmFactory as never,
      }),
    );
    const plugins = (await loadPluginFeatures()).filter((p) => p.registration.spec.name === name);
    expect(plugins[0]!.factory).toBeNull(); // lazy: nothing loaded yet
    const renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, plugins, { studio: null });
    renderers.push(renderer);
    await renderer.warmUp(CONTENT);
    for (let i = 0; i < 200 && !warmRan(); i++) await new Promise((r) => setTimeout(r, 5)); // its "later" work
    expect(warmRan()).toBe(true);
    await new Promise((r) => setTimeout(r, 50)); // and whatever else it would have started
  }

  /** Whether `key`'s drawer is loaded, asked as a feature that declares it would: `makeBuiltin` throws while it isn't. */
  // The keys used below are drawers whose own plugin features are lazy (water, probe volumes): `loadPluginFeatures` loads an
  // eager feature's drawers (sprites, particles, meshes) at once, which would hide what the warm path does.
  function drawerLoaded(key: BuiltinFeatureKey): boolean {
    let loaded = true;
    const factory = defineRenderFeature<RenderFeatureFactory>((h) => {
      try {
        h.makeBuiltin(key, {} as never).dispose();
      } catch (e) {
        if (/hasn't loaded/.test(String(e))) loaded = false;
      }
      return { sync: () => {}, dispose: () => {} };
    });
    const probe = { registration: { spec: { name: `probe.${key}`, phase: "content", types: [], lazy: false } as RenderFeatureSpec, load: async () => factory, builtins: [key] }, factory };
    // Not `loadPluginFeatures`, which would load the drawer: built by hand, as `featureSetHost.test.ts` does.
    renderers.push(BabylonRenderer.forThumbnail(nullEngine, world.settings, [probe as never], { studio: null }));
    return loaded;
  }

  it("leaves the declared drawer unloaded when the warm factory is the backend's own (the light path)", async () => {
    let ran = false;
    const light: BabylonWarmFactory = () => ((ran = true), { warm: () => [] });
    await warmed("warm.light", "water", light, () => ran);
    expect(drawerLoaded("water")).toBe(false);
  });

  it("loads the declared drawer when the warm factory is written against the render interface", async () => {
    let ran = false;
    let built: RenderFeature | null = null;
    const neutral = defineRenderFeature<RenderWarmFactory>((h) => {
      ran = true;
      built = h.makeBuiltin("probeVolumes", {} as never); // the drawer is there to build with: it loaded first
      return { warm: () => [] };
    });
    await warmed("warm.neutral", "probeVolumes", neutral, () => ran);
    expect(built).not.toBeNull();
    expect(drawerLoaded("probeVolumes")).toBe(true);
  });

  // The UI plugin's case: its warm-up makes the world canvas's light drawer, and must not load the UI feature's own
  // (the GUI layer, Yoga, the font) before the feature is needed.
  it("loads only the warm factory's own drawers when the registration names them, leaving the feature's unloaded", async () => {
    let ran = false;
    let built: RenderFeature | null = null;
    const neutral = defineRenderFeature<RenderWarmFactory>((h) => {
      ran = true;
      built = h.makeBuiltin("probeVolumes", {} as never);
      return { warm: () => [] };
    });
    await warmed("warm.own", "water", neutral, () => ran, ["probeVolumes"]);
    expect(built).not.toBeNull();
    expect(drawerLoaded("water")).toBe(false);
  });
});
