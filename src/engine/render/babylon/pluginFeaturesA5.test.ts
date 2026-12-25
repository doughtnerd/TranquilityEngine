// ADR 0827 stage (a), task A5: the Lights 2D, Skinned sprites (Animation), Environment (probe volumes) and Meshes render
// features are built from their own registrations through the Babylon adapter's `BabylonRenderHost`, and run a frame. The
// registration is what the plugin's `activate` registers (its spec and the built-in drawers it declares), the factory is the
// one its `load` gives, marked for the render interface.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Light2D, MeshRenderer } from "../components";
import { BabylonRenderer } from "./BabylonRenderer";
import { loadBuiltins } from "./hostBuiltins";
import type { PluginFeature } from "./featureSet";
import { defineRenderFeature, isRenderFeatureFactory, type RenderFeature, type RenderFeatureFactory, type RenderHost } from "../feature";
import type { RenderFeatureRegistration } from "../renderFeatures";
import { SKINNED_SPRITES_SPEC, registerSprites2D } from "../../../plugins/animation/runtime/features/sprites2d/register";
import { environmentRuntimePlugin } from "../../../plugins/environment/runtime";
import { lights2dRuntimePlugin } from "../../../plugins/lights2d/runtime";
import { meshesRuntimePlugin } from "../../../plugins/meshes/runtime";
import type { RuntimePluginContext } from "../../../plugins/runtimeContext";

/** The registrations a plugin makes: everything else it asks of its context is ignored. */
function registrationsOf(activate: (context: RuntimePluginContext) => void): RenderFeatureRegistration<RenderHost, RenderFeature>[] {
  const seen: RenderFeatureRegistration<RenderHost, RenderFeature>[] = [];
  const context = new Proxy({ registerRenderFeature: (r: never) => void seen.push(r) }, { get: (t, key) => (key in t ? t[key as keyof typeof t] : () => {}) }) as unknown as RuntimePluginContext;
  activate(context);
  return seen;
}

const CASES = [
  { plugin: "lights2d", feature: "lights2dVolumes", builtins: [], activate: (c: RuntimePluginContext) => lights2dRuntimePlugin.activate(c) },
  { plugin: "animation (sprites2d)", feature: SKINNED_SPRITES_SPEC.name, builtins: [], activate: (c: RuntimePluginContext) => registerSprites2D(c, {} as never) },
  { plugin: "environment", feature: "lightProbeVolumes", builtins: ["probeVolumes"], activate: (c: RuntimePluginContext) => environmentRuntimePlugin.activate(c) },
  { plugin: "meshes", feature: "meshes", builtins: ["meshes"], activate: (c: RuntimePluginContext) => meshesRuntimePlugin.activate(c) },
] as const;

describe("the A5 plugins' render features, built from their registrations through the Babylon adapter (ADR 0827)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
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

  for (const { plugin, feature, builtins, activate } of CASES) {
    it(`${plugin}: "${feature}" declares its drawers, is marked for the interface, and builds and runs a frame from a BabylonRenderHost`, async () => {
      const [registration] = registrationsOf(activate);
      expect(registration!.spec.name).toBe(feature);
      expect(registration!.builtins ?? []).toEqual(builtins);
      const factory = (await registration!.load()) as RenderFeatureFactory;
      expect(isRenderFeatureFactory(factory)).toBe(true);
      await loadBuiltins(registration!.builtins);

      let made: RenderFeature | null = null;
      let host: RenderHost | null = null;
      const watched = defineRenderFeature<RenderFeatureFactory>((h) => ((host = h), (made = factory(h))));
      const plugged: PluginFeature = { registration: { ...registration!, spec: { ...registration!.spec, lazy: false }, load: async () => watched } as never, factory: watched };
      renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [plugged], { studio: null });
      expect(host).not.toBeNull(); // built at once, from the adapter's host
      expect(made).not.toBeNull();

      // Content for the feature to look at, then a few frames.
      if (feature === "lights2dVolumes") GameObject.create("light").addBehavior(Light2D).volumeIntensity = 1;
      if (feature === "meshes") GameObject.create("mesh").addBehavior(MeshRenderer);
      for (let i = 0; i < 3; i++) renderer.sync(world);
      expect(() => renderer!.dispose()).not.toThrow();
      renderer = null;
    });
  }
});
