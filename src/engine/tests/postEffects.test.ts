import { describe, expect, it } from "vitest";
import { defaultGraphics } from "../core/graphics";
import { addPlannedPasses, clearPlannedPasses, DEFAULT_SHARPENING, noPlannedPasses, resolvePostEffects, resolveUpscale, type PostSettings } from "../render/postEffects";

// Which post-processing runs for a camera (ADR 0051): the PostProcessing component's values filtered
// by the active quality tier.

const settings = (overrides: Partial<PostSettings> = {}): PostSettings => ({
  enabled: true,
  toneMapping: "agx",
  exposure: 1,
  bloom: false,
  bloomIntensity: 1,
  bloomThreshold: 0.9,
  bloomRadius: 0.85,
  ambientOcclusion: false,
  aoIntensity: 2,
  aoRadius: 1,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  hue: 0,
  lut: "",
  lutIntensity: 1,
  vignette: false,
  vignetteDarkness: 0.5,
  vignetteOffset: 0.5,
  depthOfField: false,
  focusDistance: 10,
  focusRange: 5,
  bokehScale: 2,
  chromaticAberration: false,
  chromaticAberrationAmount: 0.002,
  motionBlur: false,
  motionBlurIntensity: 0.5,
  motionBlurSamples: 16,
  screenSpaceReflections: false,
  ssrIntensity: 1,
  ssrMaxDistance: 50,
  ssrThickness: 0.5,
  screenSpaceGI: false,
  ssgiIntensity: 1,
  ssgiRadius: 5,
  ...overrides,
});

const [low, medium, high] = defaultGraphics().tiers;
// High with MSAA: nothing needs the composer unless the camera asks for an effect (TAA does, ADR 0685).
const highMsaa = { ...high!, antialias: "msaa" as const };

describe("resolvePostEffects without a component", () => {
  it("runs no composer on Low and on High with MSAA, with no tone mapping", () => {
    for (const tier of [low, highMsaa]) {
      const r = resolvePostEffects(null, tier);
      expect(r.composer).toBeNull();
      expect(r.toneMapping).toBe("none");
      expect(r.exposure).toBe(1);
    }
  });

  it("keeps the composer on Medium for SMAA, with no effects and no tone mapping", () => {
    const r = resolvePostEffects(null, medium);
    expect(r.composer).not.toBeNull();
    expect(r.composer!.bloom).toBeNull();
    expect(r.composer!.ambientOcclusion).toBeNull();
    expect(r.composer!.colorGrading).toBeNull();
    expect(r.composer!.vignette).toBeNull();
    expect(r.composer!.depthOfField).toBeNull();
    expect(r.composer!.chromaticAberration).toBeNull();
    expect(r.composer!.toneMapping).toBe("none");
    expect(r.toneMapping).toBe("none");
  });
});

describe("resolvePostEffects with only tone mapping", () => {
  it("renders directly on High with MSAA, keeping the component's tone mapping", () => {
    const r = resolvePostEffects(settings(), highMsaa);
    expect(r.composer).toBeNull();
    expect(r.toneMapping).toBe("agx");
  });

  it("keeps the composer on Medium for SMAA, with every effect null", () => {
    const r = resolvePostEffects(settings(), medium);
    expect(r.composer).not.toBeNull();
    expect(r.composer!.bloom).toBeNull();
    expect(r.composer!.ambientOcclusion).toBeNull();
    expect(r.composer!.colorGrading).toBeNull();
    expect(r.composer!.vignette).toBeNull();
    expect(r.composer!.depthOfField).toBeNull();
    expect(r.composer!.chromaticAberration).toBeNull();
    expect(r.toneMapping).toBe("agx");
  });
});

describe("resolvePostEffects effects by tier", () => {
  const requested = { bloom: true, ambientOcclusion: true, vignette: true, depthOfField: true };

  it("runs bloom, ambient occlusion, vignette and depth of field on High", () => {
    const r = resolvePostEffects(settings(requested), high);
    expect(r.composer).not.toBeNull();
    expect(r.composer!.bloom).not.toBeNull();
    expect(r.composer!.ambientOcclusion).not.toBeNull();
    expect(r.composer!.ambientOcclusion!.quality).toBe(high.ambientOcclusion);
    expect(r.composer!.vignette).not.toBeNull();
    expect(r.composer!.depthOfField).not.toBeNull();
  });

  it("runs bloom and vignette but not ambient occlusion or depth of field on Medium", () => {
    const r = resolvePostEffects(settings(requested), medium);
    expect(r.composer).not.toBeNull();
    expect(r.composer!.bloom).not.toBeNull();
    expect(r.composer!.vignette).not.toBeNull();
    expect(r.composer!.ambientOcclusion).toBeNull();
    expect(r.composer!.depthOfField).toBeNull();
  });

  it("turns every effect off on Low, keeping tone mapping and exposure", () => {
    const r = resolvePostEffects(settings({ ...requested, contrast: 0.3, exposure: 1.5 }), low);
    expect(r.composer).toBeNull();
    expect(r.toneMapping).toBe("agx");
    expect(r.exposure).toBe(1.5);
  });
});

describe("resolvePostEffects enabled flag", () => {
  it("treats enabled false like no component", () => {
    const disabled = resolvePostEffects(settings({ enabled: false, exposure: 2, bloom: true, vignette: true }), high);
    expect(disabled).toEqual(resolvePostEffects(null, high));
    expect(disabled.toneMapping).toBe("none");
    expect(disabled.exposure).toBe(1);
  });
});

describe("resolvePostEffects colour grading", () => {
  it("is null when brightness, contrast, saturation and hue are all 0", () => {
    const r = resolvePostEffects(settings(), highMsaa);
    expect(r.composer).toBeNull();
    const withComposer = resolvePostEffects(settings({ vignette: true }), high);
    expect(withComposer.composer!.colorGrading).toBeNull();
  });

  it.each(["brightness", "contrast", "saturation", "hue", "temperature", "tint"] as const)("is present when %s is non-zero", (key) => {
    const r = resolvePostEffects(settings({ [key]: 0.25 }), high);
    expect(r.composer).not.toBeNull();
    const at = (k: string) => (k === key ? 0.25 : 0);
    expect(r.composer!.colorGrading).toEqual({ brightness: at("brightness"), contrast: at("contrast"), saturation: at("saturation"), hue: at("hue"), temperature: at("temperature"), tint: at("tint") });
  });

  it("reads a white balance missing from older settings, or not finite, as neutral (ADR 0722)", () => {
    const r = resolvePostEffects(settings({ contrast: 0.1, temperature: undefined, tint: NaN }), high);
    expect(r.composer!.colorGrading).toMatchObject({ temperature: 0, tint: 0 });
    expect(resolvePostEffects(settings({ tint: NaN }), highMsaa).composer).toBeNull();
  });
});

describe("resolvePostEffects exposure", () => {
  it("passes exposure 2 through in the composer and the direct result", () => {
    const composed = resolvePostEffects(settings({ exposure: 2, bloom: true }), high);
    expect(composed.exposure).toBe(2);
    expect(composed.composer!.exposure).toBe(2);
    const direct = resolvePostEffects(settings({ exposure: 2 }), high);
    expect(direct.exposure).toBe(2);
  });

  it("never hands the tone mapper a negative or non-finite exposure (black at worst, not NaN)", () => {
    const negative = resolvePostEffects(settings({ exposure: -1, bloom: true }), high);
    expect(negative.exposure).toBe(0);
    expect(negative.composer!.exposure).toBe(0);
    expect(resolvePostEffects(settings({ exposure: NaN }), high).exposure).toBe(1);
    expect(resolvePostEffects(settings({ exposure: Infinity }), high).exposure).toBe(1);
  });
});

describe("colour lookup tables (ADR 0111)", () => {
  const tiers = defaultGraphics().tiers;
  const [low, , high] = tiers;
  const base = (over: Partial<PostSettings>): PostSettings => ({
    enabled: true, toneMapping: "agx", exposure: 1, bloom: false, bloomIntensity: 1, bloomThreshold: 0.9, bloomRadius: 0.85, ambientOcclusion: false, aoIntensity: 2, aoRadius: 1,
    brightness: 0, contrast: 0, saturation: 0, hue: 0, lut: "", lutIntensity: 1, vignette: false, vignetteDarkness: 0.5, vignetteOffset: 0.5, depthOfField: false, focusDistance: 10, focusRange: 5, bokehScale: 2,
    chromaticAberration: false, chromaticAberrationAmount: 0.002, motionBlur: false, motionBlurIntensity: 0.5, motionBlurSamples: 16, screenSpaceReflections: false, ssrIntensity: 1, ssrMaxDistance: 50, ssrThickness: 0.5, screenSpaceGI: false, ssgiIntensity: 1, ssgiRadius: 5, ...over,
  });

  it("run when the camera names one and the tier allows post-processing, capped at full strength", () => {
    expect(resolvePostEffects(base({ lut: "grades/warm.cube", lutIntensity: 2 }), high).composer?.lut).toEqual({ path: "grades/warm.cube", intensity: 1 });
    expect(resolvePostEffects(base({ lut: "grades/warm.cube" }), low).composer).toBeNull();
    expect(resolvePostEffects(base({ lut: "grades/warm.cube", lutIntensity: 0 }), high).composer?.lut ?? null).toBeNull();
    expect(resolvePostEffects(base({}), high).composer?.lut ?? null).toBeNull();
  });
});

describe("temporal anti-aliasing and motion blur (ADR 0685)", () => {
  it("runs the composer for TAA with or without a component, like FXAA, even on a tier without post-processing", () => {
    expect(high!.antialias).toBe("taa");
    expect(resolvePostEffects(null, high!).composer?.antialias).toBe("taa");
    expect(resolvePostEffects(settings(), high!).composer?.antialias).toBe("taa");
    const noPost = { ...high!, postProcessing: false };
    const r = resolvePostEffects(settings({ bloom: true, motionBlur: true }), noPost);
    expect(r.composer?.antialias).toBe("taa");
    expect(r.composer?.bloom).toBeNull();
    expect(r.composer?.motionBlur).toBeNull();
  });

  it("gives an orthographic camera SMAA where the tier says TAA (a flat picture only blurs under jitter)", () => {
    expect(resolvePostEffects(null, high!, true).composer?.antialias).toBe("smaa");
    expect(resolvePostEffects(settings(), high!, true).composer?.antialias).toBe("smaa");
    const msaa = { ...high!, antialias: "msaa" as const };
    expect(resolvePostEffects(settings(), msaa, true).composer?.antialias ?? "msaa").toBe("msaa");
  });

  it("runs motion blur only when the camera asks, the tier allows it and post-processing is on", () => {
    expect(resolvePostEffects(settings({ motionBlur: true }), high!).composer?.motionBlur).toEqual({ intensity: 0.5, samples: 16 });
    expect(resolvePostEffects(settings(), high!).composer?.motionBlur).toBeNull();
    expect(resolvePostEffects(settings({ motionBlur: true }), medium!).composer?.motionBlur ?? null).toBeNull(); // Medium's tier: off
    expect(resolvePostEffects(settings({ motionBlur: true }), { ...highMsaa, motionBlur: false }).composer).toBeNull();
    // Motion blur alone is an effect: it brings the composer on a tier that otherwise draws directly.
    expect(resolvePostEffects(settings({ motionBlur: true }), highMsaa).composer?.motionBlur).not.toBeNull();
  });

  it("keeps motion blur's values in range: intensity at most 1 (0 is off), samples a whole number from 2 to 64", () => {
    const blur = (over: Partial<PostSettings>) => resolvePostEffects(settings({ motionBlur: true, ...over }), high!).composer?.motionBlur ?? null;
    expect(blur({ motionBlurIntensity: 3 })?.intensity).toBe(1);
    expect(blur({ motionBlurIntensity: 0 })).toBeNull();
    expect(blur({ motionBlurSamples: 200 })?.samples).toBe(64);
    expect(blur({ motionBlurSamples: 0 })?.samples).toBe(2);
    expect(blur({ motionBlurSamples: 7.6 })?.samples).toBe(8);
    expect(blur({ motionBlurSamples: NaN })?.samples).toBe(16);
  });
});

describe("screen-space reflections and GI (ADR 0687)", () => {
  const [lowTier, mediumTier, highTier, ultraTier] = defaultGraphics().tiers;
  const both = (over: Partial<PostSettings> = {}) => settings({ screenSpaceReflections: true, screenSpaceGI: true, ...over });

  it("follow the tier's quality when the camera asks and post-processing is on", () => {
    expect(resolvePostEffects(both(), lowTier!).composer).toBeNull(); // Low: no post-processing, both off
    expect(resolvePostEffects(both(), mediumTier!).composer?.ssr).toEqual({ intensity: 1, maxDistance: 50, thickness: 0.5, quality: "low" });
    expect(resolvePostEffects(both(), mediumTier!).composer?.ssgi).toBeNull(); // Medium's SSGI: off
    expect(resolvePostEffects(both(), highTier!).composer?.ssr?.quality).toBe("medium");
    expect(resolvePostEffects(both(), highTier!).composer?.ssgi).toEqual({ intensity: 1, radius: 5, quality: "low" });
    expect(resolvePostEffects(both(), ultraTier!).composer?.ssr?.quality).toBe("high");
    expect(resolvePostEffects(both(), ultraTier!).composer?.ssgi?.quality).toBe("medium");
  });

  it("are off when the tier's quality is off, post-processing is off, the component is disabled or doesn't ask", () => {
    const off = resolvePostEffects(both(), { ...highTier!, ssr: "off", ssgi: "off" }).composer;
    expect(off?.ssr).toBeNull();
    expect(off?.ssgi).toBeNull();
    const noPost = resolvePostEffects(both(), { ...highTier!, postProcessing: false }).composer;
    expect(noPost?.ssr).toBeNull();
    expect(noPost?.ssgi).toBeNull();
    expect(resolvePostEffects(both({ enabled: false }), highMsaa).composer).toBeNull();
    expect(resolvePostEffects(settings(), highTier!).composer?.ssr).toBeNull();
    expect(resolvePostEffects(both({ ssrIntensity: 0, ssgiIntensity: 0 }), highMsaa).composer).toBeNull();
  });

  it("bring the composer on their own, and keep their distances positive", () => {
    expect(resolvePostEffects(settings({ screenSpaceReflections: true }), highMsaa).composer?.ssr).not.toBeNull();
    expect(resolvePostEffects(settings({ screenSpaceGI: true }), highMsaa).composer?.ssgi).not.toBeNull();
    const bad = resolvePostEffects(both({ ssrMaxDistance: -1, ssrThickness: NaN, ssgiRadius: 0 }), highTier!).composer;
    expect(bad?.ssr).toMatchObject({ maxDistance: 50, thickness: 0.5 });
    expect(bad?.ssgi?.radius).toBe(5);
  });
});

describe("exposure modes (ADR 0686)", () => {
  const [lowTier, , highTier] = defaultGraphics().tiers;

  it("keeps manual mode, the default, as it was: exposure multiplies, with no automatic exposure", () => {
    const r = resolvePostEffects(settings({ exposure: 1.5, bloom: true }), highTier!);
    expect(r.exposure).toBe(1.5);
    expect(r.composer?.exposure).toBe(1.5);
    expect(r.composer?.autoExposure ?? null).toBeNull();
    expect(resolvePostEffects(settings({ exposureMode: "manual", exposure: 1.5 }), highTier!).exposure).toBe(1.5);
  });

  it("exposes like a camera in physical mode, plus the compensation", () => {
    const sunny16 = 1 / (1.2 * 25600);
    const r = resolvePostEffects(settings({ exposureMode: "physical", exposure: 5, aperture: 16, shutterSpeed: 0.01, iso: 100 }), highTier!);
    expect(r.exposure).toBeCloseTo(sunny16, 10);
    expect(resolvePostEffects(settings({ exposureMode: "physical", aperture: 16, shutterSpeed: 0.01, iso: 100, exposureCompensation: 1 }), highTier!).exposure).toBeCloseTo(2 * sunny16, 10);
    expect(resolvePostEffects(settings({ exposureMode: "physical", aperture: 8, shutterSpeed: 0.01, iso: 100 }), highTier!).exposure).toBeCloseTo(4 * sunny16, 10);
  });

  it("asks for automatic exposure on every tier (the composer runs for it), its exposure the compensation alone", () => {
    for (const tier of [lowTier!, highTier!]) {
      const r = resolvePostEffects(settings({ exposureMode: "automatic", exposureCompensation: -1 }), tier);
      expect(r.composer?.autoExposure).toEqual({ minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" });
      expect(r.exposure).toBe(0.5);
      expect(r.composer?.exposure).toBe(0.5);
    }
  });

  it("makes automatic settings valid: a range at least a stop wide, percentiles in order within 0–100, speeds not negative", () => {
    const a = resolvePostEffects(
      settings({ exposureMode: "automatic", autoExposureMin: 5, autoExposureMax: 5, autoExposureLowPercent: 120, autoExposureHighPercent: -3, adaptationSpeedUp: -2, adaptationSpeedDown: NaN }),
      highTier!,
    ).composer!.autoExposure!;
    expect(a).toEqual({ minEv: 5, maxEv: 6, lowPercent: 0, highPercent: 100, speedUp: 0, speedDown: 1, metering: "centerWeighted" });
  });

  it("meters centre-weighted by default, as HDRP, or every pixel the same with average (ADR 0722)", () => {
    const metering = (m?: "average" | "centerWeighted") => resolvePostEffects(settings({ exposureMode: "automatic", autoExposureMetering: m }), highTier!).composer!.autoExposure!.metering;
    expect(metering()).toBe("centerWeighted");
    expect(metering("centerWeighted")).toBe("centerWeighted");
    expect(metering("average")).toBe("average");
  });

  it("reads exposure 1 and no automatic exposure while the component is off", () => {
    const r = resolvePostEffects(settings({ enabled: false, exposureMode: "automatic" }), highTier!);
    expect(r.exposure).toBe(1);
    expect(r.composer?.autoExposure ?? null).toBeNull();
  });
});

describe("temporal upscaling's request and sharpening (ADR 0780 §1.7)", () => {
  const camera = { sceneView: false, renderTexture: false, composited: false };
  const taa = resolvePostEffects(null, high!).composer;

  it("asks for the tier's mode and dynamic resolution, or the player's mode, for a TAA camera", () => {
    expect(resolveUpscale(taa, { ...high!, upscaling: "quality", dynamicResolution: true }, null, camera)).toEqual({ mode: "quality", dynamic: true });
    expect(resolveUpscale(taa, { ...high!, upscaling: "quality", dynamicResolution: false }, "performance", camera)).toEqual({ mode: "performance", dynamic: false });
    // The same request object every frame: nothing allocated.
    expect(resolveUpscale(taa, high!, "balanced", camera)).toBe(resolveUpscale(taa, high!, "balanced", camera));
  });

  it("asks nothing without TAA or for a camera composited over another, and only Native AA of the scene view and render textures", () => {
    expect(resolveUpscale(resolvePostEffects(null, highMsaa).composer, highMsaa, "performance", camera)).toBeNull();
    expect(resolveUpscale(null, high!, "performance", camera)).toBeNull();
    expect(resolveUpscale(taa, high!, "performance", { ...camera, composited: true })).toBeNull();
    const dynamicTier = { ...high!, upscaling: "performance" as const, dynamicResolution: true };
    expect(resolveUpscale(taa, dynamicTier, "performance", { ...camera, sceneView: true })).toEqual({ mode: "nativeAA", dynamic: false });
    expect(resolveUpscale(taa, dynamicTier, null, { ...camera, renderTexture: true })).toEqual({ mode: "nativeAA", dynamic: false });
  });

  it("sharpens by the camera's amount, 0 to 1, and 0.25 when it sets none", () => {
    expect(resolvePostEffects(null, high!).composer?.sharpening).toBe(DEFAULT_SHARPENING);
    expect(resolvePostEffects(settings(), high!).composer?.sharpening).toBe(0.25);
    expect(resolvePostEffects(settings({ sharpening: 0.8 }), high!).composer?.sharpening).toBe(0.8);
    expect(resolvePostEffects(settings({ sharpening: 3 }), high!).composer?.sharpening).toBe(1);
    expect(resolvePostEffects(settings({ sharpening: -1 }), high!).composer?.sharpening).toBe(0);
    expect(resolvePostEffects(settings({ sharpening: NaN }), high!).composer?.sharpening).toBe(0.25);
  });
});

describe("the passes a camera's settings turn on in its view's graph (ADR 0821)", () => {
  const image = { bloom: true, depthOfField: true, motionBlur: true, chromaticAberration: true, exposureMode: "automatic" as const, screenSpaceLensFlare: true, sslfIntensity: 1 };
  const all = { ...image, ambientOcclusion: true, screenSpaceReflections: true, screenSpaceGI: true, panini: true };
  const [, , , ultra] = defaultGraphics().tiers;
  const of = (s: PostSettings | null, tier: typeof high) => {
    const set = noPlannedPasses();
    addPlannedPasses(set, s, tier);
    return set;
  };

  it("are the ones resolvePostEffects runs, for every setting and tier", () => {
    const cases: PostSettings[] = [
      settings(),
      settings(all),
      settings({ ...all, enabled: false }),
      settings({ bloom: true }),
      settings({ depthOfField: true }),
      settings({ motionBlur: true }),
      settings({ motionBlur: true, motionBlurIntensity: 0 }),
      settings({ chromaticAberration: true }),
      settings({ exposureMode: "automatic" }),
      settings({ exposureMode: "physical" }),
      settings({ screenSpaceLensFlare: true }), // no bloom: no flare
      settings({ bloom: true, screenSpaceLensFlare: true, sslfIntensity: 0 }),
      settings({ bloom: true, screenSpaceLensFlare: true }),
      settings({ ambientOcclusion: true }),
      settings({ screenSpaceReflections: true }),
      settings({ screenSpaceReflections: true, ssrIntensity: 0 }),
      settings({ screenSpaceGI: true }),
      settings({ screenSpaceGI: true, ssgiIntensity: 0 }),
      settings({ panini: true }),
      settings({ panini: true, paniniDistance: 0 }),
    ];
    for (const tier of [low!, medium!, high!, ultra!, highMsaa]) {
      const lighting = tier.antialias !== "msaa"; // the next test
      for (const s of cases) {
        const e = resolvePostEffects(s, tier).composer;
        expect(of(s, tier)).toEqual({
          ambientOcclusion: (lighting && e?.ambientOcclusion?.quality) || null,
          ssr: (lighting && e?.ssr?.quality) || null,
          ssgi: (lighting && e?.ssgi?.quality) || null,
          panini: !!e?.panini,
          depthOfField: !!e?.depthOfField,
          motionBlur: !!e?.motionBlur,
          bloom: !!e?.bloom,
          sslf: !!e?.sslf,
          chromaticAberration: !!e?.chromaticAberration,
          autoExposure: !!e?.autoExposure,
        });
      }
    }
    expect(of(settings(all), ultra!)).toEqual({ depthOfField: true, motionBlur: true, bloom: true, sslf: true, chromaticAberration: true, autoExposure: true, ambientOcclusion: ultra!.ambientOcclusion, ssr: ultra!.ssr, ssgi: ultra!.ssgi, panini: true });
  });

  it("leave ambient occlusion, SSR and SSGI to each camera on a multisampled tier, where having one changes what the others draw into", () => {
    // Ambient occlusion takes the render pass's MSAA away, and SSR and SSGI write the resolved image back over the
    // samples: a camera without them would draw another image, so there the set never holds them.
    const e = resolvePostEffects(settings(all), highMsaa).composer!;
    expect(e.ambientOcclusion && e.ssr && e.ssgi).toBeTruthy();
    expect(of(settings(all), highMsaa)).toEqual({ ...of(settings(all), high!), ambientOcclusion: null, ssr: null, ssgi: null });
  });

  it("are none without a component, and add up over several cameras' settings until cleared", () => {
    expect(of(null, high!)).toEqual(noPlannedPasses());
    const set = noPlannedPasses();
    addPlannedPasses(set, settings({ bloom: true }), high!);
    addPlannedPasses(set, settings({ depthOfField: true }), high!);
    addPlannedPasses(set, null, high!);
    expect(set).toEqual({ ...noPlannedPasses(), bloom: true, depthOfField: true });
    clearPlannedPasses(set);
    expect(set).toEqual(noPlannedPasses());
  });
});
