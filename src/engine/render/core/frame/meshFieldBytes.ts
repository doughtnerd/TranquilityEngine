/**
 * @internal How a mesh's own distance field reaches the core (CM4 task D8c1): its block of bytes, and the call that
 * takes it. `distanceFieldRows.ts` says which mesh is sent and when.
 */
import type { MeshField } from "../../../models/distanceField/format";
import { MESH_FIELD, STATUS_MEMORY_REFUSED } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { HostBuffers } from "../HostBuffers";

/** The bytes before the voxels: the record, then the matrix from the mesh's space to its field's (all zero: they are one). */
const HEAD = MESH_FIELD.stride + 64;

/** Where a mesh's voxels go. */
export interface MeshFieldBytes {
  /** Moves when the core has none of the voxels any more: all are sent again. */
  readonly lost: number;
  /** A mesh's field ({@link meshFieldBlock}); false: there is no room for it now, so it is offered again the next frame. */
  send(block: Uint8Array): boolean;
}

/** The record {@link MESH_FIELD} of mesh row `mesh`, the matrix, and the voxels: what `mesh_field` takes. */
export function meshFieldBlock(mesh: number, field: MeshField, unpose: Float64Array | null): Uint8Array {
  const block = new Uint8Array(HEAD + field.voxels.length + field.mip.length), at = new DataView(block.buffer), { fields } = MESH_FIELD;
  at.setUint16(0, MESH_FIELD.opcode, true);
  at.setUint16(2, MESH_FIELD.version, true);
  at.setUint32(fields.mesh.offset, mesh, true);
  for (let k = 0; k < 3; k++) {
    at.setFloat32(fields.min.offset + k * 4, field.min[k]!, true);
    at.setUint16(fields.dims.offset + k * 2, field.dims[k]!, true);
  }
  at.setFloat32(fields.voxel.offset, field.voxel, true);
  at.setUint16(fields.flags.offset, field.flags, true);
  if (unpose !== null) for (let k = 0; k < 16; k++) at.setFloat32(MESH_FIELD.stride + k * 4, unpose[k]!, true);
  block.set(field.voxels, HEAD);
  block.set(field.mip, HEAD + field.voxels.length);
  return block;
}

/** The core's `mesh_field` export (`render-wasm/src/exports/distance_field.rs`), of a core on the page. */
export class CoreMeshFields implements MeshFieldBytes {
  readonly lost = 0;

  constructor(private readonly host: CoreHost) {}

  send(block: Uint8Array): boolean {
    const call = (this.host.memory.call as unknown as { mesh_field?(ptr: number, length: number): number }).mesh_field;
    const buffers = coreBuffers(this.host);
    if (call === undefined || !(buffers instanceof HostBuffers)) return true; // (a module that takes none)
    const at = buffers.staged(block);
    // (what it refuses for another reason than its memory it would refuse again)
    return at !== 0 && call(at, block.length) >>> 0 !== STATUS_MEMORY_REFUSED;
  }
}
