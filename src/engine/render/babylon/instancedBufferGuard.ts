/**
 * Babylon 9.32's per-instance attributes of instanced meshes (`Mesh.registerInstancedBuffer`: the lightmap placement,
 * ADR 0690 §7, and the LOD crossfade, ADR 0542) keep, on WebGPU, one GPU buffer per render pass (the main pass, the
 * shadow maps, the prepass…). When more instances need a bigger array, `_processInstancedBuffers` replaces the array
 * and only the *current* pass's buffer; every other pass then writes the bigger array into its old, smaller buffer each
 * frame (WebGPU: "Write range … does not fit in [Buffer …]", and its instances past the old end draw stale values).
 *
 * This drops the current pass's buffer before Babylon fills it whenever it's smaller than the array, so Babylon makes
 * it again at the array's size. Imported for its effect by the modules that register instanced buffers.
 *
 * Not public API (ADR 0010).
 */
import type { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.prototype._processInstancedBuffers

/** The Babylon 9.32 internals the guard reads (`Mesh._userInstancedBuffersStorage`, per-pass on WebGPU). */
interface InstancedStorage {
  data: Record<string, Float32Array>;
  renderPasses?: Record<number, Record<string, VertexBuffer | null>>;
}
interface GuardedMesh {
  _userInstancedBuffersStorage?: InstancedStorage;
  _instanceDataStorage: { useMonoDataStorageRenderPass: boolean; engine: { currentRenderPassId: number } };
}

type Process = (this: Mesh, ...args: unknown[]) => void;
const proto = Mesh.prototype as unknown as { _processInstancedBuffers: Process & { guarded?: boolean } };
const original = proto._processInstancedBuffers;
if (original && !original.guarded) {
  const guarded: Process & { guarded?: boolean } = function (this: Mesh, ...args: unknown[]) {
    const m = this as unknown as GuardedMesh;
    const storage = m._userInstancedBuffersStorage;
    if (storage && !m._instanceDataStorage.useMonoDataStorageRenderPass) {
      const pass = storage.renderPasses?.[m._instanceDataStorage.engine.currentRenderPassId];
      if (pass) {
        for (const kind in pass) {
          const vb = pass[kind];
          const capacity = vb?.getBuffer()?.capacity ?? 0;
          if (vb && capacity < (storage.data[kind]?.byteLength ?? 0)) {
            vb.dispose();
            pass[kind] = null;
          }
        }
      }
    }
    original.apply(this, args);
  };
  guarded.guarded = true;
  proto._processInstancedBuffers = guarded;
}
