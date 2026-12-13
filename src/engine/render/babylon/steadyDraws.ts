/**
 * Draws that are the same as last frame's skip the work Babylon 9.32 repeats for them every frame (ADR 0732).
 *
 * - **Readiness:** `PBRBaseMaterial.isReadyForSubMesh` works out every define again for every draw of every pass, then
 *   drops them unless something had marked them dirty. Once a draw is ready, this answers for it until its defines are
 *   marked dirty or one of the few things Babylon checks without a mark changes (instancing, the camera's projection,
 *   colour writes, clip planes, order-independent transparency, multiview). Plugins are still asked: they may wait for
 *   a texture.
 * - **Instance matrices:** `Mesh._updateInstancedBuffers` copies and uploads every instance's world matrix, and the last
 *   frame's, for every draw of every pass. When the instances and their matrices are the ones the pass's buffers already
 *   hold (a matrix takes a new `updateFlag` each time it changes), it draws from them as they are. The frame after a
 *   change still uploads, so the previous matrices catch up and motion stops.
 *
 * Imported for its effect by `enginePbr.ts`.
 *
 * Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.prototype._processInstancedBuffers
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

// --- readiness ------------------------------------------------------------------------------------------------------

/** What a ready draw was ready with. */
interface Ready {
  material: PBRBaseMaterial;
  effect: Effect;
  conditions: number;
}

const ready = new WeakMap<DrawWrapper, Ready>();

/** What Babylon's `_prepareDefines` reads without a dirty mark, as bits. */
function conditions(material: PBRBaseMaterial, scene: Scene, engine: AbstractEngine, subMesh: SubMesh, instanced: boolean): number {
  const camera: Camera | null = scene.activeCamera;
  const views = camera?.outputRenderTarget;
  let bits = instanced ? 1 : 0;
  if (subMesh.getRenderingMesh().hasThinInstances) bits |= 2;
  if (engine.getColorWrite()) bits |= 4;
  if (scene.useOrderIndependentTransparency) bits |= 8;
  if (views && views.getViewCount() > 1) bits |= 16;
  if (material.clipPlane ?? scene.clipPlane) bits |= 32;
  if (material.clipPlane2 ?? scene.clipPlane2) bits |= 64;
  if (material.clipPlane3 ?? scene.clipPlane3) bits |= 128;
  if (material.clipPlane4 ?? scene.clipPlane4) bits |= 256;
  if (material.clipPlane5 ?? scene.clipPlane5) bits |= 512;
  if (material.clipPlane6 ?? scene.clipPlane6) bits |= 1024;
  return bits | ((camera ? camera.mode + 1 : 0) << 11);
}

/** The Babylon 9.32 internals of a material the readiness check uses. */
interface MaterialInternals {
  _callbackPluginEventIsReadyForSubMesh(info: { isReadyForSubMesh: boolean; defines: MaterialDefines; subMesh: SubMesh }): void;
}

type IsReady = (this: PBRBaseMaterial, mesh: AbstractMesh, subMesh: SubMesh, useInstances?: boolean) => boolean;
const materials = PBRBaseMaterial.prototype as unknown as { isReadyForSubMesh: IsReady & { steady?: boolean } };
const workOut = materials.isReadyForSubMesh;
const asked = { isReadyForSubMesh: true } as { isReadyForSubMesh: boolean; defines: MaterialDefines; subMesh: SubMesh };
if (!workOut.steady) {
  const isReady: IsReady & { steady?: boolean } = function (this: PBRBaseMaterial, mesh, subMesh, useInstances) {
    const scene = this.getScene();
    const wrapper = subMesh._drawWrapper;
    const defines = subMesh.materialDefines;
    const bits = conditions(this, scene, scene.getEngine(), subMesh, !!useInstances);
    const was = ready.get(wrapper);
    if (was && defines && !defines.isDirty && was.material === this && was.conditions === bits && was.effect === wrapper.effect && was.effect.isReady()) {
      asked.isReadyForSubMesh = true;
      asked.defines = defines;
      asked.subMesh = subMesh;
      (this as unknown as MaterialInternals)._callbackPluginEventIsReadyForSubMesh(asked);
      if (asked.isReadyForSubMesh) defines._renderId = scene.getRenderId();
      return asked.isReadyForSubMesh;
    }
    const now = workOut.call(this, mesh, subMesh, useInstances);
    const effect = wrapper.effect;
    // Still dirty while the last effect draws for one that is compiling.
    if (now && effect && subMesh.materialDefines && !subMesh.materialDefines.isDirty) ready.set(wrapper, { material: this, effect, conditions: bits });
    else ready.delete(wrapper);
    return now;
  };
  isReady.steady = true;
  materials.isReadyForSubMesh = isReady;
}

// --- instance matrices ----------------------------------------------------------------------------------------------

/** Babylon 9.32's per-pass instance buffers (`Mesh._getInstanceDataStorage`). */
interface InstanceBuffers {
  instancesBuffer: object | null;
  instancesPreviousBuffer: object | null;
  instancesBufferSize: number;
}
interface InstanceBatch {
  parent: InstanceBuffers;
  visibleInstances: (readonly AbstractMesh[] | null | undefined)[];
  renderSelf: boolean[];
}
interface InstancedInternals {
  _instanceDataStorage: { isFrozen: boolean; manualUpdate: boolean; forceMatrixUpdates?: boolean };
}

/** The matrices a pass's buffers hold: each one's `updateFlag`, in order. */
interface Held {
  buffer: object | null;
  previous: object | null;
  count: number;
  flags: Float64Array;
  /** Whether the previous matrices are these too. */
  settled: boolean;
}

const held = new WeakMap<InstanceBuffers, Held>();

/** Note the matrices `batch` draws now; returns whether the pass's buffers hold exactly them, last frame's included. */
function steady(mesh: Mesh, subMesh: SubMesh, batch: InstanceBatch, lastSize: number, velocity: boolean): boolean {
  const buffers = batch.parent;
  const instances = batch.visibleInstances[subMesh._id];
  const self = batch.renderSelf[subMesh._id] ? 1 : 0;
  const count = self + (instances ? instances.length : 0);
  let h = held.get(buffers);
  if (!h) held.set(buffers, (h = { buffer: null, previous: null, count: -1, flags: new Float64Array(count), settled: false }));
  // Babylon makes the buffers anew when they outgrow their size, or the first time motion vectors are wanted.
  let same = h.count === count && !!buffers.instancesBuffer && h.buffer === buffers.instancesBuffer && h.previous === buffers.instancesPreviousBuffer && lastSize === buffers.instancesBufferSize && (!velocity || !!buffers.instancesPreviousBuffer);
  if (h.flags.length < count) h.flags = new Float64Array(count * 2);
  const flags = h.flags;
  const note = (i: number, m: Matrix): void => {
    if (flags[i] !== m.updateFlag) {
      flags[i] = m.updateFlag;
      same = false;
    }
  };
  if (self) note(0, mesh.getWorldMatrix());
  if (instances) for (let i = 0; i < instances.length; i++) note(self + i, instances[i]!.getWorldMatrix());
  h.count = count;
  if (same && h.settled) return true;
  h.settled = same;
  return false;
}

type Update = (this: Mesh, subMesh: SubMesh, batch: InstanceBatch, lastSize: number, ...rest: unknown[]) => void;
const meshes = Mesh.prototype as unknown as { _updateInstancedBuffers: Update & { steady?: boolean } };
const upload = meshes._updateInstancedBuffers;
if (!upload.steady) {
  const update: Update & { steady?: boolean } = function (this: Mesh, subMesh, batch, lastSize, ...rest) {
    const scene = this.getScene();
    const storage = (this as unknown as InstancedInternals)._instanceDataStorage;
    // Frozen and hand-fed batches, sorted ones and a moving origin are Babylon's to handle.
    if (storage.isFrozen || storage.manualUpdate || storage.forceMatrixUpdates || Mesh.INSTANCEDMESH_SORT_TRANSPARENT || scene.floatingOriginMode) {
      upload.call(this, subMesh, batch, lastSize, ...rest);
      return;
    }
    const skip = steady(this, subMesh, batch, lastSize, scene.needsPreviousWorldMatrices);
    storage.isFrozen = skip; // Babylon's own "draw the buffers as they are"
    try {
      upload.call(this, subMesh, batch, lastSize, ...rest);
    } finally {
      storage.isFrozen = false;
    }
    const h = held.get(batch.parent);
    if (h) {
      h.buffer = batch.parent.instancesBuffer;
      h.previous = batch.parent.instancesPreviousBuffer;
    }
  };
  update.steady = true;
  meshes._updateInstancedBuffers = update;
}
