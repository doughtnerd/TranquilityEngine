/**
 * @internal What the core frame cannot draw yet (ADR 0834 decision 2; `docs/design/0827-render-core/core-frame.md` §2):
 * one table of the features, object kinds, material surfaces and passes a World may hold that the core frame does not
 * draw, each naming the task that adds it. A World on the core frame draws without such a thing (there is no fallback to
 * Babylon, in a frame or per kind), and the first time its surface holds one the console says so once, in the design's
 * words: *"the core frame does not draw terrain yet (task D17a); drawn without it"*.
 *
 * **Who says it.** Three places meet these things and call {@link CannotDraw.warnOnce} with a row's key (task F2):
 * - the render host's built-in drawers (`CoreRenderHost.makeBuiltin`): a drawer whose key is a row here draws nothing
 *   and warns the first time its feature's World holds what it draws (the row's key is the drawer's key);
 * - the render host's services a feature draws through (quads, decals, dynamic meshes: the row's key is the feature's
 *   name, as its registration's spec gives it; drawables, meshes, materials, textures, passes, shader slots and the
 *   screen layer: the `feature*` rows and their kin);
 * - the World's scan (`worldScan.ts`): the engine's own components (lights and their shadows, the environment, fog,
 *   probes, post-processing, cameras drawing into textures, crowds) and the passes the quality tier asks for.
 *
 * **A row leaves at its task's merge** (the plan's section 7: the coordinator's, after wave 1), and the table is empty at
 * f6's exit, which task F13 checks. A built-in drawer whose row has left is drawn by its core half and its feature here
 * stays silent ({@link CannotDraw.listed}); the task that removes a row wires that half. A key missing from the table is
 * still said once by {@link CannotDraw.warnOnce}, naming the key, so a writer ahead of its row is heard.
 *
 * Imports nothing: it is loaded with the core frame, never while `Graphics.renderCore.frame` is off.
 */

/** One thing the core frame cannot draw yet. */
export interface CannotDrawEntry {
  /** What the writers name it by (`"terrain"`, `"skinning"`, `"localShadows"`): unique in the table. */
  readonly key: string;
  /** What it is, in plain words, as the warning names it: "terrain", "skinned meshes", "shadows from the sun". */
  readonly what: string;
  /** The task that adds it (`core-frame.md` §5's IDs: `"D17a"`). */
  readonly task: string;
}

/**
 * The table, one row a thing; a row leaves at its task's merge. Keys are unique. Grouped by who says it: the built-in
 * drawers (by drawer key), the features drawn through the render host's services (by feature name), the services
 * themselves, the World's engine components, the passes the tier asks for.
 */
export const CANNOT_DRAW: readonly CannotDrawEntry[] = [
  // The engine's built-in drawers (`RenderHost.makeBuiltin`; `feature/host.ts`'s `BuiltinFeatures`), by key.
  { key: "skinning", what: "skinned meshes", task: "D14" },
  { key: "sprites", what: "sprites", task: "D16" },
  { key: "particles", what: "particle systems", task: "D15b" },
  { key: "terrain", what: "terrain", task: "D17a" },
  { key: "water", what: "water", task: "D17b" },
  { key: "sky", what: "the procedural sky", task: "D12b" },
  { key: "ui", what: "UI canvases", task: "E1" },
  { key: "uiWorldCanvas", what: "world-space UI canvases", task: "E1" },
  { key: "probeVolumes", what: "light probe volumes", task: "D8c″" },
  // Features that draw through the host's quad, decal and dynamic-mesh services, by their registration's name.
  { key: "tilemaps", what: "tilemaps", task: "D16" },
  { key: "skinnedSprites", what: "skinned 2D sprites", task: "D16" },
  { key: "lights2dVolumes", what: "2D lights", task: "D16" },
  { key: "lines", what: "lines and trails", task: "D15b" },
  { key: "decals", what: "decals", task: "D15a" },
  // The render host's services, where a feature reaches them directly (only the backend's own drawers do today).
  { key: "featureDrawables", what: "drawables a render feature makes", task: "F3" },
  { key: "featureMeshes", what: "meshes a render feature builds", task: "F3" },
  { key: "featureMaterials", what: "materials a render feature resolves", task: "C15" },
  { key: "featureTextures", what: "textures a render feature fills", task: "C15" },
  // What the material writer (`materialRows.ts`, C15's host half) meets and writes as the default surface.
  { key: "unlitMaterials", what: "unlit materials", task: "F5" },
  { key: "graphMaterials", what: "shader graph materials", task: "D6" },
  { key: "physicalMaterials", what: "physical material layers", task: "D4" },
  { key: "hairSkinEyeMaterials", what: "hair, skin, eye and subsurface materials", task: "D18′" },
  { key: "transparentMaterials", what: "transparent and transmissive materials (glass, fading meshes: neither scene pass plans them)", task: "CM5" },
  { key: "featurePasses", what: "passes a render feature declares", task: "D8a" },
  { key: "shaderSlots", what: "plugin shader contributions", task: "D5a" },
  { key: "screenLayers", what: "the screen's UI layer", task: "E1" },
  // The World's engine components (`worldScan.ts`).
  { key: "localShadows", what: "shadows from spot and point lights", task: "C7a" },
  { key: "contactShadows", what: "contact shadows", task: "D11c" },
  { key: "localLights", what: "point and spot lights", task: "D9′" },
  { key: "areaLights", what: "area lights, light cookies and IES profiles", task: "D9″" },
  { key: "virtualShadows", what: "virtual shadow maps", task: "D8b″" },
  { key: "manyLights", what: "the many-lights pass", task: "D8c″" },
  { key: "environmentMap", what: "the environment map's lighting and skybox", task: "D13" },
  { key: "fog", what: "fog", task: "D12b" },
  { key: "volumetricFog", what: "volumetric fog and fog volumes", task: "D12a" },
  { key: "reflectionProbes", what: "reflection probes", task: "D13" },
  { key: "planarReflections", what: "planar reflections", task: "D13" },
  { key: "lensFlares", what: "lens flares", task: "D11a″" },
  { key: "post", what: "post-processing effects (bloom, grading, vignette, film grain, flares, Panini)", task: "D11a″" },
  { key: "depthOfField", what: "depth of field", task: "D11b′" },
  { key: "motionBlur", what: "motion blur", task: "D11b′" },
  { key: "renderTextures", what: "cameras drawing into render textures", task: "F27" },
  { key: "crowds", what: "crowds", task: "D8c′" },
  { key: "vertexColours", what: "vertex colours on meshes (the core is sent none)", task: "D3′" },
  { key: "studioLight", what: "the studio room's light on lit materials when no environment map lights the World", task: "CM4" },
  { key: "extraDirectionalLights", what: "more than one directional light (it lights with the sun alone)", task: "CM4" },
  { key: "lightmaps", what: "lightmaps (baked lights still light at runtime)", task: "CM4" },
  { key: "lightLayers", what: "light layers (a light's culling mask)", task: "CM4" },
  { key: "materialOverrides", what: "per-renderer and script material changes (material instances, shared Material values, property overrides)", task: "D21′" },
  { key: "materialVariants", what: "model material variants", task: "CM5" },
  { key: "clusters", what: "cluster-rendered meshes (virtualised geometry: the plain mesh and its LOD levels are drawn instead)", task: "D8b′" },
  { key: "impostors", what: "impostor levels of LOD groups (the last mesh level is drawn instead)", task: "D14" },
  { key: "staticBlocks", what: "static blocks of the world partition (their source meshes are not merged)", task: "D24" },
  { key: "hlodProxies", what: "HLOD proxies of far partition cells", task: "D24" },
  { key: "lodCrossfade", what: "LOD crossfade (levels switch at once)", task: "D24" },
  { key: "morphTargets", what: "morph targets (meshes are drawn unmorphed)", task: "D14" },
  // The passes the quality tier asks for (`worldScan.ts`).
  { key: "msaa", what: "MSAA", task: "F21" },
  { key: "taa", what: "TAA", task: "D10′" },
  { key: "fxaa", what: "FXAA and SMAA", task: "D11a″" },
  { key: "upscaling", what: "upscaling", task: "D10′" },
  { key: "ambientOcclusion", what: "ambient occlusion", task: "D11c" },
  { key: "ssr", what: "screen-space reflections", task: "D11d" },
  { key: "ssgi", what: "screen-space global illumination", task: "F19" },
  { key: "halfResParticles", what: "half-resolution particles", task: "F20" },
];

/** The table's rows by key (made once, when the core frame loads). */
const BY_KEY: ReadonlyMap<string, CannotDrawEntry> = new Map(CANNOT_DRAW.map((e) => [e.key, e]));

/**
 * One surface's warnings: each key is said once for the surface's life (a World on the core frame is one surface), the
 * first time the surface holds the thing. A key missing from the table is said once too, naming the key, so a writer
 * ahead of its row is still heard.
 */
export class CannotDraw {
  private readonly said = new Set<string>();

  /** Whether `key` is a row of the table: a thing the core frame does not draw yet. */
  listed(key: string): boolean {
    return BY_KEY.has(key);
  }

  /** Whether `key` was said for this surface. */
  hasSaid(key: string): boolean {
    return this.said.has(key);
  }

  /** The keys said for this surface, in the order they were said (diagnostics). */
  saidKeys(): string[] {
    return [...this.said];
  }

  /**
   * The surface holds `key`'s thing: writes the one console warning the first time, nothing after. True when it
   * warned now. Cheap to call every frame: a set lookup once said.
   */
  warnOnce(key: string): boolean {
    if (this.said.has(key)) return false;
    this.said.add(key);
    const entry = BY_KEY.get(key);
    console.warn(
      entry
        ? `[myco] the core frame does not draw ${entry.what} yet (task ${entry.task}); drawn without it.`
        : `[myco] the core frame does not draw "${key}" yet; drawn without it.`,
    );
    return true;
  }
}
