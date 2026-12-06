// ADR 0154: the renderer asks render features things only through `BabylonFeature`'s optional hooks
// (describe, warm, diagnostics, the UI core), never a particle or UI feature by name; the diagnostics'
// empty value is one function next to the type; the particle preview is render policy, handed over once;
// the surface reports the graphics tier as it applied it (ADR 0050).
import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics } from "../core/graphics";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, SceneManager } from "../index";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import type { PluginFeature } from "../render/babylon/featureSet";
import { BabylonSurface } from "../render/babylon/BabylonSurface";
import { describeDrawn, type BabylonFeature, type BabylonFeatureFactory, type BabylonFeatureHost, type BabylonWarmFactory } from "../render/babylon/feature";
import type { WarmCustom } from "../render/babylon/warmUp";
import { FakeRenderSurface } from "../render/fakeViewport";
import { noRenderDiagnostics } from "../render/RenderSurface";
import type { RenderPolicy } from "../render/renderPolicy";
import type { RenderFeatureSpec } from "../render/renderFeatures";
import type { UICore } from "../ui/UICore";
import type { WarmContent } from "../scene/warmUp";

const NOTHING: WarmContent = { meshes: [], effects: [], worldUI: false };
const EFFECTS: WarmContent = { meshes: [], effects: ["fx.particles.json"], worldUI: false };
const warmItem = (key: string): WarmCustom => ({ key, build: () => null });

describe("render feature hooks (ADR 0154)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer;
  let world: World;
  // A renderer on Babylon's NullEngine, made the way thumbnails make one (the one way a renderer takes an engine it's given).
  const make = (plugged: PluginFeature[]) => (renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, plugged, { studio: null }));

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
    nullEngine.dispose();
  });

  /** An eager feature answering every hook, and the host its factory was given. */
  function fakeFeature() {
    const node = GameObject.create("emitter");
    const drawn = { name: "drawn-by-fake" };
    const core = { fake: true } as unknown as UICore;
    let host: BabylonFeatureHost | null = null;
    const feature: BabylonFeature = {
      sync: () => {},
      describe: (d) => (d === drawn ? { node, what: `The fake of "${node.name}"`, asset: "fx/fake.json" } : null),
      warm: vi.fn((content: WarmContent) => content.effects.map((e) => warmItem(`fake:${String(e)}`))),
      diagnostics: () => ({ count: 3 }),
      uiCore: () => core,
      dispose: () => {},
    };
    const factory: BabylonFeatureFactory = (h) => ((host = h), feature);
    const spec: RenderFeatureSpec = { name: "fake", phase: "content", types: [], lazy: false };
    return { plugged: { registration: { spec, load: async () => factory }, factory }, feature, node, drawn, core, host: () => host! };
  }

  it("asks every loaded feature to warm content, report diagnostics and give its UI core", () => {
    const f = fakeFeature();
    make([f.plugged]);
    expect(renderer.diagnostics().features).toEqual({ fake: { count: 3 } });
    expect(renderer.uiState()).toBe(f.core);
    void renderer.warmUp(EFFECTS);
    expect(f.feature.warm).toHaveBeenCalledWith(EFFECTS);
  });

  it("describes a drawn object by the first feature that knows it, naming the asset it gives (the variant report)", () => {
    const f = fakeFeature();
    const other: BabylonFeature = { sync: () => {}, describe: () => null, dispose: () => {} };
    expect(describeDrawn([null, other, f.feature], f.drawn)).toEqual({ what: `The fake of "emitter"`, prefab: "fx/fake.json" });
    expect(describeDrawn([other, f.feature], { name: "something else" })).toBeNull();
  });

  it("builds plugin features from a core host that carries no single feature's services", () => {
    const f = fakeFeature();
    make([f.plugged]);
    const host = f.host();
    for (const gone of ["particleHost", "particlePreview", "uiHost", "reflected"]) expect(host).not.toHaveProperty(gone);
    expect(host.policy()).toMatchObject({ sceneView: false, particlePreview: null });
    const preview = { selected: () => true, playing: false, speed: 2, simulateAll: false, restarts: 0 };
    renderer.setPolicy({ particlePreview: preview });
    expect(host.policy().particlePreview).toBe(preview); // the preview reaches features as render policy
    expect(host.pixelGrid()).toMatchObject({ pixelRatio: 1 });
    renderer.resize(0.75);
    expect(host.pixelGrid().pixelRatio).toBe(0.75);
  });

  it("hands features the camera preview inset the policy carries, without the DOM, while its camera draws (ADR 0240)", () => {
    const f = fakeFeature();
    make([f.plugged]);
    const shown = GameObject.create("shown").addBehavior(Camera);
    const inset = { x: 0.75, top: 0.5, width: 0.2, height: 0.25, aspect: 1.6 };
    renderer.setPolicy({ cameraPreview: { camera: shown, inset } });
    expect(f.host().previewRect()).toBeNull(); // its camera isn't synced yet
    renderer.sync(world);
    expect(f.host().previewRect()).toEqual(inset);
    shown.enabled = false; // a disabled camera has no preview
    renderer.sync(world);
    expect(f.host().previewRect()).toBeNull();
  });

  it("loads a lazy feature its spec says warms the content, then asks it", async () => {
    const warm = vi.fn((content: WarmContent) => content.effects.map((e) => warmItem(`lazy:${String(e)}`)));
    const factory: BabylonFeatureFactory = () => ({ sync: () => {}, warm, dispose: () => {} });
    const load = vi.fn(async () => factory);
    const spec: RenderFeatureSpec = { name: "lazyFx", phase: "effects", types: [], lazy: true, warms: (c) => c.effects.length > 0 };
    make([{ registration: { spec, load }, factory: null }]);
    await renderer.warmUp(NOTHING);
    expect(load).not.toHaveBeenCalled();
    void renderer.warmUp(EFFECTS);
    await vi.waitFor(() => expect(warm).toHaveBeenCalledWith(EFFECTS));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("warms with a registration's lighter loadWarm, without loading the feature", async () => {
    const load = vi.fn(async (): Promise<BabylonFeatureFactory> => () => ({ sync: () => {}, dispose: () => {} }));
    const warm = vi.fn((content: WarmContent) => (content.worldUI ? [warmItem("canvas")] : []));
    const warmFactory: BabylonWarmFactory = () => ({ warm });
    const loadWarm = vi.fn(async () => warmFactory);
    const spec: RenderFeatureSpec = { name: "lazyUI", phase: "overlay", types: [], lazy: true, warms: (c) => c.worldUI };
    make([{ registration: { spec, load, loadWarm }, factory: null }]);
    void renderer.warmUp({ ...NOTHING, worldUI: true });
    void renderer.warmUp({ ...NOTHING, worldUI: true });
    await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(2));
    expect(loadWarm).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
  });

  it("resolves the lighting rig after the lighting phase, from what its features contributed, whatever their order (ADR 0252)", () => {
    // A plugin feature in the `lighting` phase with no `after`, registered after the core fog, as the sky is.
    let contributing = true;
    const factory: BabylonFeatureFactory = (host) => ({
      sync: () => {
        if (contributing) host.lighting.contribute({ sun: { direction: [0, 1, 0], color: [1, 0.5, 0.25], intensity: 4 } });
      },
      dispose: () => {},
    });
    const spec: RenderFeatureSpec = { name: "sun", phase: "lighting", types: [], lazy: false };
    make([{ registration: { spec, load: async () => factory }, factory }]);
    const sun = () => renderer.scene.lights.find((l) => l.name === "myco.default.sun")!;
    renderer.sync(world);
    expect(sun().intensity).toBe(4); // the World has no Lights: its default sun follows the contribution
    expect(sun().diffuse.asArray()).toEqual([1, 0.5, 0.25]);
    contributing = false;
    renderer.sync(world);
    expect(sun().intensity).toBe(1); // a contribution lasts the frame it's made in
  });

  it("the renderer names no feature it doesn't read content from", () => {
    const src = readFileSync(new URL("../render/babylon/BabylonRenderer.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/"(particles|ui|sky|water|tilemaps)"/);
    expect(src).not.toMatch(/Particle(sFeatureApi|Host|PreviewSettings)|UIFeatureApi|BabylonUIHost|uiHost|particleHost|CANVAS_PREFIX|WARM_PREFIX|setParticlePreview|restartParticlePreview|_worldRaycast|PARTICLE_SCALE|import\("\.\/ui"\)/);
  });
});

describe("the surface's diagnostics (ADR 0154, 0050)", () => {
  const saved = { document: globalThis.document, ResizeObserver: globalThis.ResizeObserver };
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(globalThis, saved);
    Graphics._configure(defaultGraphics()); // the tier is global: leave the default tiers as other tests expect
  });

  /** Just enough DOM for a `BabylonSurface` to be made in Node. */
  function fakeDom(): HTMLElement {
    const canvas = { style: {}, tabIndex: 0, clientWidth: 800, clientHeight: 600, remove() {} };
    Object.assign(globalThis, {
      document: { createElement: () => canvas },
      ResizeObserver: class {
        observe(): void {}
        disconnect(): void {}
      },
    });
    return { clientWidth: 800, clientHeight: 600, appendChild() {} } as unknown as HTMLElement;
  }

  /** A stand-in renderer that records the policy and resize calls it gets. */
  function fakeRenderer(tools: Promise<null> = Promise.resolve(null)) {
    const setPolicy = vi.fn((_change: Partial<RenderPolicy>) => {});
    const resize = vi.fn((_pixelRatio: number) => {});
    const r = {
      scene: {},
      setPolicy,
      setPixelGrid() {},
      loadEditorTools: () => tools,
      editorTools: () => null,
      setClearColor() {},
      setVariantReport() {},
      resize,
      sync() {},
      diagnostics: () => {
        const { started: _started, quality: _quality, ...rest } = noRenderDiagnostics();
        return rest;
      },
      dispose() {},
    };
    vi.spyOn(BabylonRenderer, "create").mockResolvedValue(r as unknown as BabylonRenderer);
    return { setPolicy, resize };
  }

  it("a fake surface and a surface whose renderer hasn't started report the same empty value", () => {
    expect(new FakeRenderSurface().diagnostics()).toEqual(noRenderDiagnostics());
    fakeRenderer(new Promise(() => {}));
    const surface = new BabylonSurface(fakeDom(), new FakeSettings() as never, "editor");
    const d = surface.diagnostics();
    expect(d.quality.tier).toBe(Graphics.tier.name); // the surface's own: the tier as applied
    expect({ ...d, quality: noRenderDiagnostics().quality }).toEqual(noRenderDiagnostics());
    surface.dispose();
  });

  it("hands the render policy, particle preview included, to the renderer once; later changes go straight to it", async () => {
    let toolsLoaded!: (v: null) => void;
    const { setPolicy } = fakeRenderer(new Promise((r) => (toolsLoaded = r)));
    const surface = new BabylonSurface(fakeDom(), new FakeSettings() as never, "editor");
    const viewport = surface.editorViewport(); // an editor World's handle: the scene view and particle preview policy
    viewport.setParticlePreview({ speed: 2 });
    await vi.waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));
    expect(setPolicy.mock.calls[0][0]).toMatchObject({ sceneView: true, particlePreview: { speed: 2, playing: true, restarts: 0 } });
    viewport.restartParticlePreview(); // while the editor tools load
    expect(setPolicy).toHaveBeenCalledTimes(2);
    expect(setPolicy.mock.calls[1][0]).toEqual({ particlePreview: expect.objectContaining({ speed: 2, restarts: 1 }) });
    toolsLoaded(null);
    expect(await surface.started).toBe(true);
    expect(setPolicy).toHaveBeenCalledTimes(2); // no second replay once the tools have loaded
    surface.dispose();
  });

  it("a scene load ends when the renderer fails to start: preloading textures and warming up resolve", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(BabylonRenderer, "create").mockRejectedValue(new Error("no WebGL"));
    const surface = new BabylonSurface(fakeDom(), new FakeSettings() as never, "runtime");
    const hung = new Promise<string>((r) => setTimeout(() => r("hung"), 1000));
    expect(await Promise.race([surface.preloadTextures(["images/a.png"]).then(() => "done"), hung])).toBe("done");
    expect(await Promise.race([surface.warmUp({ meshes: [], effects: [], ui: [] } as never).then(() => "done"), hung])).toBe("done");
    expect(await surface.started).toBe(false);
    surface.dispose();
  });

  it("reports the tier as applied: its shadows at once, its render scale from the renderer's next frame (the Quality menu)", async () => {
    // The project's tiers, Low's shadows turned off (Project Settings > Graphics).
    const graphics = defaultGraphics();
    graphics.tiers = graphics.tiers.map((t) => (t.name === "Low" ? { ...t, shadows: "off" as const } : t));
    Graphics._configure(graphics);
    const { resize } = fakeRenderer();
    const surface = new BabylonSurface(fakeDom(), new FakeSettings() as never, "runtime");
    expect(await surface.started).toBe(true);
    const world = {} as World; // the surface only claims it and hands it to the renderer
    expect(surface.diagnostics().quality).toEqual({ tier: "High", pixelRatio: 1, shadows: true, shadowMapSize: 2048, msaa: false }); // High smooths edges with TAA (ADR 0685), single-sampled

    Graphics.quality = "Low";
    expect(surface.diagnostics().quality).toMatchObject({ tier: "Low", pixelRatio: 1, shadows: false, shadowMapSize: 0, msaa: false });
    surface.sync(world);
    expect(surface.diagnostics().quality.pixelRatio).toBeCloseTo(0.75); // Low's render scale, at a device ratio of 1
    expect(resize).toHaveBeenLastCalledWith(0.75);

    Graphics.quality = "Ultra";
    surface.sync(world);
    expect(surface.diagnostics().quality).toEqual({ tier: "Ultra", pixelRatio: 1.25, shadows: true, shadowMapSize: 4096, msaa: false });
    expect(resize).toHaveBeenLastCalledWith(1.25);
    surface.dispose();
  });
});

/** The project settings a surface reads. */
class FakeSettings {
  display = { width: 800, height: 600, scaleMode: "fit", backgroundColor: "#000000" };
}
