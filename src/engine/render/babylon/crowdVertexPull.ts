/**
 * The crowd variant of Babylon materials (ADR 0786 §4.5 step 3; T19). A crowd bin is one `drawIndexedIndirect` of an
 * ordinary indexed mesh, one instance per visible agent: the material's effect with the `MYCO_CROWD` define reads the
 * agent's matrices and the skinned position, normal and tangent from the crowd buffers (`render/crowds/fill.ts`), and
 * keeps its UV and colour buffers (the colour becomes the agent's tint, a card's UV its impostor tile). The rest of the
 * vertex stage and all of the fragment stage are Babylon's own, so lighting, fog, cutout and plugins behave as on any
 * mesh, in the render pass and in the geometry pass alike (motion vectors from the folded previous matrix).
 *
 * **The patch** (`patches/@babylonjs+core+9.32.0.patch`, `Engines/WebGPU/webgpuShaderProcessorsWGSL.pure.js`) asks
 * `WebGPUShaderProcessorWGSL.MycoCrowdFill`, set here, when a vertex stage's defines have `MYCO_CROWD`:
 * - each `attribute` the fill fills (`crowdAttribute`) becomes a field of Babylon's private `vertexInputs` with no
 *   `@location`, assigned from `crowdPulled`; the others keep their location and are copied through the private inputs;
 * - the six buffers are declared read-only in bind group `CROWD_BIND_GROUP` (the fourth, as 0781's clusters: Babylon's
 *   simplified bindings use groups 0 and 1), `crowdFill` runs first in `main` and the tint and UV after the conversions.
 *
 * **The defines.** The plugin (`markCrowdCarrier`) sets `MYCO_CROWD` on a bin's carrier, `INSTANCES` (Babylon then reads
 * the world matrix, and the previous one for motion vectors, from `world0…3` and `previousWorld0…3`, which the fill
 * fills), and `NORMAL`/`TANGENT` as the carrier's mode has them. A carrier has no skeleton: the skinning is the fill's.
 *
 * **The bind group** is built by Babylon's bind-group cache from the draw context's buffers, by name: the plugin sets
 * them on every draw of a carrier (`hardBindForSubMesh`), the carrier's own vertices among them.
 *
 * WGSL only. WebGL2 has no storage buffers in the vertex stage: there crowds don't draw (§4.5's instanced fallback is not
 * built). Relies on Babylon internals (the processor's hook, its private input struct, the draw context): re-check on
 * each Babylon upgrade. Not public API (ADR 0010).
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
import { CROWD_FILL_BINDINGS, crowdAfter, crowdAttribute, crowdFillWgsl, crowdMain } from "../crowds/fill";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** The draw's extra bind group: the fourth. */
export const CROWD_BIND_GROUP = 3;

/** What the patch reads (`WebGPUShaderProcessorWGSL.MycoCrowdFill`). */
interface CrowdFillHook {
  readonly group: number;
  readonly buffers: readonly string[];
  readonly code: string;
  attribute(name: string, type: string): string | null;
  main(inputs: Readonly<Record<string, string>>): string;
  after(inputs: Readonly<Record<string, string>>): string;
}

const hook: CrowdFillHook = {
  group: CROWD_BIND_GROUP,
  buffers: CROWD_FILL_BINDINGS.map((b) => b.name),
  get code() {
    return crowdFillWgsl(CROWD_BIND_GROUP);
  },
  attribute: crowdAttribute,
  main: crowdMain,
  after: crowdAfter,
};
(WebGPUShaderProcessorWGSL as unknown as { MycoCrowdFill: CrowdFillHook | null }).MycoCrowdFill = hook;

// --- The plugin -------------------------------------------------------------------------------------------------------

/** A Babylon `StorageBuffer`, or anything that hands the draw context its `DataBuffer`. */
export interface CrowdStorage {
  getBuffer(): DataBuffer;
}

/** The buffers a carrier's draw binds, by the fill's binding names (`CROWD_FILL_BINDINGS`). */
export type CrowdDrawStorage = { readonly [name: string]: CrowdStorage | null };

/** A bin's carrier mesh: whether it reads normals and tangents, and the buffers its draws bind. */
export interface CrowdCarrier {
  /** The carrier's mode has a normal and a tangent (a card has neither from its mesh, but the fill gives both). */
  readonly normals: boolean;
  /** Read at every draw, so the owner may replace one (a buffer grows) by changing this object. */
  readonly buffers: CrowdDrawStorage;
}

const carriers = new WeakMap<AbstractMesh, CrowdCarrier>();

const PLUGIN_NAME = "MycoCrowdFill";
/** Before the engine's other plugins, as the cluster pull: it only sets defines and binds buffers. */
const PRIORITY = 51;

class CrowdDefines extends MaterialDefines {
  MYCO_CROWD = false;
}

/** The defines Babylon derives from a mesh's vertex data (`PrepareDefinesForAttributes`). */
interface AttributeDefines {
  _needNormals: boolean;
  [name: string]: unknown;
}

/** An engine that binds a storage buffer on the current draw (`WebGPUEngine`). */
interface StorageBinding {
  setStorageBuffer(name: string, buffer: CrowdStorage | null): void;
}

/** @internal The crowd variant's plugin (ADR 0786 §4.5): the define, the instancing defines, the buffers. */
export class MycoCrowdFillPlugin extends MycoMaterialPlugin {
  /** Babylon calls `hardBindForSubMesh` (the buffers, at every draw) only on plugins that ask for its extra events. */
  override registerForExtraEvents = true;

  constructor(material: PBRBaseMaterial) {
    super(material, PLUGIN_NAME, PRIORITY, new CrowdDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoCrowdFillPlugin";
  }

  /** WGSL only: the fill is the WebGPU processor's. */
  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: CrowdDefines, _scene: Scene, mesh: AbstractMesh): void {
    const carrier = carriers.get(mesh);
    defines.MYCO_CROWD = !!carrier;
    if (!carrier) return;
    const d = defines as unknown as AttributeDefines;
    d.NORMAL = d._needNormals && carrier.normals;
    d.TANGENT = d.TANGENT === true && carrier.normals;
    d.INSTANCES = true;
    d.INSTANCESCOLOR = false;
    d.THIN_INSTANCES = false;
    d.NUM_BONE_INFLUENCERS = 0;
    d.BonesPerMesh = 0;
    d.BONETEXTURE = false;
    d.MORPHTARGETS = false;
  }

  /** ADR 0735: the buffers are all it binds; a kept draw binds them again when one was replaced. */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    const carrier = carriers.get(subMesh.getRenderingMesh());
    put(carrier);
    if (carrier) for (const b of CROWD_FILL_BINDINGS) put(carrier.buffers[b.name]);
  }

  override bindKept(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    this.hardBindForSubMesh(ubo, scene, engine, subMesh);
  }

  override hardBindForSubMesh(_ubo: UniformBuffer, _scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    const carrier = carriers.get(subMesh.getRenderingMesh());
    if (!carrier || !("setStorageBuffer" in engine)) return;
    const binding = engine as unknown as StorageBinding;
    for (const b of CROWD_FILL_BINDINGS) binding.setStorageBuffer(b.name, carrier.buffers[b.name] ?? null);
  }
}

/** Give a material (each PBR part of a multi-material) the crowd plugin, once. */
export function addCrowdFill(material: Material): void {
  if (material instanceof MultiMaterial) {
    for (const m of material.subMaterials) if (m) addCrowdFill(m);
    return;
  }
  if (!(material instanceof PBRBaseMaterial) || material.pluginManager?.getPlugin(PLUGIN_NAME)) return;
  new MycoCrowdFillPlugin(material);
}

/** Make `mesh` a crowd bin's carrier: its material (PBR) gets the plugin, and its effects become the crowd variant. */
export function markCrowdCarrier(mesh: AbstractMesh, carrier: CrowdCarrier): void {
  carriers.set(mesh, carrier);
  if (mesh.material) addCrowdFill(mesh.material);
}

/** Whether a material can draw a crowd bin (a PBR material: the plugin is a PBR one). */
export function canDrawCrowds(material: Material | null): boolean {
  if (material instanceof MultiMaterial) return material.subMaterials.every((m) => !m || m instanceof PBRBaseMaterial);
  return material instanceof PBRBaseMaterial;
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`). The
// plugin keeps no state of its own (it reads the carriers' map).
RegisterClass("BABYLON.MycoCrowdFillPlugin", MycoCrowdFillPlugin);
