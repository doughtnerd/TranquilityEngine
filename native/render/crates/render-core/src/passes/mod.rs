//! Stage 5, the passes (ADR 0827; `architecture.md` sections 3.2 and 8, `api-and-models.md` sections 5.5 and 6,
//! `proof-layouts.md` sections 2.7 and 6): what the core draws. In the proof that is the main light's shadow
//! cascades, from the cascade passes' ranges and the caster geometry, through [`render_device::Device`].
//!
//! In a frame: [`reserve`] grows the pass's command and upload scratch; [`run`] turns the plan into the passes to
//! draw (no device call); the host then has them drawn at the two seams of its own frame ([`execute_seam`], ruling
//! R49), before and after its own shadow pass. [`execute`], the whole frame's draw, has nothing of its own in the
//! proof: it moves the pipelines along.
//!
//! **Not ready is not an error.** A seam answers [`Status::NotReady`] when something a draw of the frame needs is
//! not there yet, and then no seam of that frame draws anything ([`cascades`]). The host draws the frame's cascades
//! itself and asks again next frame.
//!
//! Until the crates that own them exist (`render-assets`, `render-shader`: later stages), the entry points for the
//! geometry and textures the passes draw with, and for their shaders and pipelines, are here too:
//! - [`mesh_alloc`] and [`mesh_commit`]: a mesh row's vertex and index bytes to the device ([`geometry`]);
//! - [`shader_register`]: another text for the caster shader ([`shader`]);
//! - [`pipeline_request`] and [`pipeline_stats`]: the pipelines to have made before a frame needs them, and how
//!   many are pending, made and failed.
//!
//! A cutout's alpha texture is not allocated here in the proof: it is the host's own texture, imported into the slot
//! its material row's `alpha_slot` names (layout revision 6), as the cascade map is; [`texture_release`] ends a
//! slot's hold on one (task B20). [`texture_alloc`] and [`texture_write`] stay refused.

mod cascades;
mod geometry;
mod shader;

use render_abi::Status;
use render_device::Device;

use crate::{Capacities, FrameContext};

/// The passes' own state: device ids, pipelines by key, the caster geometry, the command scratch.
#[derive(Debug, Default)]
pub struct PassesState {
    geometry: geometry::Geometry,
    source: shader::Source,
    cascades: cascades::Cascades,
}

/// What [`run`] publishes. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct PassesOut {
    /// The draws the frame's cascade passes make when the core draws them, both seams together.
    pub draws: u32,
    /// The triangles of those draws, every instance counted.
    pub triangles: u32,
}

/// Grows the command and upload scratch to `capacities`. The only place the passes allocate in a frame.
pub fn reserve(state: &mut PassesState, capacities: &Capacities) -> Status {
    state.cascades.reserve(capacities)
}

/// Decides this frame's passes from the plan. Allocates nothing and calls no device. Timed in the summary's
/// `pass_us`; the draws and triangles it counts are the summary's `draw_calls` and `triangles`.
pub fn run(state: &mut PassesState, frame: &mut FrameContext) {
    let started = frame.now_micros();
    let (draws, triangles) = state.cascades.plan(frame);
    frame.passes = PassesOut { draws, triangles };
    frame.summary.draw_calls = draws;
    frame.summary.triangles = triangles;
    let micros = frame.now_micros().saturating_sub(started);
    frame.summary.pass_us = u32::try_from(micros).unwrap_or(u32::MAX);
}

/// Draws this frame's passes on `device` (`execute`, class A2). The proof's passes are all drawn at the seams
/// ([`execute_seam`]); what is left for the frame's own call is to move the pipelines along.
pub fn execute<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
) -> Status {
    let PassesState {
        geometry,
        source,
        cascades,
    } = state;
    match cascades.service(frame, geometry, source, device) {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

/// Draws the passes of seam `seam` (`render_abi`'s `seam`; ruling R49) on `device`: the cascade passes whose
/// `which` is all or still before the host's own shadow pass, each layer cleared first, and the moving ones after
/// it, over what the layers hold. The passes of a layer in `leave` (bit `n`: layer `n`; ruling R59) are neither
/// cleared nor drawn: the host draws that layer whole.
///
/// [`Status::NotReady`]: something a draw of the frame needs is not there yet, and nothing was drawn, in this seam
/// or the frame's other one. [`Status::BadArgument`]: no such seam. [`Status::Device`]: the device refused a call.
pub fn execute_seam<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
    seam: u32,
    leave: u32,
) -> Status {
    let PassesState {
        geometry,
        source,
        cascades,
    } = state;
    if cascades.service(frame, geometry, source, device).is_err() {
        return Status::Device;
    }
    cascades.seam(frame, geometry, device, seam, leave)
}

/// `execute_group(GROUP_DEPTH)` (class A2; layout revision 7, rulings R59 to R63): the depth group's pass rows (today
/// the main light's cascade passes, kind 2) but those `leave` leaves, in row order, into one command buffer,
/// submitted before this returns; `done` gets each row encoded. A chain the core can't encode is decided before
/// anything is encoded and left to the host whole ([`cascades::Cascades::group`]). Returns the status and the rows
/// `leave` left.
pub fn execute_group<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
    leave: &[u32],
    done: &mut [u32],
) -> (Status, u32) {
    let PassesState {
        geometry,
        source,
        cascades,
    } = state;
    if cascades.service(frame, geometry, source, device).is_err() {
        done.fill(0);
        return (Status::Device, 0);
    }
    cascades.group(frame, geometry, device, leave, done)
}

/// `asset_declare` (class A1): declares a mesh or a texture from the descriptor at `desc`. Returns its handle, 0
/// when refused. Not in the proof: a mesh is its row, and a texture is imported.
pub fn asset_declare(_state: &mut PassesState, _kind: u32, _desc: *const u8) -> u32 {
    0
}

/// `mesh_alloc` (class A1): room for the vertex and index bytes of mesh row `mesh` (its handle) in vertex layout
/// `layout` (`render_abi`'s `mesh_vertex_layout`). Returns where the host writes them, the vertex bytes first and
/// the index bytes from the next 4-byte boundary, or null when refused ([`geometry`]).
pub fn mesh_alloc(
    state: &mut PassesState,
    mesh: u32,
    vertex_bytes: u32,
    index_bytes: u32,
    layout: u32,
) -> *mut u8 {
    state
        .geometry
        .alloc(mesh, vertex_bytes, index_bytes, layout)
}

/// `mesh_commit` (class A2): uploads `mesh`'s bytes and gives their room back. Until then, and after a refusal
/// here, a frame that draws the mesh is not ready.
pub fn mesh_commit<D: Device>(state: &mut PassesState, device: &mut D, mesh: u32) {
    state.geometry.commit(device, mesh);
}

/// `seam_texture_release`'s body (class A2; layout revision 6, task B20), and what an import over a slot does first:
/// ends `device`'s hold on the texture import slot `slot` holds, and destroys what the passes made of it (a cutout
/// material's bind group and view, a map layer's view) now, so a slot that takes another texture is never drawn
/// with the one before. The texture is its maker's: the device drops only its own entry, and the texture's id is
/// dead from here (ids carry a generation, so it never names a later import). An empty slot, or one past the
/// device's slots, is left as it is. The capacity and the device are the caller's to check.
pub fn texture_release<D: Device>(state: &mut PassesState, device: &mut D, slot: u32) {
    if let Some(texture) = device.texture_imported(slot) {
        state.cascades.texture_released(device, texture);
        device.texture_destroy(texture);
    }
}

/// `texture_alloc` (class A2): a texture of the given size, format and mip count. Returns its handle, 0 when
/// refused. Not in the proof.
pub fn texture_alloc<D: Device>(
    _state: &mut PassesState,
    _device: &mut D,
    _size: [u32; 3],
    _format: u32,
    _mips: u32,
) -> u32 {
    0
}

/// `texture_write` (class A2): `data` into mip `mip` of `texture`. Not in the proof.
pub fn texture_write<D: Device>(
    _state: &mut PassesState,
    _device: &mut D,
    _texture: u32,
    _mip: u32,
    _data: &[u8],
) {
}

/// `shader_register` (class A1): one WGSL module, by name. The proof has one, `caster`, whose text this replaces
/// from the next pipeline on (every pipeline made of the text before is made again). Returns the shader's handle,
/// 1, or 0 when refused: another name, text that is not UTF-8, or conditional lines that do not pair.
pub fn shader_register(state: &mut PassesState, name: &[u8], source: &[u8]) -> u32 {
    if name != shader::CASTER_NAME {
        return 0;
    }
    u32::from(state.source.register(source))
}

/// `shader_layout` (class A0): `shader`'s uniform name to offset table into `out`. Returns the bytes written. Not
/// in the proof: the caster shader's uniforms are `render_abi`'s `gpu` structs.
pub fn shader_layout(_state: &mut PassesState, _shader: u32, _out: &mut [u8]) -> u32 {
    0
}

/// `pipeline_request` (class A1): asks for the pipeline keys in `keys` (the warm-up set), each four bytes, a
/// little-endian `u32` of `render_abi`'s `caster_key` bits. The device is asked at the next `execute` or
/// `execute_seam`. A key that no draw can have is left out.
pub fn pipeline_request(state: &mut PassesState, keys: &[u8]) {
    for key in keys.as_chunks::<4>().0 {
        state.cascades.want(u32::from_le_bytes(*key));
    }
}

/// `pipeline_stats` (class A0): the address of three `u32` counters, pipelines pending, done and failed, as the
/// last `execute` or `execute_seam` found them.
pub fn pipeline_stats(state: &mut PassesState) -> *const u32 {
    state.cascades.stats().as_ptr()
}
