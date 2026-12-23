import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, defaultTier, detectPlatform, PARTICLE_SCALE, parseGraphics, tierFrameRate, UPSCALE_MODES, pipelineTierKey, SHADOW_MAP_SIZE, VOLUMETRIC_FOG_FROXELS, WATER_QUALITY, type QualityTier } from "../core/graphics";
import { resolveSettings } from "../core/settings";
import { Graphics, QUALITY_KEY, UPSCALING_KEY } from "../render/Graphics";
import { bootProject } from "../boot/projectBoot";
import { MemoryStorage, Storage } from "../platform/Storage";

// Graphics quality tiers (ADR 0050): the lenient project.json parser, the settings resolver and the
// Graphics class that switches the active tier.

const DEFAULT_NAMES = ["Low", "Medium", "High", "Ultra"];
const HIGH: Omit<QualityTier, "name"> = { renderScale: 1, antialias: "taa", shadows: "high", shadowCascades: 3, cascadedLights: 2, shadowDistance: 120, anisotropy: 8, shaderLevel: "high", postProcessing: true, bloom: true, ambientOcclusion: "medium", depthOfField: true, reflectionProbes: "medium", particles: "high", lights2D: "high", water: "high", volumetricFog: "medium", lodBias: 1, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1, halfResParticles: false, motionBlur: true, ssr: "medium", ssgi: "low", softShadows: true, contactShadows: true, areaLights: 8, volumetricClouds: "medium", terrainDetail: "high", subsurface: "medium", parallaxSteps: 16, hairQuality: "high", detailDensity: 1, detailDistance: 1, upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5, planarReflections: 0, planarResolution: 0, cookieAtlas: 0, cookieLights: 0, screenSpaceLensFlare: false, manyLights: "off", virtualShadows: false, globalIllumination: "off", tracedReflections: "off", clusterPixelError: 1, clusterMemory: 256, streamingBudgetMs: 2, maxLoadingCells: 4, collidersPerFrame: 256, streamingMemory: 1024, hlodFadeFrames: 8, crowdDensity: 1, crowdTierDistances: 1, crowdMaxVisible: 1000, crowdHeroes: 16, crowdShadows: "near" };
// HIGH is what a stored tier without its fields reads: High's values, but every pixel and no dynamic resolution (ADR 0780 §1.7), not High's upscaling.

afterEach(() => {
  Graphics._configure(defaultGraphics());
});

describe("parseGraphics", () => {
  it("uses the default tiers when the section is missing", () => {
    const { graphics, problems } = parseGraphics(undefined);
    expect(graphics.tiers.map((t) => t.name)).toEqual(DEFAULT_NAMES);
    expect(graphics.defaultTier).toBe("High");
    expect(problems).toEqual([]);
  });

  it("round-trips a valid custom section", () => {
    const raw = {
      defaultTier: "Only",
      tiers: [
        { name: "Fast", renderScale: 0.5, antialias: "off", shadows: "off", shadowCascades: 1, cascadedLights: 1, shadowDistance: 20, anisotropy: 2, shaderLevel: "low", postProcessing: false, bloom: false, ambientOcclusion: "off", depthOfField: false, reflectionProbes: "off", particles: "low", lights2D: "low", water: "low", volumetricFog: "off", lodBias: 0.5, lodFirstLevel: 2, lodCrossfade: false, occlusionBuffer: "off", occluderBudget: 0, occlusionViews: 0, halfResParticles: true, motionBlur: false, ssr: "off", ssgi: "off", softShadows: false, contactShadows: false, areaLights: 0, volumetricClouds: "off", terrainDetail: "low", subsurface: "off", parallaxSteps: 4, hairQuality: "low", detailDensity: 0.25, detailDistance: 0.5, upscaling: "performance", dynamicResolution: true, dynamicResolutionMin: 0.33, planarReflections: 0, planarResolution: 0, cookieAtlas: 0, cookieLights: 0, screenSpaceLensFlare: false, manyLights: "low", virtualShadows: false, globalIllumination: "off", tracedReflections: "off", clusterPixelError: 4, clusterMemory: 64, streamingBudgetMs: 0.5, maxLoadingCells: 1, collidersPerFrame: 64, streamingMemory: 128, hlodFadeFrames: 0, crowdDensity: 0, crowdTierDistances: 0.25, crowdMaxVisible: 0, crowdHeroes: 0, crowdShadows: "near" },
        { name: "Only", renderScale: 1.5, antialias: "fxaa", shadows: "ultra", shadowCascades: 4, cascadedLights: 3, shadowDistance: 500, anisotropy: 16, shaderLevel: "medium", postProcessing: true, bloom: false, ambientOcclusion: "ultra", depthOfField: true, reflectionProbes: "high", particles: "medium", lights2D: "medium", water: "medium", volumetricFog: "high", lodBias: 2, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "high", occluderBudget: 30000, occlusionViews: 2, halfResParticles: false, motionBlur: true, ssr: "high", ssgi: "medium", softShadows: true, contactShadows: true, areaLights: 16, volumetricClouds: "high", terrainDetail: "high", subsurface: "high", parallaxSteps: 64, hairQuality: "high", detailDensity: 1, detailDistance: 1, upscaling: "ultraPerformance", dynamicResolution: false, dynamicResolutionMin: 1, planarReflections: 0, planarResolution: 0, cookieAtlas: 0, cookieLights: 0, screenSpaceLensFlare: false, manyLights: "high", virtualShadows: true, globalIllumination: "high", tracedReflections: "medium", clusterPixelError: 0.5, clusterMemory: 2048, streamingBudgetMs: 16, maxLoadingCells: 16, collidersPerFrame: 4096, streamingMemory: 16384, hlodFadeFrames: 32, crowdDensity: 4, crowdTierDistances: 4, crowdMaxVisible: 20000, crowdHeroes: 64, crowdShadows: "all" },
      ],
    };
    const { graphics, problems } = parseGraphics(raw);
    expect(graphics.tiers).toEqual(raw.tiers);
    expect(graphics.defaultTier).toBe("Only");
    expect(problems).toEqual([]);
  });

  it("reports each bad value and replaces it with the High tier's value", () => {
    const raw = {
      defaultTier: "Bad",
      tiers: [{ name: "Bad", renderScale: 5, anisotropy: 3.5, shadows: "extreme", antialias: "dlss", shaderLevel: "max" }],
    };
    const { graphics, problems } = parseGraphics(raw);
    expect(graphics.tiers).toEqual([{ name: "Bad", ...HIGH }]);
    expect(problems).toHaveLength(5);
    expect(problems.some((p) => p.includes("renderScale"))).toBe(true);
    expect(problems.some((p) => p.includes("anisotropy"))).toBe(true);
    expect(problems.some((p) => p.includes("shadows"))).toBe(true);
    expect(problems.some((p) => p.includes("antialias"))).toBe(true);
    expect(problems.some((p) => p.includes("shaderLevel"))).toBe(true);
  });

  it("has the default shadow cascade settings per tier", () => {
    const tiers = defaultGraphics().tiers;
    expect(tiers.map((t) => [t.shadowCascades, t.shadowDistance])).toEqual([[1, 30], [2, 50], [3, 120], [4, 200]]);
  });

  it("keeps valid cascade values and reports bad ones", () => {
    const ok = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shadowCascades: 2, shadowDistance: 250 }] });
    expect(ok.problems).toEqual([]);
    expect(ok.graphics.tiers[0]).toMatchObject({ shadowCascades: 2, shadowDistance: 250 });
    for (const [key, value] of [["shadowCascades", 0], ["shadowCascades", 5], ["shadowCascades", 2.5], ["shadowDistance", 5]] as const) {
      const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", [key]: value }] });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(key);
      expect(graphics.tiers[0][key]).toBe(HIGH[key]);
    }
  });

  it("reports an unknown tier key", () => {
    const { problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ssr: true }] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("ssr");
  });

  it("reports an unknown top-level key", () => {
    const { problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A" }], extra: 1 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("extra");
  });

  it("keeps valid post-processing values and accepts smaa and fxaa", () => {
    const raw = {
      defaultTier: "A",
      tiers: [
        { name: "A", antialias: "smaa", postProcessing: false, bloom: false, ambientOcclusion: "ultra", depthOfField: false },
        { name: "B", antialias: "fxaa", postProcessing: true, bloom: true, ambientOcclusion: "low", depthOfField: true },
      ],
    };
    const { graphics, problems } = parseGraphics(raw);
    expect(problems).toEqual([]);
    expect(graphics.tiers[0]).toMatchObject(raw.tiers[0]);
    expect(graphics.tiers[1]).toMatchObject(raw.tiers[1]);
  });

  it("reads reflection probe quality, reporting a bad value and using the High tier's", () => {
    const ok = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", reflectionProbes: "high" }, { name: "B", reflectionProbes: "off" }] });
    expect(ok.graphics.tiers.map((t) => t.reflectionProbes)).toEqual(["high", "off"]);
    expect(ok.problems).toEqual([]);
    const bad = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", reflectionProbes: "ultra" }] });
    expect(bad.graphics.tiers[0].reflectionProbes).toBe("medium");
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toContain("reflectionProbes");
    expect(defaultGraphics().tiers.map((t) => t.reflectionProbes)).toEqual(["off", "low", "medium", "high"]);
  });

  it("reads particle quality, reporting a bad value and using the High tier's", () => {
    const ok = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", particles: "low" }, { name: "B", particles: "medium" }] });
    expect(ok.graphics.tiers.map((t) => t.particles)).toEqual(["low", "medium"]);
    expect(ok.problems).toEqual([]);
    const bad = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", particles: "ultra" }] });
    expect(bad.graphics.tiers[0].particles).toBe("high");
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toContain("particles");
    expect(defaultGraphics().tiers.map((t) => t.particles)).toEqual(["low", "medium", "high", "high"]);
    expect(PARTICLE_SCALE).toEqual({ low: 0.25, medium: 0.5, high: 1 });
  });

  it("gives a tier its own frame rate: the default tiers', and a stored tier's only when written (ADR 0824)", () => {
    expect(defaultGraphics().tiers.map((t) => t.targetFrameRate)).toEqual([60, 60, 60, 30]);
    const { graphics, problems } = parseGraphics({ targetFrameRate: 50, tiers: [{ name: "Ultra" }, { name: "Mine", targetFrameRate: 30 }, { name: "Odd", targetFrameRate: 10 }] });
    // A stored tier named as a default one doesn't take that default's target: it keeps the project's.
    expect(graphics.tiers.map((t) => t.targetFrameRate)).toEqual([undefined, 30, undefined]);
    expect("targetFrameRate" in graphics.tiers[0]).toBe(false);
    expect(problems).toEqual([expect.stringContaining('("Odd"): targetFrameRate should be a number from 20 to 240')]);
    expect(graphics.tiers.map((t) => tierFrameRate(t, graphics))).toEqual([50, 30, 50]);
    expect(tierFrameRate({})).toBe(60);
  });

  it("reads autoDetect and targetFrameRate, defaulting and reporting bad values", () => {
    const d = parseGraphics(undefined).graphics;
    expect([d.autoDetect, d.targetFrameRate]).toEqual([false, 60]);
    const ok = parseGraphics({ autoDetect: true, targetFrameRate: 30 });
    expect([ok.graphics.autoDetect, ok.graphics.targetFrameRate, ok.problems]).toEqual([true, 30, []]);
    const bad = parseGraphics({ autoDetect: "yes", targetFrameRate: 500 });
    expect([bad.graphics.autoDetect, bad.graphics.targetFrameRate]).toEqual([false, 60]);
    expect(bad.problems).toHaveLength(2);
    expect(parseGraphics({ targetFrameRate: 10 }).problems).toHaveLength(1);
    expect(parseGraphics({ targetFrameRate: "60" }).problems).toHaveLength(1);
  });

  it("reports a bad boolean or ambient occlusion value and uses the High tier's", () => {
    const { graphics, problems } = parseGraphics({
      defaultTier: "A",
      tiers: [{ name: "A", postProcessing: "yes", bloom: 1, depthOfField: null, ambientOcclusion: "extreme" }],
    });
    expect(graphics.tiers[0]).toEqual({ name: "A", ...HIGH });
    expect(problems).toHaveLength(4);
    for (const key of ["postProcessing", "bloom", "depthOfField", "ambientOcclusion"]) expect(problems.some((p) => p.includes(key))).toBe(true);
  });

  it("has the documented post-processing defaults per tier", () => {
    const [low, medium, high, ultra] = defaultGraphics().tiers;
    expect([low.postProcessing, low.bloom, low.ambientOcclusion, low.depthOfField, low.antialias]).toEqual([false, false, "off", false, "off"]);
    expect([medium.postProcessing, medium.bloom, medium.ambientOcclusion, medium.depthOfField, medium.antialias]).toEqual([true, true, "off", false, "smaa"]);
    expect([high.ambientOcclusion, high.depthOfField, high.antialias]).toEqual(["medium", true, "taa"]);
    expect([ultra.ambientOcclusion, ultra.depthOfField, ultra.antialias]).toEqual(["high", true, "taa"]);
  });

  it("skips a tier without a name", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "Keep", tiers: [{ renderScale: 0.5 }, { name: "Keep" }] });
    expect(graphics.tiers.map((t) => t.name)).toEqual(["Keep"]);
    expect(problems).toHaveLength(1);
  });

  it("skips a tier whose name duplicates an earlier one", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A" }, { name: "A", renderScale: 0.5 }] });
    expect(graphics.tiers.map((t) => t.name)).toEqual(["A"]);
    expect(graphics.tiers[0].renderScale).toBe(1);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("already named");
  });

  it("uses the default tiers, with a problem, when tiers is an empty list", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [] });
    expect(graphics.tiers.map((t) => t.name)).toEqual(DEFAULT_NAMES);
    expect(problems).toHaveLength(1);
  });

  it("falls back to High, with a problem, when defaultTier names no tier", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "Nope", tiers: [{ name: "Low" }, { name: "High" }, { name: "X" }] });
    expect(graphics.defaultTier).toBe("High");
    expect(problems).toHaveLength(1);
  });

  it("falls back to the last tier, with a problem, when defaultTier names no tier and there is no High", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "Z", tiers: [{ name: "A" }, { name: "B" }] });
    expect(graphics.defaultTier).toBe("B");
    expect(problems).toHaveLength(1);
  });

  it("uses the default tiers, with a problem, when the section is not an object", () => {
    const { graphics, problems } = parseGraphics("nope");
    expect(graphics.tiers.map((t) => t.name)).toEqual(DEFAULT_NAMES);
    expect(graphics.defaultTier).toBe("High");
    expect(problems).toHaveLength(1);
  });
});

describe("halfResParticles tier field (ADR 0673)", () => {
  it("is on for Low and Medium and off for High and Ultra", () => {
    expect(defaultGraphics().tiers.map((t) => t.halfResParticles)).toEqual([true, true, false, false]);
  });

  it("fills it in for tiers written before it existed: the same-named default tier's, else High's (off), with no problems", () => {
    const tiers = ["Low", "Medium", "High", "Ultra", "Custom"].map((name) => ({ name, renderScale: 1 }));
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.halfResParticles)).toEqual([true, true, false, false, false]);
  });

  it("keeps a boolean and reports anything else, using the default", () => {
    const ok = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", halfResParticles: true }] });
    expect(ok.problems).toEqual([]);
    expect(ok.graphics.tiers[0].halfResParticles).toBe(true);
    const bad = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low", halfResParticles: "yes" }] });
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toContain("halfResParticles");
    expect(bad.graphics.tiers[0].halfResParticles).toBe(true);
  });
});

describe("LOD and occlusion tier fields (ADR 0542 §5, 0543 §5)", () => {
  const visibility = (t: QualityTier) => [t.lodBias, t.lodFirstLevel, t.lodCrossfade, t.occlusionBuffer, t.occluderBudget, t.occlusionViews];

  it("has each default tier's values", () => {
    expect(defaultGraphics().tiers.map(visibility)).toEqual([
      [0.6, 1, false, "off", 0, 1],
      [0.8, 0, true, "low", 10000, 1],
      [1, 0, true, "low", 10000, 1],
      [1.5, 0, true, "high", 20000, 1],
    ]);
  });

  it("fills them in for tiers written before they existed: the same-named default tier's, else High's, with no problems", () => {
    const tiers = ["Low", "Medium", "High", "Ultra", "Custom"].map((name) => ({ name, renderScale: 1 }));
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map(visibility)).toEqual([...defaultGraphics().tiers.map(visibility), visibility(defaultGraphics().tiers[2])]);
  });

  it("keeps valid values and reports bad ones, using the default", () => {
    const ok = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low", lodBias: 2, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "high", occluderBudget: 5000, occlusionViews: 2 }] });
    expect(ok.problems).toEqual([]);
    expect(visibility(ok.graphics.tiers[0])).toEqual([2, 0, true, "high", 5000, 2]);
    const bad = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low", lodBias: 0, lodFirstLevel: 1.5, lodCrossfade: "yes", occlusionBuffer: "max", occluderBudget: -1, occlusionViews: 9 }] });
    expect(bad.problems).toHaveLength(6);
    for (const key of ["lodBias", "lodFirstLevel", "lodCrossfade", "occlusionBuffer", "occluderBudget", "occlusionViews"]) expect(bad.problems.some((p) => p.includes(key))).toBe(true);
    expect(visibility(bad.graphics.tiers[0])).toEqual(visibility(defaultGraphics().tiers[0]));
  });

  it("puts lodCrossfade in the pipeline key (fade shader variants) and leaves the other fields out", () => {
    const high = defaultGraphics().tiers[2];
    expect(pipelineTierKey({ ...high, lodCrossfade: false })).not.toBe(pipelineTierKey(high));
    expect(pipelineTierKey({ ...high, lodBias: 0.5, lodFirstLevel: 2, occlusionBuffer: "off", occluderBudget: 1, occlusionViews: 0 })).toBe(pipelineTierKey(high));
  });
});

describe("resolveSettings graphics", () => {
  it("fills graphics with the default tiers when the project has none", () => {
    expect(resolveSettings({}).graphics).toEqual(defaultGraphics());
  });

  it("keeps a custom tier list", () => {
    const graphics = resolveSettings({ graphics: { tiers: [{ name: "Only" }], defaultTier: "Only" } as never }).graphics;
    expect(graphics.tiers.map((t) => t.name)).toEqual(["Only"]);
  });
});

describe("Graphics", () => {
  it("is High with all four tiers after configuring the defaults", () => {
    Graphics._configure(defaultGraphics());
    expect(Graphics.quality).toBe("High");
    expect(Graphics.tiers).toEqual(DEFAULT_NAMES);
    expect(Graphics.defaultQuality).toBe("High");
  });

  it("picks the saved tier when it names one", () => {
    Graphics._configure(defaultGraphics(), "Low");
    expect(Graphics.quality).toBe("Low");
  });

  it("falls back to the default tier when the saved name is not a tier", () => {
    Graphics._configure(defaultGraphics(), "Nope");
    expect(Graphics.quality).toBe("High");
  });

  it("applies a tier and bumps the version, but not when the same tier is applied again", () => {
    Graphics._configure(defaultGraphics());
    const before = Graphics._version;
    expect(Graphics._apply("Low")).toBe(true);
    expect(Graphics.quality).toBe("Low");
    const afterChange = Graphics._version;
    expect(afterChange).toBeGreaterThan(before);
    expect(Graphics._apply("Low")).toBe(true);
    expect(Graphics._version).toBe(afterChange);
  });

  it("turns the tier's virtual shadows and many lights off with their switches, unsaved, and back on (ADR 0782 §10, 0783 §11)", () => {
    Graphics._configure(defaultGraphics()); // High: virtual shadows, many lights "medium"
    try {
      const high = Graphics.tier;
      expect(high.virtualShadows).toBe(true);
      expect(high.manyLights).toBe("medium");
      let version = Graphics._version;
      Graphics.virtualShadows = false;
      expect(Graphics._version).toBeGreaterThan(version);
      expect(Graphics.tier.virtualShadows).toBe(false);
      expect(Graphics.tier.manyLights).toBe("medium");
      expect(Graphics.tier.shadows).toBe("high");
      expect(Graphics.tier).toBe(Graphics.tier); // one object while nothing changes (read every frame)
      Graphics.manyLights = false;
      expect(Graphics.tier.manyLights).toBe("off");
      expect(Graphics.quality).toBe("High");
      expect(pipelineTierKey(Graphics.tier)).not.toBe(pipelineTierKey(high));
      // The switches hold over a tier change.
      Graphics._apply("Ultra");
      expect(Graphics.tier.manyLights).toBe("off");
      expect(Graphics.tier.virtualShadows).toBe(false);
      version = Graphics._version;
      Graphics.manyLights = false;
      expect(Graphics._version).toBe(version);
      Graphics.virtualShadows = true;
      Graphics.manyLights = true;
      expect(Graphics.tier.manyLights).toBe("high");
      expect(Graphics.tier.virtualShadows).toBe(true);
    } finally {
      Graphics.virtualShadows = true;
      Graphics.manyLights = true;
    }
  });

  it("turns the tier's global illumination and traced reflections off with their switches, unsaved, and back on (ADR 0784 §12)", () => {
    Graphics._configure(defaultGraphics()); // High: GI "medium", traced reflections "medium"
    try {
      const high = Graphics.tier;
      expect(high.globalIllumination).toBe("medium");
      expect(high.tracedReflections).toBe("medium");
      let version = Graphics._version;
      Graphics.tracedReflections = false;
      expect(Graphics._version).toBeGreaterThan(version);
      expect(Graphics.tier.tracedReflections).toBe("off");
      expect(Graphics.tier.globalIllumination).toBe("medium");
      expect(Graphics.tier).toBe(Graphics.tier); // one object while nothing changes (read every frame)
      Graphics.tracedReflections = true;
      expect(Graphics.tier).toBe(high);
      // GI off turns traced reflections off with it (they need GI, ADR 0784 §9), whatever their own switch says.
      Graphics.globalIllumination = false;
      expect(Graphics.tier.globalIllumination).toBe("off");
      expect(Graphics.tier.tracedReflections).toBe("off");
      expect(Graphics.tier.manyLights).toBe("medium");
      expect(Graphics.quality).toBe("High");
      // The switches hold over a tier change.
      Graphics._apply("Ultra");
      expect(Graphics.tier.globalIllumination).toBe("off");
      version = Graphics._version;
      Graphics.globalIllumination = false;
      expect(Graphics._version).toBe(version);
      Graphics.globalIllumination = true;
      expect(Graphics.tier.globalIllumination).toBe("high");
      expect(Graphics.tier.tracedReflections).toBe("high");
    } finally {
      Graphics.globalIllumination = true;
      Graphics.tracedReflections = true;
    }
  });

  it("rejects an unknown tier, warns, and leaves the quality unchanged", () => {
    Graphics._configure(defaultGraphics());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(Graphics._apply("Nope")).toBe(false);
      expect(Graphics.quality).toBe("High");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("saves the player's choice when the quality is set", async () => {
    const backend = new MemoryStorage();
    Storage.use(backend);
    Graphics._configure(defaultGraphics());
    Graphics.quality = "Medium";
    expect(Graphics.quality).toBe("Medium");
    await new Promise((r) => setTimeout(r, 0));
    expect(await Storage.load(QUALITY_KEY, "settings")).toBe("Medium");
  });
});

// ADR 0780 §1.7: the player's upscaling override, saved like the quality; null follows the tier.
describe("Graphics.upscaling", () => {
  afterEach(() => Graphics._configureUpscaling(undefined));
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("follows the tier (null) until set", () => {
    Graphics._configureUpscaling(undefined);
    expect(Graphics.upscaling).toBeNull();
  });

  it("takes every mode, applies it at once (the version moves) and saves it; null forgets the choice", async () => {
    Storage.use(new MemoryStorage());
    for (const mode of UPSCALE_MODES) {
      const before = Graphics._version;
      Graphics.upscaling = mode;
      expect(Graphics.upscaling).toBe(mode);
      expect(Graphics._version).toBeGreaterThan(before);
      await settle();
      expect(await Storage.load(UPSCALING_KEY, "settings")).toBe(mode);
    }
    const same = Graphics._version;
    Graphics.upscaling = "ultraPerformance"; // already: nothing changes
    expect(Graphics._version).toBe(same);
    Graphics.upscaling = null;
    expect(Graphics.upscaling).toBeNull();
    expect(Graphics._version).toBeGreaterThan(same);
    await settle();
    expect(await Storage.load(UPSCALING_KEY, "settings")).toBeUndefined();
  });

  it("ignores an unknown mode with a warning", () => {
    Graphics.upscaling = "quality";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      Graphics.upscaling = "fsr3" as never;
      expect(Graphics.upscaling).toBe("quality");
      expect(warn.mock.calls[0]?.[0]).toContain('no upscaling mode "fsr3"');
    } finally {
      warn.mockRestore();
    }
  });

  it("boots with the player's saved choice, and with none when what's saved isn't a mode", async () => {
    for (const [stored, expected] of [["balanced", "balanced"], ["performance", "performance"], ["fsr3", null], [undefined, null]] as const) {
      const backend = new MemoryStorage();
      if (stored !== undefined) await backend.save("settings", UPSCALING_KEY, stored);
      const booted = await bootProject(resolveSettings({}), { storage: backend, draws: false, kind: "runtime", quality: "player" });
      try {
        expect(Graphics.upscaling).toBe(expected);
      } finally {
        booted.context.release();
      }
    }
  });
});

describe("SHADOW_MAP_SIZE", () => {
  it("maps each shadow quality to its map size", () => {
    expect(SHADOW_MAP_SIZE).toEqual({ off: 0, low: 512, medium: 1024, high: 2048, ultra: 4096 });
  });
});

describe("cascadedLights", () => {
  it("defaults to 1, 1, 2, 4 across the default tiers", () => {
    expect(defaultGraphics().tiers.map((t) => t.cascadedLights)).toEqual([1, 1, 2, 4]);
  });

  it("is read, and a bad value is reported and replaced by the High tier's", () => {
    const ok = parseGraphics({ tiers: [{ name: "A", cascadedLights: 3 }] });
    expect(ok.graphics.tiers[0].cascadedLights).toBe(3);
    expect(ok.problems).toEqual([]);
    for (const bad of [0, 5, 1.5, "2"]) {
      const { graphics, problems } = parseGraphics({ tiers: [{ name: "A", cascadedLights: bad }] });
      expect(graphics.tiers[0].cascadedLights).toBe(2);
      expect(problems.join()).toContain("cascadedLights");
    }
  });
});

describe("platform defaults", () => {
  it("parses valid entries and omits the key when there are none", () => {
    expect(parseGraphics({ platformDefaults: { mobile: "Low", web: "Medium" } }).graphics.platformDefaults).toEqual({ mobile: "Low", web: "Medium" });
    expect(parseGraphics({}).graphics.platformDefaults).toBeUndefined();
  });

  it("reports and drops unknown platforms and unknown tiers", () => {
    const { graphics, problems } = parseGraphics({ platformDefaults: { desktop: "Ultra", console: "Low", mobile: "Nope", web: 3 } });
    expect(graphics.platformDefaults).toEqual({ desktop: "Ultra" });
    expect(problems).toHaveLength(3);
    expect(parseGraphics({ platformDefaults: [] }).problems).toHaveLength(1);
    expect(parseGraphics({ platformDefaults: { desktop: "Nope" } }).graphics.platformDefaults).toBeUndefined();
  });

  it("detects the platform", () => {
    expect(detectPlatform({ __TAURI_INTERNALS__: {}, navigator: { userAgent: "Android Mobile" } })).toBe("desktop");
    expect(detectPlatform({ navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" } })).toBe("mobile");
    expect(detectPlatform({ navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" } })).toBe("mobile");
    expect(detectPlatform({ navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 } })).toBe("mobile");
    expect(detectPlatform({ navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 } })).toBe("web");
    expect(detectPlatform({ navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" } })).toBe("web");
    expect(detectPlatform({})).toBe("web");
  });

  it("starts on: saved choice, then the platform default, then defaultTier", () => {
    const g = { ...defaultGraphics(), platformDefaults: { mobile: "Low" } };
    Graphics._configure(g, undefined, undefined, "mobile");
    expect(Graphics.quality).toBe("Low");
    expect(Graphics.defaultQuality).toBe("Low");
    expect(Graphics.platform).toBe("mobile");
    Graphics._configure(g, "Ultra", undefined, "mobile");
    expect(Graphics.quality).toBe("Ultra");
    Graphics._configure(g, undefined, undefined, "web");
    expect(Graphics.quality).toBe("High");
    expect(Graphics.defaultQuality).toBe("High");
    Graphics._configure({ ...g, platformDefaults: { mobile: "Gone" } }, undefined, undefined, "mobile");
    expect(Graphics.quality).toBe("High");
  });

  it("lets the auto-detected tier win over the platform default", () => {
    const g = { ...defaultGraphics(), autoDetect: true, platformDefaults: { web: "Low" } };
    Graphics._configure(g, undefined, "Medium", "web");
    expect(Graphics.quality).toBe("Medium");
  });
});

describe("the water tier field (ADR 0663)", () => {
  it("defaults by tier, a tier written without it follows its shader level, and a bad value is reported", () => {
    expect(defaultGraphics().tiers.map((t) => t.water)).toEqual(["low", "medium", "high", "high"]);
    const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shaderLevel: "medium" }, { name: "B", shaderLevel: "low", water: "high" }, { name: "C", water: "ultra" }] });
    expect(graphics.tiers.map((t) => t.water)).toEqual(["medium", "high", "high"]);
    expect(problems).toEqual(['graphics.tiers[2] ("C"): water should be "low", "medium", "high"; using "high".']);
  });

  it("each quality sizes the field, the disturbers, contact foam, wall points and far wakes (ADR 0663's table)", () => {
    expect(WATER_QUALITY).toEqual({
      low: { fieldResolution: 128, fieldSize: 64, disturbers: 8, contactFoam: false, wallImpactPoints: 16, farWakes: 8 },
      medium: { fieldResolution: 192, fieldSize: 80, disturbers: 16, contactFoam: true, wallImpactPoints: 32, farWakes: 12 },
      high: { fieldResolution: 256, fieldSize: 96, disturbers: 32, contactFoam: true, wallImpactPoints: 64, farWakes: 16 },
    });
  });
});

describe("the volumetricFog tier field (ADR 0675)", () => {
  it("defaults by tier (Low off, Medium low, High medium, Ultra high), a tier written without it follows its shader level, and a bad value is reported", () => {
    expect(defaultGraphics().tiers.map((t) => t.volumetricFog)).toEqual(["off", "low", "medium", "high"]);
    const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shaderLevel: "medium" }, { name: "B", shaderLevel: "low", volumetricFog: "high" }, { name: "C", shaderLevel: "high" }, { name: "D", volumetricFog: "ultra" }] });
    expect(graphics.tiers.map((t) => t.volumetricFog)).toEqual(["low", "high", "medium", "medium"]);
    expect(problems).toEqual(['graphics.tiers[3] ("D"): volumetricFog should be "off", "low", "medium", "high"; using "medium".']);
  });

  it("each quality sizes the froxels (ADR 0771), and turning it on or off changes the pipeline key, not the grid size", () => {
    expect(VOLUMETRIC_FOG_FROXELS).toEqual({ off: null, low: { pixels: 16, slices: 64 }, medium: { pixels: 12, slices: 96 }, high: { pixels: 8, slices: 128 } });
    const high = { name: "High", ...HIGH };
    expect(pipelineTierKey({ ...high, volumetricFog: "off" })).not.toBe(pipelineTierKey(high));
    expect(pipelineTierKey({ ...high, volumetricFog: "high" })).toBe(pipelineTierKey(high));
    // ADR 0783: many lights compiles container lights out of PBR, so on and off key apart; its quality is kernels only.
    expect(pipelineTierKey({ ...high, manyLights: "medium" })).not.toBe(pipelineTierKey({ ...high, manyLights: "off" }));
    expect(pipelineTierKey({ ...high, manyLights: "low" })).toBe(pipelineTierKey({ ...high, manyLights: "high" }));
  });
});

describe("the lights2D tier field (ADR 0399)", () => {
  it("defaults by tier, and a tier written without it follows its shader level", () => {
    expect(defaultGraphics().tiers.map((t) => t.lights2D)).toEqual(["low", "medium", "high", "high"]);
    const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shaderLevel: "medium" }, { name: "B", shaderLevel: "low", lights2D: "high" }, { name: "C", lights2D: "ultra" }] });
    expect(graphics.tiers.map((t) => t.lights2D)).toEqual(["medium", "high", "high"]);
    expect(problems).toEqual(['graphics.tiers[2] ("C"): lights2D should be "low", "medium", "high"; using "high".']);
  });
});

describe("the rendering tier fields (ADRs 0685–0689)", () => {
  it("default tiers step up from Low to Ultra, and High and Ultra use TAA", () => {
    const t = defaultGraphics().tiers;
    expect(t.map((x) => x.antialias)).toEqual(["off", "smaa", "taa", "taa"]);
    expect(t.map((x) => x.ssr)).toEqual(["off", "low", "medium", "high"]);
    expect(t.map((x) => x.ssgi)).toEqual(["off", "off", "low", "medium"]);
    expect(t.map((x) => x.areaLights)).toEqual([0, 4, 8, 16]);
    expect(t.map((x) => x.volumetricClouds)).toEqual(["off", "low", "medium", "high"]);
  });
  it("a tier written before them takes the same-named default's values (High's for others) and keeps its antialias", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low", antialias: "msaa" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    expect(graphics.tiers[0]).toMatchObject({ antialias: "msaa", ssr: "off", motionBlur: false, terrainDetail: "low" });
    expect(graphics.tiers[1]).toMatchObject({ ssr: "medium", ssgi: "low", areaLights: 8 });
  });
  it("reports bad values and keeps the default", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", ssr: "ultra", areaLights: 17, motionBlur: "yes", volumetricClouds: 2, terrainDetail: "max" }] });
    for (const key of ["ssr", "areaLights", "motionBlur", "volumetricClouds", "terrainDetail"]) expect(problems.some((p) => p.includes(key))).toBe(true);
    expect(graphics.tiers[0]).toMatchObject({ ssr: "medium", areaLights: 8, motionBlur: true, volumetricClouds: "medium", terrainDetail: "high" });
  });
  it("pipeline key takes the pass-changing fields, not area lights, clouds or terrain detail", () => {
    const high = defaultTier("High");
    for (const change of [{ motionBlur: false }, { ssr: "off" }, { ssgi: "high" }, { softShadows: false }, { contactShadows: false }] as Partial<QualityTier>[]) expect(pipelineTierKey({ ...high, ...change })).not.toBe(pipelineTierKey(high));
    for (const change of [{ areaLights: 2 }, { volumetricClouds: "high" }, { terrainDetail: "low" }] as Partial<QualityTier>[]) expect(pipelineTierKey({ ...high, ...change })).toBe(pipelineTierKey(high));
  });
  it("pipeline key takes virtual shadows (ADR 0782: the sun's receivers compile in, its cascade goes)", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, virtualShadows: !high.virtualShadows })).not.toBe(pipelineTierKey(high));
  });
});

describe("skin's subsurface scattering tier field (ADR 0691 §2)", () => {
  it("defaults to the pre-integrated lookup on Low and to the pass on Medium, High and Ultra", () => {
    expect(defaultGraphics().tiers.map((t) => t.subsurface)).toEqual(["off", "low", "medium", "high"]);
  });
  it("round-trips through project.json, takes the same-named default's value when missing, and reports a bad one", () => {
    const written = { defaultTier: "Mine", tiers: [{ ...defaultTier("Mine"), subsurface: "low" }] };
    const read = parseGraphics(JSON.parse(JSON.stringify(written)));
    expect(read.problems).toEqual([]);
    expect(read.graphics.tiers[0]!.subsurface).toBe("low");
    expect(parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low" }, { name: "Ultra" }, { name: "Other" }] }).graphics.tiers.map((t) => t.subsurface)).toEqual(["off", "high", "medium"]);
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", subsurface: "ultra" }] });
    expect(problems.some((p) => p.includes("subsurface"))).toBe(true);
    expect(graphics.tiers[0]!.subsurface).toBe("medium");
  });
  it("keys pipelines on whether skin scatters in the pass, not on its sample count", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, subsurface: "off" })).not.toBe(pipelineTierKey(high));
    expect(pipelineTierKey({ ...high, subsurface: "high" })).toBe(pipelineTierKey(high));
  });
});

describe("parallax occlusion's step count tier field (ADR 0691 §1)", () => {
  it("is 0 (offset parallax) on Low, then 8, 16 and 32 steps", () => {
    expect(defaultGraphics().tiers.map((t) => t.parallaxSteps)).toEqual([0, 8, 16, 32]);
  });
  it("round-trips through project.json, takes the same-named default's value when missing, and reports a bad one", () => {
    const written = { defaultTier: "Mine", tiers: [{ ...defaultTier("Mine"), parallaxSteps: 24 }] };
    const read = parseGraphics(JSON.parse(JSON.stringify(written)));
    expect(read.problems).toEqual([]);
    expect(read.graphics.tiers[0]!.parallaxSteps).toBe(24);
    expect(parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low" }, { name: "Ultra" }, { name: "Other" }] }).graphics.tiers.map((t) => t.parallaxSteps)).toEqual([0, 32, 16]);
    for (const bad of [65, -1, 2.5, "many"]) {
      const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", parallaxSteps: bad }] });
      expect(problems.some((p) => p.includes("parallaxSteps"))).toBe(true);
      expect(graphics.tiers[0]!.parallaxSteps).toBe(16);
    }
  });
  it("keys pipelines on the step count: it is in the lit materials' shaders", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, parallaxSteps: 32 })).not.toBe(pipelineTierKey(high));
    expect(pipelineTierKey({ ...high, parallaxSteps: 0 })).not.toBe(pipelineTierKey(high));
  });
});

describe("hair quality tier field (ADR 0691 §3)", () => {
  it("is low on Low, high from Medium up", () => {
    expect(defaultGraphics().tiers.map((t) => t.hairQuality)).toEqual(["low", "high", "high", "high"]);
  });
  it("round-trips through project.json and reports a bad value", () => {
    const written = { defaultTier: "Mine", tiers: [{ ...defaultTier("Mine"), hairQuality: "low" }] };
    const read = parseGraphics(JSON.parse(JSON.stringify(written)));
    expect(read.problems).toEqual([]);
    expect(read.graphics.tiers[0]!.hairQuality).toBe("low");
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", hairQuality: "ultra" }] });
    expect(problems.some((p) => p.includes("hairQuality"))).toBe(true);
    expect(graphics.tiers[0]!.hairQuality).toBe("high");
  });
  it("derives a missing value from the shader level, so projects written before it look the same", () => {
    const parsed = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shaderLevel: "low" }, { name: "B", shaderLevel: "medium" }, { name: "C", shaderLevel: "high" }, { name: "Ultra" }] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.graphics.tiers.map((t) => t.hairQuality)).toEqual(["low", "high", "high", "high"]);
    // An explicit value wins over the shader level.
    expect(parseGraphics({ defaultTier: "A", tiers: [{ name: "A", shaderLevel: "high", hairQuality: "low" }] }).graphics.tiers[0]!.hairQuality).toBe("low");
  });
  it("keys pipelines on it: the frame graph has the prepass or not", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, hairQuality: "low" })).not.toBe(pipelineTierKey(high));
  });
});

describe("terrain detail tier fields (ADR 0761 §6)", () => {
  it("thin and shorten details on lower tiers", () => {
    expect(defaultGraphics().tiers.map((t) => [t.detailDensity, t.detailDistance])).toEqual([[0.25, 0.5], [0.5, 0.75], [1, 1], [1, 1.25]]);
  });
  it("take the same-named default tier's values when a project wrote its tiers before them, and report bad ones", () => {
    const parsed = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low" }, { name: "Mine" }] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.graphics.tiers.map((t) => [t.detailDensity, t.detailDistance])).toEqual([[0.25, 0.5], [1, 1]]);
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High", detailDensity: 2, detailDistance: 0 }] });
    expect(problems.filter((p) => p.includes("detailDensity") || p.includes("detailDistance")).length).toBe(2);
    expect([graphics.tiers[0]!.detailDensity, graphics.tiers[0]!.detailDistance]).toEqual([1, 1]);
  });
  it("don't key pipelines: details read them each frame", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, detailDensity: 0.5, detailDistance: 2 })).toBe(pipelineTierKey(high));
  });
});

describe("upscaling tier fields (ADR 0780 §1.7, §2.3)", () => {
  it("default per tier: High upscales at Quality, Ultra renders every pixel; dynamic resolution on the top two", () => {
    expect(defaultGraphics().tiers.map((t) => [t.upscaling, t.dynamicResolution, t.dynamicResolutionMin])).toEqual([
      ["nativeAA", false, 0.5],
      ["nativeAA", false, 0.5],
      ["quality", true, 0.5],
      ["nativeAA", true, 0.5],
    ]);
  });
  it("read as written, every mode", () => {
    for (const upscaling of UPSCALE_MODES) {
      const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", upscaling, dynamicResolution: true, dynamicResolutionMin: 0.33 }] });
      expect(problems).toEqual([]);
      expect(graphics.tiers[0]).toMatchObject({ upscaling, dynamicResolution: true, dynamicResolutionMin: 0.33 });
    }
  });
  it("a tier written before them renders every pixel without dynamic resolution, whatever its name, so stored projects look as they did", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => [t.upscaling, t.dynamicResolution, t.dynamicResolutionMin])).toEqual([
      ["nativeAA", false, 0.5],
      ["nativeAA", false, 0.5],
      ["nativeAA", false, 0.5],
    ]);
  });
  it("report bad values and keep the before-upscaling ones", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "A", tiers: [{ name: "A", upscaling: "dlss", dynamicResolution: "yes", dynamicResolutionMin: 0.2 }] });
    expect(problems).toHaveLength(3);
    for (const key of ["upscaling", "dynamicResolution", "dynamicResolutionMin"]) expect(problems.some((p) => p.includes(key))).toBe(true);
    expect(graphics.tiers[0]).toMatchObject({ upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5 });
    expect(parseGraphics({ defaultTier: "A", tiers: [{ name: "A", dynamicResolutionMin: 1.5 }] }).problems).toHaveLength(1);
  });
  it("don't key pipelines: the upscaler is the frame graph's (its plan key), the bias a uniform", () => {
    const high = defaultTier("High");
    expect(pipelineTierKey({ ...high, upscaling: "performance", dynamicResolution: false, dynamicResolutionMin: 0.8 })).toBe(pipelineTierKey(high));
  });
});

describe("the manyLights tier field (ADR 0783 §9)", () => {
  it("defaults off at Low and Medium, medium at High, high at Ultra", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, t.manyLights])).toEqual([
      ["Low", "off"],
      ["Medium", "off"],
      ["High", "medium"],
      ["Ultra", "high"],
    ]);
  });
  it("reads off in a tier written before it, whatever its name, so stored projects keep the clustered lights", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "Low" }, { name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.manyLights)).toEqual(["off", "off", "off", "off"]);
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("reads every quality it offers, as a tier setting", () => {
    for (const v of ["off", "low", "medium", "high"]) {
      const { graphics, problems } = one({ manyLights: v });
      expect(problems).toEqual([]);
      expect(graphics.tiers[0]!.manyLights).toBe(v);
    }
  });
  it("reports a bad value and keeps off", () => {
    for (const v of ["ultra", 2, true, null]) {
      const { graphics, problems } = one({ manyLights: v });
      expect(problems, JSON.stringify(v)).toHaveLength(1);
      expect(graphics.tiers[0]!.manyLights).toBe("off");
    }
  });
  it("round-trips the default tiers through a stored section", () => {
    const { graphics } = parseGraphics(JSON.parse(JSON.stringify(defaultGraphics())));
    expect(graphics.tiers.map((t) => t.manyLights)).toEqual(["off", "off", "medium", "high"]);
  });
});

describe("the HDRP-gap tier fields (ADR 0785 §8)", () => {
  it("default per tier as the record's table says", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, t.planarReflections, t.planarResolution, t.cookieAtlas, t.cookieLights, t.screenSpaceLensFlare])).toEqual([
      ["Low", 0, 0.25, 1024, 4, false],
      ["Medium", 1, 0.25, 2048, 8, false],
      ["High", 2, 0.5, 2048, 16, true],
      ["Ultra", 4, 0.75, 4096, 32, true],
    ]);
  });
  it("a tier written before them has none of them, whatever its name, so stored projects look as they did", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "Low" }, { name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    for (const t of graphics.tiers) expect([t.planarReflections, t.planarResolution, t.cookieAtlas, t.cookieLights, t.screenSpaceLensFlare]).toEqual([0, 0, 0, 0, false]);
  });
  it("are tier settings, not unknown ones", () => {
    const tier = { name: "A", planarReflections: 0, planarResolution: 0, cookieAtlas: 0, cookieLights: 0, screenSpaceLensFlare: false };
    expect(parseGraphics({ defaultTier: "A", tiers: [tier] }).problems).toEqual([]);
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("read every value they offer", () => {
    for (const v of [0, 1, 2, 3, 4]) expect(one({ planarReflections: v }).graphics.tiers[0].planarReflections).toBe(v);
    for (const v of [0, 0.25, 0.5, 0.75, 1]) expect(one({ planarResolution: v }).graphics.tiers[0].planarResolution).toBe(v);
    for (const v of [0, 1024, 2048, 4096]) expect(one({ cookieAtlas: v }).graphics.tiers[0].cookieAtlas).toBe(v);
    for (const v of [0, 4, 8, 16, 32, 64]) expect(one({ cookieLights: v }).graphics.tiers[0].cookieLights).toBe(v);
    for (const v of [true, false]) expect(one({ screenSpaceLensFlare: v }).graphics.tiers[0].screenSpaceLensFlare).toBe(v);
    for (const patch of [{ planarReflections: 4 }, { planarResolution: 0.5 }, { cookieAtlas: 2048 }, { cookieLights: 64 }, { screenSpaceLensFlare: true }]) expect(one(patch).problems).toEqual([]);
  });
  it("report a bad value and keep the migrated default (none)", () => {
    for (const patch of [{ planarReflections: 5 }, { planarReflections: 1.5 }, { planarReflections: "2" }, { planarResolution: 1.5 }, { planarResolution: -0.1 }, { planarResolution: "x" }, { cookieAtlas: 512 }, { cookieAtlas: "2048" }, { cookieLights: 65 }, { cookieLights: -1 }, { screenSpaceLensFlare: "yes" }]) {
      const { graphics, problems } = one(patch);
      expect(problems, JSON.stringify(patch)).toHaveLength(1);
      expect([graphics.tiers[0].planarReflections, graphics.tiers[0].planarResolution, graphics.tiers[0].cookieAtlas, graphics.tiers[0].cookieLights, graphics.tiers[0].screenSpaceLensFlare]).toEqual([0, 0, 0, 0, false]);
    }
  });
  it("round trip through a stored tier", () => {
    const stored = JSON.parse(JSON.stringify(defaultGraphics()));
    const { graphics, problems } = parseGraphics(stored);
    expect(problems).toEqual([]);
    expect(graphics.tiers).toEqual(defaultGraphics().tiers);
  });
});

describe("the GI tier fields (ADR 0784 §9)", () => {
  it("default per tier as the record's table says", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, t.globalIllumination, t.tracedReflections])).toEqual([
      ["Low", "off", "off"],
      ["Medium", "low", "off"],
      ["High", "medium", "medium"],
      ["Ultra", "high", "high"],
    ]);
  });
  it("a tier written before them reads off for both, whatever its name, so stored projects look as they did", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "Low" }, { name: "Medium" }, { name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    for (const t of graphics.tiers) expect([t.globalIllumination, t.tracedReflections]).toEqual(["off", "off"]);
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("are tier settings that read every value they offer", () => {
    for (const v of ["off", "low", "medium", "high"] as const) {
      const g = one({ globalIllumination: v, tracedReflections: v });
      expect(g.problems).toEqual([]);
      expect([g.graphics.tiers[0].globalIllumination, g.graphics.tiers[0].tracedReflections]).toEqual([v, v]);
    }
  });
  it("report a bad value and keep the migrated default (off)", () => {
    for (const patch of [{ globalIllumination: "ultra" }, { globalIllumination: true }, { tracedReflections: "on" }, { tracedReflections: 2 }]) {
      const { graphics, problems } = one(patch);
      expect(problems, JSON.stringify(patch)).toHaveLength(1);
      expect([graphics.tiers[0].globalIllumination, graphics.tiers[0].tracedReflections]).toEqual(["off", "off"]);
    }
  });
  it("round trip through a stored tier", () => {
    const { graphics, problems } = parseGraphics(JSON.parse(JSON.stringify(defaultGraphics())));
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => [t.globalIllumination, t.tracedReflections])).toEqual(defaultGraphics().tiers.map((t) => [t.globalIllumination, t.tracedReflections]));
  });
});

describe("textureMipBias (ADR 0780 §1.2)", () => {
  it("is absent (0) unless written, read from −2 to 2, and a bad value is reported", () => {
    expect(parseGraphics({ tiers: [{ name: "A" }], defaultTier: "A" }).graphics.textureMipBias).toBeUndefined();
    for (const v of [-2, -0.5, 0, 2]) {
      const { graphics, problems } = parseGraphics({ tiers: [{ name: "A" }], defaultTier: "A", textureMipBias: v });
      expect(problems).toEqual([]);
      expect(graphics.textureMipBias).toBe(v);
    }
    for (const v of [-3, 2.5, "1"]) {
      const { graphics, problems } = parseGraphics({ tiers: [{ name: "A" }], defaultTier: "A", textureMipBias: v });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("textureMipBias");
      expect(graphics.textureMipBias).toBeUndefined();
    }
  });
});

describe("the virtual shadows tier field (ADR 0782 §9)", () => {
  it("defaults to off on Low and on from Medium to Ultra", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, t.virtualShadows])).toEqual([
      ["Low", false],
      ["Medium", true],
      ["High", true],
      ["Ultra", true],
    ]);
  });
  it("a tier written before it keeps cascades, whatever its name, so stored projects look as they did", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "Low" }, { name: "Medium" }, { name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.virtualShadows)).toEqual([false, false, false, false, false]);
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("reads both values it offers, as a tier setting", () => {
    for (const v of [true, false]) {
      const { graphics, problems } = one({ virtualShadows: v });
      expect(problems).toEqual([]);
      expect(graphics.tiers[0].virtualShadows).toBe(v);
    }
  });
  it("reports a bad value and keeps the migrated default (off)", () => {
    for (const v of ["yes", 1, null]) {
      const { graphics, problems } = one({ virtualShadows: v });
      expect(problems).toEqual([`graphics.tiers[0] ("A"): virtualShadows should be true or false; using false.`]);
      expect(graphics.tiers[0].virtualShadows).toBe(false);
    }
  });
  it("round trips through a stored tier", () => {
    const { graphics, problems } = parseGraphics(JSON.parse(JSON.stringify(defaultGraphics())));
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.virtualShadows)).toEqual([false, true, true, true]);
  });
});

describe("the cluster tier fields (ADR 0781 §6, §9)", () => {
  it("default to a coarser threshold and a smaller pool on the lower tiers", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, t.clusterPixelError, t.clusterMemory])).toEqual([
      ["Low", 2, 256],
      ["Medium", 1.5, 256],
      ["High", 1, 512],
      ["Ultra", 1, 1024],
    ]);
  });
  it("a tier written before them keeps one pixel and 256 MB, whatever its name", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "High", tiers: [{ name: "Low" }, { name: "Medium" }, { name: "High" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => [t.clusterPixelError, t.clusterMemory])).toEqual(Array.from({ length: 5 }, () => [1, 256]));
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("reads values across their ranges", () => {
    for (const [error, memory] of [
      [0.25, 64],
      [1, 256],
      [3.5, 1000],
      [8, 4096],
    ]) {
      const { graphics, problems } = one({ clusterPixelError: error, clusterMemory: memory });
      expect(problems).toEqual([]);
      expect([graphics.tiers[0].clusterPixelError, graphics.tiers[0].clusterMemory]).toEqual([error, memory]);
    }
  });
  it("reports bad values and keeps the migrated defaults", () => {
    for (const v of [0.1, 9, "1", null]) {
      const { graphics, problems } = one({ clusterPixelError: v });
      expect(problems).toEqual([`graphics.tiers[0] ("A"): clusterPixelError should be a number from 0.25 to 8; using 1.`]);
      expect(graphics.tiers[0].clusterPixelError).toBe(1);
    }
    for (const v of [32, 5000, 300.5, "512"]) {
      const { graphics, problems } = one({ clusterMemory: v });
      expect(problems).toEqual([`graphics.tiers[0] ("A"): clusterMemory should be a whole number from 64 to 4096; using 256.`]);
      expect(graphics.tiers[0].clusterMemory).toBe(256);
    }
  });
  it("round trip through a stored tier", () => {
    const { graphics, problems } = parseGraphics(JSON.parse(JSON.stringify(defaultGraphics())));
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => [t.clusterPixelError, t.clusterMemory])).toEqual([
      [2, 256],
      [1.5, 256],
      [1, 512],
      [1, 1024],
    ]);
  });
});

describe("the world partition and crowd tier fields (ADR 0786 §1.11, §2.1, §4.8)", () => {
  const FIELDS = ["streamingBudgetMs", "maxLoadingCells", "collidersPerFrame", "streamingMemory", "hlodFadeFrames", "crowdDensity", "crowdTierDistances", "crowdMaxVisible", "crowdHeroes", "crowdShadows"] as const;
  const values = (t: QualityTier) => FIELDS.map((k) => t[k]);
  it("default to the record's budgets, scaled per tier", () => {
    expect(defaultGraphics().tiers.map((t) => [t.name, ...values(t)])).toEqual([
      ["Low", 1, 2, 128, 256, 0, 0.25, 0.5, 250, 4, "near"],
      ["Medium", 1.5, 4, 256, 512, 8, 0.5, 0.75, 500, 8, "near"],
      ["High", 2, 4, 256, 1024, 8, 1, 1, 1000, 16, "near"],
      ["Ultra", 2, 4, 256, 2048, 8, 1.5, 1.25, 2000, 32, "all"],
    ]);
  });
  it("a tier written before them takes the same-named default tier's values (High's for another name)", () => {
    const { graphics, problems } = parseGraphics({ defaultTier: "Low", tiers: [{ name: "Low" }, { name: "Ultra" }, { name: "Mine" }] });
    expect(problems).toEqual([]);
    const d = defaultGraphics().tiers;
    expect(graphics.tiers.map(values)).toEqual([values(d[0]!), values(d[3]!), values(d[2]!)]);
  });
  const one = (patch: Record<string, unknown>) => parseGraphics({ defaultTier: "A", tiers: [{ name: "A", ...patch }] });
  it("reads every field at both ends of its range, and each crowd shadow choice", () => {
    for (const patch of [
      { streamingBudgetMs: 0.25, maxLoadingCells: 1, collidersPerFrame: 16, streamingMemory: 128, hlodFadeFrames: 0, crowdDensity: 0, crowdTierDistances: 0.25, crowdMaxVisible: 0, crowdHeroes: 0, crowdShadows: "near" },
      { streamingBudgetMs: 16, maxLoadingCells: 16, collidersPerFrame: 4096, streamingMemory: 16384, hlodFadeFrames: 32, crowdDensity: 4, crowdTierDistances: 4, crowdMaxVisible: 20000, crowdHeroes: 64, crowdShadows: "all" },
    ]) {
      const { graphics, problems } = one(patch);
      expect(problems).toEqual([]);
      expect(values(graphics.tiers[0]!)).toEqual(FIELDS.map((k) => patch[k]));
    }
  });
  it("reports values out of range or of the wrong kind and keeps High's", () => {
    const cases: [string, unknown, string][] = [
      ["streamingBudgetMs", 0.1, "a number from 0.25 to 16; using 2."],
      ["maxLoadingCells", 2.5, "a whole number from 1 to 16; using 4."],
      ["collidersPerFrame", 8, "a whole number from 16 to 4096; using 256."],
      ["streamingMemory", 99999, "a whole number from 128 to 16384; using 1024."],
      ["hlodFadeFrames", -1, "a whole number from 0 to 32; using 8."],
      ["crowdDensity", "1", "a number from 0 to 4; using 1."],
      ["crowdTierDistances", 5, "a number from 0.25 to 4; using 1."],
      ["crowdMaxVisible", 30000, "a whole number from 0 to 20000; using 1000."],
      ["crowdHeroes", 65, "a whole number from 0 to 64; using 16."],
      ["crowdShadows", "some", '"near", "all"; using "near".'],
    ];
    for (const [key, v, expected] of cases) {
      const { graphics, problems } = one({ [key]: v });
      expect(problems).toEqual([`graphics.tiers[0] ("A"): ${key} should be ${expected}`]);
      expect(graphics.tiers[0]![key as keyof QualityTier]).toEqual(defaultGraphics().tiers[2]![key as keyof QualityTier]);
    }
  });
  it("round trip through a stored tier", () => {
    const { graphics, problems } = parseGraphics(JSON.parse(JSON.stringify(defaultGraphics())));
    expect(problems).toEqual([]);
    expect(graphics.tiers.map(values)).toEqual(defaultGraphics().tiers.map(values));
  });
});
