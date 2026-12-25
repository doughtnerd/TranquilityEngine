// ADR 0140: Sprites, Meshes and models, Water and UI register their render features from plugins;
// Environment and Post-processing claim Components read by core render services. Draw order is
// unchanged (the order itself is tested beside the backend, `featureOrder.test.ts`).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { getComponentClass } from "../engine/core/registry";
import { Environment, MeshRenderer, PostProcessing, SpriteRenderer } from "../engine/render/components";
import { _registeredRenderFeatures, type RenderFeatureSpec } from "../engine/render/renderFeatures";
import { WaterSurface } from "../engine/render/water/WaterSurface";
import { UIButton, UICanvas, UIImage, UIInputField, UIPanel, UIText } from "../engine/ui/components";
import { environmentRuntimePlugin } from "./environment/runtime";
import { MESHES_SPEC, meshesRuntimePlugin } from "./meshes/runtime";
import { postProcessingRuntimePlugin } from "./post-processing/runtime";
import { isRuntimePluginActive, RUNTIME_PLUGINS, type RuntimePlugin } from "./runtime";
import { applyTestPlugins } from "./testPlugins";
import { spritesRuntimePlugin } from "./sprites/runtime";
import { uiRuntimePlugin } from "./ui/runtime";
import { UIControlMapper } from "./ui/runtime/UIControlMapper";
import { waterRuntimePlugin } from "./water/runtime";

/** A plugin's render feature spec, as its activation registered it. */
const registeredSpec = (name: string) => _registeredRenderFeatures().find((f) => f.spec.name === name)!.spec;
const SPRITES_SPEC = registeredSpec("sprites");
const UI_SPEC = registeredSpec("ui");
const WATER_SPEC = registeredSpec("water");
import { runtimeActivator } from "./runtimeContext";

afterEach(() => applyTestPlugins()); // as Vitest's setup file leaves it

// The order the plugins' features sync in, with the renderer's own, is `src/engine/render/babylon/featureOrder.test.ts`.

interface Case {
  plugin: RuntimePlugin;
  components: Record<string, unknown>;
  feature: RenderFeatureSpec | null;
  module?: string;
}

const CASES: Case[] = [
  { plugin: spritesRuntimePlugin, components: { "engine.SpriteRenderer": SpriteRenderer }, feature: SPRITES_SPEC, module: "sprites/runtime/spritesFeature" },
  { plugin: meshesRuntimePlugin, components: { "engine.MeshRenderer": MeshRenderer }, feature: MESHES_SPEC, module: "meshes/runtime/meshesFeature" },
  { plugin: waterRuntimePlugin, components: { "engine.WaterSurface": WaterSurface }, feature: WATER_SPEC, module: "water/runtime/waterFeature" },
  {
    plugin: uiRuntimePlugin,
    components: { "engine.UICanvas": UICanvas, "engine.UIPanel": UIPanel, "engine.UIText": UIText, "engine.UIImage": UIImage, "engine.UIButton": UIButton, "engine.UIInputField": UIInputField, "engine.UIControlMapper": UIControlMapper },
    feature: UI_SPEC,
    module: "ui/runtime/uiFeature",
  },
  { plugin: environmentRuntimePlugin, components: { "engine.Environment": Environment }, feature: null },
  { plugin: postProcessingRuntimePlugin, components: { "engine.PostProcessing": PostProcessing }, feature: null },
];

describe.each(CASES)("the $plugin.manifest.name runtime half (ADR 0140)", ({ plugin, components, feature, module }) => {
  const name = plugin.manifest.name;
  const registered = () => _registeredRenderFeatures().filter((f) => f.spec.name === feature?.name);

  it("is in RUNTIME_PLUGINS, active, and claims its Components", () => {
    expect(RUNTIME_PLUGINS).toContain(plugin);
    expect(isRuntimePluginActive(name)).toBe(true);
    for (const [id, cls] of Object.entries(components)) expect(getComponentClass(id)).toBe(cls);
  });

  it(feature ? "registers its render feature, loaded on demand" : "registers no render feature (a core service reads its Component)", async () => {
    if (!feature) {
      // Their Components aren't owned by any plugin feature: the environment sync and the frame plan read them.
      for (const f of _registeredRenderFeatures()) for (const cls of Object.values(components)) expect(f.spec.types).not.toContain(cls);
      return;
    }
    expect(registered()).toHaveLength(1);
    expect(typeof (await registered()[0].load())).toBe("function");
    // The runtime half names the feature module only in a dynamic import, so Babylon stays out of `myco`.
    const src = readFileSync(new URL(`./${name.slice("myco.".length)}/runtime/index.ts`, import.meta.url), "utf8");
    expect(src).not.toMatch(new RegExp(`from "\\./${module!.split("/").pop()}"`));
    expect(src).not.toMatch(/^import [^;]*render\/babylon\//m);
  });

  it("removes its Components and feature when deactivated, and restores them", () => {
    runtimeActivator.deactivate(name); // the runtime activator directly
    expect(isRuntimePluginActive(name)).toBe(false);
    for (const id of Object.keys(components)) expect(getComponentClass(id)).toBeUndefined();
    if (feature) expect(registered()).toHaveLength(0);
    applyTestPlugins(); // the set activates what was deactivated outside it again
    for (const [id, cls] of Object.entries(components)) expect(getComponentClass(id)).toBe(cls);
    if (feature) expect(registered()).toHaveLength(1);
  });

  it("disabled, unregisters its Components and registers nothing", () => {
    applyTestPlugins([name]);
    for (const id of Object.keys(components)) expect(getComponentClass(id)).toBeUndefined();
    if (feature) expect(registered()).toHaveLength(0);
  });
});

describe("server flags (ADR 0140)", () => {
  it("keeps Sprites, Meshes, Water and UI on the dedicated server (scripts, MeshCollider and Buoyancy read their Components); skips Environment and Post-processing", () => {
    for (const p of [spritesRuntimePlugin, meshesRuntimePlugin, waterRuntimePlugin, uiRuntimePlugin]) expect(p.manifest.server).not.toBe(false);
    for (const p of [environmentRuntimePlugin, postProcessingRuntimePlugin]) expect(p.manifest.server).toBe(false);
  });
});
