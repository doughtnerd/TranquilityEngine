// ADR 0785 §6.6 and ADR 0780 §1.4: what the geometry pass writes about each draw besides its surface (`geometryFlags.ts`):
// the flags in the normal target's alpha and the material's reactive in the linear motion target's blue, in the shader
// text Babylon compiles for a PBR material in both languages, and the flags each draw carries.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { geometryFlagsOf, refuseGeometryFlags, registerGeometryFlags, setMeshGeometryFlag, unregisterGeometryFlags } from "../render/babylon/geometryFlags";
import { GEOMETRY_FLAG_PLANAR_RECEIVER, GEOMETRY_FLAG_RECEIVES_DECALS } from "../render/geometryFlags";
import { nullEngine, shaderText } from "./pbrShaderSource";

const count = (text: string, part: string): number => text.split(part).length - 1;

beforeAll(() => registerGeometryFlags());
afterAll(() => unregisterGeometryFlags());

describe("the geometry pass's flags and reactive value in a PBR material's shader", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: writes the flags into both normal writes' alpha and the reactive value into the linear motion's blue`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const material = new PBRMaterial("m", scene);
        const { fragment, defines } = await shaderText(material);
        const tags = language === "wgsl" ? "uniforms.mycoGeometryTags" : "mycoGeometryTags";
        expect(defines).toContain("#define MYCO_GEOMETRY_TAGS");
        expect(count(fragment, `,writeGeometryInfo*${tags}.x)`)).toBe(2);
        expect(fragment).toContain(language === "wgsl" ? `vec4f(velocity,writeGeometryInfo*${tags}.y,writeGeometryInfo);` : `vec4(velocity,writeGeometryInfo*${tags}.y,writeGeometryInfo));`);
        // Declared in the material's uniform buffer (a NullEngine's GLSL has no uniform buffers to show it in).
        if (language === "wgsl") expect(fragment).toMatch(/mycoGeometryTags\s*:\s*vec2f/);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});

describe("the flags a draw carries", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  afterAll(() => {
    scene.dispose();
    engine.dispose();
  });

  it("receive decals by default on opaque and cutout draws, never on blended ones", () => {
    const mesh = CreateBox("b", {}, scene);
    const opaque = new PBRMaterial("opaque", scene);
    expect(geometryFlagsOf(mesh, opaque)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    const blended = new PBRMaterial("blended", scene);
    blended.alpha = 0.5;
    expect(geometryFlagsOf(mesh, blended)).toBe(0);
  });

  it("follow the mesh's own bits, through what its material refuses", () => {
    const mesh = CreateBox("c", {}, scene);
    const material = new PBRMaterial("ground", scene);
    setMeshGeometryFlag(mesh, GEOMETRY_FLAG_PLANAR_RECEIVER, true);
    expect(geometryFlagsOf(mesh, material)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS | GEOMETRY_FLAG_PLANAR_RECEIVER);
    const water = new PBRMaterial("water", scene);
    refuseGeometryFlags(water, GEOMETRY_FLAG_RECEIVES_DECALS);
    expect(geometryFlagsOf(mesh, water)).toBe(GEOMETRY_FLAG_PLANAR_RECEIVER);
    refuseGeometryFlags(water, 0);
    expect(geometryFlagsOf(mesh, water)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS | GEOMETRY_FLAG_PLANAR_RECEIVER);
    setMeshGeometryFlag(mesh, GEOMETRY_FLAG_RECEIVES_DECALS, false);
    setMeshGeometryFlag(mesh, GEOMETRY_FLAG_PLANAR_RECEIVER, false);
    expect(geometryFlagsOf(mesh, material)).toBe(0);
    setMeshGeometryFlag(mesh, GEOMETRY_FLAG_RECEIVES_DECALS, true);
    expect(geometryFlagsOf(mesh, material)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
  });
});
