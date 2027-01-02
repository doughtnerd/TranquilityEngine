// A World on the core frame with every built-in plugin loaded (ADR 0834; `core-frame.md` §2 and §5's task F2): its
// surface builds every registered render feature from the core's render host, runs 100 frames over the core's
// null-device build without a throw, and says once, naming its task, each thing the World holds that the core frame
// does not draw yet: what the plugins' features draw (their built-in drawers and the host's services), the engine's
// own components and the passes the tier and the main view's post-processing ask for. Vitest's setup activates every
// first-party runtime plugin (`plugins/testPlugins.ts`), as the player does. UI canvases come from a UIView's Svelte
// component and are not added here: the `ui` drawer's routing is `CoreRenderHost.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Skeleton2D } from "../../../../plugins/animation/runtime/components/Skeleton2D";
import { SkinnedMeshRenderer } from "../../../../plugins/animation/runtime/components/SkinnedMeshRenderer";
import { DecalProjector } from "../../../../plugins/decals/runtime/components";
import { LineRenderer } from "../../../../plugins/lines/runtime/LineRenderer";
import { Terrain } from "../../../../plugins/terrain/runtime/Terrain";
import { Tilemap } from "../../../../plugins/tilemaps/runtime/Tilemap";
import { formatSky, defaultSky } from "../../../sky/skyFormat";
import { Camera } from "../../camera";
import { Environment, Fog, LensFlare, Light, Light2D, ParticleSystem, PlanarReflectionProbe, PostProcessing, ReflectionProbe, SpriteRenderer } from "../../components";
import { CrowdFrame, crowdFramesOf } from "../../crowds/frames";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { _registeredRenderFeatures } from "../../renderFeatures";
import { LightProbeVolume } from "../../probeVolume/LightProbeVolume";
import { WaterSurface } from "../../water/WaterSurface";
import { CANNOT_DRAW } from "./cannotDraw";
import { CoreSurface } from "./CoreSurface";

/** Just enough DOM for a surface to be made in Node: a canvas, a container and a resize observer that never reports. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

/** The keys of the "cannot draw yet" warnings written so far, in order (`[myco] the core frame does not draw X yet (task T)`). */
function warnedKeys(warn: MockInstance<typeof console.warn>): string[] {
  const byText = new Map(CANNOT_DRAW.map((e) => [`[myco] the core frame does not draw ${e.what} yet (task ${e.task}); drawn without it.`, e.key]));
  return warn.mock.calls.map((c) => String(c[0])).flatMap((text) => {
    if (!text.includes("the core frame does not draw")) return [];
    return [byText.get(text) ?? text];
  });
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
const surfaces: CoreSurface[] = [];
let tier = "";

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "a.sky.json": JSON.parse(formatSky(defaultSky())) }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // The lazy features' modules, read by their own registrations' loaders: a surface still loads each on its World's
  // need, but from here on that takes turns of the event loop, which the frames below give it, and no reading of files
  // (some 50 of them, as long as the machine takes: the frames were over before it, two runs in five; T-d).
  await Promise.all(_registeredRenderFeatures().map((f) => f.load()));
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function surface(world: World): CoreSurface {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  return s;
}

/** Runs `frames` frames of `world` on `s`, letting lazy features' loads finish between them. */
async function run(s: CoreSurface, world: World, frames: number): Promise<void> {
  for (let i = 0; i < frames; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/** One of each built-in plugin's drawn components, and the engine's own the core frame does not draw yet. */
function holdEverything(): Map<string, GameObject> {
  const nodes = new Map<string, GameObject>();
  const add = <T extends object>(name: string, type: new () => T, values: Record<string, unknown> = {}): void => {
    const node = GameObject.create(name);
    node.addBehavior(type as never, values as never);
    nodes.set(name, node);
  };
  add("camera", Camera, { projection: "perspective" });
  nodes.get("camera")!.addBehavior(PostProcessing as never, { bloom: true, ambientOcclusion: true, depthOfField: true, motionBlur: true, screenSpaceReflections: true, screenSpaceGI: true } as never);
  add("mirror camera", Camera, { targetTexture: "mirror.rendertexture.json" });
  add("mesh", MeshRenderer);
  add("skinned mesh", SkinnedMeshRenderer);
  add("sprite", SpriteRenderer);
  add("tilemap", Tilemap);
  add("skeleton 2D", Skeleton2D);
  add("light 2D", Light2D);
  add("particles", ParticleSystem);
  add("line", LineRenderer);
  add("decal", DecalProjector);
  add("terrain", Terrain);
  add("water", WaterSurface);
  add("probe volume", LightProbeVolume);
  add("sky", Environment, { map: "a.sky.json" });
  add("sun", Light, { type: "directional", castShadows: true, contactShadows: true });
  add("lamp", Light, { type: "point", castShadows: true });
  add("panel", Light, { type: "area" });
  add("fog", Fog, { volumetric: true, material: "mist.mat.json" });
  add("probe", ReflectionProbe);
  add("mirror", PlanarReflectionProbe);
  add("flare", LensFlare);
  return nodes;
}

/** What `holdEverything` holds on the High tier, by the table's keys. */
const EVERYTHING_HELD = [
  // The plugins' features, through the host (mesh renderers are drawn: their row left with task F5; skinned meshes
  // too: task D14 part 1).
  "sprites",
  "tilemaps",
  "skinnedSprites",
  "lights2dVolumes",
  "particles",
  "lines",
  // (decals are drawn: task D15a)
  // (a terrain and its details are drawn: task D17a, parts 1 and 2)
  "water",
  // The World's scan (a sun's shadows are drawn: task D7'; a lamp's: task D9s; an area light: task D9b).
  // (many lights are sampled: task D8c2)
  "fogGraphs",
  "probeVolumeBakes",
  // (a planar mirror is drawn: task D13c)
  "lensFlares",
  "renderTextures",
  "post",
  "depthOfField",
  "motionBlur",
  // (neither screen-space reflections nor screen-space GI: the tier's global illumination stands for both, task D8c3)
  // (temporal anti-aliasing is drawn, and its upscaling: task D10′)
  "dynamicResolution",
];

describe("a World on the core frame with every plugin loaded (ADR 0834, task F2)", () => {
  it("builds every registered render feature from the core's render host and runs 100 frames, warning once a missing thing", async () => {
    const world = World.require();
    holdEverything();
    crowdFramesOf(world).add(new CrowdFrame(4, [])); // a running crowd, as the crowds plugin adds its frame: drawn (task D8c′)
    const s = surface(world);
    expect(await s.started).toBe(true);
    await run(s, world, 100);
    expect(error).not.toHaveBeenCalled();
    const keys = warnedKeys(warn);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]); // once and only once
    expect([...keys].sort()).toEqual([...EVERYTHING_HELD].sort());
    const diagnostics = s.diagnostics().features.coreFrame!;
    expect([...diagnostics.cannotDraw].sort()).toEqual([...EVERYTHING_HELD].sort());
    // Every plugin's feature was built, the lazy ones on their World's need.
    expect(diagnostics.features).toEqual(expect.arrayContaining(["meshes", "sprites", "tilemaps", "sky", "skinning", "skinnedSprites", "lights2dVolumes", "particles", "lines", "decals", "terrain", "water", "lightProbeVolumes"]));
    // The memory report of the assets handed to the core: none yet (F3 and C15's host half hand them over).
    expect(diagnostics.memory).toEqual({ meshes: 0, meshBytes: 0, textures: 0, textureBytes: 0, gpuBytes: 0, keptBytes: 0 });
  });

  it("warns nothing for an empty World on a tier that asks for no pass the core frame lacks", async () => {
    Graphics._apply("Low");
    const world = World.require();
    const s = surface(world);
    await s.started;
    await run(s, world, 40);
    expect(warnedKeys(warn)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("says a thing added later within the scan's period, once", async () => {
    Graphics._apply("Low");
    const world = World.require();
    const s = surface(world);
    await s.started;
    await run(s, world, 5);
    GameObject.create("flare").addBehavior(LensFlare, {} as never);
    GameObject.create("water").addBehavior(WaterSurface, {} as never);
    await run(s, world, 60);
    expect(warnedKeys(warn).sort()).toEqual(["lensFlares", "water"]);
  });

  it("warns a World claimed after releaseWorld for what it holds, though the World before it was warned for the same", async () => {
    Graphics._apply("Low");
    const world = World.require();
    GameObject.create("flare").addBehavior(LensFlare, {} as never);
    const s = surface(world);
    await s.started;
    await run(s, world, 3);
    expect(warnedKeys(warn)).toEqual(["lensFlares"]);
    s.releaseWorld();
    const next = new World("runtime", {}, { name: "next" });
    World._runIn(next, () => {
      GameObject.create("flare").addBehavior(LensFlare, {} as never);
      GameObject.create("water").addBehavior(WaterSurface, {} as never);
    });
    await run(s, next, 3);
    expect(warnedKeys(warn).slice(1).sort()).toEqual(["lensFlares", "water"]);
    expect([...s.diagnostics().features.coreFrame!.cannotDraw].sort()).toEqual(["lensFlares", "water"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("lets a destroyed component go to its feature, and a second World run after releaseWorld and another surface", async () => {
    const world = World.require();
    const nodes = holdEverything();
    const s = surface(world);
    await s.started;
    await run(s, world, 3);
    const sprite = nodes.get("sprite")!;
    s.release(sprite.getComponent(SpriteRenderer)!);
    GameObject.destroy(sprite);
    await run(s, world, 3);
    s.releaseWorld();
    // The same surface draws another World once the first is let go (ADR 0032).
    const next = new World("runtime", {}, { name: "next" });
    await run(s, next, 3);
    s.dispose();
    // A new surface (a new core over the same module) starts and runs.
    const again = surface(next);
    expect(await again.started).toBe(true);
    await run(again, next, 3);
    expect(error).not.toHaveBeenCalled();
  });

  it("disposes every feature it built, and the next surface starts with the eager features alone", async () => {
    const world = World.require();
    const s = surface(world);
    await s.started;
    s.sync(world);
    s.render(world);
    const before = s.diagnostics();
    holdEverything();
    await run(s, world, 20);
    const built = s.diagnostics().features.coreFrame!.features.length;
    expect(built).toBeGreaterThan(10);
    s.dispose();
    expect(s.diagnostics().started).toBe(false);
    expect(s.diagnostics().features.coreFrame).toBeUndefined();
    const next = surface(new World());
    await next.started;
    const w2 = new World();
    next.sync(w2);
    next.render(w2);
    expect(next.diagnostics().features.coreFrame!.features).toEqual(before.features.coreFrame!.features); // the eager ones alone
    expect(error).not.toHaveBeenCalled();
  });
});
