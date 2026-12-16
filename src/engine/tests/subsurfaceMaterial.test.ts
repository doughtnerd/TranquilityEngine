// ADR 0785 §5.2–5.3: diffusion profiles on materials and the `subsurface` built-in shader. Reads the shader text
// Babylon compiles (ADR 0225) in WGSL and GLSL, with and without uniform buffers, for skin with and without a profile
// and for `subsurface` in both modes; what the plugin binds and hands Babylon's translucency for each transmission; the
// ior → F0 rule; and the material settings, the profile references and the stamp that rebuilds a material.
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings, builtinTextureSlots } from "../render/babylon/builtinMaterials";
import { DEFAULT_SKIN_PARAMS, setSkin, skinPlugin, subsurfaceScene } from "../render/babylon/skinMaterial";
import { SUBSURFACE_DEFINE } from "../render/babylon/subsurfaceOutput";
import { diffusionProfileFile, resolveDiffusionProfile } from "../render/diffusionProfiles";
import { isStampCurrent, resolveMaterial, type AssetRead } from "../render/materialResolution";
import { diffusionProfileOf, iorF0, type DiffusionProfile } from "../render/subsurface";
import { Assets } from "../scene/Assets";
import { builtinDiffusionProfile, DIFFUSION_PROFILE_FORMAT, FOLIAGE_DIFFUSION_PROFILE, SKIN_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE } from "../scene/diffusionProfile";
import { defaultMaterialSettings, formatMaterial, parseMaterial, type MaterialSettings } from "../scene/material";
import { nullEngine, shaderText } from "./pbrShaderSource";

const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);
const profileOf = (ref: string): DiffusionProfile => diffusionProfileOf(builtinDiffusionProfile(ref)!);
/** A profile file: soft (pre- and post-scatter) with a shading power of 2 and thin transmission. */
const SOFT = { format: DIFFUSION_PROFILE_FORMAT, scatteringColor: "#ff8040", multiplier: 5, ior: 1.33, texturingMode: "prePostScatter", diffuseShadingPower: 2, transmission: "thin", thicknessRange: [0.5, 4] };

afterEach(() => {
  Graphics._apply("High");
  Assets.clearSources();
});

/** A texture a NullEngine counts as loaded (it never uploads one). */
function readyTexture(scene: Scene): RawTexture {
  const t = RawTexture.CreateRGBATexture(new Uint8Array([200, 128, 128, 255]), 1, 1, scene);
  t.getInternalTexture()!.isReady = true;
  return t;
}

/** What the plugin binds: each `updateFloat4` by name. */
function bound(m: PBRMaterial): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  const ubo = { updateFloat4: (name: string, x: number, y: number, z: number, w: number) => (out[name] = [x, y, z, w]), setTexture: () => undefined } as unknown as UniformBuffer;
  const scene = m.getScene();
  skinPlugin(m)!.bindForSubMesh(ubo, scene, scene.getEngine());
  return out;
}

const settings = (shader: MaterialSettings["shader"], over: Partial<MaterialSettings> = {}): MaterialSettings => ({ ...defaultMaterialSettings(shader), ...over });

for (const language of ["wgsl", "glsl"] as const) for (const ubo of [false, true]) {
  describe(`diffusion profiles and the subsurface shader (ADR 0785 §5.2), ${language}${ubo ? " with uniform buffers" : ""}`, () => {
    const wgsl = language === "wgsl";
    const u = (name: string) => (wgsl ? `uniforms.${name}` : name);

    /** The shader text of a material (`setup`), drawn with the subsurface pass's diffuse target (`diffusePass`) or plainly. */
    async function text(setup: (m: PBRMaterial, scene: Scene) => void, diffusePass = true) {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      const id = engine.createRenderPassId("subsurface test");
      if (diffusePass) {
        const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
        configuration.defines["PREPASS_COLOR_INDEX"] = 0;
        configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
        MaterialHelperGeometryRendering._PrepareConfiguration(id, [0, 1], [0]);
      }
      const previous = engine.currentRenderPassId;
      engine.currentRenderPassId = id;
      try {
        const m = new PBRMaterial("m", scene);
        setup(m, scene);
        return await shaderText(m);
      } finally {
        engine.currentRenderPassId = previous;
        if (diffusePass) MaterialHelperGeometryRendering.DeleteConfiguration(id);
        scene.dispose();
        engine.dispose();
      }
    }

    const outputLine = (diffuse: string, alpha: string) =>
      wgsl ? `fragmentOutputs.fragData1 = vec4f((${diffuse}), ${alpha});` : `WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((${diffuse}), ${alpha}));`;
    const vec3 = wgsl ? "vec3f" : "vec3";
    const plainAlpha = `2.0 + (${u("mycoSkinScatter")}.w)`;
    const maskedAlpha = `2.0 + (${u("mycoSkinScatter")}.w) + 0.75 * (1.0 - clamp(mycoSssMaskValue, 0.0, 1.0))`;

    it("keeps skin without a profile as it was: the dual lobe, the plain diffuse target, no profile defines", async () => {
      const t = await text((m) => applyBuiltinSettings(m, settings("skin")));
      for (const name of ["MYCO_SKIN", "MYCO_SKIN_DUAL", SUBSURFACE_DEFINE]) expect(defined(t.defines, name)).toBe(true);
      for (const name of ["MYCO_SSS_PREPOST", "MYCO_SSS_POWER", "MYCO_SSS_MASK", "MYCO_SSS_MASKMAP", "MYCO_SKIN_PREINTEGRATED"]) expect(defined(t.defines, name)).toBe(false);
      // The branch these defines choose is ADR 0691's line, character for character.
      expect(t.fragment).toContain(outputLine(`irradiance / max(surfaceAlbedo, ${vec3}(0.0001))`, plainAlpha));
      expect(t.fragment).toMatch(/#ifdef MYCO_SKIN_DUAL\s*info\.specular = info\.specular \* mycoSkinLobeFactor\(/);
      expect(t.fragment.split("\n").filter((l) => l.trim() === ";")).toEqual([]);
    });

    it("draws `subsurface` without skin's second lobe, scattered by the pass, its mask in the diffuse target's alpha", async () => {
      const t = await text((m) => applyBuiltinSettings(m, settings("subsurface")));
      for (const name of ["MYCO_SKIN", SUBSURFACE_DEFINE]) expect(defined(t.defines, name)).toBe(true);
      for (const name of ["MYCO_SKIN_DUAL", "MYCO_SSS_MASK", "MYCO_SSS_PREPOST", "MYCO_SKIN_PREINTEGRATED"]) expect(defined(t.defines, name)).toBe(false);
      const masked = await text((m, scene) => {
        applyBuiltinSettings(m, settings("subsurface", { subsurfaceMask: 0.4, subsurfaceMaskMap: "textures/mask.png" }));
        for (const slot of builtinTextureSlots(m, settings("subsurface", { subsurfaceMaskMap: "textures/mask.png" }))) slot.apply(readyTexture(scene));
      });
      for (const name of ["MYCO_SSS_MASK", "MYCO_SSS_MASKMAP", "MAINUV1"]) expect(defined(masked.defines, name)).toBe(true);
      expect(masked.fragment).toContain(`mycoSssMaskValue = ${u("mycoSssParams")}.x;`);
      expect(masked.fragment).toContain(wgsl ? "mycoSssMaskValue = mycoSssMaskValue * textureSample(mycoSssMaskMap, mycoSssMaskMapSampler, fragmentInputs.vMainUV1).r;" : "mycoSssMaskValue = mycoSssMaskValue * texture(mycoSssMaskMap, vMainUV1).r;");
      expect(masked.fragment).toContain(outputLine(`irradiance / max(surfaceAlbedo, ${vec3}(0.0001))`, maskedAlpha));
      // In the material's uniform buffer, beside skin's (GLSL without one declares the plugin's uniforms as skin's: neither is in the text).
      const declared = (name: string) => new RegExp(wgsl ? `${name}\\s*:\\s*vec4` : `vec4 ${name};`).test(masked.fragment);
      expect(declared("mycoSssParams")).toBe(declared("mycoSkinLobes"));
      if (wgsl || ubo) expect(declared("mycoSssParams")).toBe(true);
    });

    it("shades `subsurface` in transmission mode by the profile's transmission alone: no pass, no pre-integration", async () => {
      for (const pass of [true, false]) {
        const t = await text((m) => applyBuiltinSettings(m, settings("subsurface", { subsurfaceMode: "transmission", diffusionProfile: FOLIAGE_DIFFUSION_PROFILE })), pass);
        expect(defined(t.defines, "MYCO_SKIN")).toBe(true);
        for (const name of [SUBSURFACE_DEFINE, "MYCO_SKIN_PREINTEGRATED", "MYCO_SKIN_DUAL", "MYCO_SSS_MASK"]) expect(defined(t.defines, name)).toBe(false);
        expect(defined(t.defines, "SS_TRANSLUCENCY")).toBe(true);
      }
    });

    it("pre-integrates a scattering `subsurface` on the tier without the pass", async () => {
      Graphics._apply("Low");
      const t = await text((m) => applyBuiltinSettings(m, settings("subsurface", { subsurfaceMask: 0.5 })));
      expect(defined(t.defines, "MYCO_SKIN_PREINTEGRATED")).toBe(true);
      for (const name of [SUBSURFACE_DEFINE, "MYCO_SSS_MASK", "MYCO_SSS_PREPOST", "MYCO_SKIN_DUAL"]) expect(defined(t.defines, name)).toBe(false);
    });

    it("writes the light before √albedo for a pre- and post-scatter profile, and raises N·L to its shading power", async () => {
      Assets.addSource(Assets.fromObject({ "profiles/soft.diffusion.json": SOFT }));
      for (const shader of ["skin", "subsurface"] as const) {
        const t = await text((m) => applyBuiltinSettings(m, settings(shader, { diffusionProfile: "profiles/soft.diffusion.json" })));
        for (const name of ["MYCO_SSS_PREPOST", "MYCO_SSS_POWER"]) expect(defined(t.defines, name)).toBe(true);
        expect(defined(t.defines, "MYCO_SKIN_DUAL")).toBe(shader === "skin");
        expect(t.fragment).toContain(outputLine(`irradiance / max(sqrt(surfaceAlbedo), ${vec3}(0.0001))`, plainAlpha));
        expect(t.fragment).toContain(`info.diffuse = info.diffuse * pow(max(preInfo.NdotL, 0.0001), ${u("mycoSssParams")}.y - 1.0);`);
      }
      // The built-in wax is pre- and post-scatter at power 1; pre-integrated (no pass) there's no √albedo to undo.
      const wax = await text((m) => applyBuiltinSettings(m, settings("subsurface", { diffusionProfile: WAX_DIFFUSION_PROFILE })));
      expect(defined(wax.defines, "MYCO_SSS_PREPOST")).toBe(true);
      expect(defined(wax.defines, "MYCO_SSS_POWER")).toBe(false);
      Graphics._apply("Low");
      const low = await text((m) => applyBuiltinSettings(m, settings("subsurface", { diffusionProfile: WAX_DIFFUSION_PROFILE })));
      expect(defined(low.defines, "MYCO_SSS_PREPOST")).toBe(false);
    });

    it("gives the eye's sclera its profile", async () => {
      const t = await text((m) => applyBuiltinSettings(m, settings("eye", { diffusionProfile: WAX_DIFFUSION_PROFILE })));
      expect(defined(t.defines, "MYCO_SSS_PREPOST")).toBe(true);
      expect(defined(t.defines, "MYCO_SKIN_DUAL")).toBe(true);
    });
  });
}

describe("profiles on the skin plugin (ADR 0785 §5.2–5.3)", () => {
  function withScene(body: (scene: Scene) => void): void {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      body(scene);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  }

  it("binds an empty profile's distances as ADR 0691 did: radius × the scattering colour, clamped", () => {
    withScene((scene) => {
      const m = new PBRMaterial("m", scene);
      const s = settings("skin", { scatteringColor: Color.from("#ff8000"), scatteringRadius: 4 });
      applyBuiltinSettings(m, s);
      const v = skinPlugin(m)!.values;
      const old = (c: number) => Math.max(1e-4, 4 * Math.min(Math.max(c, 0), 1));
      const scatter = bound(m)["mycoSkinScatter"]!;
      for (let c = 0; c < 3; c++) expect(scatter[c]).toBeCloseTo(old(v.scatteringColor[c]!), 6);
      expect(bound(m)["mycoSssParams"]).toEqual([1, 1, 0, 0]);
      // ADR 0691's translucency: the scattering colour's tint, 0–1 thickness, no translucency colour.
      expect(m.subSurface.tintColor.asArray()).toEqual([...v.scatteringColor]);
      expect(m.subSurface.translucencyColor).toBeNull();
      expect([m.subSurface.minimumThickness, m.subSurface.maximumThickness]).toEqual([0, 1]);
      expect(m.metallicF0Factor).toBe(0.7);
    });
  });

  it("hands Babylon's translucency the profile's transmission: none, thin and thick (thick reads the thickness map)", () => {
    withScene((scene) => {
      const m = new PBRMaterial("m", scene);
      const foliage = profileOf(FOLIAGE_DIFFUSION_PROFILE);
      const wax = profileOf(WAX_DIFFUSION_PROFILE);
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile: foliage });
      const s = m.subSurface;
      expect(s.isTranslucencyEnabled).toBe(true);
      expect(s.translucencyIntensity).toBe(0.6);
      expect(s.tintColor.asArray()).toEqual([1, 1, 1]);
      for (let c = 0; c < 3; c++) expect(s.translucencyColor!.asArray()[c]).toBeCloseTo(foliage.transmissionTint[c]!, 6);
      expect(s.minimumThickness).toBeCloseTo(0.05e-3, 9);
      expect(s.maximumThickness).toBeCloseTo(0.5e-3, 9);
      const widest = 0.6 * Math.max(...foliage.color.map((c) => Math.min(Math.max(c, 0), 1)));
      expect(Math.max(s.diffusionDistance.r, s.diffusionDistance.g, s.diffusionDistance.b)).toBeCloseTo(widest * 1e-3, 7);
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile: wax }); // thick
      expect(s.isTranslucencyEnabled).toBe(true);
      expect([s.minimumThickness, s.maximumThickness]).toEqual([1e-3, 20e-3]);
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile: { ...wax, worldScale: 2 } });
      expect([s.minimumThickness, s.maximumThickness]).toEqual([0.5e-3, 10e-3]); // a world twice as large per metre
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile: { ...wax, transmission: "none" } });
      expect(s.isTranslucencyEnabled).toBe(false);
      // Skin's translucency stays the strength: 0 transmits nothing whatever the profile.
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0, profile: wax });
      expect(s.isTranslucencyEnabled).toBe(false);
      // `subsurface` transmits fully.
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0, profile: foliage, subsurface: { mask: 1, mode: "transmission" } });
      expect(s.isTranslucencyEnabled).toBe(true);
      expect(s.translucencyIntensity).toBe(1);
    });
  });

  it("puts scattering materials in the scene's subsurface pass, and keeps transmission-only ones out", () => {
    withScene((scene) => {
      const marble = new PBRMaterial("marble", scene);
      const leaf = new PBRMaterial("leaf", scene);
      applyBuiltinSettings(marble, settings("subsurface", { diffusionProfile: WAX_DIFFUSION_PROFILE }));
      applyBuiltinSettings(leaf, settings("subsurface", { subsurfaceMode: "transmission", diffusionProfile: FOLIAGE_DIFFUSION_PROFILE }));
      const sss = subsurfaceScene(scene);
      expect(sss.size).toBe(1);
      applyBuiltinSettings(leaf, settings("subsurface", { diffusionProfile: FOLIAGE_DIFFUSION_PROFILE }));
      expect(sss.size).toBe(2);
      applyBuiltinSettings(marble, settings("subsurface", { subsurfaceMode: "transmission" }));
      expect(sss.size).toBe(1);
      applyBuiltinSettings(leaf, settings("lit"));
      expect(sss.size).toBe(0);
      expect(skinPlugin(leaf)).toBeNull();
    });
  });

  it("takes the built-in Skin profile for `subsurface` without one, and binds the mask clamped", () => {
    withScene((scene) => {
      const m = new PBRMaterial("m", scene);
      applyBuiltinSettings(m, settings("subsurface", { subsurfaceMask: 1.7 }));
      const p = skinPlugin(m)!;
      expect(p.profile).toEqual(profileOf(SKIN_DIFFUSION_PROFILE));
      expect(bound(m)["mycoSssParams"]![0]).toBe(1);
      applyBuiltinSettings(m, settings("subsurface", { subsurfaceMask: 0.25 }));
      expect(bound(m)["mycoSssParams"]![0]).toBe(0.25);
      expect(m.subSurface.isTranslucencyEnabled).toBe(true); // Skin's thick transmission
    });
  });

  it("sets F0 from the profile's ior unless the material sets its own specular intensity", () => {
    withScene((scene) => {
      const m = new PBRMaterial("m", scene);
      expect(iorF0(1.5)).toBeCloseTo(0.04, 10);
      expect(iorF0(1.4)).toBeCloseTo((0.4 / 2.4) ** 2, 10);
      applyBuiltinSettings(m, settings("skin", { diffusionProfile: WAX_DIFFUSION_PROFILE }));
      expect(m.metallicF0Factor).toBeCloseTo(iorF0(1.44) / 0.04, 6);
      applyBuiltinSettings(m, settings("subsurface", { diffusionProfile: FOLIAGE_DIFFUSION_PROFILE }));
      expect(m.metallicF0Factor).toBeCloseTo(iorF0(1.45) / 0.04, 6);
      applyBuiltinSettings(m, settings("skin", { diffusionProfile: WAX_DIFFUSION_PROFILE, specularIntensity: 0.9 }));
      expect(m.metallicF0Factor).toBe(0.9);
      applyBuiltinSettings(m, settings("skin"));
      expect(m.metallicF0Factor).toBe(0.7);
    });
  });

  it("draws a skin whose profile file is missing or bad without one, as before profiles", () => {
    withScene((scene) => {
      Assets.addSource(Assets.fromObject({ "profiles/bad.diffusion.json": { format: "nope" } }));
      for (const ref of ["profiles/missing.diffusion.json", "profiles/bad.diffusion.json", "builtin:diffusion/nope"]) {
        const m = new PBRMaterial(ref, scene);
        applyBuiltinSettings(m, settings("skin", { diffusionProfile: ref }));
        expect(skinPlugin(m)!.values.profile).toBeNull();
        expect(m.subSurface.translucencyColor).toBeNull();
      }
    });
  });
});

describe("diffusion profile references (ADR 0785 §5.2)", () => {
  const read: AssetRead = (p) => (p === "asset:profiles/soft.diffusion.json" || p === "profiles/soft.diffusion.json" ? SOFT : undefined);

  it("resolves none, the built-ins and project files, reporting what it can't use", () => {
    expect(resolveDiffusionProfile("", read)).toEqual({ resolved: null, problems: [] });
    const wax = resolveDiffusionProfile(WAX_DIFFUSION_PROFILE, read);
    expect(wax.problems).toEqual([]);
    expect(wax.resolved!.asset.ior).toBe(1.44);
    expect(wax.resolved!.profile).toEqual(profileOf(WAX_DIFFUSION_PROFILE));
    const soft = resolveDiffusionProfile("asset:profiles/soft.diffusion.json", read, "m.material.json");
    expect(soft.problems).toEqual([]);
    expect(soft.resolved!.profile).toMatchObject({ multiplier: 5, texturingMode: "prePostScatter", diffuseShadingPower: 2, transmission: "thin", thicknessRange: [0.5, 4] });
    expect(resolveDiffusionProfile("builtin:diffusion/nope", read, "m").problems[0]).toMatch(/^m: there is no built-in diffusion profile/);
    expect(resolveDiffusionProfile("profiles/gone.diffusion.json", read, "m").problems[0]).toMatch(/^m: diffusion profile "profiles\/gone\.diffusion\.json" isn't in the project/);
    const bad = resolveDiffusionProfile("profiles/bad.diffusion.json", () => ({ format: "nope" }), "m");
    expect(bad.resolved).toBeNull();
    expect(bad.problems[0]).toMatch(/^m: /);
    expect(diffusionProfileFile("")).toBeNull();
    expect(diffusionProfileFile(SKIN_DIFFUSION_PROFILE)).toBeNull();
    expect(diffusionProfileFile("asset:profiles/soft.diffusion.json")).toBe("profiles/soft.diffusion.json");
  });

  it("rebuilds a material when the profile file it names changes", () => {
    const files = new Map<string, unknown>([
      ["asset:skin.material.json", { format: "myco.material@1", shader: "skin", diffusionProfile: "profiles/soft.diffusion.json" }],
      ["asset:profiles/soft.diffusion.json", SOFT],
    ]);
    const r: AssetRead = (p) => files.get(p.startsWith("asset:") ? p : `asset:${p}`);
    const m = resolveMaterial("asset:skin.material.json", { shaderLevel: "high", target: "glsl", read: r });
    expect(m.settings!.diffusionProfile).toBe("profiles/soft.diffusion.json");
    expect(isStampCurrent(m.stamp, m.path, "high", r)).toBe(true);
    files.set("asset:profiles/soft.diffusion.json", { ...SOFT, multiplier: 6 });
    expect(isStampCurrent(m.stamp, m.path, "high", r)).toBe(false);
  });

  it("reads and writes a material's profile, mask and mode, writing only what isn't the default", () => {
    const { settings: s, problems } = parseMaterial({ format: "myco.material@1", shader: "subsurface", diffusionProfile: WAX_DIFFUSION_PROFILE, subsurfaceMask: 0.3, subsurfaceMode: "transmission", subsurfaceMaskMap: "textures/m.png" });
    expect(problems).toEqual([]);
    expect(s).toMatchObject({ shader: "subsurface", diffusionProfile: WAX_DIFFUSION_PROFILE, subsurfaceMask: 0.3, subsurfaceMode: "transmission", subsurfaceMaskMap: "textures/m.png" });
    expect(JSON.parse(formatMaterial(s))).toMatchObject({ diffusionProfile: WAX_DIFFUSION_PROFILE, subsurfaceMask: 0.3, subsurfaceMode: "transmission" });
    const plain = JSON.parse(formatMaterial(defaultMaterialSettings("subsurface"))) as Record<string, unknown>;
    expect(parseMaterial({ format: "myco.material@1", shader: "subsurface", subsurfaceMode: "glow", subsurfaceMask: 2 }).problems).toHaveLength(2);
    for (const key of ["diffusionProfile", "subsurfaceMask", "subsurfaceMode"]) expect(plain).not.toHaveProperty(key);
    expect(defaultMaterialSettings("skin")).toMatchObject({ diffusionProfile: "", subsurfaceMask: 1, subsurfaceMode: "scatter" });
  });
});
