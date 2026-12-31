//! The meshes' own distance fields through the boundary (CM4, task D8c1): the host hands a mesh's voxels once, and the
//! global distance field's merge writes them to its atlas when an instance of the mesh is near enough
//! (`render_core::passes::distance_field`). The host's caller is `src/engine/render/core/frame/distanceFieldRows.ts`.
//!
//! **No device is needed**, and a device replaced asks for nothing: the core keeps a copy. A mesh row freed takes its
//! field with it.

use render_abi::{MeshField, Status, WireRecord};
use render_core::passes::distance_field::with_field;

use crate::{bytes, with};

/// The bytes of the matrix after the record.
const MATRIX: usize = 64;

/// `mesh_field(ptr, len) -> status` (A1; may grow memory, needs no device): takes in the field of the mesh the record
/// names, from the `len` bytes at `ptr`: a `MeshField` record (its header first), sixteen `f32` (the matrix from the
/// space the mesh is drawn in to its field's, columns first; all zero: they are one), then the voxels and their mip.
/// One with an empty side takes the mesh's field away. `STATUS_BAD_ARGUMENT` for bytes that are no such block or a
/// mesh that is none, `STATUS_MEMORY_REFUSED` when there is no room for the copy: the host offers it again.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_field(ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let block = unsafe { bytes(ptr, len) };
    let stride = MeshField::DESC.stride as usize;
    let Some((head, voxels)) = block.split_at_checked(stride + MATRIX) else {
        return Status::BadArgument.code();
    };
    let Ok(record) = MeshField::decode(&head[..stride]) else {
        return Status::BadArgument.code();
    };
    let word = |i: usize| core::array::from_fn(|k| head[stride + i * 4 + k]);
    let unpose: [f32; 16] = core::array::from_fn(|i| f32::from_le_bytes(word(i)));
    let unpose = Some(&unpose).filter(|m| m.iter().any(|&value| value != 0.0));
    with(Status::NotInitialised, |i| {
        with_field(&mut i.core, |field| field.send_mesh_field(&record, voxels, unpose))
    })
    .code()
}
