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

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * `project` (project.json's parsed value) as the harness serves it: `{ project, notes, held }`. `tier` is the harness
 * tier's values (HARNESS_TIER_VALUES), or null to leave the project's tiers as they are; `pause` starts the start-up
 * Worlds paused. `held` says whether the clock is seeded (false for a code bootstrap, whose Worlds the harness cannot
 * reach: the runner then stops the clock after its warm frames, as wave 2 did, and the report says so). The value given
 * is not changed.
 */
export function harnessProject(project, { tier = HARNESS_TIER_VALUES, pause = true } = {}) {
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
    const tiers = Array.isArray(g.tiers) ? g.tiers.filter((t) => !(isObject(t) && t.name === tier.name)) : null;
    // Without a tier list of its own the project has the default tiers; the harness's alone is enough (none other is set).
    out.graphics = { ...g, tiers: [...(tiers ?? []), { ...tier }], defaultTier: tier.name, autoDetect: false };
    delete out.graphics.platformDefaults; // a platform's default would win over defaultTier
    notes.push(`the tier "${tier.name}" is the default (no anti-aliasing, shadows, GI, dynamic resolution, crossfade, volumetrics or occlusion culling)`);
  }
  return { project: out, notes, held };
}
