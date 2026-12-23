import { describe, expect, it } from "vitest";
import { actionSetsOf, addActionSet, addLayer, canAddLayer, layersOf, removeLayer, renameLayer, moveActionSetTo, removeActionSet, addAutoload, addSortingLayer, autoloadsOf, removeAutoload, sortingLayersOf, addTier, graphicsOf, isYSortedLayer, removeSortingLayer, renameSortingLayer, setYSortedLayer, moveTier, removeTier, renameTier, setPlatformDefault, setAutoDetect, setDefaultTier, setTargetFrameRate, setTextureMipBias, setTierValue, moveAutoload, moveSortingLayer, setName, settingsKeys, settingsProblems, settingsWarnings, setValue, withSettings, type SettingsDraft } from "./projectSettingsModel";
import { raw, readDraft } from "./testing";
import { UPSCALE_MODES } from "../engine/core/graphics";

const FLAPPY = raw["../../samples/flappy/project.json"];
const flappy = () => readDraft(JSON.parse(FLAPPY));
const messages = (d: SettingsDraft, files?: string[]) => settingsProblems(d, files).map((p) => p.message);
const fields = (d: SettingsDraft, files?: string[]) => settingsProblems(d, files).map((p) => p.field);

describe("the Project panel's settings", () => {
  it("reads the panel's sections, not the bootstrap", () => {
    const d = readDraft({ name: "x", bootstrap: { worlds: [] }, autoload: [] } as never);
    expect(d).toEqual({ name: "x", autoload: [] });
  });

  it("finds nothing wrong with the sample's settings", () => {
    const files = ["prefabs/music.prefab.json"];
    expect(settingsProblems(flappy(), files)).toEqual([]);
    expect(settingsWarnings(flappy())).toEqual([]);
  });

  it("reports bad display, time and render values by field", () => {
    let d = flappy();
    d = setValue(d, "display", "width", 0);
    d = setValue(d, "display", "height", 10.5);
    d = setValue(d, "display", "backgroundColor", "blue");
    d = setValue(d, "time", "fixedDeltaTime", -1);
    d = setValue(d, "time", "maxSubSteps", 0);
    d = setValue(d, "render", "pixelsPerUnit", 0);
    expect(fields(d)).toEqual(["display.width", "display.height", "display.backgroundColor", "time.fixedDeltaTime", "time.maxSubSteps", "render.pixelsPerUnit"]);
    expect(messages(setValue(flappy(), "time", "fixedDeltaTime", 0.5))).toEqual([]); // longer than the max frame time is fine, as in Unity (ADR 0397)
    expect(messages(setName(flappy(), "  "))).toEqual([]); // empty name: falls back to the folder name
  });

  it("reports duplicate and empty sorting layer names and unknown autoloads", () => {
    let d = setValue(flappy(), "render", "sortingLayers", ["Default", ""]);
    expect(fields(d)).toEqual(["render.sortingLayers.1"]);
    d = addAutoload(flappy(), "prefabs/gone.prefab.json");
    expect(fields(d, ["prefabs/music.prefab.json"])).toEqual(["autoload.1"]);
    expect(messages(addAutoload(flappy(), "prefabs/music.prefab.json"), ["prefabs/music.prefab.json"])).toEqual(["prefabs/music.prefab.json is autoloaded twice."]);
    expect(settingsWarnings(setValue(flappy(), "render", "sortingLayers", ["Back"]))).toHaveLength(1);
  });

  it("reorders sorting layers and autoloads", () => {
    let d = moveSortingLayer(flappy(), 0, 1);
    expect(d.render!.sortingLayers).toEqual(["Pipes", "Background", "Default", "Foreground", "Player"]);
    expect(moveSortingLayer(d, 0, -1).render!.sortingLayers).toEqual(d.render!.sortingLayers);
    d = addSortingLayer(d);
    expect(d.render!.sortingLayers!.at(-1)).toBe("Layer");
    d = moveAutoload(addAutoload(flappy(), "a.prefab.json"), 1, -1);
    expect(d.autoload).toEqual(["a.prefab.json", "prefabs/music.prefab.json"]);
    expect(setValue({ display: { width: 3 } }, "display", "width", undefined).display).toBeUndefined();
  });

  it("y-sorts sorting layers (ADR 0440), keeping the list in step when a layer is renamed or removed", () => {
    const layers = flappy().render!.sortingLayers!;
    let d = setYSortedLayer(flappy(), layers.indexOf("Player"), true);
    d = setYSortedLayer(d, layers.indexOf("Pipes"), true);
    expect(d.render!.ySortedLayers).toEqual(["Pipes", "Player"].sort((a, b) => layers.indexOf(a) - layers.indexOf(b))); // in sorting layer order
    expect(isYSortedLayer(d, layers.indexOf("Player"))).toBe(true);
    expect(isYSortedLayer(d, layers.indexOf("Default"))).toBe(false);
    expect(settingsProblems(d, ["prefabs/music.prefab.json"])).toEqual([]);
    d = renameSortingLayer(d, layers.indexOf("Player"), "Actors");
    expect(d.render!.ySortedLayers).toContain("Actors");
    expect(d.render!.ySortedLayers).not.toContain("Player");
    d = removeSortingLayer(d, layers.indexOf("Pipes"));
    expect(d.render!.ySortedLayers).toEqual(["Actors"]);
    d = setYSortedLayer(d, d.render!.sortingLayers!.indexOf("Actors"), false);
    expect(d.render!.ySortedLayers).toBeUndefined(); // none: the key goes, so the default applies
    expect(fields(setValue(flappy(), "render", "ySortedLayers", ["Ghost"]))).toEqual(["render.ySortedLayers.0"]);
  });

  it("writes only the changed sections into project.json, keeping the rest of the text", () => {
    const text = FLAPPY.replace('"autoload"', '"bootstrap": { "worlds": [{ "name": "Default" }] },\n  "autoload"');
    const previous = JSON.parse(text);
    const d = setValue(readDraft(previous), "display", "width", 800);
    const out = withSettings(text, d, previous);
    expect(JSON.parse(out).display.width).toBe(800);
    expect(JSON.parse(out).bootstrap).toEqual({ worlds: [{ name: "Default" }] });
    // Untouched sections keep their exact text.
    const physicsText = text.slice(text.indexOf('"physics"'), text.indexOf('"render"'));
    expect(out).toContain(physicsText);
    expect(out).toContain('"bootstrap": { "worlds": [{ "name": "Default" }] }');
    // Removing a section removes its key.
    const noName = withSettings(text, setName(readDraft(previous), ""), previous);
    expect(JSON.parse(noName).name).toBeUndefined();
    // CRLF files stay CRLF.
    const crlf = text.replace(/\n/g, "\r\n");
    expect(withSettings(crlf, d, previous)).not.toMatch(/[^\r]\n/);
  });

  it("leaves a section's text alone when only its key order differs from the draft's (ADR 0499)", () => {
    const text = ["{", '  "name": "Game",', '  "display": { "scaling": "pixel-perfect", "width": 640 }', "}", ""].join("\n");
    const previous = JSON.parse(text);
    const display = previous.display as Record<string, unknown>;
    const d = { ...setName(readDraft(previous), "Renamed"), display: { width: display.width, scaling: display.scaling } } as SettingsDraft;
    const out = withSettings(text, d, previous);
    expect(JSON.parse(out).name).toBe("Renamed");
    expect(out).toContain('"display": { "scaling": "pixel-perfect", "width": 640 }');
  });

  it("keeps keys it doesn't edit: unknown top-level sections, unknown keys inside its sections, their text and order", () => {
    const text = [
      "{",
      '  "custom": { "anything": [1, 2,   3] },',
      '  "name": "Game",',
      '  "display": { "width": 640, "scaling": "pixel-perfect" },',
      '  "build": { "identifier": "com.example.game", "extra": true },',
      '  "zzz": "last"',
      "}",
      "",
    ].join("\n");
    const previous = JSON.parse(text);
    let d = setValue(readDraft(previous), "display", "height", 480);
    d = setValue(d, "build", "version", "1.2.3");
    const out = withSettings(text, d, previous);
    const json = JSON.parse(out);
    expect(Object.keys(json)).toEqual(["custom", "name", "display", "build", "zzz"]);
    expect(out).toContain('"custom": { "anything": [1, 2,   3] },');
    expect(out).toContain('"name": "Game",');
    expect(out).toContain('"zzz": "last"');
    expect(json.display).toEqual({ width: 640, scaling: "pixel-perfect", height: 480 });
    expect(json.build).toEqual({ identifier: "com.example.game", extra: true, version: "1.2.3" });
  });

  it("checks the build settings the exporter reads", () => {
    const files = ["icon.png", "prefabs/music.prefab.json"];
    expect(settingsProblems({ build: { identifier: "com.example.game", version: "1.0.0", icon: "icon.png" } }, files)).toEqual([]);
    expect(fields({ build: { identifier: "game", version: "1.0", icon: "icon.jpg" } }, files)).toEqual(["build.identifier", "build.version", "build.icon"]);
    expect(messages({ build: { icon: "gone.png" } }, files)).toEqual(["gone.png isn't in the project."]);
    expect(setValue({ build: { version: "1.0.0" } }, "build", "version", undefined).build).toBeUndefined();
  });

  describe("graphics tiers", () => {
    const names = (d: SettingsDraft) => graphicsOf(d).tiers.map((x) => x.name);

    it("starts from the default tiers and leaves the section absent until edited", () => {
      const d = readDraft({});
      expect(d.graphics).toBeUndefined();
      expect(names(d)).toEqual(["Low", "Medium", "High", "Ultra"]);
      expect(withSettings("{}\n", d, {})).toBe("{}\n");
      expect(readDraft({ graphics: { defaultTier: "A", tiers: [{ name: "A" }] } }).graphics).toEqual({ defaultTier: "A", tiers: [{ name: "A" }] });
    });

    it("adds uniquely named tiers with the High tier's values", () => {
      let d = addTier(readDraft({}));
      d = addTier(d);
      expect(names(d)).toEqual(["Low", "Medium", "High", "Ultra", "Tier", "Tier 2"]);
      expect(graphicsOf(d).tiers[4]).toEqual({ ...graphicsOf(d).tiers[2], name: "Tier" });
      expect(graphicsOf(d).defaultTier).toBe("High");
    });

    it("removes tiers, never the last, and moves the default to the highest remaining", () => {
      let d = removeTier(readDraft({}), 2); // High, the default
      expect(names(d)).toEqual(["Low", "Medium", "Ultra"]);
      expect(graphicsOf(d).defaultTier).toBe("Ultra");
      d = removeTier(d, 0);
      expect(graphicsOf(d).defaultTier).toBe("Ultra");
      d = removeTier(removeTier(d, 1), 0);
      expect(names(d)).toEqual(["Medium"]);
      expect(removeTier(d, 0)).toBe(d);
    });

    it("sets platform defaults, omitting the key when none is set", () => {
      let d = setPlatformDefault(readDraft({}), "mobile", "Low");
      d = setPlatformDefault(d, "web", "Medium");
      expect(d.graphics?.platformDefaults).toEqual({ mobile: "Low", web: "Medium" });
      expect(graphicsOf(d).platformDefaults).toEqual({ mobile: "Low", web: "Medium" });
      expect(setPlatformDefault(d, "web", "Nope").graphics?.platformDefaults).toEqual({ mobile: "Low" });
      d = setPlatformDefault(setPlatformDefault(d, "web", undefined), "mobile", undefined);
      expect("platformDefaults" in (d.graphics ?? {})).toBe(false);
    });

    it("renames platform default tiers along and drops removed ones", () => {
      let d = setPlatformDefault(setPlatformDefault(readDraft({}), "mobile", "Low"), "desktop", "Ultra");
      d = renameTier(d, 0, "Potato");
      expect(d.graphics?.platformDefaults).toEqual({ mobile: "Potato", desktop: "Ultra" });
      d = removeTier(d, 0);
      expect(d.graphics?.platformDefaults).toEqual({ desktop: "Ultra" });
      d = removeTier(d, 2);
      expect("platformDefaults" in (d.graphics ?? {})).toBe(false);
    });

    it("renames tiers, keeping the default, and refuses empty or duplicate names", () => {
      const d = renameTier(readDraft({}), 2, "Best");
      expect(names(d)).toEqual(["Low", "Medium", "Best", "Ultra"]);
      expect(graphicsOf(d).defaultTier).toBe("Best");
      expect(renameTier(d, 0, "Medium")).toBe(d);
      expect(renameTier(d, 0, "  ")).toBe(d);
      expect(graphicsOf(renameTier(d, 0, "Potato")).defaultTier).toBe("Best");
    });

    it("sets the post-processing values of a tier", () => {
      let d = setTierValue(readDraft({}), 0, "postProcessing", true);
      d = setTierValue(d, 0, "bloom", true);
      d = setTierValue(d, 0, "ambientOcclusion", "high");
      d = setTierValue(d, 0, "depthOfField", true);
      d = setTierValue(d, 0, "antialias", "fxaa");
      expect(graphicsOf(d).tiers[0]).toMatchObject({ postProcessing: true, bloom: true, ambientOcclusion: "high", depthOfField: true, antialias: "fxaa" });
    });

    it("sets automatic detection and the target frame rate, keeping them through tier edits", () => {
      let d = setAutoDetect(readDraft({}), true);
      d = setTargetFrameRate(d, 90);
      expect(graphicsOf(d)).toMatchObject({ autoDetect: true, targetFrameRate: 90 });
      d = setTierValue(addTier(d), 0, "reflectionProbes", "high");
      expect(graphicsOf(d)).toMatchObject({ autoDetect: true, targetFrameRate: 90 });
      expect(graphicsOf(d).tiers[0].reflectionProbes).toBe("high");
      d = setTierValue(d, 0, "particles", "low");
      expect(graphicsOf(d).tiers[0].particles).toBe("low");
      d = setTierValue(d, 0, "water", "medium");
      expect(graphicsOf(d).tiers[0].water).toBe("medium");
      expect(graphicsOf(setAutoDetect(d, false)).autoDetect).toBe(false);
      expect(graphicsOf(setTargetFrameRate(d, 5)).targetFrameRate).toBe(60);
    });

    it("sets the shadow cascade values of a tier", () => {
      let d = setTierValue(readDraft({}), 2, "shadowCascades", 4);
      d = setTierValue(d, 2, "shadowDistance", 200);
      expect(graphicsOf(d).tiers[2]).toMatchObject({ shadowCascades: 4, shadowDistance: 200 });
      expect(settingsProblems(d)).toEqual([]);
    });

    it("sets the LOD and occlusion fields of a tier (ADR 0542 §5, 0543 §5)", () => {
      let d = setTierValue(readDraft({}), 1, "lodBias", 1.25);
      d = setTierValue(d, 1, "lodFirstLevel", 2);
      d = setTierValue(d, 1, "lodCrossfade", false);
      d = setTierValue(d, 1, "occlusionBuffer", "high");
      d = setTierValue(d, 1, "occluderBudget", 50000);
      d = setTierValue(d, 1, "occlusionViews", 3);
      expect(graphicsOf(d).tiers[1]).toMatchObject({ lodBias: 1.25, lodFirstLevel: 2, lodCrossfade: false, occlusionBuffer: "high", occluderBudget: 50000, occlusionViews: 3 });
      expect(settingsProblems(d)).toEqual([]);
    });

    it("sets a tier's half-res particles (ADR 0673), reporting a value that isn't true or false", () => {
      const d = setTierValue(readDraft({}), 2, "halfResParticles", true);
      expect(graphicsOf(d).tiers[2].halfResParticles).toBe(true);
      expect(settingsProblems(d)).toEqual([]);
      expect(settingsProblems(setTierValue(readDraft({}), 2, "halfResParticles", "yes")).length).toBeGreaterThan(0);
    });

    it("reports a bad LOD or occlusion value", () => {
      expect(settingsProblems(setTierValue(readDraft({}), 0, "lodBias", 0)).length).toBeGreaterThan(0);
      expect(settingsProblems(setTierValue(readDraft({}), 0, "lodFirstLevel", 1.5)).length).toBeGreaterThan(0);
      expect(settingsProblems(setTierValue(readDraft({}), 0, "occlusionBuffer", "huge")).length).toBeGreaterThan(0);
      expect(settingsProblems(setTierValue(readDraft({}), 0, "occlusionViews", 99)).length).toBeGreaterThan(0);
    });

    it("sets a tier's upscaling, dynamic resolution and its minimum (ADR 0780 §1.7), reporting bad values", () => {
      for (const mode of UPSCALE_MODES) {
        const d = setTierValue(readDraft({}), 2, "upscaling", mode);
        expect(graphicsOf(d).tiers[2].upscaling).toBe(mode);
        expect(settingsProblems(d)).toEqual([]);
        expect(JSON.parse(withSettings("{}", d, {})).graphics.tiers[2].upscaling).toBe(mode);
      }
      for (const on of [true, false]) {
        const d = setTierValue(readDraft({}), 1, "dynamicResolution", on);
        expect(graphicsOf(d).tiers[1].dynamicResolution).toBe(on);
        expect(settingsProblems(d)).toEqual([]);
      }
      for (const min of [0.33, 0.5, 0.75, 1]) {
        const d = setTierValue(readDraft({}), 3, "dynamicResolutionMin", min);
        expect(graphicsOf(d).tiers[3].dynamicResolutionMin).toBe(min);
        expect(settingsProblems(d)).toEqual([]);
      }
      const bad = (key: "upscaling" | "dynamicResolution" | "dynamicResolutionMin", v: unknown) => messages(setTierValue(readDraft({}), 2, key, v));
      expect(bad("upscaling", "fsr3")).toEqual([expect.stringContaining("upscaling")]);
      expect(bad("dynamicResolution", "yes")).toEqual([expect.stringContaining("dynamicResolution")]);
      expect(bad("dynamicResolutionMin", 0.2)).toEqual([expect.stringContaining("dynamicResolutionMin")]);
      expect(bad("dynamicResolutionMin", 1.5)).toEqual([expect.stringContaining("dynamicResolutionMin")]);
    });

    it("sets a tier's many lights (ADR 0783 §9), reporting a bad value", () => {
      for (const level of ["off", "low", "medium", "high"] as const) {
        const d = setTierValue(readDraft({}), 2, "manyLights", level);
        expect(graphicsOf(d).tiers[2].manyLights).toBe(level);
        expect(settingsProblems(d)).toEqual([]);
        expect(JSON.parse(withSettings("{}", d, {})).graphics.tiers[2].manyLights).toBe(level);
      }
      expect(messages(setTierValue(readDraft({}), 2, "manyLights", "ultra"))).toEqual([expect.stringContaining("manyLights")]);
    });

    it("sets the project's texture mip bias (ADR 0780 §1.7), writing nothing at 0 and reporting one out of range", () => {
      for (const bias of [-2, -0.5, 1, 2]) {
        const d = setTextureMipBias(readDraft({}), bias);
        expect(graphicsOf(d).textureMipBias).toBe(bias);
        expect(settingsProblems(d)).toEqual([]);
        expect(JSON.parse(withSettings("{}", d, {})).graphics.textureMipBias).toBe(bias);
      }
      const cleared = setTextureMipBias(setTextureMipBias(readDraft({}), 1), 0);
      expect(cleared.graphics).not.toHaveProperty("textureMipBias");
      expect(graphicsOf(cleared).textureMipBias).toBeUndefined();
      // Changing a tier keeps it.
      expect(graphicsOf(setTierValue(setTextureMipBias(readDraft({}), -1), 0, "bloom", true)).textureMipBias).toBe(-1);
      expect(messages(setTextureMipBias(readDraft({}), 3))).toEqual([expect.stringContaining("textureMipBias")]);
    });

    it("reorders tiers within bounds", () => {
      const d = moveTier(readDraft({}), 0, 1);
      expect(names(d)).toEqual(["Medium", "Low", "High", "Ultra"]);
      expect(moveTier(d, 0, -1)).toBe(d);
      expect(moveTier(d, 3, 1)).toBe(d);
    });

    it("sets a tier's own frame rate, and clears it back to the project's (ADR 0824)", () => {
      let d = setTierValue(readDraft({}), 3, "targetFrameRate", 45);
      expect(graphicsOf(d).tiers[3].targetFrameRate).toBe(45);
      expect(settingsProblems(d)).toEqual([]);
      expect(settingsProblems(setTierValue(d, 3, "targetFrameRate", 500))).toHaveLength(1);
      d = setTierValue(d, 3, "targetFrameRate", undefined);
      expect(graphicsOf(d).tiers[3].targetFrameRate).toBeUndefined();
      expect(settingsProblems(d)).toEqual([]);
    });

    it("sets tier values and the default tier", () => {
      let d = setTierValue(readDraft({}), 0, "renderScale", 0.5);
      d = setTierValue(d, 0, "shadows", "off");
      d = setTierValue(d, 0, "antialias", "msaa");
      d = setTierValue(d, 0, "anisotropy", 2);
      d = setTierValue(d, 0, "shaderLevel", "medium");
      d = setTierValue(d, 0, "parallaxSteps", 8); // ADR 0691 §1
      d = setTierValue(d, 0, "hairQuality", "high"); // ADR 0691 §3
      expect(graphicsOf(d).tiers[0]).toEqual({ name: "Low", targetFrameRate: 60, renderScale: 0.5, antialias: "msaa", shadows: "off", shadowCascades: 1, cascadedLights: 1, shadowDistance: 30, anisotropy: 2, shaderLevel: "medium", postProcessing: false, bloom: false, ambientOcclusion: "off", depthOfField: false, reflectionProbes: "off", particles: "low", lights2D: "low", water: "low", volumetricFog: "off", lodBias: 0.6, lodFirstLevel: 1, lodCrossfade: false, occlusionBuffer: "off", occluderBudget: 0, occlusionViews: 1, halfResParticles: true, motionBlur: false, ssr: "off", ssgi: "off", softShadows: false, contactShadows: false, areaLights: 0, volumetricClouds: "off", terrainDetail: "low", subsurface: "off", parallaxSteps: 8, hairQuality: "high", detailDensity: 0.25, detailDistance: 0.5, upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5, planarReflections: 0, planarResolution: 0.25, cookieAtlas: 1024, cookieLights: 4, screenSpaceLensFlare: false, manyLights: "off", virtualShadows: false, globalIllumination: "off", tracedReflections: "off", clusterPixelError: 2, clusterMemory: 256, streamingBudgetMs: 1, maxLoadingCells: 2, collidersPerFrame: 128, streamingMemory: 256, hlodFadeFrames: 0, crowdDensity: 0.25, crowdTierDistances: 0.5, crowdMaxVisible: 250, crowdHeroes: 4, crowdShadows: "near" });
      expect(settingsProblems(d)).toEqual([]);
      expect(graphicsOf(setDefaultTier(d, "Low")).defaultTier).toBe("Low");
      expect(setDefaultTier(d, "Nope")).toBe(d);
    });

    it("sets the HDRP-gap tier fields (ADR 0785 §8) and reports bad ones", () => {
      let d = readDraft({});
      d = setTierValue(d, 2, "planarReflections", 3);
      d = setTierValue(d, 2, "planarResolution", 0.6);
      d = setTierValue(d, 2, "cookieAtlas", 4096);
      d = setTierValue(d, 2, "cookieLights", 20);
      d = setTierValue(d, 2, "screenSpaceLensFlare", true);
      expect(graphicsOf(d).tiers[2]).toMatchObject({ planarReflections: 3, planarResolution: 0.6, cookieAtlas: 4096, cookieLights: 20, screenSpaceLensFlare: true });
      expect(settingsProblems(d)).toEqual([]);
      for (const [key, bad] of [["planarReflections", 9], ["planarResolution", 2], ["cookieAtlas", 100], ["cookieLights", 99], ["screenSpaceLensFlare", "on"]] as const) {
        expect(settingsProblems(setTierValue(d, 2, key, bad)).length, key).toBeGreaterThan(0);
      }
    });

    it("sets the virtual shadows tier field (ADR 0782 §9) both ways and reports a bad one", () => {
      let d = setTierValue(readDraft({}), 2, "virtualShadows", false);
      expect(graphicsOf(d).tiers[2].virtualShadows).toBe(false);
      d = setTierValue(d, 0, "virtualShadows", true);
      expect(graphicsOf(d).tiers.map((t) => t.virtualShadows)).toEqual([true, true, false, true]);
      expect(settingsProblems(d)).toEqual([]);
      expect(messages(setTierValue(d, 1, "virtualShadows", "on"))).toEqual([expect.stringContaining("virtualShadows")]);
    });

    it("sets the GI tier fields (ADR 0784 §9) and reports bad ones", () => {
      let d = readDraft({});
      d = setTierValue(d, 1, "globalIllumination", "high");
      d = setTierValue(d, 1, "tracedReflections", "medium");
      expect(graphicsOf(d).tiers[1]).toMatchObject({ globalIllumination: "high", tracedReflections: "medium" });
      expect(settingsProblems(d)).toEqual([]);
      for (const key of ["globalIllumination", "tracedReflections"] as const) expect(settingsProblems(setTierValue(d, 1, key, "ultra")).length, key).toBeGreaterThan(0);
    });

    it("sets the cluster tier fields (ADR 0781 §6, §9) on every tier and reports bad ones", () => {
      let d = readDraft({});
      for (const [i, error, memory] of [[0, 4, 64], [1, 0.25, 128], [2, 1.5, 768], [3, 8, 4096]] as const) {
        d = setTierValue(d, i, "clusterPixelError", error);
        d = setTierValue(d, i, "clusterMemory", memory);
      }
      expect(graphicsOf(d).tiers.map((t) => [t.clusterPixelError, t.clusterMemory])).toEqual([[4, 64], [0.25, 128], [1.5, 768], [8, 4096]]);
      expect(settingsProblems(d)).toEqual([]);
      expect(JSON.parse(withSettings("{}", d, {})).graphics.tiers[2]).toMatchObject({ clusterPixelError: 1.5, clusterMemory: 768 });
      expect(messages(setTierValue(d, 1, "clusterPixelError", 0))).toEqual([expect.stringContaining("clusterPixelError")]);
      expect(messages(setTierValue(d, 1, "clusterMemory", 10_000))).toEqual([expect.stringContaining("clusterMemory")]);
    });

    it("sets the streaming and crowd tier fields (ADR 0786) and reports bad ones", () => {
      let d = readDraft({});
      const set = { streamingBudgetMs: 3, maxLoadingCells: 8, collidersPerFrame: 512, streamingMemory: 4096, hlodFadeFrames: 12, crowdDensity: 2, crowdTierDistances: 1.5, crowdMaxVisible: 3000, crowdHeroes: 24, crowdShadows: "all" } as const;
      for (const [key, value] of Object.entries(set)) d = setTierValue(d, 2, key as keyof typeof set, value);
      expect(graphicsOf(d).tiers[2]).toMatchObject(set);
      expect(settingsProblems(d)).toEqual([]);
      expect(JSON.parse(withSettings("{}", d, {})).graphics.tiers[2]).toMatchObject(set);
      expect(messages(setTierValue(d, 1, "crowdShadows", "far"))).toEqual([expect.stringContaining("crowdShadows")]);
      expect(messages(setTierValue(d, 1, "maxLoadingCells", 0))).toEqual([expect.stringContaining("maxLoadingCells")]);
    });

    it("reports bad values as problems for the graphics section", () => {
      const d = setTierValue(readDraft({}), 1, "renderScale", 5);
      expect(fields(d)).toEqual(["graphics"]);
      expect(messages(d)[0]).toContain("renderScale");
      expect(messages(readDraft({ graphics: { tiers: [] } }))).toEqual([expect.stringContaining("no usable tier")]);
    });
  });
});

describe("values of the wrong type in project.json", () => {
  it("reads a section that isn't an object as empty, so setting a value writes a proper section", () => {
    expect(setValue({ display: "big" as never }, "display", "width", 800).display).toEqual({ width: 800 });
    expect(setValue({ render: [1, 2] as never }, "render", "pixelsPerUnit", 16).render).toEqual({ pixelsPerUnit: 16 });
  });

  it("reads sorting layers and autoloads that aren't lists as the defaults, so the panel draws and an edit replaces them", () => {
    const layers: SettingsDraft = { render: { sortingLayers: "Default" as never } };
    expect(sortingLayersOf(layers)).toEqual(["Default"]);
    expect(sortingLayersOf(addSortingLayer(layers))).toEqual(["Default", "Layer"]);
    expect(sortingLayersOf({ render: "x" as never })).toEqual(["Default"]);
    const autoloads: SettingsDraft = { autoload: "prefabs/music.prefab.json" as never };
    expect(autoloadsOf(autoloads)).toEqual([]);
    expect(addAutoload(autoloads, "a.scene.json").autoload).toEqual(["a.scene.json"]);
    expect(fields(autoloads)).toEqual(["autoload"]);
  });

  it("keeps a bad entry of a list where it is, so its problem stays on its row until it's removed", () => {
    const d: SettingsDraft = { autoload: [5 as never, "a.scene.json"] };
    expect(autoloadsOf(d)).toEqual([5, "a.scene.json"]);
    expect(fields(d)).toEqual(["autoload.0"]);
    expect(fields(removeAutoload(d, 0))).toEqual([]);
  });
});

describe("display scaling (ADR 0116)", () => {
  it("accepts the three scale modes and flags others", () => {
    for (const m of ["fit", "stretch", "pixel-perfect"]) expect(settingsProblems({ display: { scaleMode: m as never } })).toEqual([]);
    expect(settingsProblems({ display: { scaleMode: "zoom" as never } }).map((p) => p.field)).toEqual(["display.scaleMode"]);
  });
});

describe("action set files (ADR 0433)", () => {
  it("adds once, removes and moves input.actionSets, keeping the section's other fields", () => {
    let d: SettingsDraft = { input: { join: "single" } };
    d = addActionSet(addActionSet(addActionSet(d, "input/a.actions.json"), "input/b.actions.json"), "input/a.actions.json");
    d = addActionSet(d, "input/c.actions.json");
    expect(actionSetsOf(d)).toEqual(["input/a.actions.json", "input/b.actions.json", "input/c.actions.json"]);
    d = moveActionSetTo(d, 2, 0);
    expect(actionSetsOf(d)).toEqual(["input/c.actions.json", "input/a.actions.json", "input/b.actions.json"]);
    d = removeActionSet(d, 1);
    expect(d.input).toEqual({ join: "single", actionSets: ["input/c.actions.json", "input/b.actions.json"] });
  });

  it("reports a bad join policy, max players and duplicate or misnamed action sets on their fields, and lists every entry to remove", () => {
    let d = setValue(flappy(), "input", "join", "everyone");
    d = setValue(d, "input", "maxPlayers", 2.5);
    d = setValue(d, "input", "actionSets", ["input/a.actions.json", "input/a.actions.json", "notes.txt"]);
    expect(fields(d)).toEqual(["input.join", "input.maxPlayers", "input.actionSets.1", "input.actionSets.2"]);
    expect(actionSetsOf(d)).toEqual(["input/a.actions.json", "input/a.actions.json", "notes.txt"]);
    expect(fields(removeActionSet(removeActionSet(d, 2), 1))).toEqual(["input.join", "input.maxPlayers"]);
  });
});

describe("every key the Project panel edits (ADR 0446)", () => {
  it("keeps a draft with a bad value in any of them from saving, with the problem on that key's field", () => {
    for (const key of settingsKeys()) {
      const found = fields({ ...flappy(), [key]: 42 });
      expect(found.length, `a bad ${key}`).toBeGreaterThan(0);
      expect(found.every((f) => f === key || f.startsWith(`${key}.`)), `${key}: ${found.join(", ")}`).toBe(true);
    }
  });

  it("names render layers by slot, keeps Default and numbers, and writes nothing for the default table (ADR 0696)", () => {
    let d = flappy();
    expect(layersOf(d)).toEqual(["Default"]);
    d = addLayer(addLayer(d));
    expect(layersOf(d)).toEqual(["Default", "Layer", "Layer 2"]);
    d = renameLayer(renameLayer(d, 1, "Water"), 0, "Ground");
    expect(layersOf(d)).toEqual(["Default", "Water", "Layer 2"]);
    d = removeLayer(d, 1);
    expect(layersOf(d)).toEqual(["Default", "", "Layer 2"]); // Layer 2 keeps its number
    d = addLayer(d);
    expect(layersOf(d)[1]).toBe("Layer"); // the free slot first
    d = removeLayer(removeLayer(removeLayer(d, 2), 1), 0);
    expect(d.render?.layers).toBeUndefined();
    const full = setValue(flappy(), "render", "layers", ["Default", ...Array.from({ length: 30 }, (_, i) => `L${i}`)]);
    expect(canAddLayer(full)).toBe(false);
    expect(canAddLayer(removeLayer(full, 3))).toBe(true);
  });
});
