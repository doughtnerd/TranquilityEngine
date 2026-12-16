// The diffusion profile editor's logic (ADR 0785 §5.1): a row for every field of the table, every option of every
// choice, and values held so the file the edit writes reads back with no problem.
import { describe, expect, it } from "vitest";
import { Color } from "../../../engine/core/color";
import {
  DIFFUSION_TEXTURING_MODES,
  DIFFUSION_TRANSMISSIONS,
  FOLIAGE_DIFFUSION_PROFILE,
  WAX_DIFFUSION_PROFILE,
  builtinDiffusionProfile,
  defaultDiffusionProfile,
  diffusionProfileJSON,
  formatDiffusionProfile,
  parseDiffusionProfile,
} from "../../../engine/scene/diffusionProfile";
import { DIFFUSION_ROWS, MIN_IOR, MIN_SHADING_POWER, MIN_WORLD_SCALE, diffusionProfileFormat, patchProfile, sameProfile, setThickness } from "./diffusionProfileEditorLogic";

/** The profile as the file holds it, read back. */
const roundTrip = (p: ReturnType<typeof defaultDiffusionProfile>) => parseDiffusionProfile(JSON.parse(formatDiffusionProfile(p)));

describe("the rows", () => {
  it("has a row for every field of the profile, in the table's order, and no other", () => {
    const fields = Object.keys(diffusionProfileJSON(defaultDiffusionProfile())).filter((k) => k !== "format");
    expect(DIFFUSION_ROWS.map((r) => r.key)).toEqual(fields);
  });

  it("offers every texturing mode and every transmission mode", () => {
    const options = (key: string) => DIFFUSION_ROWS.flatMap((r) => (r.control === "choice" && r.key === key ? r.options.map(([v]) => v) : []));
    expect(options("texturingMode")).toEqual([...DIFFUSION_TEXTURING_MODES]);
    expect(options("transmission")).toEqual([...DIFFUSION_TRANSMISSIONS]);
  });

  it("gives each row a hint", () => {
    for (const r of DIFFUSION_ROWS) expect(r.hint.length, r.key).toBeGreaterThan(10);
  });
});

describe("setting a value", () => {
  const base = defaultDiffusionProfile();

  it("sets each colour, and the file holds it", () => {
    const next = patchProfile(base, { scatteringColor: Color.from("#336699"), borderColor: Color.from("#ff0000"), transmissionTint: Color.from("#00ff00") });
    const back = roundTrip(next);
    expect(back.problems).toEqual([]);
    expect(back.profile.scatteringColor.toHex()).toBe("#336699");
    expect(back.profile.borderColor.toHex()).toBe("#ff0000");
    expect(back.profile.transmissionTint.toHex()).toBe("#00ff00");
  });

  it("sets each number", () => {
    const next = patchProfile(base, { multiplier: 12.5, worldScale: 0.01, ior: 1.52, diffuseShadingPower: 2.5 });
    const back = roundTrip(next);
    expect(back.problems).toEqual([]);
    expect([back.profile.multiplier, back.profile.worldScale, back.profile.ior, back.profile.diffuseShadingPower]).toEqual([12.5, 0.01, 1.52, 2.5]);
  });

  it("sets each texturing mode and each transmission mode", () => {
    for (const texturingMode of DIFFUSION_TEXTURING_MODES) expect(roundTrip(patchProfile(base, { texturingMode })).profile.texturingMode).toBe(texturingMode);
    for (const transmission of DIFFUSION_TRANSMISSIONS) expect(roundTrip(patchProfile(base, { transmission })).profile.transmission).toBe(transmission);
  });

  it("sets the thickness range", () => {
    const back = roundTrip(patchProfile(base, { thicknessRange: [1, 10] }));
    expect(back.problems).toEqual([]);
    expect(back.profile.thicknessRange).toEqual([1, 10]);
  });

  it("holds numbers to the floors the file format has, so the file always reads back clean", () => {
    const low = patchProfile(base, { multiplier: -3, worldScale: 0, ior: 0.5, diffuseShadingPower: 0 });
    expect(low.multiplier).toBe(0);
    expect(low.worldScale).toBe(MIN_WORLD_SCALE);
    expect(low.ior).toBe(MIN_IOR);
    expect(low.diffuseShadingPower).toBe(MIN_SHADING_POWER);
    expect(roundTrip(low).problems).toEqual([]);
    const junk = patchProfile(base, { multiplier: NaN, worldScale: Infinity, ior: NaN });
    expect([junk.multiplier, junk.ior]).toEqual([base.multiplier, base.ior]);
    expect(roundTrip(junk).problems).toEqual([]);
  });

  it("never writes a thickness range whose minimum passes its maximum", () => {
    expect(patchProfile(base, { thicknessRange: [8, 2] }).thicknessRange).toEqual([8, 8]);
    expect(patchProfile(base, { thicknessRange: [-1, 3] }).thicknessRange).toEqual([0, 3]);
    expect(roundTrip(patchProfile(base, { thicknessRange: [8, 2] })).problems).toEqual([]);
  });

  it("moves the other end of the range along when one end passes it", () => {
    expect(setThickness(base, 0, 9).thicknessRange).toEqual([9, 9]); // minimum past the maximum (5) raises it
    expect(setThickness(base, 1, 0.05).thicknessRange).toEqual([0.05, 0.05]); // maximum below the minimum (0.2) lowers it
    expect(setThickness(base, 0, 1).thicknessRange).toEqual([1, 5]);
    expect(setThickness(base, 1, 20).thicknessRange).toEqual([0.2, 20]);
    expect(setThickness(base, 0, -4).thicknessRange).toEqual([0, 5]);
  });

  it("leaves the profile it was given alone, and shares no colour with it", () => {
    const next = patchProfile(base, { multiplier: 9 });
    expect(base.multiplier).toBe(3);
    expect(next.scatteringColor).not.toBe(base.scatteringColor);
    next.scatteringColor.r = 0;
    expect(base.scatteringColor.r).not.toBe(0);
  });

  it("starts from the built-in profiles' own values (Foliage, Wax) and edits them", () => {
    const foliage = builtinDiffusionProfile(FOLIAGE_DIFFUSION_PROFILE)!;
    expect(patchProfile(foliage, { transmission: "none" }).transmission).toBe("none");
    expect(patchProfile(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!, { texturingMode: "postScatter" }).texturingMode).toBe("postScatter");
  });

  it("tells a changed profile from an unchanged one by the file it would write", () => {
    expect(sameProfile(base, defaultDiffusionProfile())).toBe(true);
    expect(sameProfile(base, patchProfile(base, { ior: 1.5 }))).toBe(false);
    expect(sameProfile(base, patchProfile(base, { ior: base.ior }))).toBe(true);
  });
});

describe("the asset format", () => {
  it("starts a new file as the skin defaults and reads it back unchanged", () => {
    const text = diffusionProfileFormat.format(diffusionProfileFormat.empty());
    expect(text).toBe(formatDiffusionProfile(defaultDiffusionProfile()));
    const read = diffusionProfileFormat.parse(JSON.parse(text), "materials/skin.diffusion.json");
    expect(read.problems).toEqual([]);
    expect(read.value.scatteringColor.toHex()).toBe("#d1593a");
    expect(read.value.multiplier).toBe(3);
  });

  it("reports a bad value as a problem, and reads a missing file as the defaults", () => {
    const read = diffusionProfileFormat.parse({ format: "myco.diffusion@1", ior: 0.2 }, "a.diffusion.json");
    expect(read.problems.map((p) => p.message).join(" ")).toContain("ior");
    expect(diffusionProfileFormat.parse(undefined, "a.diffusion.json").problems).toEqual([]);
  });
});
