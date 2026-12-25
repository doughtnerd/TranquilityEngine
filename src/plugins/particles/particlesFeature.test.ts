// ADR 0827 stage (a), task A6: the Particles plugin's feature builds from its registration through the render interface's
// host on the Babylon backend (`BabylonRenderHost`), asks it for the `particles` drawer (the one copy of the particle
// player's feature: the plugin no longer has its own), and plays a ParticleSystem.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../engine/core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../engine/index";
import { BabylonRenderer } from "../../engine/render/babylon/BabylonRenderer";
import { babylonBuiltinOf } from "../../engine/render/babylon/builtinFacade";
import { BabylonRenderHost } from "../../engine/render/babylon/featureHost";
import { loadPluginFeatures } from "../../engine/render/babylon/featureSet";
import { ParticleSystem } from "../../engine/render/components";
import { defineRenderFeature, isRenderFeatureFactory, type RenderFeature, type RenderFeatureFactory, type RenderHost } from "../../engine/render/feature";

describe("the Particles render feature through the render interface (ADR 0827 A6)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;
  let engine: Engine;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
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

  it("is built by the Babylon host from its registration, once a World has a ParticleSystem, and reports its counts", async () => {
    const plugins = (await loadPluginFeatures()).filter((p) => p.registration.spec.name === "particles");
    expect(plugins).toHaveLength(1);
    expect(plugins[0]!.registration.builtins).toEqual(["particles"]);
    expect(plugins[0]!.factory).toBeNull(); // lazy: loaded on first need
    let host: RenderHost | null = null;
    let made: RenderFeature | null = null;
    const registration = {
      ...plugins[0]!.registration,
      load: async () => {
        const real = (await plugins[0]!.registration.load()) as RenderFeatureFactory;
        expect(isRenderFeatureFactory(real)).toBe(true);
        return defineRenderFeature<RenderFeatureFactory>((h) => ((host = h), (made = real(h))));
      },
    };
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration, factory: null }], { studio: null });
    GameObject.create("Fx").addBehavior(ParticleSystem, {});
    engine.step(0);
    for (let i = 0; i < 100 && made === null; i++) {
      renderer.sync(world);
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(host).toBeInstanceOf(BabylonRenderHost);
    expect(babylonBuiltinOf(made!)).not.toBeNull(); // the drawer's facade: the renderer runs the particle player itself
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(renderer.diagnostics().features.particles).toMatchObject({ systems: expect.any(Number) });
  });
});
