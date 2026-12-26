// The reference harness (task F6; core-frame.md §4.2): the project settings both renderers run under, as the page is
// served them. Pure: a project.json value in, the patched value and what was done out. run.mjs serves the export's
// project.json through this (a Playwright route on the request), so neither the export nor the engine is changed.
//
// HOW THE SCENE IS HELD (§4.2, "the same frames"). Two documented project settings, nothing else:
// - **The clock, seeded at 0.** The start-up Worlds start paused (`bootstrap.worlds[].timeScale: 0`, ADR 0032's
//   "starting time scale"): no frame advances game time, so `Time.time` is 0 in every frame of every load, physics never
//   steps (the playground's rigid bodies stay where the scene puts them), shader-graph time and water ripples read 0,
//   particles stay at their start. Wave 2's run stopped the clock after 30 frames of real time instead, so each load
//   held a different moment: that and the jitter were the noise floor it measured.
// - **The harness tier** (`graphics.tiers`, ADR 0055's quality tiers): the project's own tier list with one tier added
//   and made the default, on which nothing the core frame does not draw at CM1 runs and nothing moves between frames:
//   no anti-aliasing (TAA's and the upscaler's jitter changes every frame and cannot be pinned by a public setting),
//   no shadows, no GI, no dynamic resolution, no LOD crossfade, no volumetrics, no occlusion culling. Post-processing
//   stays allowed so a camera's PostProcessing component can still ask for AO, SSR and SSGI (what makes Babylon's
//   geometry pass write normals, reflectivity and albedo: the `geometry` set) or for nothing but its tone mapping (the
//   `colour` set); run.mjs picks per set through the component (babylon/page.mjs `configureEngine`).

/** The harness tier's name. */
export const HARNESS_TIER = "Harness";

/**
 * The harness tier's values. A tier that is not one of the default names takes High's values and then the "before"
 * defaults for the fields written after it (`src/engine/core/graphics.ts` `parseGraphics`: no upscaling, no dynamic
 * resolution, no many lights, no virtual shadows, no GI); these are written out anyway, so the tier reads the same
 * whatever those defaults become.
 */
export const HARNESS_TIER_VALUES = Object.freeze({
  name: HARNESS_TIER,
  renderScale: 1,
  antialias: "off",
  shadows: "off",
  postProcessing: true,
  bloom: false,
  depthOfField: false,
  motionBlur: false,
  ambientOcclusion: "high",
  ssr: "high",
  ssgi: "medium",
  softShadows: false,
  contactShadows: false,
  volumetricFog: "off",
  volumetricClouds: "off",
  reflectionProbes: "off",
  planarReflections: 0,
  screenSpaceLensFlare: false,
  occlusionBuffer: "off",
  lodBias: 1,
  lodFirstLevel: 0,
  lodCrossfade: false,
  halfResParticles: false,
  subsurface: "off",
  areaLights: 0,
  upscaling: "nativeAA",
  dynamicResolution: false,
  manyLights: "off",
  virtualShadows: false,
  globalIllumination: "off",
  tracedReflections: "off",
  hlodFadeFrames: 0,
});

/** The harness's shadow tier's name (task H1): the `shadows` set runs on it. */
export const HARNESS_SHADOW_TIER = "HarnessShadows";

/**
 * The shadow tier (task H1): the harness tier with shadow maps on, and nothing else of shadows that the core does not
 * draw at CM2 or that moves between frames. Medium maps (`SHADOW_MAP_SIZE` 1024: cascades 1024 wide, spot maps 512,
 * point faces 256, `graph/names.rs` `cascade_size`, `spot_size`, `point_size`), four cascades (Babylon's and the core's
 * most) over 40 m, up to four cascaded suns (C17's scope), PCF (no soft shadows: PCSS is D7′'s and the picture's), no
 * contact shadows, no virtual shadow maps (under them Babylon makes no spot or point map: `lighting.ts` 551 to 556),
 * no many-lights pass (a clustered light has no map).
 */
export const HARNESS_SHADOW_TIER_VALUES = Object.freeze({
  ...HARNESS_TIER_VALUES,
  name: HARNESS_SHADOW_TIER,
  shadows: "medium",
  shadowCascades: 4,
  cascadedLights: 4,
  shadowDistance: 40,
  softShadows: false,
  contactShadows: false,
  virtualShadows: false,
  manyLights: "off",
});

/** The harness's crossfade tier's name (task H5a): a kind's fade step runs on it, and only that step. */
export const HARNESS_FADE_TIER = "HarnessFade";

/**
 * The crossfade tier: the harness tier with `lodCrossfade` on, nothing else changed, so a group whose `fadeDuration` is
 * above 0 crossfades (`select.ts`: a fade needs the tier's `lodCrossfade` and the group's duration). The fade step sets
 * it, holds one group part-way (kinds/page.mjs `fadeTo`), captures, and sets the set's own tier back before anything
 * else, so every other group snaps as on the harness tier.
 */
export const HARNESS_FADE_TIER_VALUES = Object.freeze({ ...HARNESS_TIER_VALUES, name: HARNESS_FADE_TIER, lodCrossfade: true });

/** The harness's plain tier's name: the `plain` set runs on it. */
export const HARNESS_PLAIN_TIER = "HarnessPlain";

/**
 * The plain tier: the shadow tier with one cascade. A tier of one cascade cascades no light (`lighting.ts` 477:
 * cascades only where `shadowCascades` > 1), so every casting sun is given a plain map of its own, on Babylon's side
 * its `ShadowGenerator`'s and on the core's a layer of `shadow.cascades` (layer 0 for the first, `cascade layers + k`
 * where lights are cascaded). Its map size is the shadow tier's (`shadows: "medium"`, 1024 for a sun's map, as the
 * cascades'), so the maps compare texel for texel; the spot maps, point faces and everything else are the shadow tier's.
 * `cascadedLights` stays 4: with one cascade it names no cascaded light, and the core's array holds no cascade layer.
 */
export const HARNESS_PLAIN_TIER_VALUES = Object.freeze({
  ...HARNESS_SHADOW_TIER_VALUES,
  name: HARNESS_PLAIN_TIER,
  shadowCascades: 1,
});

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * `project` (project.json's parsed value) as the harness serves it: `{ project, notes, held }`. `tier` is the harness
 * tier's values (HARNESS_TIER_VALUES), or null to leave the project's tiers as they are; `pause` starts the start-up
 * Worlds paused. `held` says whether the clock is seeded (false for a code bootstrap, whose Worlds the harness cannot
 * reach: the runner then stops the clock after its warm frames, as wave 2 did, and the report says so). `extraTiers`
 * (tier values, with `tier`) are added beside it and never made the default (a kind's fade tier). The value given is not
 * changed.
 */
export function harnessProject(project, { tier = HARNESS_TIER_VALUES, pause = true, shadowTier = null, extraTiers = [] } = {}) {
  const out = structuredClone(isObject(project) ? project : {});
  const notes = [];
  let held = false;
  if (pause) {
    const b = out.bootstrap;
    if (b === undefined) {
      // The default bootstrap's World (src/engine/core/bootstrap.ts: one World named Default, the default tags), paused.
      out.bootstrap = { worlds: [{ name: "Default", timeScale: 0 }] };
      held = true;
      notes.push("the default World starts paused (bootstrap.worlds[0].timeScale 0): Time.time is 0 in every frame");
    } else if (isObject(b) && Array.isArray(b.worlds) && b.worlds.length) {
      for (const w of b.worlds) if (isObject(w)) w.timeScale = 0;
      held = true;
      notes.push(`the project's ${b.worlds.length} start-up World(s) start paused (timeScale 0): Time.time is 0 in every frame`);
    } else {
      notes.push(`the project's bootstrap is ${typeof b === "string" ? `a script (${b})` : "not a list of Worlds"}: its Worlds can't be started paused, so the clock is stopped after the warm frames and differs from load to load`);
    }
  }
  if (tier) {
    const g = isObject(out.graphics) ? out.graphics : {};
    // `shadowTier`: the shadow tier, or a list of the shadow sets' tiers (the shadow tier, the plain tier), or none.
    const shadowTiers = !shadowTier ? [] : Array.isArray(shadowTier) ? shadowTier : [shadowTier];
    const added = [tier, ...shadowTiers, ...extraTiers];
    const tiers = Array.isArray(g.tiers) ? g.tiers.filter((t) => !(isObject(t) && added.some((a) => a.name === t.name))) : null;
    // Without a tier list of its own the project has the default tiers; the harness's alone is enough (none other is set).
    out.graphics = { ...g, tiers: [...(tiers ?? []), ...added.map((t) => ({ ...t }))], defaultTier: tier.name, autoDetect: false };
    delete out.graphics.platformDefaults; // a platform's default would win over defaultTier
    notes.push(`the tier "${tier.name}" is the default (no anti-aliasing, shadows, GI, dynamic resolution, crossfade, volumetrics or occlusion culling)`);
    for (const t of shadowTiers) notes.push(`the tier "${t.name}" is added for the ${t.name === HARNESS_PLAIN_TIER ? "plain" : "shadows"} set (shadow maps ${t.shadows}, ${t.shadowCascades} cascade(s) over ${t.shadowDistance} m, PCF, no virtual shadow maps)`);
    for (const t of extraTiers) notes.push(`the tier "${t.name}" is added for a step of the fixture's kind${t.lodCrossfade && !tier.lodCrossfade ? " (the harness tier with LOD crossfade on)" : ""}`);
  }
  return { project: out, notes, held };
}
