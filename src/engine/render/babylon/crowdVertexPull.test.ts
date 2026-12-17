// ADR 0786 §4.5 step 3 (T19): a Babylon PBR material's crowd variant, compiled to WGSL by Babylon's own WebGPU processor
// (with our patch) on a NullEngine, reads the agent's matrices and the skinned position, normal and tangent from the crowd
// buffers in bind group 3, keeps its UV and colour buffers, and tints the colour after the conversions. The WGSL itself
// only compiles on a GPU (or a validator); here its text, its bindings and its attributes are checked, in the render
// pass's lit variant and the geometry pass's geometry-only one (motion vectors), as `clusterVertexPull.test.ts` does.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext.js";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CROWD_FILL_BINDINGS } from "../crowds/fill";
import { CROWD_BIND_GROUP, MycoCrowdFillPlugin, markCrowdCarrier, type CrowdStorage } from "./crowdVertexPull";

interface ProcessingContext {
  bindGroupLayoutEntries: { binding: number; visibility: number; buffer?: { type: string } }[][];
  bindGroupLayoutEntryInfo: { name: string }[][];
  availableAttributes: Record<string, number>;
}

const inputStruct = (code: string) => /struct VertexInputs \{([^}]*)\}/.exec(code)![1]!;

describe("the crowd variant of a PBR material (ADR 0786 §4.5, T19)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let effects: Effect[];

  beforeEach(() => {
    engine = new NullEngine();
    const e = engine as unknown as Record<string, unknown>;
    e._isWebGPU = true;
    e._getShaderProcessor = (language: ShaderLanguage) => (language === ShaderLanguage.WGSL ? new WebGPUShaderProcessorWGSL() : null);
    e._getShaderProcessingContext = (language: ShaderLanguage) => new WebGPUShaderProcessingContext(language);
    effects = [];
    const create = engine.createEffect.bind(engine) as (...args: unknown[]) => Effect;
    e.createEffect = (...args: unknown[]) => {
      const effect = create(...args);
      effects.push(effect);
      return effect;
    };
    scene = new Scene(engine);
    scene.activeCamera = new TargetCamera("view", new Vector3(0, 0, -5), scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const buffers = () => Object.fromEntries(CROWD_FILL_BINDINGS.map((b) => [b.name, null]));

  /** A crowd mesh: a triangle with normals, UVs and vertex colours (the tint mask), and a textured PBR material. */
  function carrier(): Mesh {
    const mesh = new Mesh("crowd", scene);
    const data = new VertexData();
    data.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    data.normals = [0, 0, 1, 0, 0, 1, 0, 0, 1];
    data.uvs = [0, 0, 1, 0, 0, 1];
    data.colors = [1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1];
    data.indices = [0, 1, 2];
    data.applyToMesh(mesh);
    mesh.useVertexColors = true;
    const m = new PBRMaterial("skin", scene);
    m.albedoTexture = RawTexture.CreateRGBATexture(new Uint8Array([200, 160, 120, 255]), 1, 1, scene);
    mesh.material = m;
    return mesh;
  }

  async function compile(mesh: Mesh): Promise<{ vertex: string; defines: string; context: ProcessingContext }> {
    const before = effects.length;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the effect never compiled")), 20000);
      mesh.material!.forceCompilation(mesh, () => (clearTimeout(timer), resolve()), { useInstances: true });
    });
    expect(effects.length).toBeGreaterThan(before);
    const effect = effects.at(-1)!;
    const internal = effect as unknown as { _vertexSourceCode: string; _processingContext: ProcessingContext };
    return { vertex: internal._vertexSourceCode, defines: effect.defines, context: internal._processingContext };
  }

  it("fills the matrices and the skinned vertex from the crowd buffers, keeps UV and colour, and tints the colour", async () => {
    new PointLight("lamp", new Vector3(0, 3, 0), scene);
    const mesh = carrier();
    markCrowdCarrier(mesh, { normals: true, buffers: buffers() });
    expect(mesh.material!.pluginManager!.getPlugin("MycoCrowdFill")).toBeInstanceOf(MycoCrowdFillPlugin);
    const { vertex, defines, context } = await compile(mesh);
    expect(defines).toContain("#define MYCO_CROWD");
    expect(defines).toContain("#define INSTANCES");
    expect(defines).toContain("#define VERTEXCOLOR\n");

    // UV and colour keep their vertex buffers; position, normal and the matrices have none.
    const located = inputStruct(vertex);
    expect(located).toMatch(/@location\(\d+\) uv :/);
    expect(located).toMatch(/@location\(\d+\) color :/);
    for (const pulled of ["position", "normal", "world0", "world3"]) expect(located).not.toContain(` ${pulled} :`);
    expect(Object.keys(context.availableAttributes).sort()).toEqual(["color", "uv"]);

    // The fill runs first in main, the pulled inputs come from it, the kept ones are copied, then tinted.
    const main = vertex.slice(vertex.indexOf("fn main("));
    const fill = main.indexOf("crowdFill(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex, false);");
    expect(fill).toBeGreaterThan(0);
    for (const [input, field] of Object.entries({ position: "position", normal: "normal", world0: "world[0]", world3: "world[3]" })) {
      expect(main.indexOf(`vertexInputs.${input} = crowdPulled.${field};`)).toBeGreaterThan(fill);
    }
    const copied = main.indexOf("vertexInputs.color = vertexInputs_.color;");
    expect(copied).toBeGreaterThan(fill);
    expect(main.indexOf("vertexInputs.color = crowdTint(vertexInputs.color);")).toBeGreaterThan(copied);
    expect(main).toContain("vertexInputs.uv = crowdUv(vertexInputs.uv);");
    expect(vertex).toMatch(/var finalWorld=mat4x4<f32>\(vertexInputs\.world0/);

    // The six buffers, read-only in the vertex stage, in group 3; group 2 empty.
    for (const b of CROWD_FILL_BINDINGS) expect(vertex).toContain(`@group(${CROWD_BIND_GROUP}) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    expect(context.bindGroupLayoutEntryInfo[CROWD_BIND_GROUP]!.map((i) => i.name)).toEqual(CROWD_FILL_BINDINGS.map((b) => b.name));
    expect(context.bindGroupLayoutEntries[CROWD_BIND_GROUP]!.every((e) => e.buffer?.type === "read-only-storage")).toBe(true);
    expect(context.bindGroupLayoutEntries[2]).toEqual([]);
    expect(vertex).toContain("struct CrowdAgent {");
    expect(vertex).toContain("fn mycoSkin(");
  });

  it("leaves an unmarked mesh's effect of the same material as it was", async () => {
    const a = carrier();
    markCrowdCarrier(a, { normals: true, buffers: buffers() });
    await compile(a);
    const plain = carrier();
    plain.material = a.material;
    const { vertex, defines } = await compile(plain);
    expect(defines).not.toContain("MYCO_CROWD");
    expect(vertex).not.toContain("crowdFill(");
    expect(inputStruct(vertex)).toMatch(/@location\(\d+\) position :/);
  });

  it("folds the previous matrix in the geometry pass's geometry-only variant, for motion vectors", async () => {
    const pass = engine.createRenderPassId("geometry");
    const configuration = MaterialHelperGeometryRendering.CreateConfiguration(pass);
    configuration.defines.PREPASS_VELOCITY_INDEX = 0;
    configuration.defines.PREPASS_NORMAL_INDEX = 1;
    const e = engine as unknown as { currentRenderPassId: number };
    e.currentRenderPassId = pass;
    scene.lightsEnabled = false;
    try {
      const mesh = carrier();
      markCrowdCarrier(mesh, { normals: true, buffers: buffers() });
      const { vertex, defines } = await compile(mesh);
      expect(defines).toContain("#define PREPASS_VELOCITY\n");
      expect(vertex).toContain("crowdFill(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex, true);");
      for (let i = 0; i < 4; i++) expect(vertex).toContain(`vertexInputs.previousWorld${i} = crowdPulled.previous[${i}];`);
      expect(vertex).toMatch(/var finalPreviousWorld=mat4x4<f32>\(\s*vertexInputs\.previousWorld0/);
    } finally {
      MaterialHelperGeometryRendering.DeleteConfiguration(pass);
      e.currentRenderPassId = 0;
      engine.releaseRenderPassId(pass);
    }
  });

  it("binds the carrier's buffers by name on each of its draws", () => {
    const mesh = carrier();
    const storage = (id: number): CrowdStorage => ({ getBuffer: () => ({ uniqueId: id }) as never });
    const own = Object.fromEntries(CROWD_FILL_BINDINGS.map((b, i) => [b.name, storage(i)]));
    markCrowdCarrier(mesh, { normals: true, buffers: own });
    const plugin = mesh.material!.pluginManager!.getPlugin("MycoCrowdFill") as MycoCrowdFillPlugin;
    const draw = { getRenderingMesh: () => mesh } as never;
    const bound: [string, CrowdStorage | null][] = [];
    const binding = Object.assign(engine, { setStorageBuffer: (name: string, b: CrowdStorage | null) => void bound.push([name, b]) });
    plugin.hardBindForSubMesh(null as never, scene, binding, draw);
    expect(bound).toEqual(CROWD_FILL_BINDINGS.map((b) => [b.name, own[b.name]]));
  });
});
