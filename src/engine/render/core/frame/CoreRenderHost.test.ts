// The core frame's render host (ADR 0834; `core-frame.md` §2; task F2): each built-in drawer routed to the "cannot draw
// yet" table, warning once when its World holds what it draws; the quad, decal and dynamic-mesh services warning with
// the feature's own name; the services no plugin reaches directly warning with their rows; a drawer a registration does
// not declare refused; the main view the World's first canvas camera; the memory report the assets' own.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets as SceneAssets, Engine, GameObject, SceneManager } from "../../../index";
import { formatSky, defaultSky } from "../../../sky/skyFormat";
import { Camera } from "../../camera";
import { Environment, SpriteRenderer } from "../../components";
import type { BuiltinFeatureKey, BuiltinFeatures } from "../../feature/host";
import type { RenderFeatureSpec } from "../../renderFeatures";
import type { CoreHost } from "../CoreHost";
import { CANNOT_DRAW, CannotDraw } from "./cannotDraw";
import { CoreRenderHost } from "./CoreRenderHost";

let warn: MockInstance<typeof console.warn>;
let world: World;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  SceneAssets.clearSources();
  SceneAssets.addSource(SceneAssets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "a.sky.json": JSON.parse(formatSky(defaultSky())) }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  world = World.require();
});

afterEach(() => {
  SceneAssets.clearSources();
  vi.restoreAllMocks();
});

/** A host over a World; its core is never reached by the members under test (no row is written for them yet). */
function host(): { host: CoreRenderHost; said: CannotDraw } {
  const said = new CannotDraw();
  const h = new CoreRenderHost({ core: {} as CoreHost, settings: world.settings, cannotDraw: said, pixelGrid: () => ({ width: 800, height: 450, pixelRatio: 1 }), world: () => world });
  return { host: h, said };
}

const ctx = { view: null, viewInfo: null, ready: true };
const warnings = (): string[] => warn.mock.calls.map((c) => String(c[0]));
const spec = (name: string, lazy: boolean, types: RenderFeatureSpec["types"] = []): RenderFeatureSpec => ({ name, phase: "content", types, lazy });

/** The options each drawer is made with: what its plugin hands it. */
const OPTIONS: { readonly [K in BuiltinFeatureKey]: BuiltinFeatures[K] } = {
  meshes: {},
  sprites: {},
  skinning: { feature: () => ({ sync() {}, dispose() {} }) },
  probeVolumes: {},
  particles: {},
  sky: {},
  terrain: { geometry: {} as never, grass: {} as never, feature: () => ({ sync() {}, dispose() {} }) },
  ui: {},
  uiWorldCanvas: {},
  water: {},
};

/**
 * The built-in drawers the core frame draws itself (their rows have left the table: mesh renderers, by `worldRows` and
 * task F5; the terrain and skinned meshes, by their core halves in `parts.ts`, tasks D17a part 1 and D14 part 1; probe volumes, by
 * `probeRows`, task D13b).
 */
const DRAWN_BY_THE_CORE: readonly BuiltinFeatureKey[] = ["meshes", "terrain", "skinning", "probeVolumes"];

describe("the core frame's render host (task F2)", () => {
  it("routes every built-in drawer to the table: a row each, warned once with its task when the feature syncs; a drawer the core draws is silent", () => {
    const { host: h } = host();
    for (const key of Object.keys(OPTIONS) as BuiltinFeatureKey[]) {
      const drawn = DRAWN_BY_THE_CORE.includes(key);
      expect(CANNOT_DRAW.some((e) => e.key === key)).toBe(!drawn);
      // A lazy feature is built for a World that needs it, so its drawer holds from its first sync.
      const view = h.forFeature({ spec: spec(`f.${key}`, true), builtins: [key] });
      if (key === "sky") GameObject.create("sky").addBehavior(Environment as never, { map: "a.sky.json" } as never);
      const feature = view.makeBuiltin(key, OPTIONS[key] as never);
      warn.mockClear();
      for (let i = 0; i < 3; i++) feature.sync(world, ctx);
      const entry = CANNOT_DRAW.find((e) => e.key === key);
      expect(warnings()).toEqual(entry ? [`[myco] the core frame does not draw ${entry.what} yet (task ${entry.task}); drawn without it.`] : []);
      feature.dispose();
    }
  });

  it("warns for an eager feature's drawer only once its World holds a component of the feature's types", () => {
    const { host: h } = host();
    const feature = h.forFeature({ spec: spec("sprites", false, [SpriteRenderer]), builtins: ["sprites"] }).makeBuiltin("sprites", {});
    feature.sync(world, ctx);
    expect(warnings()).toEqual([]);
    GameObject.create("sprite").addBehavior(SpriteRenderer as never, {} as never);
    feature.sync(world, ctx);
    feature.sync(world, ctx);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/does not draw sprites yet \(task D16\)/);
  });

  it("warns for the sky only while the World's environment is a sky asset", () => {
    const { host: h } = host();
    const sky = h.forFeature({ spec: spec("sky", false), builtins: ["sky"] }).makeBuiltin("sky", {});
    sky.sync(world, ctx);
    expect(warnings()).toEqual([]);
    GameObject.create("env").addBehavior(Environment as never, { map: "a.sky.json" } as never);
    sky.sync(world, ctx);
    expect(warnings()[0]).toMatch(/does not draw the procedural sky yet \(task D12b\)/);
  });

  it("refuses a drawer the feature's registration does not declare, as Babylon's backend does", () => {
    const { host: h } = host();
    const view = h.forFeature({ spec: spec("water", true), builtins: ["water"] });
    expect(() => view.makeBuiltin("terrain", OPTIONS.terrain)).toThrow(/doesn't declare "terrain"/);
    expect(() => view.makeBuiltin("water", {})).not.toThrow();
  });

  it("says a feature's quads, decals and dynamic meshes with the feature's own name, once", () => {
    const { host: h } = host();
    const tilemaps = h.forFeature({ spec: spec("tilemaps", false) });
    tilemaps.quads.createBatch("a").setVisible(true);
    tilemaps.quads.createBatch("b");
    const lines = h.forFeature({ spec: spec("lines", true) });
    lines.dynamicMeshes.createMesh("ribbon").setVisible(true);
    lines.quads.createBatch("2d line");
    h.forFeature({ spec: spec("decals", true) }).decals.createBatch("d", {} as never);
    expect(warnings()).toEqual([
      "[myco] the core frame does not draw tilemaps yet (task D16); drawn without it.",
      "[myco] the core frame does not draw lines and trails yet (task D15b); drawn without it.",
      // no row of the table: the decal rows' writer serves them, which this host has none of
      '[myco] the core frame does not draw "decals" yet; drawn without it.',
    ]);
  });

  it("answers handles of its own for the services no plugin reaches directly, saying each service's row once", () => {
    const { host: h, said } = host();
    const mesh = h.meshes.create({} as never);
    const material = h.materials.resolve({ path: "m.material.json" });
    const texture = h.textures.create({ kind: "asset", path: "t.png", usage: "color" });
    const drawable = h.drawables.create({ mesh, materials: [material], flags: 0, owner: 1 });
    h.setScreenLayer(() => []);
    h.meshes.create({} as never);
    expect(new Set([mesh, material, texture, drawable]).size).toBe(4); // distinct, never 0
    expect([mesh, material, texture, drawable]).not.toContain(0);
    // a pass a feature declares runs (seam S0g, `hostPasses.test.ts`): its row is said no more; a shader contribution
    // is registered with the core (seam S0h, `shaderRegistry.test.ts`, which also holds its row, still said)
    expect(said.saidKeys()).toEqual(["featureMeshes", "featureMaterials", "featureTextures", "featureDrawables", "screenLayers"]);
    expect(warnings()).toHaveLength(5);
  });

  it("gives the World's first canvas camera as the main view: enabled, not into a texture, least depth", () => {
    const { host: h } = host();
    expect(h.viewCamera()).toBeNull();
    const far = GameObject.create("far").addBehavior(Camera as never, { depth: 5 } as never) as unknown as Camera;
    GameObject.create("mirror").addBehavior(Camera as never, { depth: -10, targetTexture: "m.rendertexture.json" } as never);
    const near = GameObject.create("near").addBehavior(Camera as never, { depth: 1 } as never) as unknown as Camera;
    expect(h.viewCamera()).toBe(near);
    near.enabled = false;
    expect(h.viewCamera()).toBe(far);
  });

  it("keeps what features contribute to the lighting rig, the latest of each field", () => {
    const { host: h } = host();
    const sun = { direction: [0, 1, 0], color: [1, 1, 1], intensity: 2 };
    h.lighting.contribute({ sun, skyFog: 0.5 });
    h.lighting.contribute({ skyFog: 0.25 });
    expect(h.contributed).toEqual({ sun, skyFog: 0.25 });
  });

  it("says a feature's own warning once a key, and reports the memory of its assets", () => {
    const { host: h } = host();
    h.warnOnce("k", "a thing happened");
    h.warnOnce("k", "a thing happened");
    expect(warnings()).toEqual(["[myco] a thing happened"]);
    expect(h.memory()).toEqual(h.assets.memory());
    expect(h.memory().gpuBytes).toBe(0);
  });
});
