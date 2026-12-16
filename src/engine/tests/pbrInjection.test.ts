// ADR 0222: the points where this engine patches Babylon's PBR shaders. Every named point must match
// the shipped, include-expanded PBR shader exactly where the module says it does, in both languages;
// a Babylon upgrade that moves one fails here and not as a plain-PBR material at run time.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { beforeAll, describe, expect, it } from "vitest";
import { PBR_POINTS, pbrInjections, type PbrLanguage, type PbrPoint } from "../render/babylon/pbrInjection";
import { nullEngine, shaderText, type ShaderText } from "./pbrShaderSource";

/** Babylon's PBR shaders of `language` as plugin code meets them: a plain PBR material's, includes expanded (ADR 0225). */
async function expanded(language: PbrLanguage): Promise<ShaderText> {
  const engine = nullEngine(language);
  const scene = new Scene(engine);
  try {
    const text = await shaderText(new PBRMaterial("plain", scene));
    expect(text.vertex.length).toBeGreaterThan(1000);
    expect(text.fragment.length).toBeGreaterThan(1000);
    expect(text.fragment).not.toContain("#include<");
    return text;
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

const noSpace = (s: string): string => s.replace(/\s+/g, "");
const points = Object.keys(PBR_POINTS) as PbrPoint[];
const PER_LIGHT: PbrPoint[] = ["lightShadow"];
const READS: PbrPoint[] = ["clearcoatParams", "sheenColor", "sheenRoughness", "subSurfaceIntensity", "thicknessParam", "refractionInfos", "iridescenceParams", "anisotropy"];
/** ADR 0691: points in both loops (two entries each). */
const LIGHTING: PbrPoint[] = ["directDiffuse", "directSpecular"];
/** Points matching more than once in both languages. */
const MULTI: PbrPoint[] = ["alphaTestCutoff"];
/** ADR 0761: the previous position of the motion vector, in `main` and in the prepass include. */
const PREVIOUS: PbrPoint[] = ["previousPosition"];
/** Expressions of Babylon's translucency, each replaced once with the code in parentheses. */
const TRANSLUCENCY: PbrPoint[] = ["translucencyFront", "translucencyIrradiance"];

/** `text` with `entries` applied as Babylon applies "!" keys: each match replaced, `$n` standing for its captures. */
function patch(text: string, entries: { [key: string]: string }): string {
  let out = text;
  for (const [key, replacement] of Object.entries(entries)) out = out.replace(new RegExp(key.slice(1), "g"), replacement);
  return out;
}
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;

/** The one entry a point makes, as Babylon takes it: a regular expression key and its replacement. */
function entry(language: PbrLanguage, point: PbrPoint, code = "CODE"): [RegExp, string] {
  const entries = Object.entries(pbrInjections(language, PBR_POINTS[point], { [point]: code }));
  expect(entries).toHaveLength(1);
  const [key, replacement] = entries[0];
  expect(key.startsWith("!")).toBe(true);
  return [new RegExp(key.slice(1), "g"), replacement];
}

describe("PBR injection points match Babylon's shipped shaders (ADR 0222)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    describe(language, () => {
      const source = { vertex: "", fragment: "" };
      beforeAll(async () => {
        ({ vertex: source.vertex, fragment: source.fragment } = await expanded(language));
      });

      for (const point of points) {
        if (LIGHTING.includes(point)) {
          it(`${point} goes in once per light of the unrolled loop (guarded to lights Babylon computes there) and once per clustered loop, and leaves Babylon's statements as they were`, () => {
            const entries = pbrInjections(language, "fragment", { [point]: "CODE;" });
            const keys = Object.keys(entries);
            expect(keys).toHaveLength(2);
            const [unrolled, clustered] = keys.map((k) => new RegExp(k.slice(1), "g"));
            const lights = count(source.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
            expect(lights).toBeGreaterThan(1);
            const unrolledMatches = [...source.fragment.matchAll(unrolled)];
            expect(unrolledMatches).toHaveLength(lights);
            const clusteredMatches = count(source.fragment, clustered);
            // WGSL has one clustered function per light index, GLSL one shared.
            expect(clusteredMatches).toBe(language === "wgsl" ? lights : 1);
            const patched = patch(source.fragment, entries);
            expect(count(patched, /CODE;/g)).toBe(lights + clusteredMatches);
            for (let i = 0; i < lights; i++) expect(patched).toContain(`#if !defined(CLUSTLIGHT${i}) && !defined(AREALIGHT${i})`);
            expect(patched).toContain(`diffuse${lights - 1}.rgb`);
            expect(patched).toContain("light.vLightDiffuse.rgb");
            // Babylon's own statements are all still there, once each.
            for (const re of [/diffuseBase\s*\+=\s*info\.diffuse\s*\*\s*shadowDebug\d+\s*;/g, /specularBase\s*\+=\s*info\.specular\s*\*\s*shadow\s*;/g, /result\.diffuse\s*\+=\s*info\.diffuse\s*;/g, /result\.specular\s*\+=\s*info\.specular\s*;/g, /#ifdef\s+SHADOWCSMDEBUG\d+/g]) {
              expect(count(patched, re)).toBe(count(source.fragment, re));
            }
            // The specular code sits just before the specular is added, the diffuse code before the diffuse.
            const at = patched.indexOf("CODE;", patched.indexOf("#if !defined(CLUSTLIGHT0)"));
            const next = point === "directDiffuse" ? /^CODE;\s*\}\s*#endif\s*#ifdef\s+SHADOWCSMDEBUG0\s+diffuseBase/ : /^CODE;\s*\}\s*#endif\s*specularBase\s*\+=\s*info\.specular\s*\*\s*shadow\s*;/;
            expect(next.test(patched.slice(at))).toBe(true);
            const inCluster = point === "directDiffuse" ? /CODE;\s*\}\s*result\.diffuse\s*\+=\s*info\.diffuse\s*;/g : /CODE;\s*\}\s*result\.specular\s*\+=\s*info\.specular\s*;/g;
            expect(count(patched, inCluster)).toBe(clusteredMatches);
          });
          it(`${point} refuses "$" and "{X}" in its code`, () => {
            expect(() => pbrInjections(language, "fragment", { [point]: "a$1" })).toThrow(/"\$"/);
            expect(() => pbrInjections(language, "fragment", { [point]: "light{X}" })).toThrow(/\{X\}/);
          });
          continue;
        }
        if (MULTI.includes(point)) {
          it(`${point} matches every comparison it replaces, in both languages`, () => {
            const [regex, replacement] = entry(language, point, "CUT");
            const matches = [...source.fragment.matchAll(regex)];
            expect(matches.length).toBe(2);
            expect(replacement).toContain("(CUT)");
            const patched = patch(source.fragment, pbrInjections(language, "fragment", { [point]: "CUT" }));
            expect(count(patched, /alpha\s*<\s*\(CUT\)/g)).toBe(2);
            expect(count(patched, /ALPHATESTVALUE/g)).toBe(count(source.fragment, /ALPHATESTVALUE/g) - 2);
          });
          continue;
        }
        if (TRANSLUCENCY.includes(point)) {
          it(`${point} replaces its expression once, restating its statement with the ";"`, () => {
            const [regex, replacement] = entry(language, point, "EXPR");
            expect([...source.fragment.matchAll(regex)]).toHaveLength(1);
            expect(replacement).toBe(point === "translucencyFront" ? "finalIrradiance*=(EXPR);" : "finalIrradiance+=(EXPR);");
            const patched = patch(source.fragment, pbrInjections(language, "fragment", { [point]: "EXPR" }));
            const statement = point === "translucencyFront" ? /finalIrradiance\s*\*=\s*\(EXPR\)\s*;/ : /finalIrradiance\s*\+=\s*\(EXPR\)\s*;/;
            expect(patched).toMatch(statement);
          });
          continue;
        }
        if (PREVIOUS.includes(point)) {
          it(`${point} replaces the position of both previous-position products, and leaves the bone-velocity one`, () => {
            const [regex, replacement] = entry(language, point, "PREV");
            expect([...source.vertex.matchAll(regex)]).toHaveLength(2);
            expect(replacement).toBe("$1(PREV)");
            const patched = patch(source.vertex, pbrInjections(language, "vertex", { [point]: "PREV" }));
            const vec4 = language === "wgsl" ? "vec4f" : "vec4";
            expect(count(patched, new RegExp(`finalPreviousWorld\\s*\\*\\s*${vec4}\\(\\s*\\(PREV\\)\\s*,\\s*1\\.0\\)`, "g"))).toBe(2);
            expect(count(patched, /previousInfluence\s*\*\s*vec4f?\(\s*positionUpdated/g)).toBe(1);
            expect(count(patched, /vCurrentPosition\s*=[^;]*positionUpdated/g)).toBe(count(source.vertex, /vCurrentPosition\s*=[^;]*positionUpdated/g));
          });
          continue;
        }
        if (PER_LIGHT.includes(point)) {
          it(`${point} matches once per light of the unrolled loop, capturing that light's index, and re-declares what it replaced`, () => {
            const [regex, replacement] = entry(language, point, "CODE({X})");
            const matches = [...source.fragment.matchAll(regex)];
            const lights = [...source.fragment.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length;
            expect(lights).toBeGreaterThan(1);
            expect(matches).toHaveLength(lights);
            expect(matches.map((m) => m[2])).toEqual(matches.map((_, i) => String(i)));
            expect(replacement.startsWith("CODE($2)\n")).toBe(true);
            // What Babylon writes back for a match: the code with the light's index, then the matched text unchanged.
            const back = replacement.replace(/\$(\d+)/g, (_m, n: string) => matches[1][Number(n)]);
            expect(back).toBe(`CODE(1)\n${matches[1][0].replace(/^aggShadow\s*\+=\s*shadow\s*;/, "aggShadow+=shadow;")}`);
          });
          continue;
        }
        if (language === "glsl" && READS.includes(point)) {
          it(`${point} has no GLSL spelling and says so`, () => {
            expect(() => pbrInjections("glsl", PBR_POINTS[point], { [point]: "x" })).toThrow(/no GLSL spelling/);
          });
          continue;
        }
        it(`${point} matches ${READS.includes(point) ? "its reads" : "exactly once"} in the ${PBR_POINTS[point]} shader and re-declares what it replaced`, () => {
          const [regex, replacement] = entry(language, point);
          const matches = [...source[PBR_POINTS[point]].matchAll(regex)];
          if (READS.includes(point)) expect(matches.length).toBeGreaterThan(0);
          else expect(matches).toHaveLength(1);
          // With no code of its own the replacement is what the module re-declares (a value is assigned after its declaration, so its closing ";" is left out): it begins like the text it replaced.
          const [, restated] = entry(language, point, "");
          expect(noSpace(matches[0][0]).startsWith(noSpace(restated).replace(/;$/, ""))).toBe(true);
          expect(replacement).toContain("CODE");
        });
      }
    });
  }
});

describe("pbrInjections", () => {
  it("puts a statement point's code before the re-declared statement and its `after` code behind it", () => {
    for (const language of ["wgsl", "glsl"] as const) {
      const entries = pbrInjections(language, "vertex", { worldPosition: { before: "BEFORE", after: "AFTER" } });
      const [replacement] = Object.values(entries);
      expect(replacement.split("\n")[0]).toBe("BEFORE");
      expect(replacement).toMatch(/worldPos[^\n]*finalWorld[^\n]*\nAFTER$/);
    }
    expect(Object.values(pbrInjections("wgsl", "fragment", { albedoBlock: "NORMAL;" }))[0]).toBe("NORMAL;\nvar albedoOpacityOut: albedoOpacityOutParams;");
    expect(Object.values(pbrInjections("glsl", "fragment", { albedoBlock: "NORMAL;" }))[0]).toBe("NORMAL;\nalbedoOpacityOutParams albedoOpacityOut;");
  });

  it("puts a point's code where its kind says: after the matched lines, as the call's argument, as a variable's value", () => {
    expect(Object.values(pbrInjections("wgsl", "fragment", { probeReflection: "CODE" }))[0]).toBe("#define CUSTOM_REFLECTION\n#endif\n#endif\nCODE");
    expect(Object.values(pbrInjections("wgsl", "fragment", { irradiance: "CODE" }))[0]).toBe("var finalIrradiance: vec3f = reflectionOut.environmentIrradiance;\nCODE");
    expect(Object.values(pbrInjections("glsl", "fragment", { irradiance: "CODE" }))[0]).toBe("vec3 finalIrradiance = reflectionOut.environmentIrradiance;\nCODE");
    expect(Object.values(pbrInjections("wgsl", "fragment", { finalDiffuse: "CODE" }))[0]).toBe("finalAmbient*=aoOut.ambientOcclusionColor;finalDiffuse*=ambientOcclusionForDirectDiffuse;\nCODE");
    expect(Object.values(pbrInjections("glsl", "fragment", { alphaTestCutoff: "cut" }))[0]).toBe("$1(cut)");
    expect(Object.values(pbrInjections("wgsl", "fragment", { reflectivity: "vec4f(1.0)" }))[0]).toBe("reflectivityBlock(vec4f(1.0)");
    expect(Object.values(pbrInjections("glsl", "fragment", { clearcoatNormal: "n" }))[0]).toBe("clearcoatOut = clearcoatBlock(vPositionW, n");
    expect(Object.values(pbrInjections("wgsl", "fragment", { reflectanceFactors: "vec4f(1.0)" }))[0]).toBe("var metallicReflectanceFactors: vec4f = vec4f(1.0);");
    expect(Object.values(pbrInjections("glsl", "fragment", { reflectanceFactors: "vec4(1.0)" }))[0]).toBe("vec4 metallicReflectanceFactors = vec4(1.0);");
  });

  it("makes one entry per point and none for a point left undefined", () => {
    expect(Object.keys(pbrInjections("wgsl", "fragment", { albedoBlock: "a", reflectivity: "b", sheenColor: undefined }))).toHaveLength(2);
    expect(pbrInjections("wgsl", "fragment", {})).toEqual({});
  });

  it("refuses a point in the other shader, and a before/after pair where a point takes plain code", () => {
    expect(() => pbrInjections("wgsl", "fragment", { worldPosition: "x" })).toThrow(/vertex shader/);
    expect(() => pbrInjections("wgsl", "vertex", { albedoBlock: "x" })).toThrow(/fragment shader/);
    expect(() => pbrInjections("wgsl", "fragment", { reflectivity: { before: "x" } })).toThrow(/plain code/);
  });
});
