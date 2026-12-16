// ADR 0785 §5.2: "Save as profile" saves the profile a material draws with: the one it names (a built-in or a file),
// else its inline scattering over the default profile (the `subsurface` shader: the built-in Skin profile).
import { describe, expect, it } from "vitest";
import { Color } from "../../../engine/core/math";
import { builtinDiffusionProfile, defaultDiffusionProfile, DIFFUSION_PROFILE_FORMAT, parseDiffusionProfile, SKIN_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE } from "../../../engine/scene/diffusionProfile";
import { defaultMaterialSettings } from "../../../engine/scene/material";
import { profileFileName, profileText, profileToSave } from "./diffusionProfileSave";

const files: Record<string, unknown> = { "profiles/jade.diffusion.json": { format: DIFFUSION_PROFILE_FORMAT, scatteringColor: "#40c080", multiplier: 6, ior: 1.6 } };
const read = (p: string) => files[p.replace(/^asset:/, "")];

describe("saving a material's diffusion profile (ADR 0785 §5.2)", () => {
  it("copies the profile the material names, built-in or file", () => {
    expect(profileToSave({ ...defaultMaterialSettings("skin"), diffusionProfile: WAX_DIFFUSION_PROFILE }, read)).toEqual(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE));
    const jade = profileToSave({ ...defaultMaterialSettings("subsurface"), diffusionProfile: "asset:profiles/jade.diffusion.json" }, read);
    expect(jade).toMatchObject({ multiplier: 6, ior: 1.6 });
    expect(jade.scatteringColor.toHex()).toBe("#40c080");
  });

  it("makes skin's inline scattering a profile, and gives `subsurface` without one the built-in Skin profile", () => {
    const skin = profileToSave({ ...defaultMaterialSettings("skin"), scatteringColor: Color.from("#ff0000"), scatteringRadius: 4 }, read);
    expect(skin).toEqual({ ...defaultDiffusionProfile(), scatteringColor: Color.from("#ff0000"), multiplier: 4 });
    expect(profileToSave(defaultMaterialSettings("subsurface"), read)).toEqual(builtinDiffusionProfile(SKIN_DIFFUSION_PROFILE));
    // A profile that can't be read saves what the material draws with instead: its inline scattering.
    expect(profileToSave({ ...defaultMaterialSettings("eye"), diffusionProfile: "profiles/gone.diffusion.json" }, read).multiplier).toBe(defaultMaterialSettings("eye").scatteringRadius);
  });

  it("writes a profile file that reads back as the same profile, named after the material", () => {
    const settings = { ...defaultMaterialSettings("skin"), scatteringColor: Color.from("#c06040"), scatteringRadius: 2.5 };
    const back = parseDiffusionProfile(JSON.parse(profileText(settings, read)));
    expect(back.ok).toBe(true);
    expect(back.problems).toEqual([]);
    expect(back.profile).toEqual(profileToSave(settings, read));
    expect(profileFileName("characters/Hero Skin.material.json")).toBe("Hero Skin.diffusion.json");
    expect(profileFileName("candle.material.json")).toBe("candle.diffusion.json");
  });
});
