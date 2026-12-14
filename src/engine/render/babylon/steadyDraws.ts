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
 * Draws played back without Babylon (`replayedDraws.ts`) ask the same questions here: `stillReady`, `feedInstances`, `thinVersion`.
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
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstance*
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

/** What of the scene and its camera Babylon's `_prepareDefines` reads without a dirty mark (`conditions`), as bits. */
export function readyWith(scene: Scene): number {
  const camera: Camera | null = scene.activeCamera;
  const views = camera?.outputRenderTarget;
  let bits = scene.useOrderIndependentTransparency ? 1 : 0;
  if (views && views.getViewCount() > 1) bits |= 2;
  if (scene.clipPlane) bits |= 4;
  if (scene.clipPlane2) bits |= 8;
  if (scene.clipPlane3) bits |= 16;
  if (scene.clipPlane4) bits |= 32;
  if (scene.clipPlane5) bits |= 64;
  if (scene.clipPlane6) bits |= 128;
  return bits | ((camera ? camera.mode + 1 : 0) << 8);
}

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

/** Whether `material` would draw `subMesh` with the effect it was last ready with (its textures aside). */
export function stillReady(material: PBRBaseMaterial, subMesh: SubMesh, instanced: boolean): boolean {
  const scene = material.getScene();
  const wrapper = subMesh._drawWrapper;
  const was = ready.get(wrapper);
  const defines = subMesh.materialDefines;
  return !!was && !!defines && !defines.isDirty && was.material === material && was.effect === wrapper.effect && was.conditions === conditions(material, scene, scene.getEngine(), subMesh, instanced);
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
  visibleInstances?: Record<number, readonly AbstractMesh[] | undefined> | null;
}
interface InstanceBatch {
  parent: InstanceBuffers;
  visibleInstances: (readonly AbstractMesh[] | null | undefined)[];
  renderSelf: boolean[];
}
interface InstancedInternals {
  _instanceDataStorage: { isFrozen: boolean; manualUpdate: boolean; forceMatrixUpdates?: boolean };
  _getInstanceDataStorage(): InstanceBuffers;
  _getInstancesRenderList(subMeshId: number): InstanceBatch & { mustReturn: boolean };
  instancedBuffers?: InstanceValues;
  _userInstancedBuffersStorage?: { strides: Record<string, number>; renderPasses?: Record<number, Record<string, object | null> | undefined> };
}
/** What each instance carries besides its matrix (`AbstractMesh.instancedBuffers`): a number or a vector a kind. */
type InstanceValues = Record<string, number | { toArray(into: Float32Array, at: number): unknown } | null | undefined>;
/** Frozen and hand-fed batches, sorted ones and a moving origin are Babylon's to handle. */
const byHand = (mesh: Mesh, scene: Scene): boolean => {
  const storage = (mesh as unknown as InstancedInternals)._instanceDataStorage;
  return storage.isFrozen || storage.manualUpdate || !!storage.forceMatrixUpdates || Mesh.INSTANCEDMESH_SORT_TRANSPARENT || scene.floatingOriginMode;
};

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

/** The values of one kind a pass's buffer holds, an instance after another. */
interface HeldValues {
  buffer: object;
  count: number;
  values: Float32Array;
}
/** By a mesh's buffers for a pass, then by kind. */
const heldValues = new WeakMap<object, Map<string, HeldValues>>();
const value = new Float32Array(16);

/** Whether the pass's buffers hold the values `instances` (and `self`, first) carry now; `note` makes that so. */
function sameValues(mesh: Mesh, pass: number, instances: readonly AbstractMesh[] | null | undefined, self: boolean, note: boolean): boolean {
  const internals = mesh as unknown as InstancedInternals;
  const storage = internals._userInstancedBuffersStorage;
  const own = internals.instancedBuffers;
  if (!storage || !own) return true;
  const buffers = storage.renderPasses?.[pass];
  let kinds = buffers && heldValues.get(buffers);
  if (buffers && !kinds && note) heldValues.set(buffers, (kinds = new Map()));
  let same = true;
  const first = self ? 1 : 0;
  const count = first + (instances ? instances.length : 0);
  for (const kind in own) {
    const buffer = buffers?.[kind];
    const stride = storage.strides[kind]!;
    if (!buffer || !kinds || stride > value.length) return false;
    let h = kinds.get(kind);
    if (!h || h.buffer !== buffer || h.count !== count) {
      if (!note) return false;
      same = false;
      if (!h) kinds.set(kind, (h = { buffer, count, values: new Float32Array(count * stride) }));
      h.buffer = buffer;
      h.count = count;
      if (h.values.length < count * stride) h.values = new Float32Array(count * stride * 2);
    }
    const values = h.values;
    for (let i = 0; i < count; i++) {
      const v = (i < first ? own : (instances![i - first] as unknown as InstancedInternals).instancedBuffers!)[kind] ?? 0;
      if (typeof v === "number") value[0] = v;
      else if (v.toArray) v.toArray(value, 0);
      else return false;
      for (let j = typeof v === "number" ? 1 : stride, at = i * stride; j-- > 0; )
        if (values[at + j] !== value[j]) {
          if (!note) return false;
          values[at + j] = value[j]!;
          same = false;
        }
    }
  }
  return same;
}

/** Whether a pass's buffers hold the matrices of `instances`, last frame's included. */
function sameMatrices(h: Held, instances: readonly AbstractMesh[]): boolean {
  if (!h.settled) return false;
  for (let i = 0; i < instances.length; i++) if (h.flags[i] !== instances[i]!.getWorldMatrix().updateFlag) return false;
  return true;
}

/**
 * Bring the buffers of the current pass up to date with the instances `mesh` draws in it, without drawing. False when a
 * draw recorded from those buffers would no longer do: another number of instances, or buffers made anew. Only for a
 * source that doesn't draw itself.
 */
export function feedInstances(mesh: Mesh, subMesh: SubMesh): boolean {
  const scene = mesh.getScene();
  const internals = mesh as unknown as InstancedInternals;
  if (mesh.isVisible || byHand(mesh, scene)) return false;
  const buffers = internals._getInstanceDataStorage();
  const h = held.get(buffers);
  const instances = buffers.visibleInstances?.[scene.getRenderId()];
  if (!h || !instances || instances.length !== h.count || !h.buffer || h.buffer !== buffers.instancesBuffer || h.previous !== buffers.instancesPreviousBuffer) return false;
  const engine = scene.getEngine();
  if (scene.needsPreviousWorldMatrices && !h.previous) return false;
  if (sameMatrices(h, instances) && sameValues(mesh, engine.currentRenderPassId, instances, false, false)) return true;
  const batch = internals._getInstancesRenderList(subMesh._id);
  if (batch.mustReturn || batch.visibleInstances[subMesh._id] !== instances || batch.renderSelf[subMesh._id]) return false;
  meshes._updateInstancedBuffers.call(mesh, subMesh, batch, buffers.instancesBufferSize, engine);
  return h.buffer === buffers.instancesBuffer && h.previous === buffers.instancesPreviousBuffer;
}

type Update = (this: Mesh, subMesh: SubMesh, batch: InstanceBatch, lastSize: number, ...rest: unknown[]) => void;
const meshes = Mesh.prototype as unknown as { _updateInstancedBuffers: Update & { steady?: boolean } };
const upload = meshes._updateInstancedBuffers;
if (!upload.steady) {
  const update: Update & { steady?: boolean } = function (this: Mesh, subMesh, batch, lastSize, ...rest) {
    const scene = this.getScene();
    const storage = (this as unknown as InstancedInternals)._instanceDataStorage;
    if (byHand(this, scene)) {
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

type Process = (this: Mesh, instances: readonly AbstractMesh[] | null | undefined, self: boolean) => void;
const valued = Mesh.prototype as unknown as { _processInstancedBuffers: Process & { steady?: boolean } };
const uploadValues = valued._processInstancedBuffers;
if (!uploadValues.steady) {
  const process: Process & { steady?: boolean } = function (this: Mesh, instances, self) {
    const engine = this.getScene().getEngine();
    // Only WebGPU has buffers for each pass; elsewhere another pass may have written them since.
    if (!engine.isWebGPU) uploadValues.call(this, instances, self);
    else if (!sameValues(this, engine.currentRenderPassId, instances, self, false)) {
      uploadValues.call(this, instances, self);
      sameValues(this, engine.currentRenderPassId, instances, self, true);
    }
  };
  process.steady = true;
  valued._processInstancedBuffers = process;
}

// --- thin instances -------------------------------------------------------------------------------------------------

const thin = new WeakMap<object, number>();

/**
 * Grows each time a draw of `mesh`'s thin instances does more than read their buffers: with motion vectors on, Babylon
 * copies the matrices over the previous ones after the draw, unless it was given the previous ones.
 */
export function thinVersion(mesh: Mesh): number {
  if (!mesh.getScene().needsPreviousWorldMatrices || (mesh as unknown as { _thinInstanceDataStorage: { previousMatrixData?: unknown } })._thinInstanceDataStorage.previousMatrixData) return 0;
  return thin.get(mesh) ?? 0;
}

const thinMeshes = Mesh.prototype as unknown as Record<string, ((this: object, ...args: unknown[]) => unknown) & { counted?: boolean }>;
for (const name of ["thinInstanceSetBuffer", "thinInstanceBufferUpdated", "thinInstancePartialBufferUpdate"]) {
  const change = thinMeshes[name]!;
  if (change.counted) continue;
  const counted: typeof change = function (this: object, ...args: unknown[]) {
    thin.set(this, (thin.get(this) ?? 0) + 1);
    return change.apply(this, args);
  };
  counted.counted = true;
  thinMeshes[name] = counted;
}
