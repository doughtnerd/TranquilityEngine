// ADR 0688: the Light component's area, IES, soft-shadow and contact-shadow fields: their defaults, loading them from a
// scene, and which light types the Inspector shows them for.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, Light, SceneManager } from "../index";
import { getFields } from "../core/registry";

describe("Light's ADR 0688 fields", () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it("default to today's shadows (PCF, bias 0.0005, normal bias 0.02), a 1 × 1 m area, no profile and no contact shadows", () => {
    const l = new Light();
    expect({ ...l }).toMatchObject({
      width: 1,
      height: 1,
      iesProfile: "",
      shadowQuality: "pcf",
      shadowSoftness: 0.3,
      shadowBias: 0.0005,
      shadowNormalBias: 0.02,
      lightSize: 0.53,
      sourceRadius: 0.05,
      contactShadows: false,
      contactShadowLength: 0.3,
      shadowMethod: "auto",
    });
  });

  it("load from a scene", async () => {
    Assets.clearSources();
    const data = { type: "area", width: 3, height: 0.25, shadowMethod: "traced", shadowQuality: "pcss", shadowBias: 0.002, iesProfile: "lamps/a.ies", contactShadows: true, contactShadowLength: 0.1 };
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [{ id: "panel", name: "Panel", components: [{ type: "engine.Light", data }] }] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const l = GameObject.findObjectOfType(Light)!;
    const read = l as unknown as Record<string, unknown>;
    expect(Object.fromEntries(Object.keys(data).map((k) => [k, read[k]]))).toEqual(data);
  });

  it("show only for the light types they mean something for", () => {
    const shown = (name: string, values: Record<string, unknown>) => getFields(Light).find((f) => f.name === name)!.options?.shownWhen?.(values) ?? true;
    expect(shown("width", { type: "area" })).toBe(true);
    expect(shown("height", { type: "spot" })).toBe(false);
    expect(shown("iesProfile", { type: "spot" })).toBe(true);
    expect(shown("iesProfile", { type: "point" })).toBe(false); // point profiles aren't drawn yet
    expect(shown("shadowQuality", { type: "directional", castShadows: true })).toBe(true);
    expect(shown("shadowQuality", { type: "area", castShadows: true })).toBe(false); // area lights cast no shadow maps
    expect(shown("shadowBias", { type: "spot", castShadows: false })).toBe(false);
    expect(shown("lightSize", { type: "directional", castShadows: true, shadowQuality: "pcss" })).toBe(true);
    expect(shown("lightSize", { type: "directional", castShadows: true, shadowQuality: "pcf" })).toBe(false);
    expect(shown("sourceRadius", { type: "spot", castShadows: true, shadowQuality: "pcss" })).toBe(true);
    expect(shown("contactShadows", { type: "ambient" })).toBe(false);
    expect(shown("contactShadowLength", { type: "point", contactShadows: true })).toBe(true);
    // ADR 0783 §4: the shadow method of local lights that cast shadows.
    for (const type of ["point", "spot", "area"]) expect(shown("shadowMethod", { type, castShadows: true })).toBe(true);
    expect(shown("shadowMethod", { type: "spot", castShadows: false })).toBe(false);
    expect(shown("shadowMethod", { type: "directional", castShadows: true })).toBe(false);
    expect(getFields(Light).find((f) => f.name === "shadowMethod")!.options?.choices).toEqual(["auto", "shadowMap", "traced"]);
  });
});
