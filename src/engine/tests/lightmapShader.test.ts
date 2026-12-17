// ADR 0690 §7: baked lightmaps in Babylon's PBR shaders, read from the text Babylon compiles (ADR 0225). A lightmapped
// batch source with UV2 compiles the lightmap (and with a directional atlas its direction) and replaces
// `finalIrradiance` right where Babylon sets it, the probe volumes' replacement compiling out; any other mesh of the
// same material compiles none of it.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Effect } from "@babylonjs/core/Materials/effect.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
import { LIGHTMAP_ST_ATTRIBUTE, lightmapTextures, type MycoLightmapPlugin, markLightmapSource, WARM_LIGHTMAP_ATLASES } from "../render/babylon/lightmapPlugin";
import { setProbeVolumes } from "../render/babylon/probeVolumePlugin";
import type { LightmapAtlas } from "../render/lightmaps/worldLightmaps";
import { nullEngine, shaderText } from "./pbrShaderSource";

/** A unit box with a second UV set (built-in boxes have none). */
function boxWithUv2(scene: Scene, name: string): Mesh {
  const box = CreateBox(name, { size: 1 }, scene);
  box.setVerticesData("uv2", box.getVerticesData("uv")!.slice());
  return box;
}

const atlas = (directional: boolean): LightmapAtlas => ({ scene: "s.scene.json", index: 0, width: 4, height: 4, lightUrl: "light-0.png", directionUrl: directional ? "dir-0.png" : null, filtering: "bilinear", scale: directional ? 64 : 1, generation: 0 });

describe("lightmaps in the PBR shader (ADR 0690 §7)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    for (const directional of [false, true]) {
      it(`${language}${directional ? ", directional" : ""}: samples the lightmap at UV2 moved by the per-instance scale-offset, in place of the environment's irradiance`, async () => {
        const engine = nullEngine(language);
        const scene = new Scene(engine);
        try {
          // Probe volumes in the scene: a lightmapped mesh must not apply them.
          const volume = new Texture("volume.png", scene);
          setProbeVolumes(scene, 1, new Float32Array(48), [volume]);
          const material = new PBRMaterial("lit", scene);
          const mesh = boxWithUv2(scene, "lightmapped");
          mesh.material = material;
          markLightmapSource(mesh, atlas(directional));
          const text = await shaderText(material, mesh);
          expect(text.defines).toMatch(/^#define MYCO_LIGHTMAP\b/m);
          expect(text.defines).toMatch(/^#define UV2\b/m); // Babylon binds the second UV set
          if (directional) expect(text.defines).toMatch(/^#define MYCO_LIGHTMAP_DIR\b/m);
          else expect(text.defines).not.toMatch(/MYCO_LIGHTMAP_DIR/);
          const v = text.vertex;
          expect(v).toContain(language === "wgsl" ? `attribute ${LIGHTMAP_ST_ATTRIBUTE}: vec4f;` : `attribute vec4 ${LIGHTMAP_ST_ATTRIBUTE};`);
          expect(v).toContain(language === "wgsl" ? "vertexOutputs.vMycoLightmapUV = uv2Updated * vertexInputs.mycoLightmapST.xy + vertexInputs.mycoLightmapST.zw;" : "vMycoLightmapUV = uv2Updated * mycoLightmapST.xy + mycoLightmapST.zw;");
          // After Babylon's last `uv2Updated` declaration, so it's in scope.
          expect(v.lastIndexOf("vMycoLightmapUV = uv2Updated")).toBeGreaterThan(v.lastIndexOf(language === "wgsl" ? "var uv2Updated" : "vec2 uv2Updated"));
          const f = text.fragment;
          expect(f).toContain(language === "wgsl" ? "var mycoLightmap: texture_2d<f32>;" : "uniform sampler2D mycoLightmap;");
          expect(f).toContain(language === "wgsl" ? "var mycoLightmapDir: texture_2d<f32>;" : "uniform sampler2D mycoLightmapDir;");
          const declared = f.search(language === "wgsl" ? /var\s+finalIrradiance\s*:\s*vec3f\s*=\s*reflectionOut\.environmentIrradiance;/ : /vec3\s+finalIrradiance\s*=\s*reflectionOut\.environmentIrradiance;/);
          expect(declared).toBeGreaterThan(-1);
          // Declared once: the probe volumes' code at the same point (a layer above) mustn't restate it a second time.
          expect(f.match(language === "wgsl" ? /var\s+finalIrradiance\b/g : /vec3\s+finalIrradiance\b/g)).toHaveLength(1);
          expect(f).toContain("mycoProbeIrradiance(finalIrradiance");
          const applied = f.indexOf("finalIrradiance = mycoLightmapIrradiance(");
          expect(f.match(/finalIrradiance = mycoLightmapIrradiance\(/g)).toHaveLength(1);
          expect(applied).toBeGreaterThan(declared);
          expect(f.indexOf(language === "wgsl" ? "fn mycoLightmapIrradiance(" : "vec3 mycoLightmapIrradiance(")).toBeLessThan(declared);
          // RGBD with Babylon's approximate gamma, and the directional rule (`render/lightmaps/directional.ts`).
          expect(f).toContain(language === "wgsl" ? "pow(rgbd.rgb, vec3f(2.2)) / max(rgbd.a, 1.0 / 255.0)" : "pow(rgbd.rgb, vec3(2.2)) / max(rgbd.a, 1.0 / 255.0)");
          // Times the atlas's RGBD scale (light in physical units bakes past 255), a per-atlas define.
          expect(f).toContain(language === "wgsl" ? "* f32(MYCO_LIGHTMAP_SCALE)" : "* float(MYCO_LIGHTMAP_SCALE)");
          expect(text.defines).toMatch(new RegExp(`^#define MYCO_LIGHTMAP_SCALE ${directional ? 64 : 1}$`, "m"));
          expect(f).toContain("(dot(n, d.xyz * 2.0 - 1.0) * 0.5 + 0.5) / max(d.w, 1e-4)");
          // The probe volumes' replacement is there, but compiles out where the lightmap's compiles in.
          expect(f).toContain("#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP)");
          // Its samplers too: on WebGPU every declared sampler counts against a stage's 16.
          expect(f).toContain(language === "wgsl" ? "#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\nvar mycoPV0Sampler: sampler;" : "#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\nuniform highp sampler3D mycoPV0;");
        } finally {
          scene.dispose();
          engine.dispose();
        }
      });
    }

    it(`${language}: compiles none of it for a mesh that isn't lightmapped, or has no UV2, of the same material`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const material = new PBRMaterial("lit", scene);
        const lit = boxWithUv2(scene, "lightmapped");
        lit.material = material;
        markLightmapSource(lit, atlas(false));
        expect((await shaderText(material, lit)).defines).toMatch(/MYCO_LIGHTMAP/);
        const plain = boxWithUv2(scene, "plain");
        expect((await shaderText(material, plain)).defines).not.toMatch(/MYCO_LIGHTMAP/);
        const noUv2 = CreateBox("no uv2", { size: 1 }, scene);
        noUv2.material = material;
        markLightmapSource(noUv2, atlas(false));
        expect((await shaderText(material, noUv2)).defines).not.toMatch(/MYCO_LIGHTMAP/);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  it("draws the warm-up's placeholder atlases (ADR 0080), flat and directional", async () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const material = new PBRMaterial("lit", scene);
      for (const variant of ["flat", "directional"] as const) {
        const mesh = boxWithUv2(scene, variant);
        mesh.material = material;
        markLightmapSource(mesh, WARM_LIGHTMAP_ATLASES[variant]);
        // A NullEngine never marks raw textures ready (a GPU engine does as it uploads them): stand in for the upload.
        const placeholders = lightmapTextures(scene, WARM_LIGHTMAP_ATLASES[variant]);
        for (const t of [placeholders.light, placeholders.direction]) if (t) t.getInternalTexture()!.isReady = true;
        const text = await shaderText(material, mesh);
        expect(/^#define MYCO_LIGHTMAP_DIR\b/m.test(text.defines)).toBe(variant === "directional");
      }
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
  it("binds the atlas at every draw, and every lightmap texture the drawn effect declares even when the mesh no longer reads as lightmapped (a WebGPU bind group must hold every texture its shader declares)", async () => {
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
    camera.setTarget(Vector3.Zero());
    try {
      const material = new PBRMaterial("lit", scene);
      const mesh = boxWithUv2(scene, "lit");
      mesh.material = material;
      const a = atlas(true);
      markLightmapSource(mesh, a);
      const t = lightmapTextures(scene, a);
      for (const x of [t.light, t.direction]) if (x) x.getInternalTexture()!.isReady = true;
      await shaderText(material, mesh);
      const subMesh = mesh.subMeshes[0]!;
      // What a draw binds: a rendered frame (Babylon calls the plugin's per-draw bind only if it asks for it).
      const drawn = new Map<string, unknown>();
      const setTexture = vi.spyOn(Effect.prototype, "setTexture").mockImplementation((name: string, texture: unknown) => void drawn.set(name, texture));
      scene.render();
      setTexture.mockRestore();
      expect(drawn.get("mycoLightmap")).toBe(t.light);
      expect(drawn.get("mycoLightmapDir")).toBe(t.direction);
      // The geometry changes after the effect's compile, and a draw still uses that effect (as while Babylon hot-swaps
      // to a new variant, whose defines already say unlit): the placeholder atlas fills its samplers.
      mesh.removeVerticesData("uv2");
      const after = new Map<string, unknown>();
      const ubo = { setTexture: (name: string, texture: unknown) => void after.set(name, texture) } as unknown as UniformBuffer;
      material.pluginManager!.getPlugin<MycoLightmapPlugin>("MycoLightmap")!.hardBindForSubMesh(ubo, scene, engine, subMesh);
      const placeholder = lightmapTextures(scene, WARM_LIGHTMAP_ATLASES.directional);
      expect(after.get("mycoLightmap")).toBe(placeholder.light);
      expect(after.get("mycoLightmapDir")).toBe(placeholder.direction);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
