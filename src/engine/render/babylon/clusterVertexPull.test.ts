// ADR 0781 §5, §8 (spike S3): a Babylon PBR material's cluster variant, compiled to WGSL by Babylon's own WebGPU
// processor (with our patch) on a NullEngine, reads every vertex input from the cluster buffers in bind group 3 and none
// from vertex buffers. The WGSL itself only compiles on a GPU (or a validator); here its text, its bindings and its
// attributes are checked, in the render pass's lit variant and the geometry pass's geometry-only one (ADR 0732).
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
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUSTER_STREAM } from "../../models/clusters/types";
import { CLUSTER_DRAW_BINDINGS, CLUSTER_DRAW_LAYOUT } from "../clusters/vertexPull";
import { CLUSTER_BIND_GROUP, MycoClusterPullPlugin, markClusterCarrier, type ClusterCarrier, type ClusterStorage } from "./clusterVertexPull";

/** What Babylon's WebGPU processing context holds after processing (its bindings and attribute locations). */
interface ProcessingContext {
  bindGroupLayoutEntries: { binding: number; visibility: number; buffer?: { type: string } }[][];
  bindGroupLayoutEntryInfo: { name: string }[][];
  availableAttributes: Record<string, number>;
}

const ALL_STREAMS = CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.UV | CLUSTER_STREAM.LIGHTMAP_UV | CLUSTER_STREAM.COLOR;

/** The vertex inputs' struct Babylon declares (`struct VertexInputs { … }`), the one bound to the pipeline. */
const inputStruct = (code: string) => /struct VertexInputs \{([^}]*)\}/.exec(code)![1];

describe("the cluster variant of a PBR material (ADR 0781 §5, spike S3)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let effects: Effect[];

  beforeEach(() => {
    // A NullEngine that processes WGSL as the WebGPU engine does: Babylon's own processor and processing context.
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

  const buffers = (): ClusterCarrier["buffers"] => ({ pool: null, clusters: null, instances: null, visible: null });

  /** A textured, normal-mapped, lightmapped PBR material. */
  function material(): PBRMaterial {
    const m = new PBRMaterial("surface", scene);
    const texel = () => RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 255]), 1, 1, scene);
    m.albedoTexture = texel();
    m.bumpTexture = texel();
    m.lightmapTexture = texel();
    m.lightmapTexture.coordinatesIndex = 1;
    return m;
  }

  /** `mesh`'s effect for its material, compiled as an instanced draw (both stages processed). */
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

  it("reads every input from the cluster buffers, with no vertex attribute, and binds them in group 3", async () => {
    new PointLight("lamp", new Vector3(0, 3, 0), scene);
    const carrier = new Mesh("bin", scene); // no vertex data at all
    carrier.material = material();
    markClusterCarrier(carrier, { streams: ALL_STREAMS, buffers: buffers() });
    expect(carrier.material.pluginManager!.getPlugin("MycoClusterPull")).toBeInstanceOf(MycoClusterPullPlugin);

    const { vertex, defines, context } = await compile(carrier);
    expect(defines).toContain("#define MYCO_CLUSTERS");
    expect(defines).toContain("#define INSTANCES");
    for (const define of ["NORMAL", "TANGENT", "UV1", "UV2", "VERTEXCOLOR"]) expect(defines).toContain(`#define ${define}\n`);

    // No attribute has a location, so the effect asks the pipeline for no vertex buffer.
    expect(inputStruct(vertex)).not.toContain("@location");
    expect(context.availableAttributes).toEqual({});
    // Every input the stage reads is filled from the pull, first thing in main.
    const main = vertex.slice(vertex.indexOf("fn main("));
    expect(main.indexOf("clusterPull(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex);")).toBeGreaterThan(0);
    const pulled: Record<string, string> = {
      position: "position",
      normal: "normal",
      tangent: "tangent",
      uv: "uv",
      uv2: "lightmapUv",
      color: "color",
      world0: "world[0]",
      world1: "world[1]",
      world2: "world[2]",
      world3: "world[3]",
    };
    for (const [input, field] of Object.entries(pulled)) {
      expect(main).toContain(`vertexInputs.${input} = clusterPulled.${field};`);
      expect(main.indexOf(`vertexInputs.${input} =`)).toBeGreaterThan(main.indexOf("clusterPull("));
    }
    expect(vertex).toMatch(/var finalWorld=mat4x4<f32>\(vertexInputs\.world0/); // Babylon's instanced world matrix

    // The four buffers, read-only in the vertex stage, in group 3; group 2 empty.
    for (const b of CLUSTER_DRAW_BINDINGS) expect(vertex).toContain(`@group(${CLUSTER_BIND_GROUP}) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    expect(context.bindGroupLayoutEntries[CLUSTER_BIND_GROUP]).toEqual(CLUSTER_DRAW_LAYOUT.entries);
    expect(context.bindGroupLayoutEntryInfo[CLUSTER_BIND_GROUP].map((i) => i.name)).toEqual(CLUSTER_DRAW_BINDINGS.map((b) => b.name));
    expect(context.bindGroupLayoutEntries[2]).toEqual([]);
    expect(vertex.match(/@group\(3\)/g)).toHaveLength(4);
    // The prelude: the records' structs and word constants from `layout.ts`.
    expect(vertex).toContain("struct ClusterInstance {");
    expect(vertex).toContain("const CLUSTER_BLOCK_HEADER_WORDS: u32 = 0x9u;");
  });

  it("leaves an unmarked mesh's effect of the same material classic", async () => {
    const m = material();
    const carrier = new Mesh("bin", scene);
    carrier.material = m;
    markClusterCarrier(carrier, { streams: ALL_STREAMS, buffers: buffers() });
    const classic = new Mesh("classic", scene);
    classic.setVerticesData("position", [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    classic.setVerticesData("normal", [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    classic.setIndices([0, 1, 2]);
    classic.material = m;
    const { vertex, defines, context } = await compile(classic);
    expect(defines).not.toContain("MYCO_CLUSTERS");
    expect(inputStruct(vertex)).toContain("position : vec3f");
    expect(inputStruct(vertex)).toContain("@location");
    expect(vertex).not.toContain("clusterPull");
    expect(context.bindGroupLayoutEntries[CLUSTER_BIND_GROUP]).toBeUndefined();
  });

  it("leaves out the streams a bin's meshes don't have", async () => {
    const carrier = new Mesh("bin", scene);
    carrier.material = material();
    markClusterCarrier(carrier, { streams: CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV, buffers: buffers() });
    const { vertex, defines } = await compile(carrier);
    for (const define of ["TANGENT", "UV2", "VERTEXCOLOR"]) expect(defines).not.toContain(`#define ${define}\n`);
    expect(vertex).toContain("vertexInputs.uv = clusterPulled.uv;");
    expect(vertex).not.toContain("vertexInputs.tangent =");
  });

  it("pulls the previous matrices in the geometry pass's geometry-only variant (ADR 0732), for motion vectors", async () => {
    // The geometry pass: velocity and normals as Babylon's geometry renderer configures a pass, drawn without the
    // scene's lights (`geometryOnly.ts`).
    const pass = engine.createRenderPassId("geometry");
    const configuration = MaterialHelperGeometryRendering.CreateConfiguration(pass);
    configuration.defines.PREPASS_VELOCITY_INDEX = 0;
    configuration.defines.PREPASS_NORMAL_INDEX = 1;
    const e = engine as unknown as { currentRenderPassId: number };
    e.currentRenderPassId = pass;
    scene.lightsEnabled = false;
    try {
      const carrier = new Mesh("bin", scene);
      carrier.material = material();
      markClusterCarrier(carrier, { streams: ALL_STREAMS, buffers: buffers() });
      const { vertex, defines, context } = await compile(carrier);
      expect(defines).toContain("#define PREPASS_VELOCITY\n");
      expect(defines).toContain("#define MYCO_CLUSTERS");
      expect(inputStruct(vertex)).not.toContain("@location");
      for (let i = 0; i < 4; i++) expect(vertex).toContain(`vertexInputs.previousWorld${i} = clusterPulled.previous[${i}];`);
      expect(vertex).toMatch(/var finalPreviousWorld=mat4x4<f32>\(\s*vertexInputs\.previousWorld0/);
      expect(context.bindGroupLayoutEntries[CLUSTER_BIND_GROUP]).toEqual(CLUSTER_DRAW_LAYOUT.entries);
    } finally {
      MaterialHelperGeometryRendering.DeleteConfiguration(pass);
      e.currentRenderPassId = 0;
      engine.releaseRenderPassId(pass);
    }
  });

  it("binds the carrier's buffers by name on each of its draws, and again on a kept draw when one changes", () => {
    const carrier = new Mesh("bin", scene);
    carrier.material = material();
    const storage = (id: number): ClusterStorage => ({ getBuffer: () => ({ uniqueId: id }) as never });
    const own = { pool: storage(1), clusters: storage(2), instances: storage(3), visible: storage(4) };
    markClusterCarrier(carrier, { streams: ALL_STREAMS, buffers: own });
    const plugin = carrier.material.pluginManager!.getPlugin("MycoClusterPull") as MycoClusterPullPlugin;
    const draw = { getRenderingMesh: () => carrier } as never;
    const bound: [string, ClusterStorage | null][] = [];
    const binding = Object.assign(engine, { setStorageBuffer: (name: string, b: ClusterStorage | null) => void bound.push([name, b]) });
    plugin.hardBindForSubMesh(null as never, scene, binding, draw);
    expect(bound).toEqual(CLUSTER_DRAW_BINDINGS.map((b) => [b.name, own[b.buffer]]));
    const kept: unknown[] = [];
    plugin.keptValues((v) => void kept.push(v), draw);
    expect(kept.slice(1)).toEqual([own.pool, own.clusters, own.instances, own.visible]);
  });
});
