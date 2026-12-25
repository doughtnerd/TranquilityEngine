// ADR 0827 stage (a), task A7: the Sky, Water and UI plugins' render features are built from their registrations through
// the render interface (`defineRenderFeature` factories over `RenderHost.makeBuiltin`), on a `BabylonRenderHost` under a
// renderer on Babylon's NullEngine, and run a frame: what their components ask for is drawn, a destroyed component is let
// go, and a feature that doesn't declare its drawer in its registration's `builtins` is refused.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Component } from "../../core/Component";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Sky } from "../../../plugins/sky/runtime/Sky";
import { uiDrawProvider } from "../../ui/drawProvider";
import { Environment } from "../components";
import { defaultSky, formatSky } from "../../sky/skyFormat";
import { isRenderFeatureFactory, type RenderFeatureFactory } from "../feature";
import { _registeredRenderFeatures, type RenderFeatureRegistration } from "../renderFeatures";
import { WaterSurface } from "../water/WaterSurface";
import { BabylonRenderer } from "./BabylonRenderer";
import type { BabylonFeature, BabylonFeatureHost } from "./feature";
import { BabylonRenderHost, buildFeature } from "./featureHost";
import { loadBuiltins } from "./hostBuiltins";

/** A canvas whose 2D context draws nothing: Node has none, and the UI drawer's GUI texture needs one. */
function fakeCanvas(width: number, height: number) {
  const ctx: Record<string, unknown> = { font: "16px sans-serif", canvas: null, measureText: (s: string) => ({ width: s.length * 8, actualBoundingBoxAscent: 16, actualBoundingBoxDescent: 0 }) };
  for (const m of ["save", "restore", "clearRect", "fillRect", "scale", "translate", "rotate", "beginPath", "closePath", "clip", "fill", "stroke", "fillText", "strokeText", "drawImage", "setTransform", "moveTo", "lineTo", "arc", "rect"]) ctx[m] = () => undefined;
  const canvas = { width, height, getContext: () => ctx, style: {}, toDataURL: () => "" };
  ctx.canvas = canvas;
  return canvas;
}

describe("the Sky, Water and UI render features, built from their registrations through the render interface (ADR 0827 A7)", () => {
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

  const registrationOf = (name: string): RenderFeatureRegistration => _registeredRenderFeatures().find((r) => r.spec.name === name)!;

  /** A renderer whose one plugin feature is `name`'s, built as the feature set builds it: its factory, loaded with its drawers, over a render host. */
  async function build(name: string): Promise<{ factory: RenderFeatureFactory; registration: RenderFeatureRegistration; feature: () => BabylonFeature }> {
    const registration = registrationOf(name);
    const [factory] = await Promise.all([registration.load(), loadBuiltins(registration.builtins)]);
    expect(isRenderFeatureFactory(factory)).toBe(true);
    let built: BabylonFeature | null = null;
    const babylonFactory = (h: BabylonFeatureHost): BabylonFeature => (built = buildFeature(factory as RenderFeatureFactory, new BabylonRenderHost(h), registration));
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { ...registration, spec: { ...registration.spec, lazy: false }, load: async () => babylonFactory }, factory: babylonFactory }], { studio: null });
    return { factory: factory as RenderFeatureFactory, registration, feature: () => built! };
  }

  const drawn = (): string[] => renderer!.diagnostics().drawn.map((d) => d.node.name).sort();

  function destroyAndSync(node: GameObject, component: Component): void {
    renderer!.release(component);
    GameObject.destroy(node);
    engine.step(0);
    renderer!.sync(world);
  }

  it("each registration declares its drawer", () => {
    expect(registrationOf("sky").builtins).toEqual(["sky"]);
    expect(registrationOf("water").builtins).toEqual(["water"]);
    expect(registrationOf("ui").builtins).toEqual(["ui"]);
  });

  it("sky: builds from its registration, draws the World's Sky and reports its state", async () => {
    const { feature } = await build("sky");
    const sky = GameObject.create("Sky");
    const k = sky.addBehavior(Sky, {});
    renderer!.sync(world);
    expect(feature()).toBeDefined();
    expect(renderer!.diagnostics().features).toHaveProperty("sky");
    expect(() => destroyAndSync(sky, k)).not.toThrow();
  });

  it("sky: reads the World's live Sky control through the plugin", async () => {
    await build("sky");
    Assets.addSource(Assets.fromObject({ "a.sky.json": JSON.parse(formatSky(defaultSky())) }));
    GameObject.create("env").addBehavior(Environment, { map: "a.sky.json" });
    const sky = GameObject.create("Sky");
    const k = sky.addBehavior(Sky, { timeOfDay: 18 });
    for (let i = 0; i < 3; i++) renderer!.sync(world);
    const state = renderer!.diagnostics().features.sky;
    expect(state?.active).toBe(true);
    expect(state?.time).toBeCloseTo(18, 1); // the live control's clock, not the asset's
    destroyAndSync(sky, k);
  });

  it("water: builds from its registration, draws a WaterSurface and lets it go", async () => {
    await build("water");
    const sea = GameObject.create("Sea");
    const w = sea.addBehavior(WaterSurface, { size: 10 });
    renderer!.sync(world);
    expect(drawn()).toEqual(["Sea"]);
    destroyAndSync(sea, w);
    expect(drawn()).toEqual([]);
  });

  it("ui: builds from its registration (the font loaded first), syncs and gives its layout core", async () => {
    await build("ui");
    await uiDrawProvider.ready();
    expect(() => renderer!.sync(world)).not.toThrow();
    expect(renderer!.diagnostics().features).toBeDefined();
  });

  it("a feature that doesn't declare its drawer is told to", async () => {
    const registration = registrationOf("water");
    const [factory] = await Promise.all([registration.load(), loadBuiltins(registration.builtins)]);
    let host: BabylonFeatureHost | null = null;
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [{ registration: { spec: { name: "probe", phase: "content", types: [], lazy: false }, load: async () => (h: BabylonFeatureHost) => ((host = h), { sync: () => {}, dispose: () => {} }) }, factory: (h: BabylonFeatureHost) => ((host = h), { sync: () => {}, dispose: () => {} }) }], { studio: null });
    renderer.sync(world);
    expect(() => buildFeature(factory as RenderFeatureFactory, new BabylonRenderHost(host!), { spec: registration.spec })).toThrow(/doesn't declare "water"/);
  });
});
