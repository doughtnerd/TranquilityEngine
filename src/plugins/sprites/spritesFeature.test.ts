// ADR 0827 stage (a), task A6: the Sprites plugin's feature builds from its registration through the render interface's
// host on the Babylon backend (`BabylonRenderHost`), asks it for the `sprites` drawer, and runs a frame.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../engine/core/World";
import { BabylonRenderer } from "../../engine/render/babylon/BabylonRenderer";
import { babylonBuiltinOf } from "../../engine/render/babylon/builtinFacade";
import { BabylonRenderHost } from "../../engine/render/babylon/featureHost";
import { loadPluginFeatures } from "../../engine/render/babylon/featureSet";
import { BabylonSprites } from "../../engine/render/babylon/sprites";
import { SpriteRenderer } from "../../engine/render/components";
import { defineRenderFeature, isRenderFeatureFactory, type RenderFeature, type RenderFeatureFactory, type RenderHost } from "../../engine/render/feature";
import { Assets, Engine, GameObject, SceneManager } from "../../engine/index";

describe("the Sprites render feature through the render interface (ADR 0827 A6)", () => {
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

  it("is built by the Babylon host from its registration, over the `sprites` drawer, and syncs a SpriteRenderer", async () => {
    const plugins = (await loadPluginFeatures(world)).filter((p) => p.registration.spec.name === "sprites");
    expect(plugins).toHaveLength(1);
    expect(plugins[0]!.registration.builtins).toEqual(["sprites"]);
    expect(isRenderFeatureFactory(plugins[0]!.factory)).toBe(true);
    // Watch what the factory is handed and what it returns, by wrapping it as the feature set would call it.
    const real = plugins[0]!.factory as RenderFeatureFactory;
    let host: RenderHost | null = null;
    let made: RenderFeature | null = null;
    const factory = defineRenderFeature<RenderFeatureFactory>((h) => ((host = h), (made = real(h))));
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { ...plugins[0]!.registration, load: async () => factory }, factory }], { studio: null });
    expect(host).toBeInstanceOf(BabylonRenderHost);
    expect(babylonBuiltinOf(made!)).toBeInstanceOf(BabylonSprites);
    const node = GameObject.create("Sprite");
    node.addBehavior(SpriteRenderer, {});
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(() => renderer!.sync(world)).not.toThrow();
  });
});
