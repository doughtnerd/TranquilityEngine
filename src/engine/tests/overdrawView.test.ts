// ADR 0674: the overdraw view's Babylon glue on the NullEngine (ADR 0188, 0225). Turning the view on compiles the
// overdraw output into the scene's materials (the plugin on PBR and standard materials, the hook on ShaderMaterials:
// kernel particle draws and the sky), counting transparent draws and greying opaque ones, and only the view's camera
// blends additively. The output's maths is checked as JavaScript in `overdraw.test.ts`.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overdrawOn, overdrawShader, setOverdrawView, useOverdraw } from "../render/babylon/overdrawView";
import { BabylonParticles } from "../render/babylon/particles";
import { defaultEmitter, defaultShape, PARTICLES_FORMAT, type ParticleEffect } from "../scene/particles";
import { nullEngine, shaderText } from "./pbrShaderSource";

const has = (defines: string, name: string) => defines.split("\n").some((l) => l.trim() === `#define ${name}`);

describe("the overdraw view on Babylon materials (ADR 0674)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let view: TargetCamera;
  let other: TargetCamera;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    view = new TargetCamera("scene view", new Vector3(0, 0, -10), scene);
    other = new TargetCamera("preview", new Vector3(0, 0, -10), scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it.each(["wgsl", "glsl"] as const)("compiles the output into PBR and standard materials only while the view is on (%s)", async (language) => {
    const e = nullEngine(language);
    const s = new Scene(e);
    const camera = new TargetCamera("c", Vector3.Zero(), s);
    const glass = new PBRMaterial("glass", s);
    glass.alpha = 0.5;
    const rock = new PBRMaterial("rock", s);
    const unlit = new StandardMaterial("unlit", s);
    unlit.alpha = 0.4;
    const off = await shaderText(glass);
    expect(has(off.defines, "MYCO_OVERDRAW")).toBe(false);

    setOverdrawView(s, camera);
    expect(overdrawOn(s)).toBe(true);
    const [g, r, u] = await Promise.all([glass, rock, unlit].map((m) => shaderText(m)));
    for (const t of [g, r, u]) {
      expect(has(t.defines, "MYCO_OVERDRAW")).toBe(true);
      expect(t.fragment).toContain("mycoOverdrawOut");
    }
    expect(has(g.defines, "MYCO_OVERDRAW_TRANSPARENT")).toBe(true); // transparent: counts a layer
    expect(has(u.defines, "MYCO_OVERDRAW_TRANSPARENT")).toBe(true);
    expect(has(r.defines, "MYCO_OVERDRAW_TRANSPARENT")).toBe(false); // opaque: grey
    // Last, after the engine's fog and soft particles: it replaces the colour the draw made.
    expect(g.fragment).toContain("finalColor = mycoOverdrawOut(finalColor);");
    expect(u.fragment).toContain("color = mycoOverdrawOut(color);");
    expect(g.fragment.lastIndexOf("mycoOverdrawOut(finalColor)")).toBeGreaterThan(g.fragment.lastIndexOf("mycoApplyHeightFog(finalColor.rgb"));

    setOverdrawView(s, null);
    expect(has((await shaderText(glass)).defines, "MYCO_OVERDRAW")).toBe(false);
    s.dispose();
    e.dispose();
  });

  it("blends a transparent draw additively for the view's camera only, and sets the switch per camera", async () => {
    const glass = new PBRMaterial("glass", scene);
    glass.alpha = 0.5;
    const mesh = CreateBox("pane", { size: 1 }, scene);
    mesh.material = glass;
    setOverdrawView(scene, view);
    await shaderText(glass, mesh);
    const draw = (camera: TargetCamera) => {
      scene.activeCamera = camera;
      scene.updateTransformMatrix(true);
      scene.resetCachedMaterial();
      mesh.render(mesh.subMeshes[0]!, true);
      return engine.getAlphaMode();
    };
    expect(draw(view)).toBe(Constants.ALPHA_ONEONE);
    expect(draw(other)).toBe(Constants.ALPHA_COMBINE); // the camera preview inset, a probe capture: as authored
    expect(draw(view)).toBe(Constants.ALPHA_ONEONE);
    setOverdrawView(scene, null);
    await shaderText(glass, mesh);
    expect(draw(view)).toBe(Constants.ALPHA_COMBINE);
  });

  it("keeps a ShaderMaterial's define in step with the view and adds its blend for the view's camera", async () => {
    const hook = overdrawShader("transparent");
    expect(hook.defines).toEqual(["#define MYCO_OVERDRAW_TRANSPARENT"]);
    expect(overdrawShader("opaque").defines).toEqual([]);
    const m = new ShaderMaterial(
      "custom",
      scene,
      { vertexSource: "attribute vec3 position;\nuniform mat4 worldViewProjection;\nvoid main(){ gl_Position = worldViewProjection * vec4(position, 1.0); }", fragmentSource: `precision highp float;\n${hook.source.text("glsl")}void main(){ vec4 c = vec4(1.0);\n#ifdef MYCO_OVERDRAW\nc = mycoOverdrawOut(c);\n#endif\ngl_FragColor = c; }` },
      { attributes: ["position"], uniforms: ["worldViewProjection", ...hook.uniforms], defines: [...hook.defines], needAlphaBlending: true },
    );
    const stop = useOverdraw(m, scene, "transparent");
    expect(m.options.defines).not.toContain("#define MYCO_OVERDRAW");
    setOverdrawView(scene, view);
    expect(m.options.defines).toContain("#define MYCO_OVERDRAW");
    setOverdrawView(scene, other); // another camera: no recompile
    expect(m.options.defines.filter((d) => d === "#define MYCO_OVERDRAW")).toHaveLength(1);
    setOverdrawView(scene, null);
    expect(m.options.defines).not.toContain("#define MYCO_OVERDRAW");
    stop();
    setOverdrawView(scene, view);
    expect(m.options.defines).not.toContain("#define MYCO_OVERDRAW"); // stopped: no longer follows the scene
  });
});

describe("kernel particle draws in the overdraw view (ADR 0674)", () => {
  it("count: the draw's shader ends with the overdraw output, compiled in while the view is on", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new TargetCamera("camera", new Vector3(0, 0, -10), scene);
    const player = new BabylonParticles({
      scene,
      particlePreview: () => null,
      worldMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      texture: () => Promise.reject(new Error("no textures")),
      tierScale: () => 1,
      material: () => null,
    });
    const e = defaultEmitter("Dots");
    const effect: ParticleEffect = { emitters: [{ ...e, startLife: 10, shape: { ...defaultShape(), radius: 0 }, behaviors: [] }] };
    const parts = player.warm({ format: PARTICLES_FORMAT, ...effect }, "w", camera)!;
    const m = parts.meshes[0]!.material as ShaderMaterial;
    expect(m.options.uniforms).toContain("mycoOverdraw");
    expect(m.options.defines).toContain("#define MYCO_OVERDRAW_TRANSPARENT");
    const fragment = String((m.shaderPath as { fragmentSource: string }).fragmentSource);
    expect(fragment).toMatch(/#ifdef MYCO_OVERDRAW\n\s*col = mycoOverdrawOut\(col\);\n#endif\n\s*gl_FragColor = col;/);
    expect(m.options.defines).not.toContain("#define MYCO_OVERDRAW");
    setOverdrawView(scene, camera);
    expect(m.options.defines).toContain("#define MYCO_OVERDRAW");
    parts.dispose();
    player.dispose();
    scene.dispose();
    engine.dispose();
  });
});
