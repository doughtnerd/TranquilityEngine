// ADR 0785 §2.4 and §3.2: light cookies and disc and tube area lights in lit materials on the Babylon backend, without a
// GPU: the shader text Babylon compiles in both languages, the table each draw writes, and the cookie read's maths.
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
import { MycoAreaLight, setAreaShapes } from "../render/babylon/areaLightShapes";
import { provideAreaLightTables } from "../render/babylon/areaLightTables";
import { COOKIE_LOOKUP, COOKIE_ROW_FLOATS, MycoCookiePlugin, setCookieLights, writeCookieRow, type CookieLightPose } from "../render/babylon/cookieLights";
import { AREA_COOKIE_LOOKUP } from "../render/lights/cookieRows";
import "../render/babylon/contactShadowMaterial"; // owns the `lightShadow` point the cookie statement rides on
import { cookieAtlasUv, directionalCookieUv, pointCookieUv, spotCookieUv, type CookieRect } from "../render/lights/cookies";
import { nullEngine, shaderText } from "./pbrShaderSource";

type V3 = [number, number, number];
const LANGUAGES = ["wgsl", "glsl"] as const;

const pose = (kind: CookieLightPose["kind"], over: Partial<CookieLightPose> = {}): CookieLightPose => ({
  kind,
  origin: [0, 0, 0],
  right: [1, 0, 0],
  up: [0, 1, 0],
  forward: [0, 0, 1],
  spotAngle: 60,
  size: [2, 2],
  offset: [0, 0],
  ...over,
});

/** No statement leaves a lone `;` on a line of its own (a "!"-pattern replacement that stranded one). */
const strandedSemicolons = (text: string): number => text.split("\n").filter((l) => l.trim() === ";").length;

describe("light cookies in lit materials (ADR 0785 §2.4)", () => {
  for (const language of LANGUAGES) for (const ubo of [false, true]) {
    it(`multiply each light's diffuse and specular by its cookie in ${language}${ubo ? " with uniform buffers" : ""}, compiled in only while the scene has cookie lights`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const spot = new SpotLight("spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), 1, 2, scene);
        new PointLight("lamp", Vector3.Zero(), scene);
        new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const off = await shaderText(new PBRMaterial("off", scene), box);
        expect(off.defines).not.toContain("MYCO_COOKIES");

        const atlas = RawTexture.CreateRGBATexture(new Uint8Array(4).fill(255), 1, 1, scene);
        const rows = new Float32Array(COOKIE_ROW_FLOATS);
        writeCookieRow(rows, 0, pose("spot"), { x: 4, y: 4, width: 64, height: 64, mips: 5 }, 1024);
        setCookieLights(scene, atlas, [spot], rows, 1);
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_COOKIES");
        const f = on.fragment;
        const lights = 3;
        const table = language === "wgsl" ? "uniforms.mycoCookies" : "mycoCookies";
        for (let i = 0; i < lights; i++) {
          // Light i's cookie, between its lighting and Babylon adding it to the totals.
          const at = f.indexOf(`mycoCookie(${table}[${i} * 5 + 0], ${table}[${i} * 5 + 1]`);
          expect(at).toBeGreaterThan(0);
          const after = f.slice(at);
          expect(after.indexOf("info.diffuse *= mycoCk;")).toBeGreaterThan(0);
          expect(after.indexOf("info.specular *= mycoCk;")).toBeLessThan(after.search(/aggShadow\s*\+=\s*shadow/));
        }
        // One atlas, read at an explicit level from derivatives taken once before the lights.
        expect(f).toContain(language === "wgsl" ? "var mycoCookieAtlas: texture_2d<f32>;" : "uniform sampler2D mycoCookieAtlas;");
        expect(f).toContain(language === "wgsl" ? "textureSampleLevel(mycoCookieAtlas, mycoCookieAtlasSampler" : "textureLod(mycoCookieAtlas,");
        const derivative = language === "wgsl" ? "dpdx(fragmentInputs.vPositionW)" : "dFdx(vPositionW)";
        expect(f.indexOf(derivative)).toBeGreaterThan(0);
        expect(f.indexOf(derivative)).toBeLessThan(f.indexOf(`mycoCookie(${table}[0 * 5 + 0]`));
        expect(f).toContain("fn mycoCookieLookup(".replace("fn ", language === "wgsl" ? "fn " : "vec4 "));
        expect(strandedSemicolons(f)).toBe(0);
        // Once at each place Babylon adds a light's shadow (some lights have more than one, behind `#if`s).
        expect(f.split("info.diffuse *= mycoCk;").length).toBe([...f.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length + 1);

        // No atlas (a tier without cookies): compiled out again.
        setCookieLights(scene, null, [spot], rows, 1);
        expect((await shaderText(new PBRMaterial("none", scene), box)).defines).not.toContain("MYCO_COOKIES");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  for (const language of LANGUAGES) for (const ubo of [false, true]) {
    it(`emits a rectangle area light's cookie through its own textured LTC fetch, per lobe, in ${language}${ubo ? " with uniform buffers" : ""}`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        provideAreaLightTables(scene);
        const panel = new MycoAreaLight("panel", new Vector3(0, 2, 0), 1, 1, scene);
        new SpotLight("spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), 1, 2, scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const atlas = RawTexture.CreateRGBATexture(new Uint8Array(4).fill(255), 1, 1, scene);
        const rows = new Float32Array(COOKIE_ROW_FLOATS);
        writeCookieRow(rows, 0, pose("area"), { x: 4, y: 4, width: 64, height: 64, mips: 5 }, 1024);
        setCookieLights(scene, atlas, [panel], rows, 1);
        const f = (await shaderText(new PBRMaterial("m", scene), box)).fragment;
        const data = ubo ? "light0.vLightData" : "vLightData0";
        const table = language === "wgsl" ? "uniforms.mycoCookies" : "mycoCookies";
        // Light 0 is the area light: each lobe scaled by the cookie where it falls on the rectangle, before its shadow.
        const diffuse = f.indexOf(`info.diffuse *= mycoAreaCookie(${data}.xyz - `);
        expect(diffuse).toBeGreaterThan(0);
        expect(f.slice(diffuse, f.indexOf(";", diffuse))).toContain(", 0.0, ");
        const specular = f.indexOf(`info.specular *= mycoAreaCookie(${data}.xyz - `);
        expect(specular).toBeGreaterThan(diffuse);
        expect(f.slice(specular, f.indexOf(";", specular))).toContain(", 1.0, ");
        expect(specular).toBeLessThan(f.slice(specular).search(/aggShadow\s*\+=\s*shadow/) + specular);
        expect(f.lastIndexOf("mycoCkT1 = ", diffuse)).toBeGreaterThan(f.lastIndexOf("computeAreaPreLightingInfo", diffuse));
        // Light 1, the spot, takes the projector read; the area fetch is only the area light's.
        expect(f).toContain(`mycoCookie(${table}[1 * 5 + 0]`);
        // Its definition, and the two lobes at each place Babylon adds a light's shadow.
        expect(f.split("mycoAreaCookie(").length - 1).toBe(1 + 2 * [...f.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length);
        expect(strandedSemicolons(f)).toBe(0);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  it("writes each draw's table by its mesh's light order: a cookie light's row at its index, kind 0 for the others", async () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      new PointLight("lamp", Vector3.Zero(), scene);
      const spot = new SpotLight("spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), 1, 2, scene);
      const sun = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
      const box = CreateBox("box", { size: 1 }, scene);
      const atlas = RawTexture.CreateRGBATexture(new Uint8Array(4).fill(255), 1, 1, scene);
      const rows = new Float32Array(2 * COOKIE_ROW_FLOATS);
      writeCookieRow(rows, 0, pose("directional", { size: [4, 2], offset: [1, 1] }), { x: 8, y: 8, width: 32, height: 32, mips: 4 }, 2048);
      writeCookieRow(rows, COOKIE_ROW_FLOATS, pose("spot"), { x: 4, y: 4, width: 64, height: 64, mips: 5 }, 2048);
      setCookieLights(scene, atlas, [sun, spot], rows, 2);
      const material = new PBRMaterial("m", scene);
      box.material = material;
      await shaderText(material, box);
      box.material = material;
      material.isReadyForSubMesh(box, box.subMeshes[0]!);
      // What Babylon calls at each draw of a material with the plugin (a NullEngine can't bind a whole material).
      const plugin = material.pluginManager!.getPlugin<MycoCookiePlugin>("MycoCookies")!;
      const tables: Float32Array[] = [];
      const textures: unknown[] = [];
      const ubo = { updateFloatArray: (name: string, t: Float32Array) => name === "mycoCookies" && tables.push(t.slice()), setTexture: (_: string, t: unknown) => textures.push(t) };
      plugin.hardBindForSubMesh(ubo as unknown as UniformBuffer, scene, engine, box.subMeshes[0]!);
      expect(tables).toHaveLength(1);
      expect(textures).toEqual([atlas]);
      const table = tables[0]!;
      const order = box.lightSources.map((l) => l.name);
      expect(order).toHaveLength(3);
      for (const [i, name] of order.entries()) {
        const row = table.subarray(i * COOKIE_ROW_FLOATS, (i + 1) * COOKIE_ROW_FLOATS);
        if (name === "sun") expect([...row]).toEqual([...rows.subarray(0, COOKIE_ROW_FLOATS)]);
        else if (name === "spot") expect([...row]).toEqual([...rows.subarray(COOKIE_ROW_FLOATS)]);
        else expect(row[7]).toBe(0);
      }
      setCookieLights(scene, atlas, [], rows, 0);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("the cookie read's maths (ADR 0785 §2.3)", () => {
  const lookup = COOKIE_LOOKUP.js().fn("mycoCookieLookup") as (...a: number[][]) => number[];
  const rect: CookieRect = { x: 100, y: 200, width: 64, height: 32, mips: 4 };
  const size = 1024;
  const read = (p: CookieLightPose, at: V3, dpx: V3 = [0, 0, 0], dpy: V3 = [0, 0, 0]) => {
    const row = new Float32Array(COOKIE_ROW_FLOATS);
    writeCookieRow(row, 0, p, rect, size);
    const r = [0, 1, 2, 3, 4].map((k) => [...row.subarray(k * 4, k * 4 + 4)]);
    return lookup(r[0]!, r[1]!, r[2]!, r[3]!, r[4]!, at, dpx, dpy);
  };
  const atlasAt = (uv: number[]) => {
    const out = [0, 0];
    cookieAtlasUv([uv[0]!, uv[1]!], rect, size, out);
    return out;
  };

  it("projects a spot cookie through the cone, off it behind and outside", () => {
    const p = pose("spot", { origin: [1, 2, 3], spotAngle: 90 });
    const uv = [0, 0];
    spotCookieUv([0.3, -0.2, 1], 90, uv);
    const r = read(p, [1.3, 1.8, 4]);
    const a = atlasAt(uv);
    expect(r[0]).toBeCloseTo(a[0]!, 5);
    expect(r[1]).toBeCloseTo(a[1]!, 5);
    expect(r[3]).toBe(1);
    expect(read(p, [1, 2, 2])[3]).toBe(0); // behind
    expect(read(p, [3.5, 2, 4])[3]).toBe(0); // outside the cone
  });

  it("projects a point cookie octahedrally (always on it)", () => {
    const p = pose("point", { origin: [0, 1, 0] });
    for (const d of [[0.2, 0.5, -1], [-1, 0, 0.1], [0, -1, 0]] as V3[]) {
      const uv = [0, 0];
      pointCookieUv(d, uv);
      const r = read(p, [d[0], d[1] + 1, d[2]]);
      const a = atlasAt([Math.min(uv[0]!, 0.99999), Math.min(uv[1]!, 0.99999)]);
      expect(r[0]).toBeCloseTo(a[0]!, 4);
      expect(r[1]).toBeCloseTo(a[1]!, 4);
      expect(r[3]).toBe(1);
    }
  });

  it("tiles a directional cookie on the light's plane, `cookieOffset` in metres", () => {
    const p = pose("directional", { size: [4, 2], offset: [1, 0.5] });
    const world: V3 = [5.5, 3.1, 7];
    const uv = [0, 0];
    directionalCookieUv(world, [1, 0, 0], [0, 1, 0], [4, 2], [1 / 4, 0.5 / 2], uv); // the mirror takes repeats
    const r = read(p, world);
    const a = atlasAt(uv);
    expect(r[0]).toBeCloseTo(a[0]!, 5);
    expect(r[1]).toBeCloseTo(a[1]!, 5);
    expect(r[3]).toBe(1);
  });

  it("reads the level the pixel's footprint covers, from 0 up to the rectangle's last mip", () => {
    const p = pose("directional", { size: [64, 64] }); // a metre a texel: the rectangle is 64 texels wide
    expect(read(p, [0.5, 0.5, 0], [1, 0, 0], [0, 1, 0])[2]).toBeCloseTo(0, 5);
    expect(read(p, [0.5, 0.5, 0], [4, 0, 0], [0, 4, 0])[2]).toBeCloseTo(2, 5);
    expect(read(p, [0.5, 0.5, 0], [64, 0, 0], [0, 64, 0])[2]).toBe(rect.mips - 1);
    expect(read(p, [0.5, 0.5, 0], [0.01, 0, 0], [0, 0.01, 0])[2]).toBe(0);
  });

  it("reads an area light's row (in the fog and GI) as the cookie's mean: its last level at the centre", () => {
    expect(read(pose("area"), [3, -1, 7], [1, 0, 0], [0, 1, 0])).toEqual([...atlasAt([0.5, 0.5]), rect.mips - 1, 1]);
  });
});

describe("an area light's textured fetch (ADR 0785 §2.4, Heitz and Hill 2016 §6)", () => {
  const js = AREA_COOKIE_LOOKUP.js();
  const uvOf = js.fn("mycoAreaCookieUv") as (...a: unknown[]) => number[];
  const lookup = js.fn("mycoAreaCookieLookup") as (...a: unknown[]) => number[];
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; // KM3 takes columns
  const rect: CookieRect = { x: 100, y: 200, width: 64, height: 32, mips: 4 };
  const row = new Float32Array(COOKIE_ROW_FLOATS);
  writeCookieRow(row, 0, pose("area"), rect, 1024);
  const r = (k: number) => [...row.subarray(k * 4, k * 4 + 4)];
  // A 2 × 2 m panel 1 m above the shading point, facing down at it (half-edges w along +X, h along +Y).
  const w: V3 = [1, 0, 0], h: V3 = [0, 1, 0];

  it("finds the point of the rectangle nearest the shading point, in its (u, v), and the lobe's footprint", () => {
    const [u, v, foot] = uvOf(I, [0, 0, 1], w, h);
    expect([u, v]).toEqual([0.5, 0.5]);
    expect(foot).toBeCloseTo(1 / 2, 6); // distance 1 over √(area 4)
    const side = uvOf(I, [-0.5, 0.5, 1], w, h); // the centre half a metre to the −X, half to the +Y
    expect(side[0]).toBeCloseTo(0.75, 6);
    expect(side[1]).toBeCloseTo(0.25, 6);
    expect(uvOf(I, [0, 0, 4], w, h)[2]).toBeCloseTo(2, 6); // farther: a wider footprint
  });

  it("reads the diffuse lobe at the identity frame and the specular at the LTC lobe, at the footprint's level, clamped to the rectangle", () => {
    const n: V3 = [0, 0, 1], view: V3 = [0, 0, 1];
    const t1 = [1, 0, 0, 1];
    const near = lookup([0, 0, 0.1], w, h, n, view, t1, 0, r(0), r(2), r(3));
    const at = [0, 0];
    cookieAtlasUv([0.5, 0.5], rect, 1024, at);
    expect(near[0]).toBeCloseTo(at[0]!, 6);
    expect(near[1]).toBeCloseTo(at[1]!, 6);
    expect(near[2]).toBeCloseTo(Math.log2(0.05 * 64), 5);
    expect(lookup([0, 0, 0.01], w, h, n, view, t1, 0, r(0), r(2), r(3))[2]).toBe(0);
    expect(lookup([0, 0, 50], w, h, n, view, t1, 0, r(0), r(2), r(3))[2]).toBe(rect.mips - 1);
    // Far off the panel's side the lobe sees its edge.
    const off = lookup([30, 0, 1], w, h, n, view, t1, 0, r(0), r(2), r(3));
    cookieAtlasUv([0, 0.5], rect, 1024, at);
    expect(off[0]).toBeCloseTo(at[0]!, 4);
    // A sharp specular lobe (LTC1's matrix, diag(1, 1, α) up to scale for a mirror-like lobe) reads a narrower
    // footprint than the diffuse one; the diffuse read ignores LTC1.
    const sharp = [1, 0, 0, 0.25];
    expect(lookup([0, 0, 0.2], w, h, n, view, sharp, 1, r(0), r(2), r(3))[2]).toBeCloseTo(Math.log2(0.025 * 64), 5);
    expect(lookup([0, 0, 0.2], w, h, n, view, sharp, 0, r(0), r(2), r(3))[2]).toBeCloseTo(Math.log2(0.1 * 64), 5);
  });
});

describe("disc and tube area lights in lit materials (ADR 0785 §3.2)", () => {
  for (const language of LANGUAGES) {
    for (const ubo of [false, true]) {
      // With uniform buffers (every WebGL2 and WebGPU device) Babylon spells the light's data `light{X}.vLightData`, which
      // `pbrInjection.ts`'s `areaLighting` pattern doesn't match yet (it matches `vLightData{X}`, the flattened spelling):
      // until that pattern takes both, the shapes never reach a real device. Expected to fail until then; flip to `it`.
      it(`replace each area light's form factors for a disc or tube in ${language}${ubo ? " with uniform buffers" : ""}, compiled in only while the scene has one`, async () => {
        const engine = nullEngine(language);
        if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
        const scene = new Scene(engine);
        try {
          provideAreaLightTables(scene); // as the lighting rig does (Babylon's own would be fetched)
          const a = new MycoAreaLight("a", new Vector3(0, 2, 0), 1, 1, scene);
          new MycoAreaLight("b", new Vector3(2, 2, 0), 1, 1, scene);
          new PointLight("lamp", Vector3.Zero(), scene);
          a.setShape("disc");
          const box = CreateBox("box", { size: 1 }, scene);
          expect((await shaderText(new PBRMaterial("off", scene), box)).defines).not.toContain("MYCO_AREA_SHAPES");

          setAreaShapes(scene, true);
          const on = await shaderText(new PBRMaterial("on", scene), box);
          expect(on.defines).toContain("#define MYCO_AREA_SHAPES");
          const f = on.fragment;
          // Every light index Babylon unrolls has an area branch (the light's type is a define per index).
          const areas = [...f.matchAll(/preInfo\s*=\s*computeAreaPreLightingInfo\(/g)].length;
          expect(areas).toBe([...f.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length);
          expect(f.split("mycoAs = mycoAreaShape(").length - 1).toBe(areas);
          for (let i = 0; i < areas; i++) {
            const data = ubo ? `light${i}.vLightData` : `vLightData${i}`;
            const at = f.indexOf(`mycoAs = mycoAreaShape(${data}.w, ${data}.xyz - `);
            expect(at).toBeGreaterThan(0);
            // After Babylon's rectangle (its pre-lighting), before the light's lighting is computed from it.
            const pre = f.lastIndexOf("computeAreaPreLightingInfo(", at);
            expect(f.slice(pre, at)).toContain(data);
            expect(f.slice(at)).toContain("preInfo.areaLightDiffuse = ");
          }
          expect(f).toContain(language === "wgsl" ? "fn mycoAreaShape(" : "vec2 mycoAreaShape(");
          expect(f).toContain(language === "wgsl" ? "textureSampleLevel(areaLightsLTC1Sampler" : "textureLod(areaLightsLTC1Sampler");
          expect(strandedSemicolons(f)).toBe(0);

          setAreaShapes(scene, false);
          expect((await shaderText(new PBRMaterial("rects", scene), box)).defines).not.toContain("MYCO_AREA_SHAPES");
        } finally {
          scene.dispose();
          engine.dispose();
        }
      });
    }
  }
});
