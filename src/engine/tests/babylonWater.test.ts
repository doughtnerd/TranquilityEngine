// ADR 0075 stage 6: water surfaces on the Babylon backend. The grid mesh, its rebuilds, the node
// following and release run headless on Babylon's NullEngine; the WGSL and GLSL the material plugin
// splices into Babylon's PBR shaders are checked as text; their wave sum is `GERSTNER_SHADER` (ADR 0250),
// whose JavaScript output runs on the uniforms the plugin binds, against the physics surface.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { World } from "../core/World";
import { Assets, Engine, GameObject, Graphics, SceneManager } from "../index";
import { WaterSurface } from "../render/water/WaterSurface";
import { BabylonWater } from "../render/babylon/water";
import { WaterFeature } from "../render/babylon/waterFeature";
import type { BabylonFeature } from "../render/babylon/feature";
import { drawTakesPart } from "../render/babylon/queues";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { GERSTNER_SHADER, GERSTNER_SHOAL_SHADER, MAX_WAVES, gerstner } from "../render/water/gerstner";
import { buildWaterDepthMap, sampleDepthMap, setSurfaceDepthMap, type WaterDepthMap } from "../render/water/depthMap";
import { SHORE_SHADER } from "../render/water/shoreShader";
import { shaderSource } from "../render/shaderSource/shaderSource";
import * as sceneDepthRegistry from "../render/babylon/sceneDepthRegistry";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { WaterWake } from "../render/water/WaterWake";
import { WAKE_SHADER } from "../render/water/wakeShader";
import { MAX_WAKES, TRAIL_TEXELS } from "../render/water/wakes";
import { WATER_QUALITY } from "../core/graphics";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { waterTime } from "../render/water/WaterSurface";
import { nullEngine, shaderText, type ShaderText } from "./pbrShaderSource";
import { meshesInto, meshesOfIds } from "../render/babylon/featureIds.testSupport";

type ShaderCode = { [point: string]: string };
/** The code the water material's wave plugin gives Babylon's PBR shaders, and its uniform buffer: read through Babylon's plugin API. */
let waterCode: (shaderType: string, language?: ShaderLanguage) => ShaderCode;
let waterUbo: { name: string; size: number; type: string }[];
/** The WGSL Babylon makes for a water surface, with the plugin's code in place (ADR 0225). */
let waterText: ShaderText;
beforeAll(async () => {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  const engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const babylon = nullEngine("wgsl");
  const scene = new Scene(babylon);
  const water = new BabylonWater(scene);
  const w = GameObject.create("sea").addBehavior(WaterSurface);
  engine.step(1 / 60);
  water.sync(engine.world as unknown as World, [w]);
  const mesh = scene.meshes.find((m) => m.name === "myco-water")!;
  const plugin = (mesh.material as PBRMaterial).pluginManager!.getPlugin("MycoWater") as MaterialPluginBase;
  const code = new Map<string, ShaderCode>();
  for (const language of [ShaderLanguage.WGSL, ShaderLanguage.GLSL]) for (const type of ["vertex", "fragment"]) code.set(`${type}|${language}`, plugin.getCustomCode(type, language)!);
  waterCode = (type, language = ShaderLanguage.WGSL) => code.get(`${type}|${language}`)!;
  waterUbo = (plugin.getUniforms() as { ubo: typeof waterUbo }).ubo;
  waterText = await shaderText(mesh.material!, mesh);
  water.dispose();
  scene.dispose();
  babylon.dispose();
  engine.dispose();
});

describe("water surfaces on Babylon (ADR 0075 stage 6)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let water: BabylonWater;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    water = new BabylonWater(scene);
  });

  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality; // the tier is global: leave it as other tests expect
    water.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const world = () => engine.world as unknown as World;
  /** The surfaces' meshes in the test's Babylon scene, in the order they were made. */
  const waterMeshes = () => scene.meshes.filter((m) => m.name === "myco-water") as import("@babylonjs/core/Meshes/mesh.js").Mesh[];
  const surface = (props: Partial<WaterSurface> = {}) => {
    const node = GameObject.create("sea");
    const w = node.addBehavior(WaterSurface);
    Object.assign(w, props);
    engine.step(1 / 60);
    return w;
  };

  it("draws a grid mesh of the surface's size and resolution", () => {
    const w = surface({ resolution: 16, size: 50 });
    water.sync(world(), [w]);
    expect(water.state()).toEqual({ surfaces: 1 });
    const mesh = waterMeshes()[0];
    expect(mesh.getTotalVertices()).toBe(16 * 16);
    expect(mesh.getTotalIndices()).toBe(15 * 15 * 6);
    const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
    expect(Math.max(...pos)).toBeCloseTo(25, 6);
    expect(pos.filter((_, i) => i % 3 === 1).every((y) => y === 0)).toBe(true);
    expect(mesh.receiveShadows).toBe(true);
    expect(scene.meshes).toContain(mesh);
  });

  it("winds the grid as Babylon's left-handed default, facing +Y (right-hand-rule normal down)", () => {
    water.sync(world(), [surface({ resolution: 3, size: 2 })]);
    const mesh = waterMeshes()[0];
    const p = mesh.getVerticesData(VertexBuffer.PositionKind)!;
    const idx = mesh.getIndices()!;
    for (let t = 0; t < idx.length; t += 3) {
      const v = (i: number) => [p[idx[t + i] * 3], p[idx[t + i] * 3 + 1], p[idx[t + i] * 3 + 2]];
      const [a, b, c] = [v(0), v(1), v(2)];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      expect(e1[2] * e2[0] - e1[0] * e2[2]).toBeLessThan(0); // y of e1 x e2
    }
  });

  it("draws the grid's blocks far from the camera with fewer triangles, all of it without one (ADR 0742)", () => {
    const w = surface({ resolution: 257, size: 512 });
    const camera = new TargetCamera("view", new Vector3(0, 4, 0), scene);
    water.sync(world(), [w], camera);
    const mesh = waterMeshes()[0]!;
    const part = mesh.subMeshes[0]!;
    const full = 256 * 256 * 6;
    const near = part.indexCount;
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(full);
    expect(part.getBoundingInfo()).toBeTruthy();
    camera.position.set(0, 3000, 0); // high above: every block is far
    camera.computeWorldMatrix();
    water.sync(world(), [w], camera);
    expect(part.indexCount).toBeLessThan(near);
    expect(waterMeshes()[0]).toBe(mesh); // the same mesh and vertices: only what it draws changed
    expect(mesh.getTotalVertices()).toBe(257 * 257);
    water.sync(world(), [w]);
    expect(part.indexCount).toBe(full);
  });

  it("rebuilds the grid when the size or resolution changes, and halves it on the low shader level", () => {
    const w = surface({ resolution: 16, size: 50 });
    water.sync(world(), [w]);
    const first = waterMeshes()[0];
    water.sync(world(), [w]);
    expect(waterMeshes()[0]).toBe(first); // unchanged: kept
    w.resolution = 32;
    water.sync(world(), [w]);
    expect(waterMeshes()[0].getTotalVertices()).toBe(32 * 32);
    expect(scene.meshes.filter((m) => m.name === "myco-water")).toHaveLength(1);
    w.size = 80;
    water.sync(world(), [w]);
    expect(Math.max(...waterMeshes()[0].getVerticesData(VertexBuffer.PositionKind)!)).toBeCloseTo(40, 6);
    Graphics._apply("Low");
    water.sync(world(), [w]);
    expect(waterMeshes()[0].getTotalVertices()).toBe(16 * 16);
  });

  it("draws a size that isn't a number as a new surface's, once, not a grid of NaN rebuilt every frame", () => {
    const w = surface({ resolution: 4, size: Number.NaN });
    water.sync(world(), [w]);
    const first = waterMeshes()[0];
    const pos = first.getVerticesData(VertexBuffer.PositionKind)!;
    expect(pos.every(Number.isFinite)).toBe(true);
    expect(Math.max(...pos)).toBeCloseTo(50, 6);
    water.sync(world(), [w]);
    expect(waterMeshes()[0]).toBe(first);
  });

  it("follows the node and hides with the component", () => {
    const w = surface({ resolution: 4 });
    w.node.transform!.position.set(3, 2, -5);
    engine.step(1 / 60);
    water.sync(world(), [w]);
    const mesh = waterMeshes()[0];
    const p = mesh.getAbsolutePosition();
    expect([p.x, p.y, p.z]).toEqual([3, 2, -5]);
    expect(mesh.isEnabled()).toBe(true);
    w.enabled = false;
    water.sync(world(), [w]);
    expect(mesh.isEnabled()).toBe(false);
  });

  it("is a transparent PBR material below opacity 1 and takes the reflection probe", () => {
    const w = surface({ resolution: 4 });
    const probe = { texture: {} as never, intensity: 0.4 };
    let hit: typeof probe | null = null;
    water.dispose();
    water = new BabylonWater(scene, () => hit);
    water.sync(world(), [w]);
    const m = waterMeshes()[0].material as import("@babylonjs/core/Materials/PBR/pbrMaterial.js").PBRMaterial;
    expect(m.sideOrientation).toBeNull(); // the scene's default front face (ADR 0164)
    expect(m.maxSimultaneousLights).toBe(8);
    expect(m.transparencyMode).toBe(0);
    w.opacity = 0.5;
    hit = probe;
    water.sync(world(), [w]);
    expect(m.alpha).toBeCloseTo(0.5, 6);
    expect(m.transparencyMode).toBe(2);
    expect(m.environmentIntensity).toBeCloseTo(0.4, 6);
    expect(m.reflectionTexture).toBe(probe.texture);
    hit = null;
    water.sync(world(), [w]);
    expect(m.reflectionTexture).toBeNull();
    expect(m.environmentIntensity).toBe(1);
  });

  // ADR 0779 M1 wave 3 (the audit's "water shadows"): water receives shadows in both modes and casts none in either.
  // Transparent water casts none by the queue rule (§4, Godot's); opaque water is an opaque surface that Godot would let
  // cast, but its waves are made in its vertex shader (a caster would need a depth shader of its own), what lies under
  // opaque water can't be seen, and the moving waves would redraw the cached cascades every frame (ADR 0741). So the
  // water's draw is cast_shadow off, as a Godot GeometryInstance3D can be.
  it("receives shadows and casts none, opaque or transparent: the renderer is never handed its mesh as a caster", () => {
    const feature = new WaterFeature(scene, () => null);
    const w = surface({ resolution: 4 });
    for (const opacity of [1, 0.5]) {
      w.opacity = opacity;
      feature.sync(world());
      const drawn = [...feature.drawn()].flatMap((d) => (d.shape?.kind === "meshes" ? meshesOfIds(d.shape.drawables) : []));
      expect(drawn.length).toBe(1);
      const mesh = drawn[0]!;
      expect(mesh.receiveShadows).toBe(true);
      expect(drawTakesPart(mesh, mesh.material!, "receiveLighting")).toBe(true);
      const casters: AbstractMesh[] = [];
      (feature as BabylonFeature).casters?.(meshesInto(casters)); // the renderer's caster hook (ADR 0276), which water leaves out
      expect(casters).toEqual([]);
    }
    feature.dispose();
  });

  it("releases a surface's mesh and material, and what the World no longer lists", () => {
    const a = surface({ resolution: 4 });
    const b = surface({ resolution: 4 });
    water.sync(world(), [a, b]);
    expect(water.state().surfaces).toBe(2);
    const materials = scene.materials.length;
    water.release(a);
    expect(water.state().surfaces).toBe(1);
    expect(scene.materials.length).toBe(materials - 1);
    water.sync(world(), []);
    expect(water.state().surfaces).toBe(0);
    expect(scene.meshes.filter((m) => m.name === "myco-water")).toHaveLength(0);
  });
});

describe("the water WGSL", () => {
  let vertex: ShaderCode, fragment: ShaderCode, all: string;
  beforeAll(() => {
    vertex = waterCode("vertex");
    fragment = waterCode("fragment");
    all = [...Object.values(vertex), ...Object.values(fragment), ...Object.keys(vertex), ...Object.keys(fragment)].join("\n");
  });

  // Where each point sits in Babylon's shaders is pbrInjection.test.ts's; here, what the water puts in them.
  it("injects at Babylon's named points and at the PBR points, re-declaring what it replaces (ADR 0222)", () => {
    expect(Object.keys(vertex)).toContain("CUSTOM_VERTEX_DEFINITIONS");
    expect(Object.keys(fragment)).toEqual(expect.arrayContaining(["CUSTOM_FRAGMENT_DEFINITIONS", "CUSTOM_FRAGMENT_UPDATE_ALPHA"]));
    const { vertex: v, fragment: f } = waterText;
    expect(v.match(/var worldPos: vec4f = finalWorld \* vec4f\(positionUpdated, 1\.0\);/g)).toHaveLength(1);
    const albedo = f.indexOf("var albedoOpacityOut: albedoOpacityOutParams;");
    expect(f.lastIndexOf("mycoFoam", albedo)).toBeGreaterThan(-1);
    expect(f).toContain("reflectivityBlock(vec4f(0.0, mix(uniforms.vReflectivityColor.y, 0.9, mycoFoam), uniforms.vReflectivityColor.zw)");
  });

  it("displaces the vertex and sets the normal before the world position, with two varyings", () => {
    const body = waterText.vertex.slice(0, waterText.vertex.indexOf("var worldPos: vec4f = finalWorld"));
    expect(body.indexOf("normalUpdated =")).toBeGreaterThan(-1);
    expect(body.indexOf("positionUpdated = positionUpdated + mycoG[0]")).toBeGreaterThan(-1);
    expect(body).toContain("#ifdef NORMAL");
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS.match(/^varying /gm)).toHaveLength(2);
    expect(fragment.CUSTOM_FRAGMENT_DEFINITIONS.match(/^varying /gm)).toHaveLength(2);
  });

  it("declares no uniforms of its own and reads every packed one", () => {
    const names = waterUbo.map((u) => u.name);
    expect(names.filter((n) => n.startsWith("mycoWave")).length).toBe(MAX_WAVES);
    expect(waterUbo.every((u) => u.type === "vec4" && u.size === 4)).toBe(true);
    for (const n of names) expect(all).toContain(`uniforms.${n}`);
    expect(all).not.toMatch(/^\s*uniform /m);
  });

  it("draws wakes with WAKE_SHADER (ADR 0459): the slope after the ripples, the foam with the crest foam, the field's height before the world position", () => {
    for (const code of [vertex.CUSTOM_VERTEX_DEFINITIONS, fragment.CUSTOM_FRAGMENT_DEFINITIONS]) {
      expect(code).toContain(WAKE_SHADER.text("wgsl", { declarations: "omit" }));
      expect(code).toContain("var mycoWakeTrail: texture_2d<f32>;");
      expect(code).toContain("var mycoWakeField: texture_2d<f32>;");
    }
    const body = waterText.vertex.slice(0, waterText.vertex.indexOf("var worldPos: vec4f = finalWorld"));
    expect(body.lastIndexOf("mycoWakeHeight(")).toBeGreaterThan(body.indexOf("positionUpdated = positionUpdated + mycoG[0]"));
    const f = Object.values(fragment).join("\n");
    expect(f.indexOf("mycoWakeAt(fragmentInputs.vPositionW.xz)")).toBeGreaterThan(f.indexOf("let ripples = mycoRipples("));
    expect(f).toContain("mycoFoam = max(max(amounts.y, wake.z), white.x);");
  });

  it("sums the waves with GERSTNER_SHADER itself, shoaled over the depth under the vertex (ADR 0663)", () => {
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain(GERSTNER_SHADER.text("wgsl", { declarations: "omit" }));
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain(GERSTNER_SHOAL_SHADER.text("wgsl", { declarations: "omit" }));
    expect(waterText.vertex).toContain("mycoGerstnerShoaled(px, pz, i32(uniforms.mycoWaterA.x + 0.5), site.x, site.y, uniforms.mycoWaterB.y)");
    const body = waterText.vertex.slice(0, waterText.vertex.indexOf("var worldPos: vec4f = finalWorld"));
    expect(body.indexOf("let mycoD: vec2f = mycoDepthAt(positionUpdated.xz);")).toBeGreaterThan(-1);
    expect(body.indexOf("mycoWaves(positionUpdated.x, positionUpdated.z, mycoD)")).toBeGreaterThan(body.indexOf("mycoDepthAt(positionUpdated.xz)"));
    expect(waterText.vertex).toContain("vertexOutputs.vMycoX = vec4f(normalize((finalWorld * vec4f(1.0, 0.0, 0.0, 0.0)).xyz), mycoBreak);");
  });

  it("adds the white water (ADR 0663): SHORE_SHADER with its textures, the scene depth at the pixel, the foam's max, the shallow fade", () => {
    for (const code of [vertex.CUSTOM_VERTEX_DEFINITIONS, fragment.CUSTOM_FRAGMENT_DEFINITIONS]) {
      expect(code).toContain(SHORE_SHADER.text("wgsl", { declarations: "omit" }));
      expect(code).toContain("var mycoDepthMap: texture_2d<f32>;");
      expect(code).toContain("var mycoSceneDepth: texture_2d<f32>;");
    }
    const f = Object.values(fragment).join("\n");
    // The waves' own normal is taken before the ripples bend it.
    expect(f.indexOf("let mycoN0 = normalW;")).toBeLessThan(f.indexOf("let ripples = mycoRipples("));
    expect(f).toContain("mycoWhiteWaterAt(fragmentInputs.vMycoW, fragmentInputs.vMycoX.w, mycoSlope, fragmentInputs.vPositionW.xz, fragmentInputs.position.xy, mycoVd, mycoRay)");
    expect(f).toContain("mycoShallow = max(clamp(amounts.x + wake.w * 2.5, 0.0, 1.0), mycoShoal);");
    expect(fragment.CUSTOM_FRAGMENT_UPDATE_ALPHA).toContain("alpha = alpha * mix(1.0, max(1.0 - mycoShoal, mycoFoam), uniforms.mycoShoreFoam.z);");
    expect(waterText.fragment).toContain("mycoWhiteWaterAt(");
  });

  it("is WGSL, not GLSL", () => {
    expect(all).not.toMatch(/\bvec[234]\(/);
    expect(all).not.toMatch(/\bfloat\(/);
    expect(all).not.toMatch(/\bmat3\(/);
    expect(all).not.toMatch(/\bmix\([^)]*\)\s*;\s*\/\/ glsl/);
    expect(all).not.toContain("gl_");
    expect(all).toContain("mat3x3f");
  });
});

describe("the water GLSL (WebGL2 fallback)", () => {
  let vertex: ShaderCode, fragment: ShaderCode;
  beforeAll(() => {
    vertex = waterCode("vertex", ShaderLanguage.GLSL);
    fragment = waterCode("fragment", ShaderLanguage.GLSL);
  });

  it("re-declares the lines of Babylon's GLSL PBR shaders it replaces (ADR 0222)", () => {
    expect(Object.values(vertex).some((v) => v.includes("vec4 worldPos = finalWorld * vec4(positionUpdated, 1.0);"))).toBe(true);
    expect(Object.values(fragment).some((v) => v.includes("mycoFoamK") && v.endsWith("albedoOpacityOutParams albedoOpacityOut;"))).toBe(true);
    expect(Object.values(fragment)).toContain("reflectivityBlock(vec4(0.0, mix(vReflectivityColor.y, 0.9, mycoFoamK), vReflectivityColor.zw)");
  });

  it("sums the waves with GERSTNER_SHADER itself, reads every packed uniform, and shadows none of them", () => {
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain(GERSTNER_SHADER.text("glsl", { declarations: "omit" }));
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain("mycoGerstnerShoaled(px, pz, int(mycoWaterA.x + 0.5), site.x, site.y, mycoWaterB.y)");
    expect(Object.values(vertex).join("\n")).toContain("mat3 mycoG = mycoWaves(positionUpdated.x, positionUpdated.z, mycoD);");
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain("uniform sampler2D mycoDepthMap;");
    const all = [...Object.values(vertex), ...Object.values(fragment)].join("\n");
    for (const { name } of waterUbo) {
      expect(all).toMatch(new RegExp(`\\b${name}\\b`));
      expect(all).not.toMatch(new RegExp(`\\b(float|vec[234]|int) ${name}\\b`)); // a local of a uniform's name
    }
    expect(all).not.toContain("uniforms.");
    expect(all).not.toMatch(/\bvec[234]f\(/);
    expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain("uniform sampler2D mycoWakeField;");
    expect(all).toContain("mycoWakeAt(vPositionW.xz)");
    expect(all).toContain("mycoWhiteWaterAt(vMycoW, vMycoX.w, mycoSlope, vPositionW.xz, gl_FragCoord.xy, mycoVd, mycoRay)");
    expect(fragment.CUSTOM_FRAGMENT_UPDATE_ALPHA).toContain("alpha *= mix(1.0, max(1.0 - mycoShoalK, mycoFoamK), mycoShoreFoam.z);");
    // The view matrix is read before the block's local `view` hides its name.
    const block = Object.values(fragment).find((v) => v.includes("mycoFoamK = 0.0"))!;
    expect(block.indexOf("(view * vec4(vPositionW, 1.0))")).toBeLessThan(block.indexOf("vec3 view = "));
  });
});

type V4 = { x: number; y: number; z: number; w: number };

/** The wave sum both shaders compile (`GERSTNER_SHADER`), run as JavaScript on the uniforms a draw binds: (rest x, rest z) → displacement. */
function shaderWaves(u: Record<string, V4>): (px: number, pz: number) => number[] {
  const uniforms = Object.fromEntries(Object.entries(u).map(([k, v]) => [k, [v.x, v.y, v.z, v.w]]));
  const sum = GERSTNER_SHADER.js({ uniforms }).fn("mycoGerstner");
  return (px, pz) => (sum(px, pz, Math.trunc(u.mycoWaterA.x + 0.5)) as number[][])[0];
}

describe("the water Babylon draws is the water physics samples (pirates: hulls under a flat sea)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let water: BabylonWater;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    water = new BabylonWater(scene);
  });

  afterEach(() => {
    water.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const world = () => engine.world as unknown as World;
  /** The surfaces' meshes in the test's Babylon scene, in the order they were made. */
  const waterMeshes = () => scene.meshes.filter((m) => m.name === "myco-water") as import("@babylonjs/core/Meshes/mesh.js").Mesh[];

  /** The uniforms the material's wave plugin binds for a draw, by name, and the textures (`textures`). */
  function bound(material: PBRMaterial, textures: Record<string, BaseTexture> = {}): Record<string, V4> {
    const plugin = material.pluginManager?.getPlugin("MycoWater") as MaterialPluginBase | null | undefined;
    expect(plugin, "the water material has no wave plugin: it draws a flat plane").toBeTruthy();
    const out: Record<string, V4> = {};
    const ubo = {
      updateFloat4: (name: string, x: number, y: number, z: number, w: number) => (out[name] = { x, y, z, w }),
      setTexture: (name: string, t: BaseTexture) => (textures[name] = t),
    };
    plugin!.bindForSubMesh(ubo as never, scene, babylon, null as never);
    return out;
  }

  it("binds the World's wakes (ADR 0459, 0663): the field sized by the tier's water quality or the surface's interaction, trails beyond it, nothing off", () => {
    const sea = GameObject.create("sea").addBehavior(WaterSurface);
    const boat = GameObject.create("boat");
    boat.addComponent(WaterWake, { fullSpeed: 6 });
    let camera: TargetCamera | null = null;
    const sail = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        boat.transform!.position.z += 0.1;
        engine.step(1 / 60);
        water.sync(world(), [sea], camera);
      }
    };
    sail(1);
    const plugin = (waterMeshes()[0].material as PBRMaterial).pluginManager!.getPlugin("MycoWater") as MaterialPluginBase;
    const samplers: string[] = [];
    plugin.getSamplers(samplers);
    expect(samplers).toEqual(["mycoWakeTrail", "mycoWakeField", "mycoDepthMap", "mycoSceneDepth"]);
    // "auto" on the default (High) tier: the high field, centred near the boat (no camera: on the first wake); the
    // wake is inside the field, so no trail.
    const high = WATER_QUALITY[Graphics.tier.water];
    let tex: Record<string, BaseTexture> = {};
    let u = bound(waterMeshes()[0].material as PBRMaterial, tex);
    expect([u.mycoWake.x, u.mycoWake.y]).toEqual([1, 0]);
    expect(tex.mycoWakeField.getSize()).toEqual({ width: high.fieldResolution, height: high.fieldResolution });
    expect([u.mycoWakeArea.z, u.mycoWakeArea.w]).toEqual([high.fieldSize, high.fieldResolution]);
    expect(Math.abs(u.mycoWakeArea.y + high.fieldSize / 2 - boat.transform!.position.z)).toBeLessThan(high.fieldSize / 8);

    // A fixed quality resizes the field and its texture.
    sea.interaction = "low";
    sail(0.2);
    tex = {};
    u = bound(waterMeshes()[0].material as PBRMaterial, tex);
    expect(tex.mycoWakeField.getSize()).toEqual({ width: WATER_QUALITY.low.fieldResolution, height: WATER_QUALITY.low.fieldResolution });
    expect([u.mycoWakeArea.z, u.mycoWakeArea.w]).toEqual([WATER_QUALITY.low.fieldSize, WATER_QUALITY.low.fieldResolution]);

    // The camera looking at water 300 m away: the field goes there and the boat's wake is drawn as a trail.
    camera = new TargetCamera("cam", new Vector3(0, 50, 300), scene);
    camera.setTarget(new Vector3(0, 0, 301));
    sail(1);
    tex = {};
    u = bound(waterMeshes()[0].material as PBRMaterial, tex);
    expect([u.mycoWake.x, u.mycoWake.y]).toEqual([1, 1]);
    expect(tex.mycoWakeTrail.getSize()).toEqual({ width: TRAIL_TEXELS, height: MAX_WAKES });
    // The surface's farWakes off: no trail.
    sea.farWakes = false;
    sail(0.1);
    u = bound(waterMeshes()[0].material as PBRMaterial);
    expect(u.mycoWake.y).toBe(0);

    sea.interaction = "off";
    sail(0.1);
    tex = {};
    u = bound(waterMeshes()[0].material as PBRMaterial, tex);
    expect([u.mycoWake.x, u.mycoWake.y]).toEqual([0, 0]);
    expect(tex.mycoWakeField.getSize()).toEqual({ width: 1, height: 1 });
    camera.dispose();
  });

  it("adds the wave plugin on the WebGL2 (GLSL) material too, not only on WebGPU", () => {
    const w = GameObject.create("sea").addBehavior(WaterSurface);
    engine.step(1 / 60);
    water.sync(world(), [w]);
    const m = waterMeshes()[0].material as PBRMaterial;
    expect(m.shaderLanguage).toBe(ShaderLanguage.GLSL); // NullEngine compiles GLSL, as WebGL2 does
    const plugin = m.pluginManager?.getPlugin("MycoWater");
    expect(plugin).toBeTruthy();
    expect(plugin!.isCompatible(ShaderLanguage.GLSL)).toBe(true);
    expect(plugin!.isCompatible(ShaderLanguage.WGSL)).toBe(true);
  });

  it("draws a material setting that isn't a number as a new surface's, not NaN in the shader or an invisible surface (ADR 0611)", () => {
    const w = GameObject.create("sea").addBehavior(WaterSurface);
    Object.assign(w, { normalDetail: "lots", opacity: undefined, foamAmount: Number.NaN, roughness: null, reflectivity: "shiny" });
    engine.step(1 / 60);
    water.sync(world(), [w]);
    const m = waterMeshes()[0].material as PBRMaterial;
    const u = bound(m);
    expect(u.mycoWaterA.z).toBe(0.5); // foamAmount
    expect(u.mycoWaterA.w).toBe(0.5); // normalDetail
    expect(m.alpha).toBe(1);
    expect(m.transparencyMode).toBe(0);
    expect(m.roughness).toBeCloseTo(0.08, 6);
    expect(m.indexOfRefraction).toBeCloseTo(1.2 / 0.8, 6);
  });

  it("draws the height WaterSurface.sample reports", () => {
    const node = GameObject.create("sea");
    const w = node.addBehavior(WaterSurface);
    w.waveScale = 1.7;
    node.transform!.position.set(3, 2, -5);
    for (let i = 0; i < 200; i++) engine.step(1 / 60); // seconds in: the phases have moved on
    const time = waterTime(world());
    expect(time).toBeGreaterThan(1);
    water.sync(world(), [w]);
    const u = bound(waterMeshes()[0].material as PBRMaterial);

    const packed = w._pack(time);
    {
      const drawn = shaderWaves(u);
      for (const [px, pz] of [[0, 0], [7.3, -4.1], [-30, 22], [55, 61]]) {
        const d = drawn(px, pz);
        const cpu = gerstner(packed, px, pz);
        const at = `at rest (${px}, ${pz})`;
        expect(d[1], at).toBeCloseTo(cpu.dy, 4);
        expect(d[0], at).toBeCloseTo(cpu.dx, 4);
        expect(d[2], at).toBeCloseTo(cpu.dz, 4);
        // The physics truth: where the drawn vertex lands in the world, the sampled surface is at its height.
        expect(w.sample(px + d[0] + 3, pz + d[2] - 5).height, at).toBeCloseTo(d[1] + 2, 3);
      }
    }
  });

  describe("shores (ADR 0663 §2)", () => {
    /** A beach: ground rising along +x from 6 m deep at x = -20 to 2 m above rest level at x = 20, over a 40 m map. */
    const beach = (resolution: number): WaterDepthMap => buildWaterDepthMap({ size: 40, resolution, groundAt: (x) => -6 + (x + 20) * 0.2, hash: `beach${resolution}` });
    /** A texture as the GPU filters it: bilinear between texel centres, clamped at the edges (`mycoDepthMap`). */
    const filtered = (map: WaterDepthMap) => (uv: number[]): number[] => {
      const n = map.resolution;
      const fx = Math.min(Math.max(uv[0] * n - 0.5, 0), n - 1), fz = Math.min(Math.max(uv[1] * n - 0.5, 0), n - 1);
      const i0 = Math.floor(fx), j0 = Math.floor(fz), i1 = Math.min(i0 + 1, n - 1), j1 = Math.min(j0 + 1, n - 1);
      const tx = fx - i0, tz = fz - j0;
      const at = (a: Float32Array) => (a[j0 * n + i0] * (1 - tx) + a[j0 * n + i1] * tx) * (1 - tz) + (a[j1 * n + i0] * (1 - tx) + a[j1 * n + i1] * tx) * tz;
      return [at(map.depth), at(map.shore), 0, 0];
    };
    const vec = (v: V4) => [v.x, v.y, v.z, v.w];
    const sea = () => {
      const w = GameObject.create("sea").addBehavior(WaterSurface);
      engine.step(1 / 60);
      return w;
    };

    it("binds a deep stand-in without a map and the map's texture with one, uploaded again only when the map changes", () => {
      const w = sea();
      water.sync(world(), [w]);
      const material = () => waterMeshes()[0].material as PBRMaterial;
      let tex: Record<string, BaseTexture> = {};
      let u = bound(material(), tex);
      expect(vec(u.mycoShoreMap)).toEqual([0, 1, 0, 0]); // every read lands on the stand-in
      const blank = tex.mycoDepthMap;
      expect(blank.getSize()).toEqual({ width: 1, height: 1 });
      expect(blank.getInternalTexture()!.format).toBe(Constants.TEXTUREFORMAT_RG);
      expect(blank.getInternalTexture()!.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);

      const update = vi.spyOn(RawTexture.prototype, "update");
      try {
        const a = beach(16);
        setSurfaceDepthMap(w, a);
        water.sync(world(), [w]);
        tex = {};
        u = bound(material(), tex);
        expect(vec(u.mycoShoreMap)).toEqual([1 / 40, 1 / 16, 0, 0]);
        const first = tex.mycoDepthMap;
        expect(first.getSize()).toEqual({ width: 16, height: 16 });
        expect(first.getInternalTexture()!.format).toBe(Constants.TEXTUREFORMAT_RG);
        expect(first.getInternalTexture()!.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        // Filtered where the engine filters half floats (WebGL2 and WebGPU both do; NullEngine doesn't).
        expect((first as RawTexture).samplingMode).toBe(babylon.getCaps().textureHalfFloatLinearFiltering ? Constants.TEXTURE_BILINEAR_SAMPLINGMODE : Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        // The shader's read, on these uniforms and this grid filtered as the GPU does, is the CPU's sampler.
        const read = SHORE_SHADER.js({ uniforms: { mycoShoreMap: vec(u.mycoShoreMap) }, textures: { mycoDepthMap: filtered(a) } }).fn("mycoDepthAt");
        for (const [x, z] of [[0, 0], [-13.7, 4.2], [18.1, -19.6], [19.9, 19.9], [-25, 0], [0, 31]]) {
          const cpu = sampleDepthMap(a, x, z);
          const gpu = read([x, z]) as number[];
          expect(gpu[0], `depth at (${x}, ${z})`).toBeCloseTo(cpu.depth, 5);
          expect(gpu[1], `shore at (${x}, ${z})`).toBeCloseTo(cpu.shore, 5);
        }

        // Unchanged: not uploaded again.
        water.sync(world(), [w]);
        water.sync(world(), [w]);
        expect(update).not.toHaveBeenCalled();
        // A new map of the same size: uploaded into the same texture.
        setSurfaceDepthMap(w, beach(16));
        water.sync(world(), [w]);
        expect(update).toHaveBeenCalledTimes(1);
        tex = {};
        bound(material(), tex);
        expect(tex.mycoDepthMap).toBe(first);
        // Another size: a texture of that size.
        setSurfaceDepthMap(w, beach(8));
        water.sync(world(), [w]);
        tex = {};
        u = bound(material(), tex);
        expect(tex.mycoDepthMap.getSize()).toEqual({ width: 8, height: 8 });
        expect(vec(u.mycoShoreMap)).toEqual([1 / 40, 1 / 8, 0, 0]);
        // No map: the stand-in again.
        setSurfaceDepthMap(w, null);
        water.sync(world(), [w]);
        tex = {};
        u = bound(material(), tex);
        expect(tex.mycoDepthMap).toBe(blank);
        expect(vec(u.mycoShoreMap)).toEqual([0, 1, 0, 0]);
      } finally {
        update.mockRestore();
      }
    });

    it("draws deep water exactly as the plain wave sum, and shoaled water as WaterSurface.sample shoals it", () => {
      const node = GameObject.create("sea");
      const w = node.addBehavior(WaterSurface);
      for (let i = 0; i < 120; i++) engine.step(1 / 60);
      water.sync(world(), [w]);
      let u = bound(waterMeshes()[0].material as PBRMaterial);
      const uniforms = () => Object.fromEntries(Object.entries(u).map(([k, v]) => [k, vec(v)]));
      const count = Math.trunc(u.mycoWaterA.x + 0.5);
      // No map: the stand-in's depth (or any point outside a map) is deep, and the shoaled sum is the plain one, exactly.
      let waves = shaderSource(GERSTNER_SHADER, GERSTNER_SHOAL_SHADER).js({ uniforms: uniforms() });
      const outside = SHORE_SHADER.js({ uniforms: uniforms(), textures: { mycoDepthMap: () => [1000, 10000, 0, 0] } }).fn("mycoDepthAt");
      for (const [px, pz] of [[0, 0], [7.3, -4.1], [-30, 22]]) {
        const [depth, shore] = outside([px, pz]) as number[];
        expect(waves.fn("mycoGerstnerShoaled")(px, pz, count, depth, shore, u.mycoWaterB.y)).toEqual(waves.fn("mycoGerstner")(px, pz, count));
        expect(waves.fn("mycoWaveBreaking")(count, depth)).toBe(0);
      }

      // With a map: the vertex's depth read and shoaled sum land where the physics sampler shoals the surface.
      const map = beach(64);
      setSurfaceDepthMap(w, map);
      water.sync(world(), [w]);
      u = bound(waterMeshes()[0].material as PBRMaterial);
      waves = shaderSource(GERSTNER_SHADER, GERSTNER_SHOAL_SHADER).js({ uniforms: uniforms() });
      const depthAt = SHORE_SHADER.js({ uniforms: uniforms(), textures: { mycoDepthMap: filtered(map) } }).fn("mycoDepthAt");
      const packed = w._pack(waterTime(world()));
      for (const [px, pz] of [[-15, 3], [-2, -7], [8, 12]]) {
        const [depth, shore] = depthAt([px, pz]) as number[];
        const d = (waves.fn("mycoGerstnerShoaled")(px, pz, count, depth, shore, u.mycoWaterB.y) as number[][])[0];
        const site = sampleDepthMap(map, px, pz);
        const cpu = gerstner(packed, px, pz, undefined, site.depth, site.shore);
        expect(d[1], `height at (${px}, ${pz})`).toBeCloseTo(cpu.dy, 4);
        expect(d[0]).toBeCloseTo(cpu.dx, 4);
      }
    });

    it("asks for the scene depth only while the tier and the surface have contact foam, keeps the water out of it, and lets it go", () => {
      const release = vi.fn();
      const request = vi.spyOn(sceneDepthRegistry, "requestSceneDepth").mockReturnValue(release);
      const keepOut = vi.spyOn(sceneDepthRegistry, "keepOutOfSceneDepth");
      try {
        const w = sea();
        const shoreFoam = () => vec(bound(waterMeshes()[0].material as PBRMaterial).mycoShoreFoam);
        // High tier (contact foam on), the default 0.4 m: asked once, however many frames.
        water.sync(world(), [w]);
        water.sync(world(), [w]);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toBe(scene);
        // It reads only the depth behind the water: on its own it doesn't have the water written back (ADR 0663).
        expect(request.mock.calls[0][2]).toEqual({ behindOnly: true });
        // Opaque: out of the depth pass, written back after it for every other reader.
        expect(keepOut).toHaveBeenLastCalledWith(waterMeshes()[0], true, true);
        expect(shoreFoam()).toEqual([1.5, 0.4, 0, 0]);
        // The camera drawing has no scene depth here (no frame graph): nothing behind, and the stand-in bound.
        const tex: Record<string, BaseTexture> = {};
        const u = bound(waterMeshes()[0].material as PBRMaterial, tex);
        expect(vec(u.mycoSceneView)).toEqual([1, 1, 0, 0]);
        expect(tex.mycoSceneDepth.getSize()).toEqual({ width: 1, height: 1 });

        // The surface's contactFoam 0: let go, and the water back in the depth.
        w.contactFoam = 0;
        water.sync(world(), [w]);
        expect(release).toHaveBeenCalledTimes(1);
        expect(keepOut).toHaveBeenLastCalledWith(waterMeshes()[0], false, true);
        expect(shoreFoam()[1]).toBe(0);
        w.contactFoam = 0.4;
        water.sync(world(), [w]);
        expect(request).toHaveBeenCalledTimes(2);
        // The low tier has no contact foam; a surface fixed at medium does; "off" doesn't.
        Graphics._apply("Low");
        water.sync(world(), [w]);
        expect(release).toHaveBeenCalledTimes(2);
        expect(shoreFoam()[1]).toBe(0);
        w.interaction = "medium";
        water.sync(world(), [w]);
        expect(request).toHaveBeenCalledTimes(3);
        expect(shoreFoam()[1]).toBe(0.4);
        w.interaction = "off";
        water.sync(world(), [w]);
        expect(release).toHaveBeenCalledTimes(3);
        // A hidden surface draws none.
        w.interaction = "auto";
        Graphics.quality = Graphics.defaultQuality;
        water.sync(world(), [w]);
        expect(request).toHaveBeenCalledTimes(4);
        w.enabled = false;
        water.sync(world(), [w]);
        expect(release).toHaveBeenCalledTimes(4);
        // Disposing lets go too.
        w.enabled = true;
        water.sync(world(), [w]);
        water.dispose();
        expect(release).toHaveBeenCalledTimes(5);
        water = new BabylonWater(scene);
      } finally {
        Graphics.quality = Graphics.defaultQuality;
        request.mockRestore();
        keepOut.mockRestore();
      }
    });

    // ADR 0663: every other reader of the scene depth sees opaque water again; transparent water stays out of it.
    it("has opaque water written back into the scene depth, not transparent water, and reads the depth behind itself", () => {
      const keepOut = vi.spyOn(sceneDepthRegistry, "keepOutOfSceneDepth");
      const behind = vi.spyOn(sceneDepthRegistry, "sceneDepthBehind");
      const plain = vi.spyOn(sceneDepthRegistry, "sceneDepth");
      const camera = new TargetCamera("view", Vector3.Zero(), scene);
      const previous = scene.activeCamera;
      try {
        const w = sea();
        water.sync(world(), [w]);
        expect(keepOut).toHaveBeenLastCalledWith(waterMeshes()[0], true, true);
        w.opacity = 0.7;
        water.sync(world(), [w]);
        expect(keepOut).toHaveBeenLastCalledWith(waterMeshes()[0], true, false);
        // Contact foam binds the depth drawn before the water was written back.
        const depthBehind = RawTexture.CreateRTexture(new Float32Array(4), 2, 2, scene);
        behind.mockReturnValue({ texture: depthBehind, internal: depthBehind.getInternalTexture()!, width: 2, height: 2, near: 0.1, far: 100 });
        scene.activeCamera = camera;
        const tex: Record<string, BaseTexture> = {};
        const u = bound(waterMeshes()[0].material as PBRMaterial, tex);
        expect(behind).toHaveBeenLastCalledWith(scene, camera);
        expect(plain).not.toHaveBeenCalled();
        expect(tex.mycoSceneDepth).toBe(depthBehind);
        expect(vec(u.mycoSceneView)).toEqual([2, 2, 1, 0]);
        depthBehind.dispose();
      } finally {
        scene.activeCamera = previous;
        camera.dispose();
        keepOut.mockRestore();
        behind.mockRestore();
        plain.mockRestore();
      }
    });

    it("fades the shallows' opacity on a transparent surface only; an opaque one stays opaque", () => {
      const w = sea();
      water.sync(world(), [w]);
      const m = waterMeshes()[0].material as PBRMaterial;
      expect(bound(m).mycoShoreFoam.z).toBe(0);
      expect(m.transparencyMode).toBe(PBRMaterialModes.opaque);
      w.opacity = 0.7;
      w.shoreFoam = 3;
      water.sync(world(), [w]);
      expect(bound(m).mycoShoreFoam.z).toBe(1);
      expect(bound(m).mycoShoreFoam.x).toBe(3);
      expect(m.transparencyMode).toBe(PBRMaterialModes.alphaBlend);
    });
  });
});

/** `PBRMaterial`'s transparency modes. */
const PBRMaterialModes = { opaque: 0, alphaBlend: 2 } as const;
