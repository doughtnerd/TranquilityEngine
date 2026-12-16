// ADR 0785 §1, §2, §3, §4: the planar reflection probe, the lens flare, the Light's cookie and area shape fields, and
// PostProcessing's Panini, film grain and screen-space lens flare fields: defaults, every choice loaded from a scene,
// and the Inspector's text and visibility rules.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import { LensFlare, Light, MeshRenderer, PlanarReflectionProbe, PostProcessing } from "../render/components";
import { Color, Vector2 } from "../core/math";
import { getComponentClass, getFields, type ComponentClass } from "../core/registry";
import { EVERYTHING } from "../core/layers";
import { PLANAR_REFRESHES, PLANAR_RESOLUTIONS } from "../render/planarReflection";
import { FILM_GRAIN_TYPES } from "../render/filmGrain";

let engine: Engine | null = null;
afterEach(() => {
  engine?.dispose();
  engine = null;
});

/** Loads one node carrying the component with the given scene data, and returns the loaded component. */
async function load<T>(type: ComponentClass<T>, id: string, data: Record<string, unknown>): Promise<T> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [{ id: "n", name: "N", components: [{ type: id, data }] }] } }));
  engine?.dispose();
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  return GameObject.findObjectOfType(type as never) as T;
}

const choicesOf = (type: ComponentClass, name: string): string[] => {
  const f = getFields(type).find((x) => x.name === name)!;
  return (f.options?.choices as string[]).slice();
};
const fieldOf = (type: ComponentClass, name: string) => getFields(type).find((x) => x.name === name)!;

describe("PlanarReflectionProbe (ADR 0785 §1.1)", () => {
  it("is registered as engine.PlanarReflectionProbe with the record's defaults", () => {
    expect(getComponentClass("engine.PlanarReflectionProbe")).toBe(PlanarReflectionProbe);
    const p = new PlanarReflectionProbe();
    expect([p.size.x, p.size.y]).toEqual([10, 10]);
    expect([p.influenceDepth, p.intensity, p.refresh, p.resolution, p.clipOffset, p.far, p.cullingMask, p.roughReflections, p.maxRoughness]).toEqual([0.5, 1, "everyFrame", "tier", 0.02, 0, EVERYTHING, true, 0.5]);
  });
  it("offers exactly the refresh and resolution choices the pure module knows", () => {
    expect(choicesOf(PlanarReflectionProbe, "refresh")).toEqual([...PLANAR_REFRESHES]);
    expect(choicesOf(PlanarReflectionProbe, "resolution")).toEqual([...PLANAR_RESOLUTIONS]);
  });
  it("loads every refresh mode and every resolution from a scene", async () => {
    for (const refresh of PLANAR_REFRESHES) expect((await load(PlanarReflectionProbe, "engine.PlanarReflectionProbe", { refresh })).refresh).toBe(refresh);
    for (const resolution of PLANAR_RESOLUTIONS) expect((await load(PlanarReflectionProbe, "engine.PlanarReflectionProbe", { resolution })).resolution).toBe(resolution);
  });
  it("loads its other fields from a scene", async () => {
    const p = await load(PlanarReflectionProbe, "engine.PlanarReflectionProbe", { size: [4, 6], influenceDepth: 1.5, intensity: 0.5, clipOffset: 0.1, far: 80, cullingMask: 5, roughReflections: false, maxRoughness: 0.9 });
    expect([p.size.x, p.size.y, p.influenceDepth, p.intensity, p.clipOffset, p.far, p.cullingMask, p.roughReflections, p.maxRoughness]).toEqual([4, 6, 1.5, 0.5, 0.1, 80, 5, false, 0.9]);
  });
  it("capture() bumps the request counter, which an onDemand probe redraws on", () => {
    const p = new PlanarReflectionProbe();
    expect(p._captureRequests).toBe(0);
    p.capture();
    p.capture();
    expect(p._captureRequests).toBe(2);
  });
  it("describes every field for the Inspector", () => {
    for (const f of getFields(PlanarReflectionProbe)) expect(f.options?.description, f.name).toMatch(/\S/);
  });
});

describe("LensFlare (ADR 0785 §4.2)", () => {
  it("is registered as engine.LensFlare with defaults", () => {
    expect(getComponentClass("engine.LensFlare")).toBe(LensFlare);
    const l = new LensFlare();
    expect([l.flare, l.intensity, l.scale, l.attenuationByLightShape, l.screenEdgeFade, l.occlusion, l.occlusionRadius, l.occlusionSamples, l.occlusionOffset, l.allowOffScreen]).toEqual(["", 1, 1, true, 0.1, true, 0.1, 16, 0.05, false]);
    expect([l.distanceFade.x, l.distanceFade.y, l.scaleByDistance.x, l.scaleByDistance.y]).toEqual([0, 0, 1, 1]);
  });
  it("loads every field from a scene, both boolean values included", async () => {
    for (const on of [true, false]) {
      const l = await load(LensFlare, "engine.LensFlare", { flare: "sun.lensflare.json", intensity: 2, scale: 3, attenuationByLightShape: on, distanceFade: [10, 50], scaleByDistance: [1, 0.5], screenEdgeFade: 0.3, occlusion: on, occlusionRadius: 0.4, occlusionSamples: 32, occlusionOffset: 0.2, allowOffScreen: on });
      expect([l.flare, l.intensity, l.scale, l.attenuationByLightShape, l.screenEdgeFade, l.occlusion, l.occlusionRadius, l.occlusionSamples, l.occlusionOffset, l.allowOffScreen]).toEqual(["sun.lensflare.json", 2, 3, on, 0.3, on, 0.4, 32, 0.2, on]);
      expect([l.distanceFade.x, l.distanceFade.y, l.scaleByDistance.x, l.scaleByDistance.y]).toEqual([10, 50, 1, 0.5]);
    }
  });
  it("takes a lensflare asset, and shows occlusion settings and the distance scale only where they matter", () => {
    expect(fieldOf(LensFlare, "flare").options?.kind).toBe("lensflare");
    const radius = fieldOf(LensFlare, "occlusionRadius").options!.shownWhen!;
    expect(radius({ occlusion: true })).toBe(true);
    expect(radius({ occlusion: false })).toBe(false);
    const scale = fieldOf(LensFlare, "scaleByDistance").options!.shownWhen!;
    expect(scale({ distanceFade: new Vector2(10, 50) })).toBe(true);
    expect(scale({ distanceFade: new Vector2(0, 0) })).toBe(false);
    expect(scale({ distanceFade: new Vector2(50, 10) })).toBe(false);
  });
  it("describes every field for the Inspector", () => {
    for (const f of getFields(LensFlare)) expect(f.options?.description, f.name).toMatch(/\S/);
  });
});

describe("Light cookie and area shape (ADR 0785 §2.1, §3.1)", () => {
  it("default to no cookie, a 10 by 10 m directional tiling and a rectangle", () => {
    const l = new Light();
    expect([l.cookie, l.cookieSize.x, l.cookieSize.y, l.cookieOffset.x, l.cookieOffset.y, l.areaShape]).toEqual(["", 10, 10, 0, 0, "rectangle"]);
  });
  it("loads every area shape and the cookie fields from a scene", async () => {
    expect(choicesOf(Light, "areaShape")).toEqual(["rectangle", "disc", "tube"]);
    for (const areaShape of ["rectangle", "disc", "tube"]) expect((await load(Light, "engine.Light", { type: "area", areaShape })).areaShape).toBe(areaShape);
    const l = await load(Light, "engine.Light", { type: "directional", cookie: "clouds.png", cookieSize: [30, 20], cookieOffset: [1, -2] });
    expect([l.cookie, l.cookieSize.x, l.cookieSize.y, l.cookieOffset.x, l.cookieOffset.y]).toEqual(["clouds.png", 30, 20, 1, -2]);
  });
  it("takes a texture or a render texture", () => {
    expect(fieldOf(Light, "cookie").options?.kind).toEqual(["texture", "rendertexture"]);
  });
  it("shows the area shape for area lights only", () => {
    const shown = fieldOf(Light, "areaShape").options!.shownWhen!;
    for (const type of ["directional", "point", "spot", "ambient"]) expect(shown({ type }), type).toBe(false);
    expect(shown({ type: "area" })).toBe(true);
  });
  it("shows the cookie for every light but ambient ones and disc or tube area lights", () => {
    const shown = fieldOf(Light, "cookie").options!.shownWhen!;
    for (const type of ["directional", "point", "spot"]) expect(shown({ type, areaShape: "rectangle" }), type).toBe(true);
    expect(shown({ type: "ambient" })).toBe(false);
    expect(shown({ type: "area", areaShape: "rectangle" })).toBe(true);
    expect(shown({ type: "area", areaShape: "disc" })).toBe(false);
    expect(shown({ type: "area", areaShape: "tube" })).toBe(false);
  });
  it("shows the tiling fields for directional lights that have a cookie", () => {
    for (const name of ["cookieSize", "cookieOffset"]) {
      const shown = fieldOf(Light, name).options!.shownWhen!;
      expect(shown({ type: "directional", cookie: "asset:c.png" }), name).toBe(true);
      expect(shown({ type: "directional", cookie: "" }), name).toBe(false);
      for (const type of ["point", "spot", "area", "ambient"]) expect(shown({ type, cookie: "asset:c.png" }), `${name} ${type}`).toBe(false);
    }
  });
  it("describes the new fields", () => {
    for (const name of ["areaShape", "cookie", "cookieSize", "cookieOffset"]) expect(fieldOf(Light, name).options?.description, name).toMatch(/\S/);
  });
});

describe("PostProcessing Panini, film grain and screen-space lens flare (ADR 0785 §4.3-4.5)", () => {
  it("default as the record says: all off, HDRP's values", () => {
    const p = new PostProcessing();
    expect([p.panini, p.paniniDistance, p.paniniCropToFit]).toEqual([false, 1, 1]);
    expect([p.filmGrain, p.filmGrainTexture, p.filmGrainIntensity, p.filmGrainResponse]).toEqual(["off", "", 0.3, 0.8]);
    expect([p.screenSpaceLensFlare, p.sslfIntensity, p.sslfRegular, p.sslfReversed, p.sslfWarped, p.sslfStreaks, p.sslfStreakLength, p.sslfStreakAngle, p.sslfStreakThreshold, p.sslfChromaticAberration]).toEqual([false, 1, 1, 1, 1, 1, 0.5, 0, 0.25, 0]);
    expect(p.sslfTint).toEqual(Color.white);
  });
  it("offers every film grain type, and loads each from a scene", async () => {
    expect(choicesOf(PostProcessing, "filmGrain")).toEqual([...FILM_GRAIN_TYPES]);
    for (const filmGrain of FILM_GRAIN_TYPES) expect((await load(PostProcessing, "engine.PostProcessing", { filmGrain })).filmGrain).toBe(filmGrain);
  });
  it("loads the Panini, grain and flare values from a scene", async () => {
    const p = await load(PostProcessing, "engine.PostProcessing", {
      panini: true, paniniDistance: 0.4, paniniCropToFit: 0.2,
      filmGrain: "custom", filmGrainTexture: "grain.png", filmGrainIntensity: 0.7, filmGrainResponse: 0.1,
      screenSpaceLensFlare: true, sslfIntensity: 2, sslfTint: [1, 0.5, 0.25, 1], sslfRegular: 0.5, sslfReversed: 0.6, sslfWarped: 0.7, sslfStreaks: 0.8, sslfStreakLength: 0.9, sslfStreakAngle: 45, sslfStreakThreshold: 0.5, sslfChromaticAberration: 0.3,
    });
    expect([p.panini, p.paniniDistance, p.paniniCropToFit]).toEqual([true, 0.4, 0.2]);
    expect([p.filmGrain, p.filmGrainTexture, p.filmGrainIntensity, p.filmGrainResponse]).toEqual(["custom", "grain.png", 0.7, 0.1]);
    expect([p.screenSpaceLensFlare, p.sslfIntensity, p.sslfRegular, p.sslfReversed, p.sslfWarped, p.sslfStreaks, p.sslfStreakLength, p.sslfStreakAngle, p.sslfStreakThreshold, p.sslfChromaticAberration]).toEqual([true, 2, 0.5, 0.6, 0.7, 0.8, 0.9, 45, 0.5, 0.3]);
    expect([p.sslfTint.r, p.sslfTint.g, p.sslfTint.b]).toEqual([1, 0.5, 0.25]);
  });
  it("shows each group's settings only while the group is on", () => {
    const panini = fieldOf(PostProcessing, "paniniDistance").options!.shownWhen!;
    expect([panini({ panini: true }), panini({ panini: false })]).toEqual([true, false]);
    const texture = fieldOf(PostProcessing, "filmGrainTexture").options!.shownWhen!;
    for (const t of FILM_GRAIN_TYPES) expect(texture({ filmGrain: t }), t).toBe(t === "custom");
    const intensity = fieldOf(PostProcessing, "filmGrainIntensity").options!.shownWhen!;
    for (const t of FILM_GRAIN_TYPES) expect(intensity({ filmGrain: t }), t).toBe(t !== "off");
    const sslf = fieldOf(PostProcessing, "sslfStreakAngle").options!.shownWhen!;
    expect([sslf({ screenSpaceLensFlare: true }), sslf({ screenSpaceLensFlare: false })]).toEqual([true, false]);
  });
  it("describes the new fields", () => {
    for (const f of getFields(PostProcessing).filter((x) => /^(panini|filmGrain|sslf|screenSpaceLensFlare)/.test(x.name))) expect(f.options?.description, f.name).toMatch(/\S/);
  });
});

describe("MeshRenderer.receiveDecals (ADR 0785 §6.7)", () => {
  it("defaults to true, so every mesh takes decals as before", () => {
    expect(new MeshRenderer().receiveDecals).toBe(true);
  });
  it("loads true and false from a scene, and is saved by the field system as a Boolean with a tooltip", async () => {
    for (const receiveDecals of [true, false]) expect((await load(MeshRenderer, "engine.MeshRenderer", { receiveDecals })).receiveDecals).toBe(receiveDecals);
    const f = fieldOf(MeshRenderer, "receiveDecals");
    expect(f.type).toBe(Boolean);
    expect(f.options?.description).toMatch(/decals/);
  });
  it("an older scene without it reads true", async () => {
    expect((await load(MeshRenderer, "engine.MeshRenderer", { castShadows: false })).receiveDecals).toBe(true);
  });
});
