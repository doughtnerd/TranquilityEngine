// ADR 0691 §1: parallax occlusion mapping on `lit` and `physical`. The material fields and their file format; Babylon's
// parallax on the material (its flags, scale and the tier's step count, read from the shader text Babylon compiles, in
// both languages); the composed normal + height maps, shared by pair and released; renderer overrides; and the
// shader graph's Parallax Occlusion node.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings, builtinParallaxMap, builtinTextureSlots } from "../render/babylon/builtinMaterials";
import { cloneMaterial } from "../render/babylon/materialClone";
import { applyBuiltinOverrides } from "../render/babylon/materialOverrides";
import { ParallaxMaps, parallaxPlugin, type ParallaxSources } from "../render/babylon/parallax";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { defaultMaterialSettings, formatMaterial, parallaxMode, parseMaterial, type MaterialSettings } from "../scene/material";
import { defaultShaderGraph, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";
import { nullEngine, shaderText } from "./pbrShaderSource";

const parse = (raw: Record<string, unknown>) => parseMaterial({ format: "myco.material@1", ...raw });
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);
const settings = (over: Partial<MaterialSettings>): MaterialSettings => ({ ...defaultMaterialSettings(), ...over });

/** A NullEngine that, like every WebGL2 and WebGPU device, has standard derivatives: Babylon draws bump maps only with them. */
function bumpEngine(language: "wgsl" | "glsl") {
  const engine = nullEngine(language);
  engine.getCaps().standardDerivatives = true;
  return engine;
}

/** A composed map's stand-in for the bump texture: flat normal, height in alpha. */
function bumpTexture(scene: Scene): Texture {
  const tex = RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 200]), 1, 1, scene);
  tex.getInternalTexture()!.isReady = true; // a NullEngine never uploads it
  return tex;
}

afterEach(() => Graphics._apply("High"));

describe("parallax material fields (ADR 0691 §1)", () => {
  it("default to no height map, a scale of 0.05 UV units and occlusion, which only a height map turns on", () => {
    const d = defaultMaterialSettings();
    expect([d.heightMap, d.heightScale, d.parallax]).toEqual(["", 0.05, "occlusion"]);
    expect(parallaxMode(d)).toBe("off");
    expect(parallaxMode(settings({ heightMap: "asset:h.png" }))).toBe("occlusion");
    expect(parallaxMode(settings({ shader: "physical", heightMap: "asset:h.png", parallax: "offset" }))).toBe("offset");
    expect(parallaxMode(settings({ heightMap: "asset:h.png", parallax: "off" }))).toBe("off");
    for (const shader of ["unlit", "hair", "sprite-lit", "asset:shaders/a.shadergraph.json"]) expect(parallaxMode(settings({ shader, heightMap: "asset:h.png" }))).toBe("off");
  });

  it("round-trip through the file, writing only what differs from the defaults", () => {
    const s = settings({ shader: "physical", heightMap: "asset:textures/bricks_h.png", heightScale: 0.08, parallax: "offset" });
    const json = JSON.parse(formatMaterial(s));
    expect(json).toMatchObject({ heightMap: "asset:textures/bricks_h.png", heightScale: 0.08, parallax: "offset" });
    const back = parse(json);
    expect(back.problems).toEqual([]);
    expect(back.settings).toEqual(s);
    const plain = JSON.parse(formatMaterial(settings({ heightMap: "asset:h.png" })));
    expect(plain).not.toHaveProperty("heightScale");
    expect(plain).not.toHaveProperty("parallax"); // occlusion is the default
  });

  it("report bad values and use the defaults", () => {
    const { settings: s, problems } = parse({ heightMap: 3, heightScale: 2, parallax: "deep" });
    expect([s.heightMap, s.heightScale, s.parallax]).toEqual(["", 0.05, "occlusion"]);
    expect(problems.map((p) => p.match(/"(\w+)"/)?.[1])).toEqual(["heightMap", "heightScale", "parallax"]);
  });

  it("send the height map to the composed parallax map, not to a texture slot of its own, and the normal map with it", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      const s = settings({ normalMap: "asset:n.png", normalScale: 0.5, heightMap: "asset:h.png" });
      expect(builtinTextureSlots(m, s).map((slot) => slot.image)).toEqual([]);
      const map = builtinParallaxMap(m, s)!;
      expect([map.normal, map.height]).toEqual(["n.png", "h.png"]);
      const tex = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      map.apply(tex);
      expect(m.bumpTexture).toBe(tex);
      expect(tex.level).toBe(0.5);
      // No normal map: a flat one, at full strength. Parallax off: the normal map draws as usual, the height map not at all.
      expect(builtinParallaxMap(m, settings({ heightMap: "asset:h.png" }))!.normal).toBe("");
      const off = settings({ normalMap: "asset:n.png", heightMap: "asset:h.png", parallax: "off" });
      expect(builtinParallaxMap(m, off)).toBeNull();
      expect(builtinTextureSlots(m, off).map((slot) => slot.image)).toEqual(["n.png"]);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

for (const language of ["wgsl", "glsl"] as const) {
  describe(`parallax on Babylon's PBR material (ADR 0691 §1), ${language}`, () => {
    /** The shader text of a material set from `s`, with a bump texture (the composed map's place) and no albedo texture. */
    async function text(s: MaterialSettings, bump = true) {
      const engine = bumpEngine(language);
      const scene = new Scene(engine);
      try {
        const m = new PBRMaterial("m", scene);
        applyBuiltinSettings(m, s);
        if (bump) m.bumpTexture = bumpTexture(scene);
        return { m, ...(await shaderText(m)) };
      } finally {
        scene.dispose();
        engine.dispose();
      }
    }

    it("sets Babylon's parallax flags and scale from the material", async () => {
      const { m } = await text(settings({ heightMap: "asset:h.png", heightScale: 0.08 }));
      expect([m.useParallax, m.useParallaxOcclusion, m.parallaxScaleBias]).toEqual([true, true, 0.08]);
      const offset = await text(settings({ shader: "physical", heightMap: "asset:h.png", parallax: "offset" }));
      expect([offset.m.useParallax, offset.m.useParallaxOcclusion]).toEqual([true, false]);
      const none = await text(settings({}));
      expect(none.m.useParallax).toBe(false);
      expect(parallaxPlugin(none.m)).toBeNull();
    });

    it("draws occlusion with the tier's step count, without needing an albedo texture", async () => {
      for (const [tier, steps] of [["Medium", 8], ["High", 16], ["Ultra", 32]] as const) {
        Graphics._apply(tier);
        const t = await text(settings({ heightMap: "asset:h.png" }));
        expect(defined(t.defines, "PARALLAX")).toBe(true);
        expect(defined(t.defines, "PARALLAXOCCLUSION")).toBe(true);
        expect(t.defines).toMatch(new RegExp(`#define MYCO_PARALLAX_STEPS ${steps}\\b`));
        const constants = language === "wgsl" ? [`const maxSamples: f32 = ${steps}.0;`, `const iMaxSamples: i32 = ${steps};`] : [`const float maxSamples = ${steps}.0;`, `const int iMaxSamples = ${steps};`];
        for (const c of constants) expect(t.fragment).toContain(c);
        expect(t.fragment).not.toMatch(/maxSamples\s*(:\s*f32\s*)?=\s*15\./);
        // ADR 0751: the march ends at the hit, in place of Babylon's, which reads every step.
        expect(t.fragment).toContain("if (height>mycoRay)");
        expect(t.fragment).not.toContain("keepWorking");
      }
    });

    it("caps the march's offset and fades it out at grazing angles and far off (ADR 0763)", async () => {
      Graphics._apply("High");
      const t = await text(settings({ heightMap: "asset:h.png" }));
      // The offset's tangent is capped at 3, the fade runs from facing 0.25 down to 0.08 and from mip 2 to 4.
      expect(t.fragment).toMatch(/mycoFade=smoothstep\(0\.08,0\.25,abs\(dot\(vViewDirCoT,vNormalCoT\)\)\)\*\(1\.0-smoothstep\(2\.0,4\.0,mycoLod\)\)/);
      expect(t.fragment).toMatch(/mycoMax=vMaxOffset\*\(mycoFade\*min\(1\.0,3\.0\/max\(mycoTan,1e-4\)\)\)/);
      // The march strides Babylon's uncapped offset nowhere.
      expect(t.fragment).toContain("stepSize*mycoMax");
      expect(t.fragment).not.toContain("stepSize*vMaxOffset");
      // Nothing returns before the derivatives (WGSL's uniform control flow), and a fully faded pixel takes no offset.
      const march = t.fragment.slice(t.fragment.indexOf("mycoLod="));
      expect(march.indexOf("if (mycoFade<=0.0)")).toBeGreaterThan(0);
      expect(t.fragment.indexOf(language === "wgsl" ? "dpdx(texCoord)" : "dFdx(texCoord)")).toBeLessThan(t.fragment.indexOf("if (mycoFade<=0.0)"));
    });

    it("fades offset parallax out at grazing angles too (ADR 0763)", async () => {
      Graphics._apply("High");
      const t = await text(settings({ shader: "physical", heightMap: "asset:h.png", parallax: "offset" }));
      expect(t.fragment).toMatch(/texCoordOffset(: vec2f)?=heightScale\*viewDir\.xy\*height\*smoothstep\(0\.08,0\.25,abs\(viewDir\.z\)\);\s*(#|return)/); // the statement keeps its `;` (WGSL failed to parse without it)
    });

    it("falls back to offset parallax on a tier with no steps, and draws no parallax without a bump texture", async () => {
      Graphics._apply("Low");
      const low = await text(settings({ heightMap: "asset:h.png" }));
      expect(defined(low.defines, "PARALLAX")).toBe(true);
      expect(defined(low.defines, "PARALLAXOCCLUSION")).toBe(false);
      Graphics._apply("High");
      const offset = await text(settings({ heightMap: "asset:h.png", parallax: "offset" }));
      expect(defined(offset.defines, "PARALLAX")).toBe(true);
      expect(defined(offset.defines, "PARALLAXOCCLUSION")).toBe(false);
      const loading = await text(settings({ heightMap: "asset:h.png" }), false);
      expect(defined(loading.defines, "PARALLAX")).toBe(false);
    });

    it("compiles the new step count when the tier changes under a material", async () => {
      const engine = bumpEngine(language);
      const scene = new Scene(engine);
      try {
        const m = new PBRMaterial("m", scene);
        applyBuiltinSettings(m, settings({ heightMap: "asset:h.png" }));
        m.bumpTexture = bumpTexture(scene);
        const high = await shaderText(m);
        expect(high.defines).toMatch(/#define MYCO_PARALLAX_STEPS 16\b/);
        Graphics._apply("Ultra");
        parallaxPlugin(m)!.bindForSubMesh(); // what drawing the material does each frame
        const ultra = await shaderText(m);
        expect(ultra.defines).toMatch(/#define MYCO_PARALLAX_STEPS 32\b/);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  });
}

describe("parallax overrides and copies (ADR 0049, 0691 §1)", () => {
  it("carries parallax to a renderer's copy and takes heightScale and parallax as overrides", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const base = new PBRMaterial("base", scene);
      applyBuiltinSettings(base, settings({ heightMap: "asset:h.png", heightScale: 0.04 }));
      const copy = cloneMaterial(base, "copy")!;
      const m = copy.material as PBRMaterial;
      expect(parallaxPlugin(m)?.mode).toBe("occlusion");
      applyBuiltinOverrides(m, base, { heightScale: 0.1, parallax: "offset" });
      expect([m.parallaxScaleBias, m.useParallaxOcclusion, parallaxPlugin(m)!.mode]).toEqual([0.1, false, "offset"]);
      applyBuiltinOverrides(m, base, { parallax: "sideways" });
      expect([m.parallaxScaleBias, parallaxPlugin(m)!.mode]).toEqual([0.04, "occlusion"]);
      applyBuiltinOverrides(m, base, { parallax: "off" });
      expect([m.useParallax, parallaxPlugin(m)!.mode]).toEqual([false, "off"]);
      copy.dispose();
      // A material without a height map has no parallax for an override to switch on.
      const plain = new PBRMaterial("plain", scene);
      applyBuiltinSettings(plain, settings({}));
      applyBuiltinOverrides(plain, plain, { parallax: "occlusion", heightScale: 0.2 });
      expect([plain.useParallax, plain.parallaxScaleBias]).toEqual([false, 0.2]);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("copies of a material with a composed map (ADR 0697)", () => {
  it("share the composed normal-and-height map, which Babylon can't copy (it has no URL to load again), and leave it to its base", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const base = new PBRMaterial("base", scene);
      applyBuiltinSettings(base, settings({ heightMap: "asset:h.png", heightScale: 0.04 }));
      const composed = new Texture(null, scene, { internalTexture: bumpTexture(scene).getInternalTexture()! }); // as the composer makes it
      base.bumpTexture = composed;
      const copy = cloneMaterial(base, "copy")!;
      const m = copy.material as PBRMaterial;
      expect(m.bumpTexture).toBe(composed);
      expect(m.bumpTexture!.isReady()).toBe(true);
      copy.dispose();
      expect(composed.getInternalTexture()).not.toBeNull(); // still the base's
      expect(scene.textures).toContain(composed);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("composed parallax maps (ADR 0691 §1)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`composes a pair once, shares it with the tiling of each user, and frees it with the last (${language})`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      const maps = new ParallaxMaps(scene);
      // The engine frees a GPU texture when its last reference goes (a NullEngine keeps it listed in its cache).
      const freed = vi.spyOn(engine, "_releaseTexture");
      try {
        const normal = RawTexture.CreateRGBATexture(new Uint8Array(4 * 4 * 2), 4, 2, scene);
        const height = RawTexture.CreateRGBATexture(new Uint8Array(4 * 2 * 8), 2, 8, scene);
        let loads = 0;
        const sources = async (): Promise<ParallaxSources> => (loads++, { normal, height });
        const a = maps.acquire("n.png", "h.png", sources, [1, 1]);
        const b = maps.acquire("n.png", "h.png", sources, [3, 2]);
        const [ta, tb] = (await Promise.all([a.texture, b.texture])) as [Texture, Texture];
        expect(loads).toBe(1);
        expect(ta).not.toBe(tb);
        const image = ta.getInternalTexture()!;
        expect(tb.getInternalTexture()).toBe(image);
        expect([image.width, image.height]).toEqual([4, 8]); // as large as the larger input each way
        expect([ta.uScale, ta.vScale, tb.uScale, tb.vScale]).toEqual([1, 1, 3, 2]);
        expect(ta.wrapU).toBe(1); // repeats (WRAP_ADDRESSMODE)
        const freedImage = () => freed.mock.calls.some(([t]) => t === image);
        a.release();
        a.release(); // twice is once
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(freedImage()).toBe(false);
        expect(ta.getInternalTexture()).toBeNull(); // the first user's own texture is gone
        expect(tb.getInternalTexture()).toBe(image);
        b.release();
        await new Promise((resolve) => setTimeout(resolve, 0)); // the map goes once its compose has settled
        expect(freedImage()).toBe(true);
        // Asked for again: composed afresh.
        const c = maps.acquire("n.png", "h.png", sources, [1, 1]);
        expect((await c.texture)!.getInternalTexture()).not.toBe(image);
        expect(loads).toBe(2);
        c.release();
      } finally {
        maps.dispose();
        scene.dispose();
        engine.dispose();
      }
    });
  }

  it("composes between frames without going back to the canvas (ADR 0697 §7)", async () => {
    // On WebGPU, going back to the canvas opens a render pass on its current texture, which the browser presents and
    // destroys before the next frame submits it. A compose runs from a load, between frames: it only unbinds its target.
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    const maps = new ParallaxMaps(scene);
    const restores = vi.spyOn(engine, "restoreDefaultFramebuffer");
    try {
      const height = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      const user = maps.acquire("", "h.png", async () => ({ normal: null, height }), [1, 1]);
      expect(await user.texture).not.toBeNull();
      expect(restores.mock.calls.length).toBeGreaterThan(0);
      expect(restores.mock.calls.every((args) => (args as unknown[])[0] === true)).toBe(true);
      user.release();
    } finally {
      maps.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it("makes a flat normal for a height map alone, keys it apart from a pair, and hands nothing to a user who left first", async () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    const maps = new ParallaxMaps(scene);
    try {
      const normal = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      const height = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      const flat = maps.acquire("", "h.png", async () => ({ normal: null, height }), [1, 1]);
      const paired = maps.acquire("n.png", "h.png", async () => ({ normal, height }), [1, 1]);
      const gone = maps.acquire("", "h.png", async () => ({ normal: null, height }), [1, 1]);
      gone.release();
      expect(await gone.texture).toBeNull();
      const [tf, tp] = await Promise.all([flat.texture, paired.texture]);
      expect(tf!.getInternalTexture()).not.toBe(tp!.getInternalTexture());
      flat.release();
      paired.release();
    } finally {
      maps.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("the Parallax Occlusion graph node (ADR 0691 §1)", () => {
  const graph = (nodes: GraphNode[], edges: [string, string][], target: ShaderGraph["target"]): ShaderGraph => ({
    ...defaultShaderGraph(),
    target,
    nodes: [{ id: "output", type: "output", position: [0, 0] }, ...nodes],
    edges: edges.map(([from, to]) => ({ from, to })),
  });
  const pom: GraphNode = { id: "p", type: "parallaxOcclusion", position: [0, 0], settings: { texture: "asset:h.png" }, inputs: { scale: 0.08, steps: 24 } };
  const albedo: GraphNode = { id: "s", type: "sampleTexture", position: [0, 0], settings: { texture: "asset:a.png" } };

  it("compiles to WGSL for lit targets: a march of the height map whose UV the graph's other samples read", () => {
    for (const target of ["lit", "physical", "hair"] as const) {
      const c = compileShaderGraph(graph([pom, albedo], [["p.uv", "s.uv"], ["s.rgb", "output.baseColor"]], target), { shaderLevel: "high" });
      expect(c.problems).toEqual([]);
      expect(c.fragment.declarations).toContain("fn mycoParallaxOcclusion(t: texture_2d<f32>, s: sampler,");
      expect(c.fragment.declarations).toContain("fn mycoTangentFrame(");
      expect(c.fragment.declarations).toContain("textureSampleGrad(t, s, at, gx, gy)");
      const height = c.uniforms.find((u) => u.value === "asset:h.png")!;
      expect(height.linear).toBe(true); // height is data, not colour
      expect(c.fragment.body).toMatch(new RegExp(`mycoParallaxOcclusion\\(${height.name}, ${height.name}Sampler, fragmentInputs\\.vMycoUv, mycoTangentFrame\\(`));
      expect(c.fragment.body).toMatch(/, 0\.08\d*, 24\.0*\)/);
    }
  });

  it("is reported on targets without lighting", () => {
    const c = compileShaderGraph(graph([pom, albedo], [["p.uv", "s.uv"], ["s.rgb", "output.baseColor"]], "unlit"), { shaderLevel: "high" });
    expect(c.problems.some((p) => p.startsWith("Parallax Occlusion (p)"))).toBe(true);
    expect(c.fragment.declarations).not.toContain("mycoParallaxOcclusion");
  });
});
