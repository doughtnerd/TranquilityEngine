// ADR 0827 §6.2 (task A11): a plugin's shader code moved into a `SlotContribution` and registered through the Babylon
// host's slot registry reaches the same shader text as the plugin's own `MycoMaterialPlugin` path, byte for byte, in
// both languages. Four plugins unlike each other: the LOD crossfade (whole-stage slots in both stages, its text per
// language), the depth prepass cut (one text for both languages), the geometry flags (named points of the `value` kind
// in the output half, a uniform, a define) and dynamic GI's receiver (lighting slots of two kinds, two of them at layer
// 2, private definitions and samplers).
import { Scene } from "@babylonjs/core/scene.js";
import { UnregisterAllMaterialPlugins } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { describe, expect, it } from "vitest";
import type { SlotContribution } from "../feature/slots";
import { nullEngine, shaderText, type ShaderText } from "../../tests/pbrShaderSource";
import { BabylonSlotRegistry } from "./babylonSlots";
import { DEPTH_PREPASS_ALPHA, MycoDepthPrepassAlphaPlugin } from "./depthPrepassAlpha";
import { GEOMETRY_TAGS_UNIFORM, MycoGeometryFlagsPlugin } from "./geometryFlags";
import { GI_IRRADIANCE_GLSL, GI_IRRADIANCE_WGSL, GI_RADIANCE_GLSL, GI_RADIANCE_WGSL, MycoGiPlugin } from "./giMaterial";
import { lodFadeCode, MycoLodFadePlugin } from "./lodFade";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections, type PbrLanguage } from "./pbrInjection";
import { slotInjections, slotUniforms } from "./slotInjection";

const lodW = lodFadeCode(ShaderLanguage.WGSL);
const lodG = lodFadeCode(ShaderLanguage.GLSL);

/** `lodFade.ts`'s four points, as slots. */
const LOD_FADE: SlotContribution = {
  owner: "MycoLodFade",
  slots: [
    { slot: "vertex.definitions", wgsl: lodW.vertexDefinitions, glsl: lodG.vertexDefinitions },
    { slot: "vertex.end", wgsl: lodW.vertexEnd, glsl: lodG.vertexEnd },
    { slot: "fragment.definitions", wgsl: lodW.fragmentDefinitions, glsl: lodG.fragmentDefinitions },
    { slot: "fragment.begin", wgsl: lodW.fragmentBegin, glsl: lodG.fragmentBegin },
  ],
};

/** `depthPrepassAlpha.ts`'s cut: one text for both languages, so no `glsl`. */
const DEPTH_PREPASS: SlotContribution = {
  owner: "MycoDepthPrepassAlpha",
  slots: [{ slot: "fragment.alpha", wgsl: `#ifdef MYCO_PREPASS_ALPHA\nif (alpha < ${DEPTH_PREPASS_ALPHA}) { discard; }\n#endif\n` }],
};

/** `geometryFlags.ts`'s two outputs, its uniform and its always-on define. */
const GEOMETRY_FLAGS: SlotContribution = {
  owner: "MycoGeometryFlags",
  features: ["MYCO_GEOMETRY_TAGS"],
  uniforms: [{ name: GEOMETRY_TAGS_UNIFORM, type: "vec2f" }],
  slots: [
    { slot: "geometryNormalAlpha", wgsl: `writeGeometryInfo*uniforms.${GEOMETRY_TAGS_UNIFORM}.x`, glsl: `writeGeometryInfo*${GEOMETRY_TAGS_UNIFORM}.x` },
    { slot: "linearVelocityBlue", wgsl: `writeGeometryInfo*uniforms.${GEOMETRY_TAGS_UNIFORM}.y`, glsl: `writeGeometryInfo*${GEOMETRY_TAGS_UNIFORM}.y` },
  ],
};

// `giMaterial.ts`'s private text, as the plugin spells it.
const GI_D = "mycoGiDiffuse";
const GI_S = "mycoGiSpecular";
const GI_DEFINITIONS_WGSL = `#ifdef MYCO_GI\nvar ${GI_D}Sampler: sampler;\nvar ${GI_D}: texture_2d<f32>;\nvar ${GI_S}Sampler: sampler;\nvar ${GI_S}: texture_2d<f32>;\n#endif\n`;
const GI_DEFINITIONS_GLSL = `#ifdef MYCO_GI\nuniform sampler2D ${GI_D};\nuniform sampler2D ${GI_S};\n#endif\n`;
const GI_COAT_WGSL = `#ifdef MYCO_GI\nenvironmentClearCoatRadiance = vec4f(textureLoad(${GI_S}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${GI_S})) - 1.0)), 0).rgb / max(vLightingIntensity.z, 1e-4), environmentClearCoatRadiance.a);\n#endif`;
const GI_COAT_GLSL = `#ifdef MYCO_GI\nenvironmentClearCoatRadiance = vec4(texelFetch(${GI_S}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${GI_S}, 0) - 1), 0).rgb / max(vLightingIntensity.z, 1e-4), environmentClearCoatRadiance.a);\n#endif`;

/** Dynamic GI's receiver: lighting slots reading the pixel and the terms they replace. */
const GI: SlotContribution = {
  owner: "MycoGi",
  textures: [
    { name: GI_D, dim: "2d" },
    { name: GI_S, dim: "2d" },
  ],
  slots: [
    { slot: "fragment.definitions", wgsl: GI_DEFINITIONS_WGSL, glsl: GI_DEFINITIONS_GLSL },
    { slot: "irradiance", wgsl: GI_IRRADIANCE_WGSL, glsl: GI_IRRADIANCE_GLSL, layer: 2, reads: ["frag_coord", "env_irradiance"] },
    { slot: "probeReflection", wgsl: GI_RADIANCE_WGSL, glsl: GI_RADIANCE_GLSL, layer: 2, reads: ["frag_coord", "env_radiance"] },
    { slot: "clearcoatRadiance", wgsl: GI_COAT_WGSL, glsl: GI_COAT_GLSL, reads: ["frag_coord", "coat_radiance"] },
  ],
};

interface Case {
  readonly name: string;
  readonly contribution: SlotContribution;
  readonly plugin: (material: PBRMaterial) => MycoMaterialPlugin;
  /** Text of the plugin's in its fragment shader. */
  readonly marker: string;
}

const CASES: Case[] = [
  { name: "LOD crossfade", contribution: LOD_FADE, plugin: (m) => new MycoLodFadePlugin(m), marker: "mycoBayer4" },
  { name: "depth prepass cut", contribution: DEPTH_PREPASS, plugin: (m) => new MycoDepthPrepassAlphaPlugin(m), marker: "MYCO_PREPASS_ALPHA" },
  { name: "geometry flags", contribution: GEOMETRY_FLAGS, plugin: (m) => new MycoGeometryFlagsPlugin(m), marker: `writeGeometryInfo*` },
  { name: "dynamic GI", contribution: GI, plugin: (m) => new MycoGiPlugin(m), marker: "environmentClearCoatRadiance = vec" },
];

/**
 * The shader text of a plain PBR material carrying the plugin, and of one made after the contribution is registered
 * through the host's registry. Babylon's registered plugins are dropped first (the engine's always-on plugins register
 * on import and again whenever an engine is disposed), so each material carries one plugin, its own.
 */
async function bothTexts(c: Case, language: PbrLanguage): Promise<{ plugin: ShaderText; contribution: ShaderText; entries: [unknown, unknown] }> {
  const engine = nullEngine(language);
  UnregisterAllMaterialPlugins();
  const scene = new Scene(engine);
  try {
    const withPlugin = new PBRMaterial("plugin", scene);
    const plugin = c.plugin(withPlugin);
    const registry = new BabylonSlotRegistry();
    const remove = registry.register(c.contribution);
    const withContribution = new PBRMaterial("contribution", scene);
    remove();
    const lang = language === "wgsl" ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
    const entries: [unknown, unknown] = [
      ["vertex", "fragment"].map((s) => Object.entries(plugin.getCustomCode(s, lang) ?? {})),
      ["vertex", "fragment"].map((s) => Object.entries(slotInjections(c.contribution, s as "vertex" | "fragment", language) ?? {})),
    ];
    return { plugin: await shaderText(withPlugin), contribution: await shaderText(withContribution), entries };
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

describe("slotInjections", () => {
  it("hands a named point's code, text around a restated statement included, to pbrInjections in the contribution's order", () => {
    const c: SlotContribution = {
      owner: "Wave",
      slots: [
        { slot: "vertex.definitions", wgsl: "// defs" },
        { slot: "worldPosition", wgsl: { before: "positionUpdated.y += 1.0;", after: "vMycoW = worldPos;" }, glsl: { before: "positionUpdated.y += 1.0;", after: "vMycoW = worldPos;" } },
        { slot: "vertex.end", wgsl: "// end", glsl: null },
      ],
    };
    expect(Object.entries(slotInjections(c, "vertex", "wgsl")!)).toEqual([["CUSTOM_VERTEX_DEFINITIONS", "// defs"], ...Object.entries(pbrInjections("wgsl", "vertex", { worldPosition: { before: "positionUpdated.y += 1.0;", after: "vMycoW = worldPos;" } })), ["CUSTOM_VERTEX_MAIN_END", "// end"]]);
    // null: none in GLSL; left out: the WGSL text serves.
    expect(Object.keys(slotInjections(c, "vertex", "glsl")!)).toEqual(["CUSTOM_VERTEX_DEFINITIONS", ...Object.keys(pbrInjections("glsl", "vertex", { worldPosition: "" }))]);
    expect(slotInjections(c, "fragment", "wgsl")).toBeNull();
  });

  it("gives a layer its own keys, as pbrInjections does", () => {
    const c: SlotContribution = { owner: "L", slots: [{ slot: "directDiffuse", wgsl: "info.diffuse *= 0.5;", reads: [], layer: 1 }] };
    expect(slotInjections(c, "fragment", "glsl")).toEqual(pbrInjections("glsl", "fragment", { directDiffuse: "info.diffuse *= 0.5;" }, { layer: 1 }));
  });

  it("refuses the same slot twice at one layer, and text around a whole-stage slot", () => {
    expect(() => slotInjections({ owner: "Twice", slots: [{ slot: "fragment.begin", wgsl: "a" }, { slot: "fragment.begin", wgsl: "b" }] }, "fragment", "wgsl")).toThrow(/twice at one layer/);
    expect(() => slotInjections({ owner: "Around", slots: [{ slot: "fragment.end", wgsl: { before: "a" } }] }, "fragment", "wgsl")).toThrow(/takes plain text/);
  });

  it("declares uniforms as Babylon's plugins do, and refuses a type they can't", () => {
    expect(slotUniforms({ owner: "U", slots: [], uniforms: [{ name: "a", type: "f32" }, { name: "b", type: "vec3f" }, { name: "c", type: "mat4x4f" }] })).toEqual([
      { name: "a", size: 1, type: "float" },
      { name: "b", size: 3, type: "vec3" },
      { name: "c", size: 16, type: "mat4" },
    ]);
    expect(() => slotUniforms({ owner: "U", slots: [], uniforms: [{ name: "i", type: "i32" }] })).toThrow(/no uniform of type i32/);
  });
});

describe("the composer's lint on the Babylon paths", () => {
  const BAD: SlotContribution = { owner: "Bad", slots: [{ slot: "lightShadow", wgsl: "shadow *= 0.5;", reads: ["uv"] }] };

  class Contributed extends MycoMaterialPlugin {
    constructor(
      material: PBRMaterial,
      private readonly c: SlotContribution,
    ) {
      super(material, c.owner, 500, {});
      this.register();
    }
    override getClassName(): string {
      return `Contributed_${this.c.owner}`;
    }
    override slotContribution(): SlotContribution {
      return this.c;
    }
  }

  it("refuses a lighting slot's read the slot doesn't provide, in a plugin and in the registry", () => {
    const engine = nullEngine("wgsl");
    UnregisterAllMaterialPlugins();
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      expect(() => new Contributed(m, BAD)).toThrow(/refuses the plugin "Bad".*reads "uv"/);
      expect(m.pluginManager?.getPlugin("Bad") ?? null).toBeNull();
      expect(() => new Contributed(m, { owner: "Good", slots: [{ slot: "lightShadow", wgsl: "shadow *= 0.5;", reads: ["shadow"] }] })).not.toThrow();
      expect(() => new BabylonSlotRegistry().register(BAD)).toThrow(/refuses a contribution.*reads "uv"/);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("a contribution reaches the plugin's shader text (ADR 0827 §6.2)", () => {
  for (const c of CASES) {
    for (const language of ["wgsl", "glsl"] as const) {
      it(`${c.name}, ${language}`, async () => {
        const { plugin, contribution, entries } = await bothTexts(c, language);
        // The entries Babylon is handed: the same keys, in the same order, with the same text.
        expect(entries[1]).toEqual(entries[0]);
        // The shader Babylon composes from them, byte for byte.
        expect(contribution.vertex).toBe(plugin.vertex);
        expect(contribution.fragment).toBe(plugin.fragment);
        // And the plugin's code is in it (the comparison isn't of two plain shaders).
        expect(plugin.fragment).toContain(c.marker);
      });
    }
  }
});
