//! Stage 5, the passes (ADR 0827; `architecture.md` sections 3.2 and 8, `api-and-models.md` sections 5.5 and 6,
//! `proof-layouts.md` sections 2.7 and 6): what the core draws. In the proof that is the main light's shadow
//! cascades, from the cascade passes' ranges and the caster geometry, through [`render_device::Device`].
//!
//! In a frame: [`reserve`] grows the pass's command and upload scratch; [`run`] turns the plan into the passes to
//! draw (no device call); [`execute`] draws them.
//!
//! Until the crates that own them exist (`render-assets`, `render-shader`: later stages), the entry points for the
//! geometry and textures the passes draw with, and for their shaders and pipelines, are here too.
//!
//! **Stub (proof task P1).** Task P7b fills this folder. The signatures below are what `frame.rs` and `render-wasm`
//! call; they stay as they are.

use render_abi::Status;
use render_device::Device;

use crate::{Capacities, FrameContext};

/// The passes' own state: device ids, pipelines by key, the caster geometry, the command scratch.
#[derive(Debug, Default)]
pub struct PassesState {}

/// What [`run`] publishes. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct PassesOut {}

/// Grows the command and upload scratch to `capacities`. The only place the passes allocate in a frame.
pub fn reserve(_state: &mut PassesState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Decides this frame's passes from the plan. Allocates nothing and calls no device.
pub fn run(_state: &mut PassesState, _frame: &mut FrameContext) {}

/// Draws this frame's passes on `device` (`execute`, class A2). The seam's entry (`execute_seam`) is
/// `render-wasm`'s `seam.rs`, which calls into this folder.
pub fn execute<D: Device>(
    _state: &mut PassesState,
    _frame: &mut FrameContext,
    _device: &mut D,
) -> Status {
    Status::NotImplemented
}

/// `asset_declare` (class A1): declares a mesh or a texture from the descriptor at `desc`. Returns its handle, 0
/// when refused.
pub fn asset_declare(_state: &mut PassesState, _kind: u32, _desc: *const u8) -> u32 {
    0
}

/// `mesh_alloc` (class A1): room for a mesh's vertex and index bytes in the given vertex layout. Returns where the
/// decoder writes them, or null.
pub fn mesh_alloc(
    _state: &mut PassesState,
    _vertex_bytes: u32,
    _index_bytes: u32,
    _layout: u32,
) -> *mut u8 {
    core::ptr::null_mut()
}

/// `mesh_commit` (class A2): uploads `mesh`'s bytes.
pub fn mesh_commit<D: Device>(_state: &mut PassesState, _device: &mut D, _mesh: u32) {}

/// `texture_alloc` (class A2): a texture of the given size, format and mip count. Returns its handle, 0 when
/// refused.
pub fn texture_alloc<D: Device>(
    _state: &mut PassesState,
    _device: &mut D,
    _size: [u32; 3],
    _format: u32,
    _mips: u32,
) -> u32 {
    0
}

/// `texture_write` (class A2): `data` into mip `mip` of `texture`.
pub fn texture_write<D: Device>(
    _state: &mut PassesState,
    _device: &mut D,
    _texture: u32,
    _mip: u32,
    _data: &[u8],
) {
}

/// `shader_register` (class A1): one WGSL module, by name. Returns the shader's handle, 0 when refused.
pub fn shader_register(_state: &mut PassesState, _name: &[u8], _source: &[u8]) -> u32 {
    0
}

/// `shader_layout` (class A0): `shader`'s uniform name to offset table into `out`. Returns the bytes written.
pub fn shader_layout(_state: &mut PassesState, _shader: u32, _out: &mut [u8]) -> u32 {
    0
}

/// `pipeline_request` (class A1): asks for the `count` pipeline keys at `keys` (the warm-up set).
pub fn pipeline_request(_state: &mut PassesState, _keys: *const u8, _count: u32) {}

/// `pipeline_stats` (class A0): the address of three `u32` counters, pipelines pending, done and failed, or null.
pub fn pipeline_stats(_state: &mut PassesState) -> *const u32 {
    core::ptr::null()
}
