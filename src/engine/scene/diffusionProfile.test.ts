import { describe, expect, it } from "vitest";
import { Color } from "../core/color";
import {
  BUILTIN_DIFFUSION_PROFILES,
  DIFFUSION_PROFILE_FORMAT,
  DIFFUSION_TEXTURING_MODES,
  DIFFUSION_TRANSMISSIONS,
  FOLIAGE_DIFFUSION_PROFILE,
  SKIN_DIFFUSION_PROFILE,
  WAX_DIFFUSION_PROFILE,
  builtinDiffusionProfile,
  defaultDiffusionProfile,
  diffusionProfileJSON,
  formatDiffusionProfile,
  parseDiffusionProfile,
  type DiffusionProfileAsset,
} from "./diffusionProfile";

/** The record's skin defaults, as the file writes them. */
const SKIN_FILE = {
  format: "myco.diffusion@1",
  scatteringColor: "#d1593a",
  multiplier: 3,
  worldScale: 1,
  ior: 1.4,
  texturingMode: "postScatter",
  diffuseShadingPower: 1,
  borderColor: "#000000",
  transmission: "thick",
  transmissionTint: "#ffffff",
  thicknessRange: [0.2, 5],
};

describe("diffusion profile assets (ADR 0785 §5.1)", () => {
  it("defaultDiffusionProfile is the record's skin defaults (#d1593a, 3 mm, world scale 1, IOR 1.4, postScatter, power 1, black border, thick, white tint, 0.2–5 mm)", () => {
    const p = defaultDiffusionProfile();
    expect(p.scatteringColor.toHex()).toBe("#d1593a");
    expect(p.borderColor.toHex()).toBe("#000000");
    expect(p.transmissionTint.toHex()).toBe("#ffffff");
    expect({ ...p, scatteringColor: 0, borderColor: 0, transmissionTint: 0 }).toEqual({
      scatteringColor: 0,
      multiplier: 3,
      worldScale: 1,
      ior: 1.4,
      texturingMode: "postScatter",
      diffuseShadingPower: 1,
      borderColor: 0,
      transmission: "thick",
      transmissionTint: 0,
      thicknessRange: [0.2, 5],
    });
    expect(diffusionProfileJSON(p)).toEqual(SKIN_FILE);
  });

  it("the built-ins: skin as the default; foliage thin with short green scattering; wax; an unknown builtin: ref is null; each call a copy", () => {
    expect(BUILTIN_DIFFUSION_PROFILES).toEqual([SKIN_DIFFUSION_PROFILE, FOLIAGE_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE]);
    expect(diffusionProfileJSON(builtinDiffusionProfile(SKIN_DIFFUSION_PROFILE)!)).toEqual(SKIN_FILE);
    const skin = defaultDiffusionProfile();
    const foliage = builtinDiffusionProfile(FOLIAGE_DIFFUSION_PROFILE)!;
    expect(foliage.transmission).toBe("thin");
    const c = foliage.scatteringColor;
    expect(c.g).toBeGreaterThan(c.r);
    expect(c.g).toBeGreaterThan(c.b);
    expect(foliage.multiplier).toBeLessThan(skin.multiplier);
    const wax = builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!;
    expect(wax.transmission).toBe("thick");
    expect(wax.multiplier).toBeGreaterThan(skin.multiplier);
    expect(builtinDiffusionProfile("builtin:diffusion/marble")).toBeNull();
    // Each built-in is a valid file of its own.
    for (const ref of BUILTIN_DIFFUSION_PROFILES) expect(parseDiffusionProfile(diffusionProfileJSON(builtinDiffusionProfile(ref)!)).problems).toEqual([]);
    // A copy: changing one changes no other.
    const a = builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!;
    a.scatteringColor.r = 0;
    a.thicknessRange[1] = 99;
    a.multiplier = 0;
    expect(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)).toEqual(wax);
    const d = defaultDiffusionProfile();
    d.borderColor.g = 1;
    expect(defaultDiffusionProfile().borderColor.toHex()).toBe("#000000");
  });

  it("parseDiffusionProfile round-trips diffusionProfileJSON with every texturing and transmission mode", () => {
    for (const texturingMode of DIFFUSION_TEXTURING_MODES) {
      for (const transmission of DIFFUSION_TRANSMISSIONS) {
        const p: DiffusionProfileAsset = {
          scatteringColor: Color.from("#336699"),
          multiplier: 7.5,
          worldScale: 0.01,
          ior: 1.55,
          texturingMode,
          diffuseShadingPower: 2,
          borderColor: Color.from("#102030"),
          transmission,
          transmissionTint: Color.from("#ffcc88"),
          thicknessRange: [0.5, 12],
        };
        const r = parseDiffusionProfile(diffusionProfileJSON(p), "a.diffusion.json");
        expect(r).toMatchObject({ ok: true, problems: [] });
        expect(r.profile).toEqual(p);
        expect(JSON.parse(formatDiffusionProfile(r.profile))).toEqual(diffusionProfileJSON(p));
      }
    }
    // The text is the JSON object, format first.
    expect(Object.keys(JSON.parse(formatDiffusionProfile(defaultDiffusionProfile())))[0]).toBe("format");
  });

  it("a missing field reads its default; a bad value (worldScale ≤ 0, an unknown mode, a reversed thickness range) is reported and read as its default", () => {
    const empty = parseDiffusionProfile({ format: DIFFUSION_PROFILE_FORMAT });
    expect(empty).toMatchObject({ ok: true, problems: [] });
    expect(empty.profile).toEqual(defaultDiffusionProfile());
    const partial = parseDiffusionProfile({ format: DIFFUSION_PROFILE_FORMAT, multiplier: 1.5, transmission: "thin" });
    expect(partial.problems).toEqual([]);
    expect(partial.profile).toEqual({ ...defaultDiffusionProfile(), multiplier: 1.5, transmission: "thin" });

    const bad = parseDiffusionProfile(
      { format: DIFFUSION_PROFILE_FORMAT, worldScale: 0, texturingMode: "blur", transmission: "deep", thicknessRange: [5, 1], scatteringColor: "red", multiplier: -1, ior: 0.5, diffuseShadingPower: "x", borderColor: 3, transmissionTint: "#12", colour: "#fff" },
      "skin.diffusion.json",
    );
    expect(bad.ok).toBe(true);
    expect(bad.profile).toEqual(defaultDiffusionProfile());
    const keys = ["worldScale", "texturingMode", "transmission", "thicknessRange", "scatteringColor", "multiplier", "ior", "diffuseShadingPower", "borderColor", "transmissionTint", "colour"];
    expect(bad.problems).toHaveLength(keys.length);
    for (const k of keys) expect(bad.problems.some((p) => p.startsWith("skin.diffusion.json:") && p.includes(k))).toBe(true);
    // A malformed range (not two numbers) too.
    expect(parseDiffusionProfile({ format: DIFFUSION_PROFILE_FORMAT, thicknessRange: [1] }).problems).toHaveLength(1);
    expect(parseDiffusionProfile({ format: DIFFUSION_PROFILE_FORMAT, thicknessRange: [-1, 2] }).problems).toHaveLength(1);
  });

  it("a wrong or missing header fails with checkFormat's message and ok false", () => {
    const missing = parseDiffusionProfile({ multiplier: 2 }, "x.diffusion.json");
    expect(missing.ok).toBe(false);
    expect(missing.problems).toEqual(['x.diffusion.json: missing "format"; expected "myco.diffusion@1".']);
    expect(missing.profile).toEqual(defaultDiffusionProfile());
    const wrong = parseDiffusionProfile({ format: "myco.material@1" }, "x.diffusion.json");
    expect(wrong.ok).toBe(false);
    expect(wrong.problems).toEqual(['x.diffusion.json: unknown format "myco.material@1"; expected "myco.diffusion@1".']);
    expect(parseDiffusionProfile("nonsense").ok).toBe(false);
  });
});
