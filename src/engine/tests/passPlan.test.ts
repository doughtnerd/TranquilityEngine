// A camera's pass plan (ADR 0274): its passes in order, the textures they need, and a layout key built
// only from those passes, so a value that is a uniform never rebuilds the frame graph.
import { describe, expect, it } from "vitest";
import { meshPassesKey, needsVelocity, planCameraPasses, planPlanarView, type FeatureRequest } from "../render/passPlan";
import { noPlannedPasses, type PlannedPasses, type PostEffects } from "../render/postEffects";

const effects = (over: Partial<PostEffects> = {}): PostEffects => ({
  toneMapping: "agx",
  exposure: 1,
  antialias: "off",
  bloom: null,
  ambientOcclusion: null,
  colorGrading: null,
  lut: null,
  vignette: null,
  depthOfField: null,
  chromaticAberration: null,
  motionBlur: null,
  ssr: null,
  ssgi: null,
  ...over,
});
const bloom = { intensity: 1, threshold: 0.9, radius: 0.85 };
const ao = (quality: "low" | "medium" | "high" | "ultra" = "medium", intensity = 2, radius = 1) => ({ intensity, radius, quality });
const dof = { focusDistance: 10, focusRange: 5, bokehScale: 2 };
const key = (e: PostEffects | null, depth = false) => planCameraPasses(e, depth).key;

describe("a camera's passes", () => {
  it("hold no many-lights pass unless its task asks for one (ADR 0783 T17)", () => {
    expect(planCameraPasses(null).manyLights).toBeNull();
    expect(planCameraPasses(effects({ antialias: "taa" }), true).manyLights).toBeNull();
    expect(planPlanarView({ msaa: false }).manyLights).toBeNull();
  });
  it("are clear, render and finish without effects", () => {
    expect(planCameraPasses(null).passes).toEqual(["clear", "render", "finish"]);
    // Grading, the vignette, the LUT and tone mapping happen in the finish pass.
    const finishOnly = effects({ colorGrading: { brightness: 0.1, contrast: 0, saturation: 0, hue: 0, temperature: 0, tint: 0 }, vignette: { darkness: 0.5, offset: 0.5 }, lut: { path: "a.cube", intensity: 1 } });
    expect(planCameraPasses(finishOnly).passes).toEqual(["clear", "render", "finish"]);
  });

  it("add each effect in order, with a geometry pass for ambient occlusion and depth of field", () => {
    const all = effects({ bloom, ambientOcclusion: ao(), depthOfField: dof, chromaticAberration: { amount: 0.002 } });
    expect(planCameraPasses(all).passes).toEqual(["clear", "geometry", "render", "ao", "dof", "bloom", "ca", "finish"]);
    expect(planCameraPasses(effects({ depthOfField: dof })).passes).toEqual(["clear", "geometry", "render", "dof", "finish"]);
  });

  it("add a depth pass before the render pass when something asks for the scene depth (ADR 0109)", () => {
    expect(planCameraPasses(null, true).passes).toEqual(["clear", "geometry", "render", "finish"]);
    // Shared with ambient occlusion: one geometry pass.
    expect(planCameraPasses(effects({ ambientOcclusion: ao() }), true).passes).toEqual(["clear", "geometry", "render", "ao", "finish"]);
  });

  it("add the half-res pass after the render pass and before the effects, forcing the geometry pass for its depth (ADR 0673)", () => {
    const plain = planCameraPasses(null, false, null, true);
    expect(plain.passes).toEqual(["clear", "geometry", "render", "lowres", "finish"]);
    expect(plain.geometry).toEqual({ normals: false, velocity: false, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });
    const all = effects({ bloom, ambientOcclusion: ao(), depthOfField: dof });
    expect(planCameraPasses(all, true, null, true).passes).toEqual(["clear", "geometry", "render", "lowres", "ao", "dof", "bloom", "finish"]);
    // The key says whether the pass is there, so the frame graph rebuilds when half-res outputs appear or go.
    expect(planCameraPasses(null, false, null, true).key).not.toBe(planCameraPasses(null, false).key);
    expect(planCameraPasses(null, true, null, true).key).not.toBe(planCameraPasses(null, true).key);
  });

  it("end with one FXAA pass for both SMAA and FXAA tiers, none for MSAA", () => {
    expect(planCameraPasses(effects({ antialias: "smaa" })).passes).toEqual(["clear", "render", "finish", "fxaa"]);
    expect(planCameraPasses(effects({ antialias: "fxaa" })).passes).toEqual(["clear", "render", "finish", "fxaa"]);
    expect(planCameraPasses(effects({ antialias: "msaa" })).passes).toEqual(["clear", "render", "finish"]);
  });
});

describe("a camera's textures", () => {
  it("give the geometry pass depth, and normals only when ambient occlusion reads them", () => {
    expect(planCameraPasses(null).geometry).toBeNull();
    expect(planCameraPasses(effects({ depthOfField: dof })).geometry).toEqual({ normals: false, velocity: false, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });
    expect(planCameraPasses(null, true).geometry).toEqual({ normals: false, velocity: false, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });
    expect(planCameraPasses(effects({ ambientOcclusion: ao() })).geometry).toEqual({ normals: true, velocity: false, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });
  });

  it("turn multisampling off when ambient occlusion's geometry pass would share the depth", () => {
    expect(planCameraPasses(effects({ ambientOcclusion: ao() })).multisample).toBe(false);
    expect(planCameraPasses(effects({ depthOfField: dof })).multisample).toBe(true);
    expect(planCameraPasses(null).multisample).toBe(true);
  });

  it("run ambient occlusion at half the resolution", () => {
    expect(planCameraPasses(effects({ ambientOcclusion: ao("low") })).aoRatio).toBe(0.5);
    expect(planCameraPasses(effects({ ambientOcclusion: ao("ultra") })).aoRatio).toBe(0.5);
    expect(planCameraPasses(null).aoRatio).toBeNull();
  });

  it("send the finish pass to an 8-bit texture only when FXAA follows it", () => {
    expect(planCameraPasses(effects({ antialias: "smaa" })).finishToLdr).toBe(true);
    expect(planCameraPasses(effects({ antialias: "msaa" })).finishToLdr).toBe(false);
  });
});

describe("the layout key", () => {
  it("stays when only uniforms change: tone mapping, exposure, grading, vignette, LUT", () => {
    const base = key(effects());
    expect(key(effects({ toneMapping: "none", exposure: 2 }))).toBe(base);
    expect(key(effects({ colorGrading: { brightness: 0.2, contrast: 0.1, saturation: 0, hue: 30, temperature: 0, tint: 0 } }))).toBe(base);
    expect(key(effects({ vignette: { darkness: 0.5, offset: 0.5 } }))).toBe(base);
    expect(key(effects({ lut: { path: "grades/warm.cube", intensity: 0.5 } }))).toBe(base);
    // A camera with no composer draws the same passes as one with only finish-pass effects.
    expect(key(null)).toBe(base);
  });

  it("stays when an effect's strength changes", () => {
    expect(key(effects({ bloom: { intensity: 3, threshold: 0.5, radius: 0.2 } }))).toBe(key(effects({ bloom })));
    expect(key(effects({ ambientOcclusion: ao("high", 5, 9) }))).toBe(key(effects({ ambientOcclusion: ao("high", 1, 1) })));
    // Sample counts are a property; every quality runs at half resolution (ADR 0730).
    expect(key(effects({ ambientOcclusion: ao("low") }))).toBe(key(effects({ ambientOcclusion: ao("ultra") })));
  });

  it("is the same for SMAA and FXAA (the same pass), and for off and MSAA (the frame's sample count)", () => {
    expect(key(effects({ antialias: "smaa" }))).toBe(key(effects({ antialias: "fxaa" })));
    expect(key(effects({ antialias: "msaa" }))).toBe(key(effects({ antialias: "off" })));
  });

  it("changes when a pass or texture is added or removed", () => {
    const base = key(effects({ bloom }));
    expect(key(effects())).not.toBe(base);
    expect(key(effects({ bloom, depthOfField: dof }))).not.toBe(base);
    expect(key(effects({ bloom, chromaticAberration: { amount: 0.002 } }))).not.toBe(base);
    expect(key(effects({ bloom, antialias: "smaa" }))).not.toBe(base);
    expect(key(effects({ bloom }), true)).not.toBe(base);
    expect(key(effects({ ambientOcclusion: ao("low") }))).not.toBe(key(effects()));
    // Depth of field and the scene depth both want depth only; ambient occlusion adds normals and drops MSAA.
    expect(key(effects({ depthOfField: dof }))).not.toBe(key(effects({ ambientOcclusion: ao(), depthOfField: dof })));
  });
});

describe("the 2D light pass (ADR 0399)", () => {
  const layout = (styles = 1, directional = false, shadowTextures = 0) => ({ batches: [{ styles, directional }], scale: 0.5, shadowTextures, lowPrecision: false });
  it("runs before the render pass, only with a layer batch to light", () => {
    expect(planCameraPasses(null, false, layout()).passes).toEqual(["clear", "lights2d", "render", "finish"]);
    expect(planCameraPasses(null, true, layout()).passes).toEqual(["clear", "geometry", "lights2d", "render", "finish"]);
    expect(planCameraPasses(null, false, { ...layout(), batches: [] }).passes).toEqual(["clear", "render", "finish"]);
    expect(planCameraPasses(null, false, { ...layout(), batches: [] }).key).toBe(planCameraPasses(null).key);
  });

  it("keys only on which textures exist", () => {
    const k = (l: ReturnType<typeof layout>) => planCameraPasses(null, false, l).key;
    expect(k(layout())).toBe(k(layout()));
    expect(k(layout(2))).not.toBe(k(layout()));
    expect(k(layout(1, true))).not.toBe(k(layout()));
    expect(k(layout(1, false, 1))).not.toBe(k(layout()));
    expect(k({ ...layout(), scale: 0.25 })).not.toBe(k(layout()));
  });
});

describe("motion vectors, temporal anti-aliasing and motion blur (ADR 0685)", () => {
  const blur = { intensity: 0.5, samples: 16 };

  it("run TAA after the render pass and its composites, before ambient occlusion", () => {
    expect(planCameraPasses(effects({ antialias: "taa" })).passes).toEqual(["clear", "geometry", "render", "taa", "finish"]);
    const all = effects({ antialias: "taa", bloom, ambientOcclusion: ao(), depthOfField: dof, motionBlur: blur, chromaticAberration: { amount: 0.002 } });
    expect(planCameraPasses(all, false, null, true).passes).toEqual(["clear", "geometry", "render", "lowres", "taa", "ao", "dof", "motionBlur", "bloom", "ca", "finish"]);
  });

  it("run motion blur after depth of field and before bloom", () => {
    expect(planCameraPasses(effects({ motionBlur: blur })).passes).toEqual(["clear", "geometry", "render", "motionBlur", "finish"]);
    expect(planCameraPasses(effects({ motionBlur: blur, depthOfField: dof, bloom })).passes).toEqual(["clear", "geometry", "render", "dof", "motionBlur", "bloom", "finish"]);
  });

  it("ask the geometry pass for linear motion with TAA and for the blur's encoded motion with motion blur", () => {
    expect(needsVelocity(effects({ antialias: "taa" }))).toBe(true);
    expect(needsVelocity(effects({ antialias: "msaa", motionBlur: blur }))).toBe(false);
    expect(needsVelocity(null)).toBe(false);
    expect(planCameraPasses(effects({ antialias: "taa" })).geometry).toEqual({ normals: false, velocity: true, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });
    expect(planCameraPasses(effects({ motionBlur: blur })).geometry).toEqual({ normals: false, velocity: false, blurVelocity: true, reflectivity: false, albedo: false, reactive: false });
    expect(planCameraPasses(effects({ antialias: "taa", motionBlur: blur, ambientOcclusion: ao() })).geometry).toEqual({ normals: true, velocity: true, blurVelocity: true, reflectivity: false, albedo: false, reactive: false });
  });

  it("turn multisampling off with TAA, and draw no FXAA pass", () => {
    const taa = planCameraPasses(effects({ antialias: "taa" }));
    expect(taa.multisample).toBe(false);
    expect(taa.finishToLdr).toBe(false);
    expect(planCameraPasses(effects({ motionBlur: blur })).multisample).toBe(true);
  });

  it("key the motion targets and passes, but not motion blur's strength or samples", () => {
    expect(key(effects({ antialias: "taa" }))).toBe("clear geometry(depth,velocity) render taa finish");
    expect(key(effects({ antialias: "taa", motionBlur: blur, ambientOcclusion: ao("high") }))).toBe("clear geometry(depth,normals,velocity,blurVelocity) render taa ao@0.5 motionBlur finish");
    expect(key(effects({ motionBlur: { intensity: 1, samples: 64 } }))).toBe(key(effects({ motionBlur: blur })));
    expect(key(effects({ antialias: "taa" }))).not.toBe(key(effects({ antialias: "off" })));
    // The scene depth alone wants depth only: TAA's velocity target is another texture.
    expect(key(effects({ antialias: "taa" }), true)).not.toBe(key(effects(), true));
  });
});

describe("screen-space reflections and GI (ADR 0687)", () => {
  const ssr = (quality: "low" | "medium" | "high" = "medium", intensity = 1) => ({ intensity, maxDistance: 50, thickness: 0.5, quality });
  const ssgi = (quality: "low" | "medium" | "high" = "low", intensity = 1) => ({ intensity, radius: 5, quality });

  it("run SSGI then SSR on the opaque image right after the render pass, before the half-res composite and TAA (ADR 0762)", () => {
    expect(planCameraPasses(effects({ ssr: ssr() })).passes).toEqual(["clear", "geometry", "render", "ssr", "finish"]);
    expect(planCameraPasses(effects({ ssgi: ssgi() })).passes).toEqual(["clear", "geometry", "render", "ssgi", "finish"]);
    const all = effects({ antialias: "taa", ssr: ssr(), ssgi: ssgi(), ambientOcclusion: ao(), bloom });
    expect(planCameraPasses(all, false, null, true).passes).toEqual(["clear", "geometry", "render", "ssgi", "ssr", "lowres", "taa", "ao", "bloom", "finish"]);
  });

  it("ask the geometry pass for normals and reflectivity with SSR, normals, albedo and motion with SSGI", () => {
    expect(planCameraPasses(effects({ ssr: ssr() })).geometry).toEqual({ normals: true, velocity: false, blurVelocity: false, reflectivity: true, albedo: false, reactive: false });
    expect(planCameraPasses(effects({ ssgi: ssgi() })).geometry).toEqual({ normals: true, velocity: true, blurVelocity: false, reflectivity: false, albedo: true, reactive: false });
    expect(needsVelocity(effects({ ssgi: ssgi() }))).toBe(true);
    expect(needsVelocity(effects({ ssr: ssr() }))).toBe(false); // reflections keep no history
    expect(planCameraPasses(effects({ ssr: ssr(), ssgi: ssgi() })).multisample).toBe(true); // they read the resolved colour
  });

  it("take each quality's resolution and rays", () => {
    expect([planCameraPasses(effects({ ssr: ssr("low") })).ssrRatio, planCameraPasses(effects({ ssr: ssr("medium") })).ssrRatio, planCameraPasses(effects({ ssr: ssr("high") })).ssrRatio]).toEqual([0.5, 0.5, 1]);
    expect(planCameraPasses(effects({ ssgi: ssgi("low") })).ssgi).toEqual({ ratio: 0.25, rays: 1 });
    expect(planCameraPasses(effects({ ssgi: ssgi("medium") })).ssgi).toEqual({ ratio: 0.5, rays: 1 });
    expect(planCameraPasses(effects({ ssgi: ssgi("high") })).ssgi).toEqual({ ratio: 0.5, rays: 2 });
    expect(planCameraPasses(effects()).ssrRatio).toBeNull();
    expect(planCameraPasses(effects()).ssgi).toBeNull();
  });

  it("key the targets, passes, resolutions and rays, but not strengths, distances or steps", () => {
    expect(key(effects({ ssr: ssr("high"), ssgi: ssgi("high") }))).toBe("clear geometry(depth,normals,velocity,reflectivity,albedo) render(msaa) ssgi@0.5x2 ssr@1 finish");
    expect(key(effects({ ssr: ssr("low") }))).not.toBe(key(effects({ ssr: ssr("high") })));
    expect(key(effects({ ssr: ssr("low") }))).toBe(key(effects({ ssr: ssr("medium") }))); // only the steps differ: a uniform
    expect(key(effects({ ssgi: ssgi("medium") }))).not.toBe(key(effects({ ssgi: ssgi("high") })));
    expect(key(effects({ ssr: { intensity: 3, maxDistance: 10, thickness: 0.1, quality: "medium" } }))).toBe(key(effects({ ssr: ssr() })));
    expect(key(effects({ ssgi: { intensity: 2, radius: 1, quality: "low" } }))).toBe(key(effects({ ssgi: ssgi() })));
  });
});

describe("automatic exposure's pass (ADR 0686)", () => {
  const auto = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };

  it("follows TAA, before the effects, only with automatic exposure", () => {
    expect(planCameraPasses(effects()).passes).not.toContain("exposure");
    expect(planCameraPasses(effects({ autoExposure: null })).passes).not.toContain("exposure");
    const passes = planCameraPasses(effects({ antialias: "taa", autoExposure: auto, bloom })).passes;
    expect(passes.indexOf("exposure")).toBe(passes.indexOf("taa") + 1);
    expect(passes.indexOf("exposure")).toBeLessThan(passes.indexOf("bloom"));
  });

  it("rebuilds when it comes or goes, not when its settings change (uniforms)", () => {
    expect(key(effects({ autoExposure: auto }))).not.toBe(key(effects()));
    expect(key(effects({ autoExposure: { ...auto, minEv: 0, speedUp: 10 } }))).toBe(key(effects({ autoExposure: auto })));
  });
});

describe("contact shadows (ADR 0688)", () => {
  it("run after the geometry pass, whose depth they march, and before the render pass", () => {
    expect(planCameraPasses(null, false, null, false, null, 2).passes).toEqual(["clear", "geometry", "contactShadows", "render", "finish"]);
    expect(planCameraPasses(null, false, null, false, null, 2).geometry).toMatchObject({ normals: false, velocity: false, blurVelocity: false });
    expect(planCameraPasses(null, false, null, false, null, 0).passes).toEqual(["clear", "render", "finish"]);
    expect(planCameraPasses(null, false, null, false, null, 1).contactShadows).toBe(1);
  });

  it("key on the channel count, not on which lights hold them", () => {
    const k = (n: number) => planCameraPasses(null, true, null, false, null, n).key;
    expect(k(1)).not.toBe(k(2));
    expect(k(0)).toBe(planCameraPasses(null, true).key);
    expect(k(4)).toContain("contactShadows(4)");
  });
});

describe("skin's subsurface pass (ADR 0691 §2)", () => {
  const fog = { grid: [96, 54, 32] as const, temporal: true, shadow: "none" as const, media: "" };
  const plan = (samples: number, e: PostEffects | null = null, lowRes = false, volumetric: typeof fog | null = null) => planCameraPasses(e, false, null, lowRes, volumetric, 0, samples);

  it("is planned only when a skin draw is visible (samples above 0), off by default", () => {
    expect(planCameraPasses(null).passes).not.toContain("subsurface");
    expect(plan(0).passes).toEqual(["clear", "render", "finish"]);
    expect(plan(0).subsurface).toBe(0);
    expect(plan(21).subsurface).toBe(21);
  });

  it("runs right after the render pass, before volumetric fog's apply, the half-res pass, SSGI, SSR and TAA", () => {
    const e = effects({ antialias: "taa", ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" }, ssgi: { intensity: 1, radius: 5, quality: "low" } });
    const passes = plan(11, e, true, fog).passes;
    // ADR 0762: GI and reflections light the opaque image after the subsurface pass, before the fog applies to it.
    expect(passes.slice(0, 9)).toEqual(["clear", "geometry", "volumetric", "render", "subsurface", "ssgi", "ssr", "volumetricApply", "lowres"]);
    expect(passes.indexOf("subsurface")).toBeLessThan(passes.indexOf("taa"));
  });

  it("asks the geometry pass for depth and albedo, and turns multisampling off", () => {
    const p = plan(11);
    expect(p.passes).toEqual(["clear", "geometry", "render", "subsurface", "finish"]);
    expect(p.geometry).toEqual({ normals: false, velocity: false, blurVelocity: false, reflectivity: false, albedo: true, reactive: false });
    expect(p.multisample).toBe(false);
    expect(plan(0).multisample).toBe(true);
  });

  it("keys the sample count (a shader variant), not the profiles", () => {
    expect(plan(11).key).toContain("subsurface(11)");
    expect(plan(11).key).not.toBe(plan(21).key);
    expect(plan(0).key).toBe(planCameraPasses(null).key);
  });
});

describe("hair's depth prepass (ADR 0691 §3)", () => {
  const fog = { grid: [96, 54, 32] as const, temporal: true, shadow: "none" as const, media: "" };

  it("is planned only when asked for, right before the render pass and after the passes it reads", () => {
    expect(planCameraPasses(null).passes).not.toContain("hairPrepass");
    expect(planCameraPasses(null).hairPrepass).toBe(false);
    const p = planCameraPasses(effects({ antialias: "taa" }), false, null, false, fog, 2, 21, true);
    expect(p.hairPrepass).toBe(true);
    expect(p.passes.slice(0, 7)).toEqual(["clear", "geometry", "contactShadows", "volumetric", "hairPrepass", "render", "subsurface"]);
  });

  it("changes nothing else in the plan, and is in the key", () => {
    const without = planCameraPasses(effects({ antialias: "taa" }));
    const withIt = planCameraPasses(effects({ antialias: "taa" }), false, null, false, null, 0, 0, true);
    expect(withIt.passes.filter((p) => p !== "hairPrepass")).toEqual(without.passes);
    expect(withIt.geometry).toEqual(without.geometry);
    expect(withIt.multisample).toBe(without.multisample);
    expect(planCameraPasses(null, false, null, false, null, 0, 0, true).multisample).toBe(true); // it shares the render pass's targets, multisampled or not
    expect(withIt.key).toContain("hairPrepass render");
    expect(withIt.key).not.toBe(without.key);
  });
});

describe("the temporal upscaler (ADR 0780)", () => {
  const ssrOn = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
  const plan = (e: PostEffects, mode: "nativeAA" | "quality" | "balanced" | "performance" | "ultraPerformance" = "quality", dynamic = true) =>
    planCameraPasses(e, false, null, true, null, 0, 0, false, false, false, { mode, dynamic });

  it("takes TAA's place on a taa camera, after the reactive mask and the half-res composite", () => {
    const metering = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };
    const p = plan(effects({ antialias: "taa", autoExposure: metering, bloom }));
    expect(p.passes).toEqual(["clear", "geometry", "render", "sceneColor", "lowres", "reactive", "upscale", "exposure", "bloom", "finish"]);
    expect(p.geometry?.velocity).toBe(true);
    expect(p.multisample).toBe(false);
  });

  it("always splits the render pass and copies the opaque image, which the reactive mask compares the final one with (§1.4)", () => {
    const p = plan(effects({ antialias: "taa" }));
    expect(p.split).toBe(true);
    expect(p.transmissive).toBe(false); // the scene has no transmissive material: the copy is the reactive mask's
    expect(p.passes.indexOf("sceneColor")).toBeLessThan(p.passes.indexOf("reactive"));
    const glass = planCameraPasses(effects({ antialias: "taa" }), false, null, false, null, 0, 0, false, false, true, { mode: "quality", dynamic: false });
    expect(glass.passes.filter((x) => x === "sceneColor")).toHaveLength(1);
    expect(glass.transmissive).toBe(true);
  });

  it("is absent without a request or off taa: the plan is as before", () => {
    const e = effects({ antialias: "taa" });
    expect(planCameraPasses(e).upscale).toBeNull();
    expect(planCameraPasses(e).passes).toContain("taa");
    for (const antialias of ["off", "msaa", "smaa", "fxaa"] as const) {
      const p = plan(effects({ antialias }));
      expect(p.upscale).toBeNull();
      expect(p.passes).not.toContain("upscale");
      expect(p.passes).not.toContain("reactive");
      expect(p.key).toBe(planCameraPasses(effects({ antialias }), false, null, true).key);
    }
  });

  it("carries each mode's max scale; the key holds the scale, not the mode's name", () => {
    const scales = (["nativeAA", "quality", "balanced", "performance", "ultraPerformance"] as const).map((m) => plan(effects({ antialias: "taa" }), m).upscale!.maxScale);
    expect(scales.map((s) => Number(s.toFixed(3)))).toEqual([1, 0.667, 0.588, 0.5, 0.333]);
    const keys = new Set((["nativeAA", "quality", "balanced", "performance", "ultraPerformance"] as const).map((m) => plan(effects({ antialias: "taa" }), m).key));
    expect(keys.size).toBe(5);
    expect(plan(effects({ antialias: "taa" }), "performance").key).not.toBe(planCameraPasses(effects({ antialias: "taa" }), false, null, true).key);
  });

  it("writes output-size guides only with depth of field or motion blur, and they are in the key", () => {
    expect(plan(effects({ antialias: "taa" })).upscale!.guides).toBe(false);
    expect(plan(effects({ antialias: "taa", depthOfField: dof })).upscale!.guides).toBe(true);
    const mb = plan(effects({ antialias: "taa", motionBlur: { intensity: 1, samples: 32 } }));
    expect(mb.upscale!.guides).toBe(true);
    expect(mb.key).toContain("upscale@0.6666666666666666+guides");
  });

  it("is dynamic when asked, screen-space reflections included (viewport-aware); dynamic never changes the key", () => {
    expect(plan(effects({ antialias: "taa" }), "quality", true).upscale!.dynamic).toBe(true);
    expect(plan(effects({ antialias: "taa" }), "quality", false).upscale!.dynamic).toBe(false);
    expect(plan(effects({ antialias: "taa", ssr: ssrOn }), "quality", true).upscale!.dynamic).toBe(true);
    expect(plan(effects({ antialias: "taa", ssr: ssrOn }), "quality", false).upscale!.dynamic).toBe(false);
    expect(plan(effects({ antialias: "taa" }), "quality", true).key).toBe(plan(effects({ antialias: "taa" }), "quality", false).key);
  });
});

describe("decals and the transmissive queue (ADR 0779 §2)", () => {
  const ssr = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
  const fog = { grid: [96, 54, 32] as const, temporal: true, shadow: "none" as const, media: "" };

  it("copies the scene colour once the opaque image is finished, after the fog's apply and before the half-res pass", () => {
    const p = planCameraPasses(effects({ ssr, antialias: "taa" }), false, null, true, fog, 0, 0, false, false, true);
    expect(p.passes.slice(0, p.passes.indexOf("taa"))).toEqual(["clear", "geometry", "volumetric", "render", "ssr", "volumetricApply", "sceneColor", "lowres"]);
    expect(p.transmissive).toBe(true);
    expect(p.split).toBe(true);
  });

  it("splits the render pass for the transmissive queue alone, with no geometry pass", () => {
    const p = planCameraPasses(null, false, null, false, null, 0, 0, false, false, true);
    expect(p.passes).toEqual(["clear", "render", "sceneColor", "finish"]);
    expect(p.split).toBe(true);
    expect(p.geometry).toBeNull();
  });

  it("draws decals in their own pass right after a split render pass, before the passes that finish the image", () => {
    const p = planCameraPasses(effects({ ssr }), false, null, false, null, 0, 21, false, true);
    expect(p.passes.slice(0, 5)).toEqual(["clear", "geometry", "render", "decals", "subsurface"]);
    expect(p.decals).toBe(true);
  });

  it("keeps decals in an unsplit render pass, and plans nothing new without decals or transmissive materials", () => {
    const p = planCameraPasses(effects({ antialias: "taa" }), false, null, false, null, 0, 0, false, true);
    expect(p.split).toBe(false);
    expect(p.decals).toBe(false);
    expect(p.passes).toEqual(planCameraPasses(effects({ antialias: "taa" })).passes);
    expect(p.key).toBe(planCameraPasses(effects({ antialias: "taa" })).key); // no rebuild for decals alone
  });

  it("keys the copy and the decal pass (each changes the graph)", () => {
    const base = planCameraPasses(effects({ ssr }));
    expect(planCameraPasses(effects({ ssr }), false, null, false, null, 0, 0, false, true).key).not.toBe(base.key);
    expect(planCameraPasses(effects({ ssr }), false, null, false, null, 0, 0, false, false, true).key).not.toBe(base.key);
  });
});

describe("the HDRP-gap passes' slots (ADR 0785 §8)", () => {
  const ssr = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
  const mb = { intensity: 1, samples: 32 };
  const withFeatures = (e: PostEffects | null, f: FeatureRequest | null, o: { decals?: boolean; upscale?: boolean } = {}) =>
    planCameraPasses(e, false, null, false, null, 0, 0, false, !!o.decals, false, o.upscale ? { mode: "quality", dynamic: false } : null, f);

  it("change nothing when no feature is asked for: the passes and the key are as before", () => {
    for (const e of [null, effects({ ssr, bloom, antialias: "taa", motionBlur: mb })]) {
      const before = planCameraPasses(e);
      for (const f of [null, {}, { planar: null, dbuffer: null, lensFlares: false, sslf: false, panini: false }, { planar: { views: 0, scale: 0.5, msaa: true } }]) {
        const p = withFeatures(e, f);
        expect(p.passes).toEqual(before.passes);
        expect(p.key).toBe(before.key);
        expect(p.planar).toBeNull();
        expect(p.dbuffer).toBeNull();
      }
    }
  });

  it("draw the planar views before the passes that light the image, each with the mirrored view's own plan; the key holds count, size and MSAA", () => {
    const p = withFeatures(effects({ ssr }), { planar: { views: 2, scale: 0.5, msaa: true } });
    expect(p.passes.slice(0, 4)).toEqual(["clear", "geometry", "planar", "render"]);
    expect(withFeatures(null, { planar: { views: 1, scale: 1, msaa: false }, dbuffer: { tint: false } }).passes.slice(0, 5)).toEqual(["clear", "geometry", "dbuffer", "decalResolve", "planar"]);
    expect(withFeatures(null, { planar: { views: 1, scale: 1, msaa: false } }).passes).toEqual(["clear", "planar", "render", "finish"]);
    expect(p.planar).toMatchObject({ views: 2, scale: 0.5 });
    expect(p.planar!.view).toEqual(planPlanarView({ msaa: true }));
    expect(p.key).toContain("planar(2@0.5,msaa)");
    expect(withFeatures(effects({ ssr }), { planar: { views: 1, scale: 0.5, msaa: true } }).key).not.toBe(p.key);
    expect(withFeatures(effects({ ssr }), { planar: { views: 2, scale: 0.25, msaa: true } }).key).not.toBe(p.key);
    expect(withFeatures(effects({ ssr }), { planar: { views: 2, scale: 0.5, msaa: false } }).key).not.toBe(p.key);
  });

  it("plan a mirrored view as one unsplit render pass: no geometry pass, screen-space pass, upscaler or post", () => {
    const v = planPlanarView({ msaa: false });
    expect(v.passes).toEqual(["clear", "render"]);
    expect(v).toMatchObject({ geometry: null, multisample: false, aoRatio: null, ssrRatio: null, ssgi: null, split: false, decals: false, upscale: null, planar: null, dbuffer: null });
    expect(planPlanarView({ msaa: true }).multisample).toBe(true);
    expect(v.key.startsWith("mirror:")).toBe(true);
    expect(v.key).not.toBe(planCameraPasses(null).key);
  });

  it("name the passes that draw meshes and their targets apart from the rest: what the warm-up follows (ADR 0816 §6)", () => {
    const plain = meshPassesKey(withFeatures(null, null));
    // Post effects that draw no mesh and need no target from one change nothing a mesh compiles for.
    expect(meshPassesKey(withFeatures(effects({ bloom, vignette: { darkness: 0.4, offset: 0.5 } }), null))).toBe(plain);
    // The DBuffer's geometry pass with normals, the DBuffer's own draws, and a subsurface render pass with two targets do.
    const decals = meshPassesKey(withFeatures(null, { dbuffer: { tint: false } }));
    expect(decals).not.toBe(plain);
    expect(decals).toContain("geometry(depth,normals)");
    expect(meshPassesKey(withFeatures(effects({ ambientOcclusion: ao() }), { dbuffer: { tint: false } }))).not.toBe(decals); // no MSAA with AO
    const skin = planCameraPasses(null, false, null, false, null, 0, 8);
    expect(meshPassesKey(skin)).not.toBe(plain);
    expect(meshPassesKey(planCameraPasses(null, false, null, false, null, 0, 16))).toBe(meshPassesKey(skin)); // a sample count is the blur's
  });

  it("put the DBuffer and its resolve right after the geometry pass, which it forces with normals (the flags' alpha)", () => {
    const p = withFeatures(null, { dbuffer: { tint: true } });
    expect(p.passes).toEqual(["clear", "geometry", "dbuffer", "decalResolve", "render", "finish"]);
    expect(p.geometry?.normals).toBe(true);
    expect(p.dbuffer).toEqual({ tint: true });
    expect(p.key).toContain("dbuffer(tint)");
    expect(withFeatures(null, { dbuffer: { tint: false } }).key).not.toBe(p.key);
    const contact = planCameraPasses(effects({ ssr }), false, null, false, null, 2, 0, false, false, false, null, { dbuffer: { tint: false } });
    expect(contact.passes.slice(0, 5)).toEqual(["clear", "geometry", "dbuffer", "decalResolve", "contactShadows"]);
  });

  it("turn the decal pass after a split render pass into the emissive decals' pass with the DBuffer", () => {
    expect(withFeatures(effects({ ssr }), { dbuffer: { tint: true } }, { decals: true }).passes).toContain("decalEmissive");
    expect(withFeatures(effects({ ssr }), { dbuffer: { tint: true } }, { decals: true }).passes).not.toContain("decals");
    expect(withFeatures(effects({ ssr }), null, { decals: true }).passes).toContain("decals");
  });

  it("run the flares' occlusion after the half-res composite and before the upscaler, and draw them after Panini, before bloom", () => {
    const p = withFeatures(effects({ antialias: "taa", motionBlur: mb, bloom }), { lensFlares: true, panini: true, sslf: true }, { upscale: true });
    const at = (k: string) => p.passes.indexOf(k as never);
    expect(at("lensFlareOcclusion")).toBeGreaterThan(at("sceneColor"));
    expect(at("lensFlareOcclusion")).toBeLessThan(at("reactive"));
    expect(p.passes.slice(at("motionBlur"))).toEqual(["motionBlur", "panini", "lensFlare", "bloom", "sslf", "finish"]);
  });

  it("force the geometry pass for the flares' depth, and plan SSLF only with bloom", () => {
    const p = withFeatures(null, { lensFlares: true });
    expect(p.passes).toEqual(["clear", "geometry", "render", "lensFlareOcclusion", "lensFlare", "finish"]);
    expect(withFeatures(effects({}), { sslf: true }).passes).not.toContain("sslf");
    expect(withFeatures(effects({ bloom }), { sslf: true }).passes).toEqual(["clear", "render", "bloom", "sslf", "finish"]);
    expect(withFeatures(effects({}), { panini: true }).passes).toEqual(["clear", "render", "panini", "finish"]);
  });

  it("ask an upscaling camera's geometry pass for the materials' reactive in its linear motion target (ADR 0780 §1.4)", () => {
    const up = withFeatures(effects({ antialias: "taa" }), null, { upscale: true });
    expect(up.geometry).toMatchObject({ velocity: true, reactive: true });
    expect(up.key).toContain("velocity+reactive");
    const taa = planCameraPasses(effects({ antialias: "taa" }));
    expect(taa.geometry).toMatchObject({ velocity: true, reactive: false });
    expect(taa.key).not.toContain("reactive)");
  });
});

describe("the many-lights pass (ADR 0783 §1, T17)", () => {
  const taa = effects({ antialias: "taa" });
  const plan = (e: PostEffects | null, manyLights: FeatureRequest["manyLights"], o: { dbuffer?: boolean; upscale?: boolean; contact?: number } = {}) =>
    planCameraPasses(e, false, null, false, null, o.contact ?? 0, 0, false, false, false, o.upscale ? { mode: "quality", dynamic: false } : null, { manyLights, dbuffer: o.dbuffer ? { tint: false } : null });

  it("runs after the geometry pass, which it forces with normals, reflectivity and motion, before the render pass", () => {
    for (const quality of ["low", "medium", "high"] as const) {
      const p = plan(taa, { quality, rg11b10: false });
      expect(p.passes.slice(0, 4)).toEqual(["clear", "geometry", "manyLights", "render"]);
      expect(p.geometry).toMatchObject({ normals: true, reflectivity: true, velocity: true });
      expect(p.manyLights).toEqual({ quality, rg11b10: false });
    }
  });
  it("runs after the DBuffer's resolve, whose patched targets it reads, and before contact shadows", () => {
    expect(plan(taa, { quality: "medium", rg11b10: true }, { dbuffer: true, contact: 2 }).passes.slice(0, 6)).toEqual(["clear", "geometry", "dbuffer", "decalResolve", "manyLights", "contactShadows"]);
  });
  it("needs TAA: without it the camera keeps the clustered loop", () => {
    for (const e of [null, effects({ antialias: "fxaa" }), effects({ antialias: "off" })]) {
      const p = plan(e, { quality: "high", rg11b10: false });
      expect(p.manyLights).toBeNull();
      expect(p.passes).not.toContain("manyLights");
      expect(p.key).toBe(planCameraPasses(e).key);
    }
  });
  it("is off (no pass, the key as before) when its task asks for none", () => {
    for (const m of [null, undefined]) {
      const p = plan(taa, m, { upscale: true });
      expect(p.passes).toEqual(planCameraPasses(taa, false, null, false, null, 0, 0, false, false, false, { mode: "quality", dynamic: false }).passes);
      expect(p.key).toBe(planCameraPasses(taa, false, null, false, null, 0, 0, false, false, false, { mode: "quality", dynamic: false }).key);
    }
  });
  it("keys on its quality and texture format: every quality builds its own graph", () => {
    const keys = new Set(["low", "medium", "high"].map((quality) => plan(taa, { quality: quality as "low", rg11b10: false }).key));
    expect(keys.size).toBe(3);
    expect(plan(taa, { quality: "low", rg11b10: false }).key).toContain("manyLights(low)");
    expect(plan(taa, { quality: "low", rg11b10: true }).key).toContain("manyLights(low,rg11b10)");
    expect(keys.has(plan(taa, null).key)).toBe(false);
  });
  it("runs before an upscaling camera's passes, which it doesn't change", () => {
    const p = plan(taa, { quality: "medium", rg11b10: false }, { upscale: true });
    expect(p.passes).toContain("upscale");
    expect(p.passes.indexOf("manyLights")).toBeLessThan(p.passes.indexOf("render"));
  });
});

describe("dynamic GI's passes (ADR 0784 §8, T40)", () => {
  const taa = effects({ antialias: "taa" });
  const plan = (e: PostEffects | null, gi: FeatureRequest["gi"], manyLights: FeatureRequest["manyLights"] = null) =>
    planCameraPasses(e, false, null, false, null, 0, 0, false, false, false, null, { gi, manyLights });

  it("gathers after the many-lights pass and before the render pass, forcing normals, reflectivity, motion and the opaque copy", () => {
    const p = plan(taa, { gather: "screenProbes", reflections: "off" }, { quality: "medium", rg11b10: false });
    expect(p.passes.slice(0, 5)).toEqual(["clear", "geometry", "manyLights", "gi", "render"]);
    expect(p.passes).not.toContain("giReflections");
    expect(p.geometry).toMatchObject({ normals: true, reflectivity: true, velocity: true });
    expect(p.split).toBe(true);
    expect(p.passes).toContain("sceneColor");
    expect(p.gi).toEqual({ gather: "screenProbes", reflections: "off" });
    const r = plan(taa, { gather: "adaptiveProbes", reflections: "quarter" });
    expect(r.passes.slice(0, 5)).toEqual(["clear", "geometry", "gi", "giReflections", "render"]);
  });
  it("changes what meshes draw with when it starts: its arrival is a change of the mesh passes (ADR 0820)", () => {
    // The same camera and effects, before and after the scene's GI came up: every lit material compiles it in then, and
    // the scene's lightmaps turn off, though the geometry pass's targets are the same (SSGI and SSR asked for them).
    const e = effects({ antialias: "taa", ssgi: { intensity: 1, radius: 5, quality: "low" }, ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" } });
    expect(meshPassesKey(plan(e, { gather: "screenProbes", reflections: "off" }))).not.toBe(meshPassesKey(plan(e, null)));
  });
  it("takes SSGI's place, and SSR's with traced reflections", () => {
    const e = effects({ antialias: "taa", ssgi: { intensity: 1, radius: 5, quality: "low" }, ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" } });
    const gather = plan(e, { gather: "screenProbes", reflections: "off" });
    expect(gather.passes).not.toContain("ssgi");
    expect(gather.ssgi).toBeNull();
    expect(gather.passes).toContain("ssr");
    const traced = plan(e, { gather: "screenProbes", reflections: "full" });
    expect(traced.passes).not.toContain("ssr");
    expect(traced.ssrRatio).toBeNull();
  });
  it("needs TAA, and is off (the key as before) when its task asks for none", () => {
    for (const e of [null, effects({ antialias: "fxaa" })]) {
      const p = plan(e, { gather: "screenProbes", reflections: "full" });
      expect(p.gi).toBeNull();
      expect(p.key).toBe(planCameraPasses(e).key);
    }
    expect(plan(taa, null).key).toBe(planCameraPasses(taa).key);
  });
  it("keys on the gather's mode and the reflections' rate", () => {
    const keys = new Set([
      plan(taa, { gather: "screenProbes", reflections: "off" }).key,
      plan(taa, { gather: "adaptiveProbes", reflections: "off" }).key,
      plan(taa, { gather: "adaptiveProbes", reflections: "quarter" }).key,
      plan(taa, { gather: "adaptiveProbes", reflections: "full" }).key,
      plan(taa, null).key,
    ]);
    expect(keys.size).toBe(5);
    expect(plan(taa, { gather: "adaptiveProbes", reflections: "quarter" }).key).toContain("gi(adaptiveProbes) giReflections(quarter)");
  });
});

describe("a view slot's planned passes (ADR 0821: a camera cut changes no pass)", () => {
  const blur = { intensity: 0.5, samples: 16 };
  const auto = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };
  const set = (over: Partial<PlannedPasses> = {}): PlannedPasses => ({ ...noPlannedPasses(), ...over });
  const slot = (e: PostEffects | null, planned: PlannedPasses | null, o: { upscale?: boolean; features?: FeatureRequest | null } = {}) =>
    planCameraPasses(e, false, null, false, null, 0, 0, false, false, false, o.upscale ? { mode: "quality", dynamic: false } : null, o.features ?? null, planned);

  it("are in the plan when any camera of the slot has them, whichever camera draws: a cut keeps the key and the mesh passes", () => {
    const shots = set({ depthOfField: true, bloom: true, autoExposure: true });
    const wide = slot(effects({ antialias: "taa" }), shots); // the camera without them
    const close = slot(effects({ antialias: "taa", depthOfField: dof, bloom, autoExposure: auto }), shots);
    expect(wide.passes).toEqual(["clear", "geometry", "render", "taa", "exposure", "dof", "bloom", "finish"]);
    expect(wide.passes).toEqual(close.passes);
    expect(wide.key).toBe(close.key);
    expect(meshPassesKey(wide)).toBe(meshPassesKey(close));
    // A camera with no effects at all (no composer) in the same slot.
    const msaa = set({ depthOfField: true, chromaticAberration: true });
    expect(slot(null, msaa).key).toBe(slot(effects({ depthOfField: dof, chromaticAberration: { amount: 0.002 } }), msaa).key);
    expect(slot(null, msaa).passes).toEqual(["clear", "geometry", "render", "dof", "ca", "finish"]);
  });

  it("decide what the mesh passes write with them: the geometry pass, the blur's motion target, the upscaler's guides", () => {
    const shots = set({ motionBlur: true });
    const still = slot(effects({ antialias: "taa" }), shots, { upscale: true });
    const moving = slot(effects({ antialias: "taa", motionBlur: blur }), shots, { upscale: true });
    expect(still.geometry).toEqual(moving.geometry);
    expect(still.geometry?.blurVelocity).toBe(true);
    expect(still.upscale?.guides).toBe(true);
    expect(still.key).toBe(moving.key);
    expect(meshPassesKey(still)).toBe(meshPassesKey(moving));
    // Depth of field alone forces the geometry pass and the guides for a camera without it.
    const focus = slot(effects({ antialias: "taa" }), set({ depthOfField: true }), { upscale: true });
    expect(focus.upscale?.guides).toBe(true);
    expect(slot(null, set({ depthOfField: true })).geometry).not.toBeNull();
  });

  it("plan the screen-space lens flare with the slot's bloom", () => {
    const shots = set({ bloom: true, sslf: true });
    const without = slot(effects(), shots);
    expect(without.passes).toEqual(["clear", "render", "bloom", "sslf", "finish"]);
    expect(without.key).toBe(slot(effects({ bloom }), shots, { features: { sslf: true } }).key);
    expect(slot(effects(), set({ sslf: true })).passes).not.toContain("sslf"); // never without bloom
  });

  it("never lack a pass the drawing camera has, and without a set are the camera's own (as before)", () => {
    expect(slot(effects({ bloom, depthOfField: dof }), set({ bloom: true })).passes).toEqual(["clear", "geometry", "render", "dof", "bloom", "finish"]);
    for (const e of [null, effects(), effects({ antialias: "taa", bloom, depthOfField: dof, motionBlur: blur, chromaticAberration: { amount: 0.002 }, autoExposure: auto })]) {
      expect(slot(e, null).key).toBe(planCameraPasses(e).key);
      expect(slot(e, set()).key).toBe(planCameraPasses(e).key);
    }
  });

  it("hold ambient occlusion for a camera without it: the same key, normals and render target, at the tier's quality", () => {
    const shots = set({ ambientOcclusion: "medium" });
    const plain = slot(effects(), shots);
    const occluded = slot(effects({ ambientOcclusion: ao("medium") }), shots);
    expect(plain.passes).toEqual(["clear", "geometry", "render", "ao", "finish"]);
    expect(plain.key).toBe(occluded.key);
    expect(meshPassesKey(plain)).toBe(meshPassesKey(occluded));
    expect(plain.geometry).toEqual(occluded.geometry);
    expect(plain.geometry?.normals).toBe(true);
    expect(plain.aoRatio).toBe(0.5);
    expect(plain.multisample).toBe(false); // as the camera with it draws: never another sample count at a cut
    expect(slot(null, shots).key).toBe(plain.key); // a camera with no effects at all
  });

  it("hold screen-space GI and reflections for a camera without them: split, with the geometry targets they read", () => {
    const reflections = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
    const bounce = { intensity: 1, radius: 5, quality: "low" as const };
    const shots = set({ ssr: "medium", ssgi: "low" });
    const plain = slot(effects(), shots);
    const lit = slot(effects({ ssr: reflections, ssgi: bounce }), shots);
    expect(plain.passes).toEqual(["clear", "geometry", "render", "ssgi", "ssr", "finish"]);
    expect(plain.key).toBe(lit.key);
    expect(meshPassesKey(plain)).toBe(meshPassesKey(lit));
    expect(plain.split).toBe(true);
    expect(plain.geometry).toEqual(lit.geometry);
    expect(plain.geometry).toMatchObject({ normals: true, velocity: true, reflectivity: true, albedo: true });
    expect(plain.ssrRatio).toBe(lit.ssrRatio);
    expect(plain.ssgi).toEqual(lit.ssgi);
    // One of the two only: reflections read normals and reflectivity, GI normals, albedo and motion.
    expect(slot(effects(), set({ ssr: "medium" })).geometry).toMatchObject({ normals: true, velocity: false, reflectivity: true, albedo: false });
    expect(slot(effects(), set({ ssgi: "low" })).geometry).toMatchObject({ normals: true, velocity: true, reflectivity: false, albedo: true });
    expect(slot(effects({ ssr: reflections }), shots).key).toBe(lit.key);
  });

  it("leave them out where dynamic GI replaces them, as for a camera of its own", () => {
    const shots = set({ ssr: "medium", ssgi: "low" });
    const traced = slot(effects({ antialias: "taa" }), shots, { features: { gi: { gather: "adaptiveProbes", reflections: "quarter" } } });
    expect(traced.passes).not.toContain("ssgi");
    expect(traced.passes).not.toContain("ssr");
    const gathered = slot(effects({ antialias: "taa" }), shots, { features: { gi: { gather: "adaptiveProbes", reflections: "off" } } });
    expect(gathered.passes).not.toContain("ssgi");
    expect(gathered.passes).toContain("ssr"); // GI's gather without traced reflections keeps screen-space reflections
  });

  it("leave the anti-aliasing mode to the camera: another mode is another graph", () => {
    const shots = set({ bloom: true, ambientOcclusion: "medium", ssr: "medium" });
    expect(slot(effects({ antialias: "taa" }), shots).key).not.toBe(slot(effects({ antialias: "smaa" }), shots).key);
    expect(slot(effects({ antialias: "off" }), shots).key).not.toBe(slot(effects({ antialias: "smaa" }), shots).key);
  });
});
