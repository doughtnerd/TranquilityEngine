// ADR 0735: a material that hasn't changed is not bound again (`render/babylon/steadyMaterials.ts`). No WebGPU in
// Node, so the null engine stands in for Babylon's WebGPU engine with the members a bind reads. Materials, meshes and
// the uniform blocks with their buffer per draw are Babylon's own; `gpu` is what each draw's buffers hold when it draws.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { WebGPUShaderProcessor } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessor.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { type Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics } from "../core/graphics";
import { Graphics } from "../render/Graphics";
import { cutoutPlugin, setCutout } from "../render/babylon/cutout";
import { createGraphMaterial, type GraphShared } from "../render/babylon/graphMaterial";
import { hairPlugin, setHair } from "../render/babylon/hairMaterial";
import { MycoImpostorPlugin } from "../render/babylon/impostorMaterial";
import { DEFAULT_SKIN_PARAMS, setSkin, subsurfaceFrame } from "../render/babylon/skinMaterial";
import type { CompiledShaderGraph } from "../render/shaderGraph/compile";
import type { ModelImpostor } from "../scene/lod/types";
import { pbr } from "../render/babylon/enginePbr";
import { lightmapTextures, markTerrainLightmapSource, WARM_LIGHTMAP_ATLASES } from "../render/babylon/lightmapPlugin";
import { MycoMaterialPlugin } from "../render/babylon/mycoMaterialPlugin";

class Engine extends NullEngine {
  override get supportsUniformBuffers() {
    return true;
  }
}

interface Block extends Pick<UniformBuffer, "addUniform" | "create" | "getBuffer"> {
  updateUniform(name: string, data: number[], size: number): void;
  _uniformLocations: Record<string, number>;
  _updateOwnerKeyed(owner: object): void;
}
/** The engine's word on whose view values the draw being bound reads (`WebGPUEngine._mycoView`). */
interface ReadsView {
  context: object | null;
  owner: object | null;
  kept: boolean;
}
interface Draw {
  buffers: Record<string, unknown>;
  setBuffer(name: string, buffer: unknown): void;
}

let engine: Engine;
let scene: Scene;
let binds: number;
/** How many textures the shaders were given (`Effect.setTexture`). */
let textureSets = 0;
let uploaded: Map<unknown, Float32Array>;
let frame: number;
let viewBlock: Block;

function blockOf(label: string, values: Record<string, number>): Block {
  const block = new UniformBuffer(engine, undefined, undefined, label, false, true) as unknown as Block;
  for (const [name, size] of Object.entries(values)) block.addUniform(name, size);
  block.create();
  return block;
}

/** A compiled shader whose own block holds `values`, and which reads the fog's colour of the view, written by name as WebGPU's pipeline context does. */
function shader(values: Record<string, number>, defines = "#define FOG", textureNames: string[] = []) {
  const block = blockOf("LeftOver", values);
  const pipeline = { uniformBuffer: block, viewBuffer: viewBlock, shaderProcessingContext: { textureNames, samplerNames: [] } };
  const write = (name: string, v: number[]) => {
    if (name in values) block.updateUniform(name, v, values[name]!);
    else if (name in VIEW) viewBlock.updateUniform(name, v, VIEW[name]!);
  };
  const own: Record<string, unknown> = {
    defines,
    getPipelineContext: () => pipeline,
    getEngine: () => engine,
    setColor3: (n: string, c: Color3) => write(n, [c.r, c.g, c.b]),
    setColor4: (n: string, c: Color3, a: number) => write(n, [c.r, c.g, c.b, a]),
    setFloat4: (n: string, ...v: number[]) => write(n, v),
    setFloat3: (n: string, ...v: number[]) => write(n, v),
    setFloat2: (n: string, ...v: number[]) => write(n, v),
    setFloat: (n: string, v: number) => write(n, [v]),
    setMatrix: (n: string, m: Matrix) => write(n, [...m.asArray()]),
    // What WebGPU's does: the texture goes to the material context of the draw being bound.
    setTexture: (n: string, t: unknown) => {
      const own = (engine as unknown as { _currentMaterialContext?: { textures: Record<string, unknown> } })._currentMaterialContext;
      if (own) own.textures[n] = { texture: t };
      textureSets++;
    },
  };
  // Babylon sets many values a small shader doesn't have.
  const effect = new Proxy(own, { get: (o, k) => (k in o ? o[k as string] : () => undefined) }) as unknown as Effect;
  return { effect, block };
}
type Shader = ReturnType<typeof shader>;

const VALUES = { vAlbedoColor: 4 };
const VIEW: Record<string, number> = { vFogColor: 3 };

/** A box with its own material, and how it is drawn. */
function thing(s: Shader, name = "thing") {
  const mesh = CreateBox(name, {}, scene);
  const material = pbr(`${name} material`, scene);
  mesh.material = material;
  const draw: Draw = {
    buffers: {},
    setBuffer(n, b) {
      this.buffers[n] = b;
    },
  };
  const own = { textures: {}, samplers: {} };
  mesh.subMeshes[0]!.setEffect(s.effect, { METALLICWORKFLOW: true } as unknown as MaterialDefines);
  const transfer = mesh.transferToEffect.bind(mesh);
  mesh.transferToEffect = (world) => {
    binds++;
    transfer(world);
  };
  return { mesh, material, draw, own, shader: s };
}
type Thing = ReturnType<typeof thing>;

/** Draw `others` with `first`'s material. */
function share(first: Thing, ...others: Thing[]): void {
  for (const t of others) {
    t.mesh.material = first.material;
    t.material = first.material;
    t.mesh.subMeshes[0]!.setEffect(t.shader.effect, { METALLICWORKFLOW: true } as unknown as MaterialDefines);
  }
}

/** Draws `things` as one pass of a new frame; returns what each draw's GPU buffer holds, and how many were bound. */
function pass(...things: Thing[]) {
  Object.assign(engine, { _frameId: ++frame });
  scene.incrementRenderId();
  scene.resetCachedMaterial();
  binds = 0;
  const gpu = things.map((t) => {
    Object.assign(engine, { _currentDrawContext: t.draw, _currentMaterialContext: t.own });
    t.material.bindForSubMesh(t.mesh.computeWorldMatrix(), t.mesh, t.mesh.subMeshes[0]!);
    t.shader.block._updateOwnerKeyed(t.draw);
    const reads = (engine as unknown as { _mycoView?: ReadsView })._mycoView;
    const told = reads?.context === t.draw ? reads : null;
    if (!told?.kept) viewBlock._updateOwnerKeyed(told?.owner ?? t.draw);
    return { own: t.shader.block.getBuffer() as unknown, view: told?.kept ? t.draw.buffers["ViewValues"] : viewBlock.getBuffer() };
  });
  const read = (i: number, name: string, size = 3) => {
    const block = name in VIEW ? viewBlock : things[i]!.shader.block;
    const at = block._uniformLocations[name]!;
    return Array.from(uploaded.get(name in VIEW ? gpu[i]!.view : gpu[i]!.own)!.subarray(at, at + size), (v) => +v.toFixed(3));
  };
  return { binds, read };
}

beforeEach(() => {
  engine = new Engine();
  Object.defineProperty(engine, "isWebGPU", { value: true });
  uploaded = new Map();
  frame = 0;
  let id = 0;
  const create = (data: ArrayLike<number>) => {
    const b = { uniqueId: ++id, references: 1 };
    uploaded.set(b, Float32Array.from(data));
    return b;
  };
  Object.assign(engine, { createUniformBuffer: create, createDynamicUniformBuffer: create, updateUniformBuffer: (b: object, data: ArrayLike<number>) => uploaded.set(b, Float32Array.from(data)) });
  Object.assign((engine as unknown as { _features: object })._features, { trackUbosInFrame: true, checkUbosContentBeforeUpload: true });
  scene = new Scene(engine);
  scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = new Color3(0.5, 0.5, 0.5);
  viewBlock = blockOf("viewValues", VIEW);
});
afterEach(() => engine.dispose());

/** A cube map for the scene's environment. */
const environment = (name: string) => {
  const t = new BaseTexture(scene);
  t.name = name;
  t.coordinatesMode = Texture.CUBIC_MODE;
  return t;
};

/** The environment draw `t`'s own material context holds. */
const bound = (t: Thing) => (t.own.textures as Record<string, { texture: unknown } | undefined>).reflectionSampler?.texture;

/** Draws until every value is known to be steady. */
const settle = (...things: Thing[]) => {
  for (let i = 0; i < 4; i++) pass(...things);
};

/** A colour as a material with image processing is given the fog's. */
const linear = (c: Color3) => c.toLinearSpace().asArray().map((v) => +v.toFixed(3));

describe("kept materials (ADR 0735)", () => {
  it("binds only a pass's first draw while nothing changes, and every draw keeps its own values", () => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s), c = thing(s);
    a.material.albedoColor = new Color3(1, 0, 0);
    b.material.albedoColor = new Color3(0, 1, 0);
    c.material.albedoColor = new Color3(0, 0, 1);
    expect(pass(a, b, c).binds).toBe(3);
    settle(a, b, c);
    const p = pass(a, b, c);
    expect(p.binds).toBe(1);
    expect([p.read(0, "vAlbedoColor"), p.read(1, "vAlbedoColor"), p.read(2, "vAlbedoColor")]).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  });

  it("gives kept draws the view's new values", () => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    settle(a, b);
    scene.fogColor = new Color3(0.25, 0.5, 0.75);
    const p = pass(a, b);
    expect(p.binds).toBe(1);
    expect(p.read(1, "vFogColor")).toEqual(linear(scene.fogColor));
  });

  it("takes them from another shader's draw", () => {
    const a = thing(shader(VALUES)), b = thing(shader({ vEmissiveColor: 3, vAlbedoColor: 4 }, "#define FOG\n#define BUMP"));
    settle(a, b);
    scene.fogColor = new Color3(0.1, 0.2, 0.3);
    const p = pass(a, b);
    expect(p.binds).toBe(1);
    expect(p.read(1, "vFogColor")).toEqual(linear(scene.fogColor));
  });

  it("uses the buffers of passes that are gone again, though new passes have other ids", () => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    const buffers: number[] = [];
    for (let rebuild = 0; rebuild < 5; rebuild++) {
      engine.currentRenderPassId = engine.createRenderPassId("lit");
      for (const t of [a, b]) t.mesh.subMeshes[0]!.setEffect(s.effect, { METALLICWORKFLOW: true } as unknown as MaterialDefines); // per pass
      for (let i = 0; i < 400; i++) pass(a, b);
      expect(pass(a, b).binds).toBe(1);
      buffers.push(uploaded.size);
    }
    expect(buffers.slice(2)).toEqual([buffers[1], buffers[1], buffers[1]]);
  });

  it("binds a shader compiled with other view defines itself", () => {
    const a = thing(shader(VALUES)), b = thing(shader(VALUES, "#define FOG\n#define SHADOWS"));
    settle(a, b);
    expect(pass(a, b).binds).toBe(2);
  });

  it.each<[string, (t: Thing) => void]>([
    ["a colour changed in place", (t) => t.material.albedoColor.set(0.2, 0.4, 0.6)],
    ["a new colour", (t) => (t.material.albedoColor = new Color3(0.2, 0.4, 0.6))],
  ])("uploads %s at once", (_what, change) => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    settle(a, b);
    change(b);
    const p = pass(a, b);
    expect(p.binds).toBe(2);
    expect(p.read(1, "vAlbedoColor")).toEqual([0.2, 0.4, 0.6]);
  });

  it.each<[string, (t: Thing) => void]>([
    ["its roughness", (t) => (t.material.roughness = 0.3)],
    ["its clear coat", (t) => Object.assign(t.material.clearCoat, { isEnabled: true, intensity: 0.4 })],
    ["its visibility", (t) => (t.mesh.visibility = 0.5)],
    ["whether it receives shadows", (t) => (t.mesh.receiveShadows = !t.mesh.receiveShadows)],
    ["its texture bindings (reset)", (t) => (t.own.textures = {})],
    ["the scene's environment intensity", () => (scene.environmentIntensity = 2)],
    ["its lights", (t) => new HemisphericLight("lamp", Vector3.Up(), scene).includedOnlyMeshes.push(t.mesh)],
  ])("binds a draw again when %s changes", (_what, change) => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    settle(a, b);
    change(b);
    expect(pass(a, b).binds).toBe(2);
  });

  it("moves a mesh without binding it, last frame's place a frame behind", () => {
    const pass0 = engine.currentRenderPassId;
    MaterialHelperGeometryRendering.CreateConfiguration(pass0).defines["PREPASS_VELOCITY_INDEX"] = 1;
    try {
      const s = shader({ ...VALUES, previousWorld: 16 });
      const a = thing(s), b = thing(s);
      settle(a, b);
      const bind = vi.spyOn(b.material, "bindViewProjection");
      const places = [3, 5, 5, 5].map((x) => {
        b.mesh.position.x = x;
        const p = pass(a, b);
        return [uploaded.get(b.mesh.getMeshUniformBuffer().getBuffer())![b.mesh.getMeshUniformBuffer()["_uniformLocations"]["world"]! + 12], p.read(1, "previousWorld", 16)[12], p.read(0, "previousWorld", 16)[12]];
      });
      expect(places).toEqual([[3, 0, 0], [5, 3, 0], [5, 5, 0], [5, 5, 0]]);
      expect(bind).not.toHaveBeenCalled();
    } finally {
      MaterialHelperGeometryRendering.DeleteConfiguration(pass0);
    }
  });

  it("binds each draw of a shared material in full into its own buffer when the material changes", () => {
    const s = shader(VALUES);
    const a = thing(s, "a"), b = thing(s, "b");
    share(a, b); // two draws, one material: each has its own draw context and buffer
    settle(a, b);
    a.material.albedoColor = new Color3(0.2, 0.4, 0.6);
    const p = pass(a, b);
    expect([p.read(0, "vAlbedoColor"), p.read(1, "vAlbedoColor")]).toEqual([
      [0.2, 0.4, 0.6],
      [0.2, 0.4, 0.6],
    ]);
  });

  it("binds a new environment into every draw's own textures, though the draws share their material", () => {
    // ADR 0811: a sky baked again (the fog thinning indoors) swapped the environment; only the first draw of each
    // material got the new map, the others kept drawing with the old one once it was destroyed.
    const s = shader(VALUES, undefined, ["reflectionSampler"]);
    const a = thing(s, "a"), b = thing(s, "b"), c = thing(s, "c");
    share(a, b, c);
    scene.environmentTexture = environment("first bake");
    settle(a, b, c);
    const next = (scene.environmentTexture = environment("second bake"));
    pass(a, b, c);
    pass(a, b, c);
    expect([bound(a), bound(b), bound(c)]).toEqual([next, next, next]);
  });

  it("sets a shared material's textures once a pass while its draws hold them, and into each draw again when one changes", () => {
    // Draws that are bound every frame (their shader has a value nobody vouches for), one material between them.
    const s = shader({ ...VALUES, somethingNew: 4 }, undefined, ["reflectionSampler"]);
    const a = thing(s, "a"), b = thing(s, "b"), c = thing(s, "c");
    share(a, b, c);
    const first = (scene.environmentTexture = environment("first bake"));
    settle(a, b, c);
    const setsIn = (...things: Thing[]) => {
      textureSets = 0;
      const p = pass(...things);
      return [p.binds, textureSets];
    };
    // Each is bound, but only the first writes the textures: the others' own contexts hold the same ones.
    const [binds, lead] = setsIn(a, b, c);
    expect(binds).toBe(3);
    expect(lead).toBeGreaterThan(0);
    expect(setsIn(a)).toEqual([1, lead]);
    expect([bound(a), bound(b), bound(c)]).toEqual([first, first, first]);
    // A new environment: every draw's context is behind the first one's, so each is written.
    const next = (scene.environmentTexture = environment("second bake"));
    expect(setsIn(a, b, c)).toEqual([3, 3 * lead]);
    expect([bound(a), bound(b), bound(c)]).toEqual([next, next, next]);
    expect(setsIn(a, b, c)).toEqual([3, lead]);
    // A draw that joins holds nothing yet: it is written too.
    const d = thing(s, "d");
    share(a, d);
    expect(setsIn(a, b, d, c)).toEqual([4, 2 * lead]);
    expect(bound(d)).toBe(next);
    // A material's own values still reach every draw's buffer (they aren't textures).
    a.material.albedoColor = new Color3(0.2, 0.4, 0.6);
    const p = pass(a, b, c);
    expect([p.read(1, "vAlbedoColor"), p.read(2, "vAlbedoColor")]).toEqual([
      [0.2, 0.4, 0.6],
      [0.2, 0.4, 0.6],
    ]);
  });

  it("uploads values that are those the pass's first draw has", () => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    a.material.albedoColor = new Color3(1, 0, 0);
    b.material.albedoColor = new Color3(0, 1, 0);
    settle(a, b);
    b.material.albedoColor = new Color3(1, 0, 0);
    expect(pass(a, b).read(1, "vAlbedoColor")).toEqual([1, 0, 0]);
  });

  it.each<[string, (t: Thing) => void, (t: Thing) => void]>([
    ["refracts", (t) => (t.material.subSurface.isRefractionEnabled = true), (t) => (t.material.subSurface.tintColor.r = 0.3)],
    ["tests depth its own way", (t) => (t.material.depthFunction = Constants.ALWAYS), (t) => (t.material.depthFunction = Constants.LESS)],
    ["writes no depth", (t) => (t.material.disableDepthWrite = true), (t) => (t.material.disableDepthWrite = false)],
  ])("keeps a material that %s until that changes", (_what, set, change) => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    set(b);
    settle(a, b);
    expect(pass(a, b).binds).toBe(1);
    change(b);
    expect(pass(a, b).binds).toBe(2);
  });

  it("sets a kept draw's depth state, for its unbind to put back", () => {
    const s = shader(VALUES);
    const a = thing(s), b = thing(s);
    b.material.depthFunction = Constants.ALWAYS;
    b.material.disableDepthWrite = true;
    for (let i = 0; i < 4; i++) {
      engine.setDepthWrite(true);
      engine.setDepthFunction(Constants.LEQUAL);
      pass(a, b);
      expect([engine.getDepthWrite(), engine.getDepthFunction()]).toEqual([false, Constants.ALWAYS]);
      b.material.unbind();
      expect([engine.getDepthWrite(), engine.getDepthFunction()]).toEqual([true, Constants.LEQUAL]);
    }
  });

  it("keeps draws lit by cookie lights: the cookie table is a value of the view and the atlas a texture of it (ADR 0785 §2)", () => {
    const isViewValue = (WebGPUShaderProcessor as unknown as { MycoIsViewValue: (name: string) => boolean }).MycoIsViewValue;
    expect(isViewValue("mycoCookies")).toBe(true);
    const s = shader(VALUES, "#define FOG", ["mycoCookieAtlas"]);
    const a = thing(s), b = thing(s);
    const atlas = {}; // the scene's one cookie atlas, bound by each draw's material
    for (const t of [a, b]) (t.own.textures as Record<string, unknown>).mycoCookieAtlas = { texture: atlas };
    settle(a, b);
    expect(pass(a, b).binds).toBe(1);
  });

  it("keeps cut-out draws under TAA: the hashed edge's salt, new each frame, is a value of the view (ADR 0821, gap 25)", () => {
    const isViewValue = (WebGPUShaderProcessor as unknown as { MycoIsViewValue: (name: string) => boolean }).MycoIsViewValue;
    expect(isViewValue("mycoCutoutParams")).toBe(true);
    Graphics._apply("High"); // TAA: the edge is hashed
    VIEW.mycoCutoutParams = 4;
    try {
      viewBlock = blockOf("viewValues", VIEW);
      const s = shader(VALUES);
      const a = thing(s), b = thing(s), c = thing(s);
      for (const t of [a, b, c]) {
        setCutout(t.material, true);
        // What Babylon does when it compiles the material's shader: the plugin notes the edge it compiled with.
        cutoutPlugin(t.material)!.prepareDefines({} as never);
      }
      // A frame of the scene between passes, as `Scene.render` counts them: the salt is the frame's.
      const frames = scene as unknown as { _frameId: number };
      const next = (...things: Thing[]) => {
        frames._frameId++;
        return pass(...things);
      };
      for (let i = 0; i < 4; i++) next(a, b, c);
      const p = next(a, b, c);
      expect(p.binds).toBe(1);
      const salt = scene.getFrameId() % 256;
      expect([p.read(0, "mycoCutoutParams", 1), p.read(1, "mycoCutoutParams", 1), p.read(2, "mycoCutoutParams", 1)]).toEqual([[salt], [salt], [salt]]);
      const q = next(a, b, c);
      expect(q.binds).toBe(1);
      expect(q.read(2, "mycoCutoutParams", 1)).toEqual([(salt + 1) % 256]);
    } finally {
      delete VIEW.mycoCutoutParams;
      Graphics._configure(defaultGraphics());
      Graphics._apply("High");
    }
  });

  it("keeps a terrain's draws: its lightmap's scale-offset is one of the draw's own values (ADR 0821, gap 25)", () => {
    const s = shader({ ...VALUES, mycoLightmapTerrainST: 4 });
    const a = thing(s), b = thing(s);
    settle(a, b);
    expect(pass(a, b).binds).toBe(1);
  });

  it("keeps terrains that share a shader, each with its own lightmap scale-offset and colour: a kept draw binds its atlas and writes no value", () => {
    const s = shader({ ...VALUES, mycoLightmapTerrainST: 4 }, "#define FOG\n#define MYCO_LIGHTMAP\n#define MYCO_LIGHTMAP_TERRAIN", ["mycoLightmap"]);
    const a = thing(s, "a"), b = thing(s, "b"), c = thing(s, "c");
    a.material.albedoColor = new Color3(1, 0, 0);
    b.material.albedoColor = new Color3(0, 1, 0);
    c.material.albedoColor = new Color3(0, 0, 1);
    const st = [[1, 1, 0, 0], [0.5, 0.5, 0.25, 0], [0.25, 0.5, 0, 0.75]];
    [a, b, c].forEach((t, i) => markTerrainLightmapSource(t.mesh, WARM_LIGHTMAP_ATLASES.flat, st[i]!));
    settle(a, b, c);
    const p = pass(a, b, c);
    expect(p.binds).toBe(1);
    expect([0, 1, 2].map((i) => p.read(i, "mycoLightmapTerrainST", 4))).toEqual(st);
    expect([0, 1, 2].map((i) => p.read(i, "vAlbedoColor"))).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    // Each draw's own textures hold the atlas, the kept ones too.
    const atlas = lightmapTextures(scene, WARM_LIGHTMAP_ATLASES.flat).light;
    for (const t of [a, b, c]) expect((t.own.textures as Record<string, { texture: unknown } | undefined>).mycoLightmap?.texture).toBe(atlas);
    // Another place in the atlas for one terrain: its draw alone is bound again, with it.
    markTerrainLightmapSource(b.mesh, WARM_LIGHTMAP_ATLASES.flat, [0.5, 0.5, 0.5, 0]);
    const q = pass(a, b, c);
    expect(q.binds).toBe(2);
    expect(q.read(1, "mycoLightmapTerrainST", 4)).toEqual([0.5, 0.5, 0.5, 0]);
    expect([q.read(1, "vAlbedoColor"), q.read(2, "vAlbedoColor"), q.read(2, "mycoLightmapTerrainST", 4)]).toEqual([[0, 1, 0], [0, 0, 1], st[2]]);
  });

  /** Runs `test` with the view's block also holding `values`, as a shader that declares them has it. */
  const withView = (values: Record<string, number>, test: (next: (...things: Thing[]) => ReturnType<typeof pass>) => void) => {
    Graphics._apply("High"); // TAA: hashed alpha tests
    Object.assign(VIEW, values);
    try {
      viewBlock = blockOf("viewValues", VIEW);
      // A frame of the scene between passes, as `Scene.render` counts them.
      const frames = scene as unknown as { _frameId: number };
      test((...things) => {
        frames._frameId++;
        return pass(...things);
      });
    } finally {
      for (const name of Object.keys(values)) delete VIEW[name];
      Graphics._configure(defaultGraphics());
      Graphics._apply("High");
    }
  };
  const isViewValue = (name: string) => (WebGPUShaderProcessor as unknown as { MycoIsViewValue: (name: string) => boolean }).MycoIsViewValue(name);

  /** A hand-made compiled graph with a colour, a number and a texture slot, named as a shader asset names them. */
  const graph = (): CompiledShaderGraph =>
    ({
      language: "wgsl",
      target: "lit",
      surface: "opaque",
      doubleSided: false,
      vertex: { declarations: "", body: "", offset: null, varyings: "" },
      fragment: { declarations: "var Screen: texture_2d<f32>;\nvar ScreenSampler: sampler;", body: "", baseColor: "uniforms.Tint.rgb", alpha: "1.0", metalness: "0.0", roughness: "0.5", emission: "vec3f(0.0)", normal: null, physical: null, alphaClip: null },
      uniforms: [
        { name: "Tint", type: "vec4", property: "Tint", propertyType: "color", value: "#ff0000" },
        { name: "Speed", type: "float", property: "Speed", propertyType: "float", value: 2 },
        { name: "Screen", type: "sampler2D", value: "" },
      ],
      problems: [],
      nodeProblems: {},
      portTypes: {},
      dynamicTypes: {},
      dependencies: [],
      usesShaderLevel: false,
      key: "kept",
    }) as unknown as CompiledShaderGraph;

  it("keeps a graph material's draws: its properties are the material's by its plugin's word, and the time is the view's (ADR 0821, gap 27)", () => {
    expect(["uMycoTime", "uMycoResolution", "uMycoMainLightDir", "uMycoMainLightColor"].map(isViewValue)).toEqual([true, true, true, true]);
    withView({ uMycoTime: 1, uMycoResolution: 2, uMycoMainLightDir: 3, uMycoMainLightColor: 3 }, (next) => {
      const shared: GraphShared = { time: 1, resolution: [640, 360] };
      const s = shader({ ...VALUES, Tint: 4, Speed: 1 }, "#define FOG\n#define MYCO_GRAPH_kept", ["Screen"]);
      const made = (name: string, speed: number) => {
        const t = thing(s, name);
        const g = createGraphMaterial(scene, name, graph(), { Speed: speed }, shared, () => Promise.reject(new Error("no textures in tests")));
        t.mesh.material = g.material;
        t.material = g.material;
        t.mesh.subMeshes[0]!.setEffect(s.effect, { METALLICWORKFLOW: true } as unknown as MaterialDefines);
        return { ...t, graph: g };
      };
      const a = made("a", 2), b = made("b", 3), c = made("c", 4);
      for (let i = 0; i < 4; i++) next(a, b, c);
      shared.time = 5;
      const p = next(a, b, c);
      expect(p.binds).toBe(1);
      expect([p.read(0, "Speed", 1), p.read(1, "Speed", 1), p.read(2, "Speed", 1)]).toEqual([[2], [3], [4]]);
      // The time moved on: the view's first draw wrote it, and the draws that kept their values read it.
      expect([p.read(0, "uMycoTime", 1), p.read(1, "uMycoTime", 1), p.read(2, "uMycoTime", 1)]).toEqual([[5], [5], [5]]);
      expect(p.read(2, "uMycoResolution", 2)).toEqual([640, 360]);
      // A property of one material changes: that draw is bound again, with the view's first.
      b.graph.setProperties({ Speed: 7 });
      const q = next(a, b, c);
      expect(q.binds).toBe(2);
      expect([q.read(0, "Speed", 1), q.read(1, "Speed", 1), q.read(2, "Speed", 1)]).toEqual([[2], [7], [4]]);
      expect(next(a, b, c).binds).toBe(1);
    });
  });

  it("keeps hair draws under TAA: the hashed test's salt is the view's, and a hair setting is the material's (ADR 0821, gap 27)", () => {
    expect(isViewValue("mycoHairTick")).toBe(true);
    withView({ mycoHairTick: 4 }, (next) => {
      const s = shader({ ...VALUES, mycoHairLobes: 4, mycoHairParams: 4, mycoHairRim: 4 });
      const a = thing(s), b = thing(s), c = thing(s);
      const params = { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] as [number, number, number] };
      for (const t of [a, b, c]) {
        setHair(t.material, params);
        hairPlugin(t.material)!.prepareDefines({} as never); // what compiling the shader does: the plugin notes its alpha test
      }
      for (let i = 0; i < 4; i++) next(a, b, c);
      const p = next(a, b, c);
      expect(p.binds).toBe(1);
      const salt = scene.getFrameId() % 256;
      expect([p.read(0, "mycoHairTick", 1), p.read(1, "mycoHairTick", 1), p.read(2, "mycoHairTick", 1)]).toEqual([[salt], [salt], [salt]]);
      expect(p.read(2, "mycoHairParams", 4)).toEqual([0.5, 0.5, 0, 0]); // nothing of the frame among the material's values
      setHair(c.material, { ...params, transmission: 0.25 });
      const q = next(a, b, c);
      expect(q.binds).toBe(2);
      expect(q.read(2, "mycoHairParams", 4)).toEqual([0.25, 0.5, 0, 0]);
      expect(q.read(1, "mycoHairTick", 1)).toEqual([(salt + 1) % 256]);
    });
  });

  it("keeps impostor draws: the dither's index is the view's (ADR 0821, gap 27)", () => {
    expect(isViewValue("mycoImpostorTick")).toBe(true);
    withView({ mycoImpostorTick: 4 }, (next) => {
      const s = shader({ ...VALUES, mycoImpostorA: 4, mycoImpostorB: 4 }, "#define FOG", ["mycoImpostorColor", "mycoImpostorNormal"]);
      const a = thing(s), b = thing(s);
      const atlas = (name: string) => {
        const t = new BaseTexture(scene);
        t.name = name;
        return t;
      };
      const impostor = (radius: number) => ({ center: [0, 1, 0], radius, frames: 8, resolution: 1024, layout: "hemisphere" }) as unknown as ModelImpostor;
      new MycoImpostorPlugin(a.material, impostor(2), atlas("a colour"), atlas("a normal"));
      new MycoImpostorPlugin(b.material, impostor(3), atlas("b colour"), atlas("b normal"));
      for (let i = 0; i < 4; i++) next(a, b);
      const p = next(a, b);
      expect(p.binds).toBe(1);
      const index = scene.getFrameId() % 64;
      expect([p.read(0, "mycoImpostorTick", 1), p.read(1, "mycoImpostorTick", 1)]).toEqual([[index], [index]]);
      expect([p.read(0, "mycoImpostorA", 4), p.read(1, "mycoImpostorA", 4)]).toEqual([[0, 1, 0, 2], [0, 1, 0, 3]]);
      expect(p.read(1, "mycoImpostorB", 4)).toEqual([8, 128, 1, 0]);
    });
  });

  it("holds the impostor's dither still without a temporal resolve, and moves it each frame under TAA (Unreal's DitherTemporalAA)", () => {
    withView({ mycoImpostorTick: 4 }, (next) => {
      const s = shader({ ...VALUES, mycoImpostorA: 4, mycoImpostorB: 4 }, "#define FOG", ["mycoImpostorColor", "mycoImpostorNormal"]);
      const a = thing(s);
      const atlas = (name: string) => {
        const t = new BaseTexture(scene);
        t.name = name;
        return t;
      };
      new MycoImpostorPlugin(a.material, { center: [0, 1, 0], radius: 2, frames: 8, resolution: 1024, layout: "hemisphere" } as unknown as ModelImpostor, atlas("colour"), atlas("normal"));
      const ticks = (): number[] => {
        const seen: number[] = [];
        for (let i = 0; i < 3; i++) seen.push(next(a).read(0, "mycoImpostorTick", 1)[0]!);
        return seen;
      };
      // Medium (SMAA) and Low (no anti-aliasing): nothing accumulates frames, so one pattern, frame after frame.
      for (const tier of ["Medium", "Low"]) {
        Graphics._apply(tier);
        expect(ticks()).toEqual([0, 0, 0]);
      }
      // High (TAA): a new pattern each frame, for TAA to blend.
      Graphics._apply("High");
      const moving = ticks();
      const last = scene.getFrameId() % 64;
      expect(moving).toEqual([(last + 62) % 64, (last + 63) % 64, last]);
    });
  });

  it("keeps a skin draw in a plain material's view, and tells the subsurface pass that skin drew (ADR 0821, gap 27)", () => {
    // Skin's shader: its defines are the material's alone, so a wall's draw leads the view for it.
    const skin = shader({ ...VALUES, mycoSkinScatter: 4, mycoSkinLobes: 4, mycoSssParams: 4 }, "#define FOG\n#define MYCO_SKIN\n#define MYCO_SKIN_DUAL\n#define MYCO_SSS_POWER\n#define MYCO_SSS_THICK");
    const wall = thing(shader(VALUES)), face = thing(skin);
    setSkin(face.material, { ...DEFAULT_SKIN_PARAMS, scatteringColor: [...DEFAULT_SKIN_PARAMS.scatteringColor] });
    const frames = scene as unknown as { _frameId: number };
    const next = () => {
      frames._frameId++;
      return pass(wall, face);
    };
    for (let i = 0; i < 4; i++) next();
    // The wall leads the view and is bound; the face keeps its values, and the pass still hears of it.
    expect(next().binds).toBe(1);
    expect(subsurfaceFrame(scene, "high")?.drawn).toBe(true);
    frames._frameId++; // a frame nothing of skin drew in
    expect(subsurfaceFrame(scene, "high")?.drawn).toBe(false);
  });

  it("always binds a shader with a value it doesn't know", () => {
    const s = shader({ ...VALUES, somethingNew: 4 });
    const a = thing(s), b = thing(s);
    settle(a, b);
    expect(pass(a, b).binds).toBe(2);
  });

  it("binds a material whose plugin doesn't state its values, and one that does when they change", () => {
    class Silent extends MycoMaterialPlugin {
      constructor(t: Thing, name: string) {
        super(t.material, name, 300, {});
        this.register();
      }
      override getClassName(): string {
        return "TestPlugin";
      }
    }
    class Stating extends Silent {
      amount = 1;
      override keptValues(put: (value: unknown) => void): void {
        put(this.amount);
      }
    }
    const s = shader(VALUES);
    const a = thing(s), silent = thing(s), stating = thing(s);
    new Silent(silent, "Silent");
    const plugin = new Stating(stating, "Stating");
    settle(a, silent, stating);
    expect(pass(a, silent, stating).binds).toBe(2);
    plugin.amount = 2;
    expect(pass(a, silent, stating).binds).toBe(3);
  });
});
