// ADR 0110: height fog on the Babylon backend, headless. The fog maths is checked by running the shader
// source the custom-shader hook hands out (`heightFogShader`, KSL, whose WGSL and GLSL outputs the
// material plugin and custom shaders compile, ADR 0250) as JavaScript.
import { describe, expect, it, vi } from "vitest";
import { heightFogShader } from "../render/babylon/heightFog";

const fog = { density: 0.1, base: 0, falloff: 0.5 };
const ON = ["MYCO_HEIGHT_FOG"];

/** The hook's code as JavaScript, with the fog's uniforms. */
function hook(defines = ON, color = [1, 1, 1, 1]) {
  return heightFogShader().source.js({ defines, uniforms: { mycoHeightFog: [fog.density, fog.base, fog.falloff, 1], mycoHeightFogColor: color, mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0] } });
}

/** The fog amount from an eye at height `eyeY` to a point `distance` metres away at height `pointY`. */
function amount(eyeY: number, pointY: number, distance: number, defines = ON): number {
  const dy = pointY - eyeY;
  const p = [Math.sqrt(Math.max(0, distance * distance - dy * dy)), pointY, 0];
  return hook(defines).fn("mycoHeightFogFactor")(p, [0, eyeY, 0]) as number;
}

describe("height fog (ADR 0110)", () => {
  it("glows towards the sun: its sun share through the Fog's anisotropy lobe, averaging the isotropic share (ADR 0726)", () => {
    const lit = heightFogShader().source.js({ defines: ON, uniforms: { mycoHeightFog: [fog.density, fog.base, fog.falloff, 1], mycoHeightFogColor: [0.1, 0.1, 0.1, 1], mycoHeightFogSun: [1, 0.8, 0.6, 0.6], mycoHeightFogSunDir: [1, 0, 0, 0] } }).fn("mycoHeightFogLit");
    const toward = lit([100, 0, 0], [0, 0, 0]) as number[];
    const away = lit([-100, 0, 0], [0, 0, 0]) as number[];
    expect(toward[0]).toBeGreaterThan(away[0]! * 20);
    expect(away[0]).toBeGreaterThan(0.1); // the ambient part everywhere
    // Averaged over every direction the lobe is the isotropic share.
    let sum = 0;
    const n = 2000;
    for (let i = 0; i < n; i++) {
      const z = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - z * z), phi = i * 2.399963;
      sum += (lit([r * Math.cos(phi), z, r * Math.sin(phi)], [0, 0, 0]) as number[])[0]! - 0.1;
    }
    expect(sum / n).toBeCloseTo(1, 1);
  });

  it("attenuates an emissive draw's light without adding fog light: distance fog taken back to its factor (ADR 0785 §6.8)", () => {
    const js = hook(ON, [0.8, 0.8, 0.8, 1]);
    const only = js.fn("mycoFogTransmitOnly") as (c: number[], fogColor: number[], f: number, p: number[], eye: number[]) => number[];
    const apply = js.fn("mycoApplyHeightFog") as (c: number[], p: number[], eye: number[]) => number[];
    const p = [20, 0, 0];
    const eye = [0, 0, 0];
    const t = 1 - amount(0, 0, 20);
    // Babylon's distance fog mixed its colour in at factor 0.6: only the factor stays, times the height fog's transmittance.
    const own = [2, 1, 0.5];
    const F = [0.5, 0.6, 0.7];
    const mixed = own.map((c, i) => F[i]! * (1 - 0.6) + c * 0.6);
    const got = only(mixed, F, 0.6, p, eye);
    for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(own[i]! * 0.6 * t, 5);
    // The full fog adds light where the decal emits none; transmittance-only leaves black black.
    expect(apply([0, 0, 0], p, eye)[0]).toBeGreaterThan(0.05);
    expect(only([0, 0, 0], [0, 0, 0], 1, p, eye)).toEqual([0, 0, 0]);
    // No fog at all: unchanged.
    expect(hook([]).fn("mycoFogTransmitOnly")([1, 2, 3], [0, 0, 0], 1, p, eye)).toEqual([1, 2, 3]);
  });

  it("is thicker low down than high up, and grows with distance", () => {
    expect(amount(0, 0, 20)).toBeGreaterThan(amount(10, 10, 20));
    expect(amount(0, 0, 40)).toBeGreaterThan(amount(0, 0, 20));
    expect(amount(0, 0, 0)).toBe(0);
  });

  it("matches plain exponential fog along a level ray at the base height", () => {
    expect(amount(0, 0, 10)).toBeCloseTo(1 - Math.exp(-0.1 * 10), 6);
  });

  it("integrates along a sloped ray: looking down into fog fogs more than looking up out of it", () => {
    const down = amount(5, 0, 20);
    const up = amount(5, 10, 20);
    expect(down).toBeGreaterThan(up);
    // Exactly the integral of d·e^(−f(y−base)) along the ray, from y=5 to y=0 over 20 m.
    const steps = 10000;
    let sum = 0;
    for (let i = 0; i < steps; i++) sum += 0.1 * Math.exp(-0.5 * (5 - 5 * ((i + 0.5) / steps))) * (20 / steps);
    expect(down).toBeCloseTo(1 - Math.exp(-sum), 4);
  });

  it("fogs a custom shader's colour towards the fog colour, and does nothing with the define off", () => {
    const fogged = hook(ON, [1, 0, 0, 1]).fn("mycoApplyHeightFog")([0, 0, 1], [10, 0, 0], [0, 0, 0]) as number[];
    const t = 1 - Math.exp(-1);
    fogged.forEach((v, i) => expect(v).toBeCloseTo([t, 0, 1 - t][i]!, 9));
    expect(amount(0, 0, 10, [])).toBe(0);
    expect(hook([], [1, 0, 0, 1]).fn("mycoApplyHeightFog")([0, 0, 1], [10, 0, 0], [0, 0, 0])).toEqual([0, 0, 1]);
  });

  it("hands custom shaders the same source in WGSL and GLSL, declaring its uniforms", () => {
    const { source, uniforms } = heightFogShader();
    expect(source.text("wgsl")).toContain("uniform mycoHeightFog: vec4f;");
    expect(source.text("wgsl")).toContain("fn mycoApplyHeightFog(c: vec3f, p: vec3f, eye: vec3f) -> vec3f {");
    expect(source.text("glsl")).toContain("uniform vec4 mycoHeightFogColor;");
    expect(source.text("glsl")).toContain("vec3 mycoApplyHeightFog(vec3 c, vec3 p, vec3 eye) {");
    // With the fog volumes (ADR 0672) and volumetric fog's lookup (ADR 0675).
    expect(uniforms).toEqual(["mycoHeightFog", "mycoHeightFogColor", "mycoHeightFogSun", "mycoHeightFogSunDir", "mycoFogVolumeInfo", "mycoFogVolumes", "mycoVolInfo", "mycoVolGrid", "mycoVolView", "mycoVolProj", "mycoVolProj2", "mycoVolAtlas"]);
  });

  it("compiles in only where the scene has it and the mesh takes fog", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { setHeightFog } = await import("../render/babylon/heightFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const m = new PBRMaterial("m", scene);
    const plugin = m.pluginManager!.getPlugin("MycoHeightFog") as unknown as { prepareDefines(d: { MYCO_HEIGHT_FOG: boolean }, s: unknown, mesh: unknown): void };
    expect(plugin).toBeTruthy(); // every PBR material carries it
    const mesh = new Mesh("a", scene);
    const d = { MYCO_HEIGHT_FOG: true };
    plugin.prepareDefines(d, scene, mesh);
    expect(d.MYCO_HEIGHT_FOG).toBe(false);
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    plugin.prepareDefines(d, scene, mesh);
    expect(d.MYCO_HEIGHT_FOG).toBe(true);
    mesh.applyFog = false; // a material asset with "fog": false
    plugin.prepareDefines(d, scene, mesh);
    expect(d.MYCO_HEIGHT_FOG).toBe(false);
    scene.dispose();
    engine.dispose();
  });

  it("keeps fog volumes compiled in while the scene has fog, so a volume coming or going changes no shader", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const { ShaderMaterial } = await import("@babylonjs/core/Materials/shaderMaterial.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { setFogVolumes, setHeightFog, useHeightFog } = await import("../render/babylon/heightFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const plugin = new PBRMaterial("m", scene).pluginManager!.getPlugin("MycoHeightFog") as unknown as { prepareDefines(d: { MYCO_FOG_VOLUMES: boolean }, s: unknown, mesh: unknown): void };
    const mesh = new Mesh("a", scene);
    const custom = new ShaderMaterial("c", scene, { vertex: "c", fragment: "c" }, { needAlphaBlending: true, defines: [] });
    useHeightFog(custom, scene);
    const volumesIn = () => {
      const d = { MYCO_FOG_VOLUMES: false };
      plugin.prepareDefines(d, scene, mesh);
      return [d.MYCO_FOG_VOLUMES, custom.options.defines.includes("#define MYCO_FOG_VOLUMES")];
    };
    const volume = { rows: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]), color: [1, 1, 1] as [number, number, number], density: 0.1, falloff: 1 };
    // No fog at all: a volume alone compiles them in, and its leaving out.
    expect(volumesIn()).toEqual([false, false]);
    setFogVolumes(scene, [volume]);
    expect(volumesIn()).toEqual([true, true]);
    setFogVolumes(scene, []);
    expect(volumesIn()).toEqual([false, false]);
    // With height fog they stay in, with or without volumes.
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    expect(volumesIn()).toEqual([true, true]);
    setFogVolumes(scene, [volume]);
    expect(volumesIn()).toEqual([true, true]);
    setFogVolumes(scene, []);
    expect(volumesIn()).toEqual([true, true]);
    // A custom shader lists them in one order, whichever came on first (the order is part of its shader's cache key).
    const later = new ShaderMaterial("d", scene, { vertex: "c", fragment: "c" }, { needAlphaBlending: true, defines: [] });
    setHeightFog(scene, { on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] });
    setFogVolumes(scene, [volume]);
    useHeightFog(later, scene);
    expect(later.options.defines).toEqual(["#define MYCO_FOG_VOLUMES"]);
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    expect(later.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    expect(custom.options.defines).toEqual(later.options.defines);
    scene.dispose();
    engine.dispose();
  });
});

describe("volumetric fog's atlas on a transparent PBR material (ADR 0675)", () => {
  it("is bound at every draw, and while the drawn effect declares it after volumetric fog turns off (a WebGPU bind group must hold every texture its shader declares)", async () => {
    const { Effect } = await import("@babylonjs/core/Materials/effect.js");
    const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const { CreateBox } = await import("@babylonjs/core/Meshes/Builders/boxBuilder.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { setVolumetricFogOn } = await import("../render/babylon/heightFog");
    const { nullEngine, shaderText } = await import("./pbrShaderSource");
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
    camera.setTarget(Vector3.Zero());
    try {
      const material = new PBRMaterial("glass", scene);
      material.alpha = 0.5; // transparent: it reads the froxel atlas (opaque surfaces leave fog to the apply pass)
      const mesh = CreateBox("glass", { size: 1 }, scene);
      mesh.material = material;
      setVolumetricFogOn(scene, true);
      expect((await shaderText(material, mesh)).defines).toMatch(/^#define MYCO_VOLUMETRIC_FOG\b/m);
      const bound = () => {
        const drawn = new Map<string, unknown>();
        const spy = vi.spyOn(Effect.prototype, "setTexture").mockImplementation((name: string, texture: unknown) => void drawn.set(name, texture));
        try {
          scene.render();
        } finally {
          spy.mockRestore();
        }
        return drawn.get("mycoVolumetricFog");
      };
      // No camera has a grid yet: the 1×1 placeholder fills the sampler.
      const placeholder = bound();
      expect(placeholder).toBeTruthy();
      // Volumetric fog turns off (a tier switch): until the variant without it is ready the old effect draws, and it
      // still declares the atlas.
      const drawnEffect = mesh.subMeshes[0]!.effect!;
      setVolumetricFogOn(scene, false);
      const after = new Map<string, unknown>();
      const ubo = { setTexture: (name: string, texture: unknown) => void after.set(name, texture), updateFloat4() {}, updateFloatArray() {} };
      const plugin = material.pluginManager!.getPlugin("MycoHeightFog") as unknown as { hardBindForSubMesh(u: unknown, s: unknown, e: unknown, sm: unknown): void };
      plugin.hardBindForSubMesh(ubo, scene, engine, { effect: drawnEffect });
      expect(after.get("mycoVolumetricFog")).toBe(placeholder);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

// ADR 0779 M1 wave 3: the sky's own height fog starts where the drawing camera's grid ends (`skySource.ts`'s `fogStart`).
describe("where a camera's volumetric grid ends", () => {
  it("is its lookup's end while volumetric fog runs and the camera has a grid, else 0", async () => {
    const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { setVolumetricFogOn, setVolumetricView, volumetricFogEnd } = await import("../render/babylon/heightFog");
    const { VOLUMETRIC_VIEW_FLOATS } = await import("../render/fog/froxelLookup");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const view = new FreeCamera("view", Vector3.Zero(), scene);
    const probe = new FreeCamera("probe", Vector3.Zero(), scene);
    try {
      const data = new Float32Array(VOLUMETRIC_VIEW_FLOATS);
      data.set([1, 64, 0.1, 120]);
      expect(volumetricFogEnd(scene, view)).toBe(0);
      setVolumetricFogOn(scene, true);
      setVolumetricView(scene, view, { texture: null as never, data });
      expect(volumetricFogEnd(scene, view)).toBeCloseTo(120, 5);
      expect(volumetricFogEnd(scene, probe)).toBe(0); // no grid: its sky fogs from the eye
      expect(volumetricFogEnd(scene, null)).toBe(0);
      setVolumetricFogOn(scene, false);
      expect(volumetricFogEnd(scene, view)).toBe(0);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
