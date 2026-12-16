/**
 * The cluster variant of Babylon materials (ADR 0781 §5 "How a bin is drawn", §8). A bin is one `drawIndirect` of
 * `CLUSTER_DRAW_VERTICES` vertices per visible cluster with no vertex buffers: a material's effect with the
 * `MYCO_CLUSTERS` define reads every vertex input from the cluster buffers instead (`render/clusters/vertexPull.ts`).
 * The rest of its vertex stage and all of its fragment stage are Babylon's own, so lighting, lightmaps, fog, cutout and
 * plugins behave as on the classic path, in the render pass and in the geometry pass's geometry-only variant (ADR 0732,
 * the same material with the scene's lights and environment held off) alike.
 *
 * **The patch** (`patches/@babylonjs+core+9.32.0.patch`, `Engines/WebGPU/webgpuShaderProcessorsWGSL.pure.js`) asks
 * `WebGPUShaderProcessorWGSL.MycoClusterPull`, set here, when a vertex stage's defines have `MYCO_CLUSTERS`:
 * - each `attribute` becomes a field of Babylon's private `vertexInputs` with no `@location`, assigned at the top of
 *   `main` from `clusterPulled` (`ATTRIBUTES`; any other input is zero), the way Babylon already fills the inputs it
 *   converts from integers. With no location the effect has no attribute, so the pipeline has no vertex buffer;
 * - the four buffers are declared read-only in bind group `CLUSTER_BIND_GROUP`, the fourth (Babylon's simplified
 *   bindings use groups 0 and 1, so 2 stays empty), and `clusterPull` runs first in `main`.
 *
 * **The defines.** The plugin (`markClusterCarrier`) sets `MYCO_CLUSTERS` on a bin's carrier mesh, sets the attribute
 * defines Babylon would derive from vertex data the carrier doesn't have (from the bin's streams), and `INSTANCES`, so
 * Babylon's stages read the world matrices (and the previous ones for motion vectors) from `world0…3` and
 * `previousWorld0…3`, which the pull fills from the instance table.
 *
 * **The bind group** is built by Babylon's own bind-group cache from the draw context's buffers, by name, as for a
 * material's storage buffers: the plugin sets them on every draw of a carrier (`hardBindForSubMesh`).
 *
 * Relies on Babylon internals (the processor's hook, its private input struct, the draw context): re-check on each
 * Babylon upgrade. Not public API (ADR 0010).
 */
import type { DataBuffer } from "@babylonjs/core/Buffers/dataBuffer.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { CLUSTER_STREAM } from "../../models/clusters/types";
import { CLUSTER_DRAW_BINDINGS, clusterPullWgsl, type ClusterDrawBufferName } from "../clusters/vertexPull";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** The draw's extra bind group: the fourth. */
export const CLUSTER_BIND_GROUP = 3;

/** Each vertex input Babylon's stages declare, and the pulled value that fills it. Any other input is zero. */
const ATTRIBUTES: Readonly<Record<string, string>> = {
  position: "clusterPulled.position",
  normal: "clusterPulled.normal",
  tangent: "clusterPulled.tangent",
  uv: "clusterPulled.uv",
  uv2: "clusterPulled.lightmapUv",
  color: "clusterPulled.color",
  world0: "clusterPulled.world[0]",
  world1: "clusterPulled.world[1]",
  world2: "clusterPulled.world[2]",
  world3: "clusterPulled.world[3]",
  previousWorld0: "clusterPulled.previous[0]",
  previousWorld1: "clusterPulled.previous[1]",
  previousWorld2: "clusterPulled.previous[2]",
  previousWorld3: "clusterPulled.previous[3]",
  mycoLightmapST: "clusterPulled.scaleOffset", // `lightmapPlugin.ts`'s per-instance scale-offset (ADR 0690)
};

/** What the patch reads (`WebGPUShaderProcessorWGSL.MycoClusterPull`). */
interface ClusterPullHook {
  /** The bind group of the buffers. */
  readonly group: number;
  /** The buffers' names, in binding order. */
  readonly buffers: readonly string[];
  /** Module-scope WGSL put before the stage: the declarations and `clusterPull`. */
  readonly code: string;
  /** The first statement of `main`. Babylon's private inputs are `vertexInputs_` (the builtins) and `vertexInputs`. */
  readonly main: string;
  /** The statement that fills input `name` of WGSL type `type`. */
  attribute(name: string, type: string): string;
}

const hook: ClusterPullHook = {
  group: CLUSTER_BIND_GROUP,
  buffers: CLUSTER_DRAW_BINDINGS.map((b) => b.name),
  get code() {
    return clusterPullWgsl(CLUSTER_BIND_GROUP);
  },
  main: "clusterPull(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex);",
  attribute: (name, type) => `vertexInputs.${name} = ${ATTRIBUTES[name] ?? `${type}()`};`,
};
(WebGPUShaderProcessorWGSL as unknown as { MycoClusterPull: ClusterPullHook | null }).MycoClusterPull = hook;

// --- The plugin -------------------------------------------------------------------------------------------------------

/** A Babylon `StorageBuffer`, or anything that hands the draw context its `DataBuffer`. */
export interface ClusterStorage {
  getBuffer(): DataBuffer;
}

/** The buffers a carrier's draw binds (`ClusterDrawBuffers`, wrapped for Babylon). */
export type ClusterDrawStorage = { readonly [K in ClusterDrawBufferName]: ClusterStorage | null };

/** A bin's carrier mesh: what its meshes carry and the buffers its draws read. */
export interface ClusterCarrier {
  /** `CLUSTER_STREAM` bits of the vertex streams the bin's meshes have; an absent one decodes as zero. */
  readonly streams: number;
  /** Read at every draw, so the owner may replace one (the pool grows) by changing this object. */
  readonly buffers: ClusterDrawStorage;
}

const carriers = new WeakMap<AbstractMesh, ClusterCarrier>();

const PLUGIN_NAME = "MycoClusterPull";
/** Before the engine's other plugins (lightmap 206, crossfade 220): it only sets defines and binds buffers. */
const PRIORITY = 50;

class ClusterDefines extends MaterialDefines {
  MYCO_CLUSTERS = false;
}

/** The defines Babylon derives from a mesh's vertex data (`PrepareDefinesForAttributes`). */
interface AttributeDefines {
  _needNormals: boolean;
  _needUVs: boolean;
  [name: string]: unknown;
}

/** An engine that binds a storage buffer on the current draw (`WebGPUEngine`). */
interface StorageBinding {
  setStorageBuffer(name: string, buffer: ClusterStorage | null): void;
}

/** @internal The cluster variant's plugin (ADR 0781 §5): the define, the attribute defines, the buffers. */
export class MycoClusterPullPlugin extends MycoMaterialPlugin {
  /** Babylon calls `hardBindForSubMesh` (the buffers, at every draw) only on plugins that ask for its extra events. */
  override registerForExtraEvents = true;

  constructor(material: PBRBaseMaterial) {
    super(material, PLUGIN_NAME, PRIORITY, new ClusterDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoClusterPullPlugin";
  }

  /** WGSL only: the pull is the WebGPU processor's. On WebGL2 a cluster mesh draws its classic levels (ADR 0781 §7). */
  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: ClusterDefines, _scene: Scene, mesh: AbstractMesh): void {
    const carrier = carriers.get(mesh);
    defines.MYCO_CLUSTERS = !!carrier;
    if (!carrier) return;
    // Babylon has just set these from the carrier's vertex data, which it has none of: set them from the streams.
    const d = defines as unknown as AttributeDefines;
    const has = (stream: number) => (carrier.streams & stream) !== 0;
    d.NORMAL = d._needNormals && has(CLUSTER_STREAM.NORMAL);
    d.TANGENT = d._needNormals && has(CLUSTER_STREAM.TANGENT);
    d.UV1 = d._needUVs && has(CLUSTER_STREAM.UV);
    d.UV2 = d._needUVs && has(CLUSTER_STREAM.LIGHTMAP_UV);
    for (let i = 3; i <= 6; i++) d[`UV${i}`] = false;
    d.VERTEXCOLOR = mesh.useVertexColors && has(CLUSTER_STREAM.COLOR);
    d.VERTEXALPHA = d.VERTEXCOLOR === true && mesh.hasVertexAlpha;
    d.INSTANCESCOLOR = false;
    d.INSTANCES = true;
    d.THIN_INSTANCES = false;
  }

  /** ADR 0735: the buffers are all it binds; a kept draw binds them again when one was replaced. */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    const carrier = carriers.get(subMesh.getRenderingMesh());
    put(carrier);
    if (carrier) for (const b of CLUSTER_DRAW_BINDINGS) put(carrier.buffers[b.buffer]);
  }

  override bindKept(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    this.hardBindForSubMesh(ubo, scene, engine, subMesh);
  }

  override hardBindForSubMesh(_ubo: UniformBuffer, _scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    const carrier = carriers.get(subMesh.getRenderingMesh());
    if (!carrier || !("setStorageBuffer" in engine)) return;
    const binding = engine as unknown as StorageBinding;
    for (const b of CLUSTER_DRAW_BINDINGS) binding.setStorageBuffer(b.name, carrier.buffers[b.buffer]);
  }
}

/** Give a material (each PBR part of a multi-material) the cluster plugin, once. */
export function addClusterPull(material: Material): void {
  if (material instanceof MultiMaterial) {
    for (const m of material.subMaterials) if (m) addClusterPull(m);
    return;
  }
  if (!(material instanceof PBRBaseMaterial) || material.pluginManager?.getPlugin(PLUGIN_NAME)) return;
  new MycoClusterPullPlugin(material);
}

/**
 * Make `mesh` a bin's carrier: its material (PBR) gets the plugin, and its effects become the cluster variant reading
 * `carrier`'s streams and buffers. The mesh needs no vertex data; its draw is the bin's indirect one.
 */
export function markClusterCarrier(mesh: AbstractMesh, carrier: ClusterCarrier): void {
  carriers.set(mesh, carrier);
  if (mesh.material) addClusterPull(mesh.material);
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`). The
// plugin keeps no state of its own (it reads the carriers' map).
RegisterClass("BABYLON.MycoClusterPullPlugin", MycoClusterPullPlugin);
