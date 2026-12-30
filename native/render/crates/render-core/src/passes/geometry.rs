//! The geometry the passes draw with (`api-and-models.md` section 5.3, `mesh_alloc`, `mesh_commit` and, task D24,
//! `mesh_free`): for a mesh row, the vertex and index bytes the host decoded, then the device's buffers, taken from
//! the core's mesh arena.
//!
//! **The calls.** `mesh_alloc(mesh, vertex_bytes, index_bytes, layout)` makes room in the module's memory and
//! returns where it is: the vertex bytes first, then the index bytes from the next 4-byte boundary, so the host can
//! lay a `Float32Array` on the one and a `Uint16Array` or `Uint32Array` on the other. `mesh_commit(mesh)` puts the
//! bytes on the device and gives the room back: the core keeps no copy. A mesh is drawn from the commit on.
//! `mesh_free(mesh)` gives its buffers back to the arena when the host frees the mesh row.
//!
//! # The bytes at the boundary (what the host writes, and what the worker carries: task D24, read by W12a)
//!
//! - **`layout`**, one 32-bit word: its low 16 bits are the `mesh_vertex_layout` (`render_abi`: position, then normal,
//!   UV and colour as the layout names them, interleaved, 32-bit floats: 12 to 48 bytes a vertex), bits 16 to 23 the
//!   `mesh_streams` bits of the streams that follow the interleaved vertices, and (task D14) **bits 24 to 31 the
//!   mesh's morph targets** (1 to 255 with `MORPHS`, 0 without: a word that says otherwise is refused). The streams a
//!   draw binds as vertex buffers (`kinds::streams::VERTEX_BUFFERS`: `TANGENT` f32×4, 16 bytes a vertex; `UV2` f32×2,
//!   8; `COLOR` f32×4, 16, linear rgba, for a mesh whose layout holds no colour) get a buffer each; the streams the
//!   skin kernel reads as storage (task D14: `JOINTS`, with `JOINTS_8` for eight influences: the joints as 16-bit
//!   pairs, two a word, then a 32-bit float a weight, 24 or 48 bytes a vertex; `MORPHS`: six floats a vertex a target,
//!   a position delta then a normal delta, target after target) go to the skin's sources (`skin/sources.rs`) with
//!   the mesh's positions, normals and tangents. Any other bit is refused.
//! - **`vertex_bytes`**: the interleaved vertices (`vertex_count × stride`), then each stream the bits name, **in
//!   bit order**, `vertex_count` entries each (the morphs `vertex_count` a target), back to back. Every stride is a
//!   multiple of 4, so each stream starts on 4 bytes. `vertex_bytes` must be a whole number of (stride + the streams'
//!   bytes) vertices.
//! - **`index_bytes`**: the indices, 16 or 32 bits as the mesh row's `index_format` says (a whole number of 16-bit
//!   values either way), from the first 4-byte boundary at or after `vertex_bytes`.
//!
//! The host's writer of these bytes is `src/engine/render/core/frame/meshBytes.ts` (`meshLayoutWord`, `fillMesh`).
//!
//! # The arena (task D24)
//!
//! A committed mesh has **a buffer a part**: its interleaved vertices (bound whole at slot 0), its indices, and one
//! for each stream it has (bound at the stream's slot: [`Mesh::streams`], `kinds::streams::At`). Every pass binds a
//! mesh's vertex and index buffers whole (`Mesh::vertex` and `Mesh::index` are buffers, not byte ranges:
//! `passes/scene.rs`, `caster_draws.rs`, `cascades.rs`), so a part starts its own buffer; what the arena pools is the
//! **buffers**. A mesh given back (`mesh_free`, [`Geometry::free`], or the row allocated again for another handle)
//! returns each of its buffers to the arena's **free list** of that part, and the next commit of that part takes the
//! smallest free buffer that holds its bytes with at most a quarter to spare ([`fits`]) instead of asking the device:
//! rows and bytes are freed and reused. A part no free buffer fits is made at its own size, so a scene that never
//! frees is exactly as it was. The free lists hold at most [`POOL_BYTES_MOST`] bytes; a buffer given back past that
//! is destroyed. A buffer reused is written from byte 0 (a queue write is ordered after the work submitted before
//! it, so a frame in flight still reads what it was given), and a draw reads only the mesh's own counts of it.
//! Unreal and Unity also keep a vertex and an index buffer a static mesh and pool the allocations, as this does
//! (from memory, not re-read: no source in this repository's docs confirms it).
//!
//! **A row used again.** The entry is the mesh row's, and remembers the handle it was filled for: a batch that
//! names the row under another handle (the row was freed and given out again) finds no geometry until the host
//! allocates and commits for the new handle. The buffers of the handle before go back to the arena at that commit.
//!
//! **A new device.** Every buffer is the device's that made it. When a commit or a seam is handed another device
//! ([`Geometry::attach`]) each mesh is as it was before its commit, without its bytes, and the arena is empty: the host
//! allocates and commits its meshes again, as it did for the first device.
//!
//! **A commit with no device** ([`Geometry::unstage`], task C8b): the bytes are given back, not kept for a device
//! that may never come. The queries have taken their copy by then (`mesh_commit` copies a mesh marked for picking
//! first), and no caller counts on staged bytes: the cascades' upload commits only once the core has its device, and
//! after a lost device it allocates and commits every mesh again for the next (`babylon/casterGeometry.ts`). A
//! commit with a device after that finds nothing to send, as for a mesh never allocated.
//!
//! **A commit the device refuses** (Q3: a buffer past its `maxBufferSize`) is said once by name on the error ring and
//! answered to the host. **Two kinds, by the device's error** (task FX28, Q27): what it was asked cannot be had of it
//! ([`for_good`]: a size past its limit), and no later commit would get another answer, so the bytes' room is given
//! back and the entry keeps the answer alone ([`Geometry::refused_for_good`]) until the host allocates the mesh again,
//! which it does for another device, or frees it; or it has no room for it now, and the bytes stay staged for the
//! host's next commit, without allocating, until a device takes them or the mesh is freed or allocated again.
//!
//! **A commit the device refuses later** (task Q34). A browser answers a buffer it has no memory for as if it had made
//! it, and says so a frame or more later, to the memory scope it was made in ([`Device::scope_open`]). So the buffers
//! a commit has made anew are made in one scope a mesh, and [`Geometry::answers`] reads what the device said, once a
//! frame, before any pass:
//! - **the first try is taken as made** until the answer: the bytes are written and let go, and the mesh is drawn, so
//!   a mesh the device has room for is drawn in the frame it always was, and a scene's bytes are not held twice. In a
//!   browser that then answers no, the frames until its answer (one to three) had an object of no memory in them and
//!   were dropped by it whole, as before this seam; none after is;
//! - **refused**: the mesh is named once with its bytes and drawn no more, its new buffers are destroyed (never pooled)
//!   and, its bytes being gone, the host is told to hand it over again ([`Geometry::lost`]);
//! - **every later try** (the mesh handed over again) is held back: the bytes stay staged and nothing is written or
//!   drawn until the device has said yes; on a no they are still there, and the host's next commit is the next try, as
//!   after a refusal at the call. That ends when the device has the room, or with the mesh.
//!
//! A buffer reused from the arena is in no scope: the device has said yes to it (one it has not answered for yet is
//! destroyed when it is given back, not pooled). With too many scopes waiting (`render_device::scopes::SCOPES`) a mesh
//! is made without one, and taken as made. A scope is its device's: another device drops them all.

use alloc::vec::Vec;

use render_abi::tables::{mesh_stream_bytes, mesh_streams, mesh_vertex_layout};
use render_device::{
    buffer_usage, BufferDesc, BufferId, Device, DeviceError, ScopeAnswer, ScopeId,
};

use super::kinds::streams::{self, At, MESH_STREAMS};
use crate::gpu::LabelText;
use crate::skin::layout::NONE;
use crate::skin::sources::{Bound, Pieces, Shape, Source, Sources};
use crate::refused::Refused;
use crate::results::Results;
use crate::scene::handles::index_of;

/// The buffers a mesh row has at most: its vertices, its indices, and one a stream (the parts, in this order).
const BUFFERS: usize = 2 + MESH_STREAMS;
/// Bytes the arena's free lists hold at most; a buffer given back past it is destroyed.
pub const POOL_BYTES_MOST: u64 = 64 << 20;

/// Whether a free buffer of `size` bytes takes a part of `bytes`: it holds them, with at most a quarter of them to
/// spare (so a buffer reused is never more than a quarter larger than a buffer made for the part would be).
pub const fn fits(size: u64, bytes: u64) -> bool {
    size >= bytes && size - bytes <= bytes / 4
}

/// Whether a device that answered `error` to a buffer would answer it again however often it is asked: what was asked
/// is not one it can make. The others pass: memory comes back, and a lost device is replaced.
const fn for_good(error: DeviceError) -> bool {
    matches!(
        error,
        DeviceError::BadDescriptor | DeviceError::Unsupported | DeviceError::NotImplemented
    )
}

/// Part `part`'s label and usage (the vertices, the indices, then each stream of `streams::MESH`).
fn part_of(part: usize) -> (&'static str, u32) {
    match part {
        0 => ("cascades/casters/vertices", buffer_usage::VERTEX),
        1 => ("cascades/casters/indices", buffer_usage::INDEX),
        _ => (streams::MESH[part - 2].label, buffer_usage::VERTEX),
    }
}

/// A buffer of the arena: its id and size (null: none).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Held {
    buffer: BufferId,
    size: u64,
}

/// What a row's parts are in: their buffers (the vertices, the indices, each stream; null: none), and which of them
/// wait for the device's word.
#[derive(Clone, Copy, Debug, Default)]
struct Buffers {
    held: [Held; BUFFERS],
    /// The memory scope of the ones made anew; null: the device has answered, or there was none to ask.
    scope: ScopeId,
    /// Bit `n`: part `n` was made in `scope`.
    fresh: u8,
}

impl Buffers {
    fn is_none(&self) -> bool {
        self.held[0].buffer.is_null()
    }
}

/// The arena's free lists: buffers given back, by part, for the next commit to take.
#[derive(Debug, Default)]
struct Arena {
    free: [Vec<Held>; BUFFERS],
    /// The bytes `free` holds.
    pooled: u64,
}

impl Arena {
    /// The smallest free buffer of part `part` that [`fits`] `bytes` bytes.
    fn reuse(&mut self, part: usize, bytes: u64) -> Option<Held> {
        let list = &mut self.free[part];
        let mut best: Option<usize> = None;
        for (at, held) in list.iter().enumerate() {
            if fits(held.size, bytes) && best.is_none_or(|b| held.size < list[b].size) {
                best = Some(at);
            }
        }
        let held = list.swap_remove(best?);
        self.pooled -= held.size;
        Some(held)
    }

    /// A buffer for each part of `sizes` that has bytes: a free one ([`Self::reuse`]), else a new one of its size, the
    /// new ones in one memory scope. A refusal gives every buffer back and says the part.
    fn take<D: Device>(
        &mut self,
        device: &mut D,
        sizes: [u64; BUFFERS],
    ) -> Result<Buffers, (usize, DeviceError, Option<&'static str>)> {
        let mut made = Buffers::default();
        let mut scoped = false;
        let mut taken = Ok(());
        for (part, &bytes) in sizes.iter().enumerate() {
            if bytes == 0 {
                continue;
            }
            if let Some(held) = self.reuse(part, bytes) {
                made.held[part] = held;
                continue;
            }
            if !scoped {
                scoped = true;
                // (refused: too many wait, and these are made without one; or the device is lost, and says so again)
                made.scope = device.scope_open().unwrap_or_default();
            }
            let (label, usage) = part_of(part);
            match device.buffer_create(&BufferDesc {
                label,
                size: bytes,
                usage: usage | buffer_usage::COPY_DST,
            }) {
                Ok(buffer) => {
                    made.held[part] = Held {
                        buffer,
                        size: bytes,
                    };
                    made.fresh |= 1 << part;
                }
                Err(error) => {
                    // the rule first: giving the buffers back asks more of the device
                    taken = Err((part, error, device.refusal()));
                    break;
                }
            }
        }
        if !made.scope.is_null() {
            device.scope_close();
        }
        if let Err(refused) = taken {
            self.give_all(device, made);
            return Err(refused);
        }
        Ok(made)
    }

    /// `held` given back: kept for a later commit of its part, or destroyed past [`POOL_BYTES_MOST`] (or when the
    /// list has no room).
    fn give<D: Device>(&mut self, device: &mut D, part: usize, held: Held) {
        if held.buffer.is_null() {
            return;
        }
        let list = &mut self.free[part];
        if self.pooled + held.size > POOL_BYTES_MOST || list.try_reserve(1).is_err() {
            device.buffer_destroy(held.buffer);
            return;
        }
        list.push(held);
        self.pooled += held.size;
    }

    /// Every buffer of `buffers` given back; those the device has not said it had memory for are destroyed.
    fn give_all<D: Device>(&mut self, device: &mut D, buffers: Buffers) {
        let sure = buffers.scope.is_null() || device.scope_take(buffers.scope) == ScopeAnswer::Made;
        if !sure {
            device.scope_forget(buffers.scope);
        }
        for (part, held) in buffers.held.into_iter().enumerate() {
            if sure || buffers.fresh & (1 << part) == 0 {
                self.give(device, part, held);
            } else {
                device.buffer_destroy(held.buffer);
            }
        }
    }

    /// Forgets every buffer: they were another device's.
    fn forget(&mut self) {
        self.free.iter_mut().for_each(Vec::clear);
        self.pooled = 0;
    }
}

/// One mesh row's geometry.
#[derive(Debug, Default)]
struct Entry {
    /// The mesh handle the bytes are of; 0: the row has none.
    handle: u32,
    layout: u16,
    /// The `mesh_streams` bits of the streams that follow the interleaved vertices in the vertex bytes.
    streams: u16,
    /// The morph targets of its `MORPHS` stream (the layout word's top byte); 0 without one.
    targets: u8,
    /// All the vertex bytes: the interleaved vertices, then the streams.
    vertex_bytes: u32,
    index_bytes: u32,
    /// The room `mesh_alloc` made, in 4-byte words so both parts are aligned. Empty once committed.
    staged: Vec<u32>,
    /// A device refused these bytes for good: their room is given back, and nothing is asked again of any device
    /// until the mesh is allocated again.
    refused: bool,
    /// The device had no memory for this handle's buffers, said after the commit: until it has, a try writes nothing
    /// and keeps the bytes (the module's notes).
    short: bool,
    /// ... and the bytes were gone by then: they are to be allocated again.
    lost: bool,
    /// The buffers. Beside bytes still staged they are a try the device has not answered for: not drawn.
    now: Buffers,
    /// The buffers of what the row held before, until the next commit (or a free) gives them back.
    old: Buffers,
}

impl Entry {
    /// The staged bytes of each part, in the order of [`Buffers::held`]; empty for a stream the mesh has not.
    fn parts(&self) -> [&[u8]; BUFFERS] {
        // SAFETY: the words are plain bytes, and the slice is the vector's own length.
        let bytes: &[u8] = unsafe {
            core::slice::from_raw_parts(self.staged.as_ptr().cast(), self.staged.len() * 4)
        };
        let (vertices, indices) = bytes.split_at(words(self.vertex_bytes) * 4);
        // the vertex bytes: the interleaved vertices, then each stream the mesh has, one entry a vertex
        let count = self.vertices() as usize;
        let interleaved = count * mesh_vertex_layout::stride(self.layout).unwrap_or(0) as usize;
        let (vertices, mut rest) = vertices.split_at(interleaved.min(vertices.len()));
        let mut parts: [&[u8]; BUFFERS] = [&[]; BUFFERS];
        parts[0] = vertices;
        parts[1] = indices;
        for (at, stream) in streams::MESH.iter().enumerate() {
            if self.streams & stream.bit != 0 {
                let bytes = (count * stream.stride as usize).min(rest.len());
                let (part, after) = rest.split_at(bytes);
                parts[2 + at] = part;
                rest = after;
            }
        }
        parts
    }

    /// The mesh's vertices: its vertex bytes over the bytes one takes.
    fn vertices(&self) -> u32 {
        self.vertex_bytes / vertex_bytes_of(self.layout, self.streams, self.targets).unwrap_or(u32::MAX)
    }

    /// What the skin kernel reads of the staged bytes (`skin::sources`): the interleaved vertices, the tangents, and
    /// the joints and the morph deltas, which follow the vertex-buffer streams in the vertex bytes. `None` for a
    /// mesh with neither joints nor morphs.
    fn skin(&self) -> Option<(Shape, Pieces<'_>)> {
        if self.streams & streams::STORAGE_READS == 0 || self.staged.is_empty() {
            return None;
        }
        let parts = self.parts();
        let count = self.vertices();
        // SAFETY: as `parts`.
        let bytes: &[u8] = unsafe {
            core::slice::from_raw_parts(self.staged.as_ptr().cast(), self.staged.len() * 4)
        };
        let drawn: usize = parts[0].len() + parts[2..].iter().map(|part| part.len()).sum::<usize>();
        let vertex_bytes = (self.vertex_bytes as usize).min(bytes.len());
        let rest = &bytes[drawn.min(vertex_bytes)..vertex_bytes];
        let joints_8 = self.streams & mesh_streams::JOINTS_8 != 0;
        let influences = match (self.streams & mesh_streams::JOINTS != 0, joints_8) {
            (false, _) => 0,
            (true, false) => 4,
            (true, true) => 8,
        };
        let joint_bytes = if influences == 0 {
            0
        } else {
            count as usize * mesh_stream_bytes(mesh_streams::JOINTS, joints_8) as usize
        };
        let (joints, morphs) = rest.split_at(joint_bytes.min(rest.len()));
        let stride = mesh_vertex_layout::stride(self.layout).unwrap_or(0);
        let shape = Shape {
            vertices: count,
            stride: stride / 4,
            // (the normal follows the position)
            normal: if mesh_vertex_layout::has_normal(self.layout) { 3 } else { NONE },
            influences,
            targets: u32::from(self.targets),
        };
        let pieces = Pieces {
            vertices: parts[0],
            tangents: parts[2],
            joints,
            morphs,
        };
        Some((shape, pieces))
    }

    /// Buffers nothing was written to go before the bytes they wait beside do, so they are never drawn.
    fn hold_back(&mut self) {
        if !self.staged.is_empty() && !self.now.is_none() {
            self.old = core::mem::take(&mut self.now);
        }
    }

    /// The staged bytes into `now`'s buffers; the first part the device refused. Then what the skin kernel reads of
    /// them into `skin` (mesh row `row`'s): a refusal there refuses nothing of the mesh, which then draws its rest
    /// pose ([`Sources::answers`] has the bytes to say).
    fn write<D: Device>(&self, device: &mut D, skin: &mut Sources, row: u32) -> Result<(), (usize, DeviceError)> {
        for (part, (held, bytes)) in self.now.held.iter().zip(self.parts()).enumerate() {
            if !bytes.is_empty() {
                device
                    .buffer_write(held.buffer, 0, bytes)
                    .map_err(|error| (part, error))?;
            }
        }
        if let Some((shape, pieces)) = self.skin() {
            let _ = skin.put(device, row, self.handle, shape, &pieces);
        }
        Ok(())
    }
}

/// What a commit the device did not refuse did ([`Geometry::commit`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Sent {
    /// Nothing was allocated for the handle.
    Nothing,
    /// The bytes are the device's, and it had the memory.
    Taken,
    /// The device has not said yet whether it has the memory: another commit says what became of it.
    Asked,
    /// The device had not the memory, and the bytes are gone: allocate them again ([`Geometry::lost`]).
    Lost,
}

/// A committed mesh, as a draw needs it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Mesh {
    pub layout: u16,
    pub vertex: BufferId,
    pub index: BufferId,
    pub index_bytes: u32,
    /// Where each of the mesh's vertex-buffer streams is, by index of `streams::MESH`: its buffer and a byte offset
    /// (0: each its own buffer); none for a stream the mesh has not.
    pub streams: [At; MESH_STREAMS],
}

impl Mesh {
    /// Where the streams `mask` names are (`mesh_streams` bits; the others none), for a record's
    /// `streams::Sources`. `None` when the mask names a vertex-buffer stream the mesh has not: the draw is left
    /// out, as one of a mesh not committed is.
    pub fn streams_of(&self, mask: u16) -> Option<[At; MESH_STREAMS]> {
        let mut out = [At::NONE; MESH_STREAMS];
        for (at, stream) in streams::MESH.iter().enumerate() {
            if mask & stream.bit != 0 {
                if self.streams[at].is_none() {
                    return None;
                }
                out[at] = self.streams[at];
            }
        }
        Some(out)
    }
}

/// The bytes a vertex of a mesh in `layout` with the streams `mask` takes in all: the interleaved vertex, then each
/// stream's entry. `None` for a layout that is none.
fn vertex_bytes_of(layout: u16, mask: u16, targets: u8) -> Option<u32> {
    let mut bytes = mesh_vertex_layout::stride(layout)?;
    for stream in &streams::MESH {
        if mask & stream.bit != 0 {
            bytes += stream.stride;
        }
    }
    // the streams the skin kernel reads: four or eight influences, and a delta a morph target
    if mask & mesh_streams::JOINTS != 0 {
        bytes += mesh_stream_bytes(mesh_streams::JOINTS, mask & mesh_streams::JOINTS_8 != 0);
    }
    if mask & mesh_streams::MORPHS != 0 {
        bytes += mesh_stream_bytes(mesh_streams::MORPHS, false) * u32::from(targets);
    }
    Some(bytes)
}

/// The bit of the layout word its morph target count starts at (the word's top byte).
const TARGETS_SHIFT: u32 = 24;

/// Every mesh row's geometry, by row, and the arena its buffers come from.
#[derive(Debug, Default)]
pub(super) struct Geometry {
    entries: Vec<Entry>,
    arena: Arena,
    /// The rows whose buffers wait for the device's word (and rows that did, until the next [`Self::answers`]).
    waiting: Vec<u32>,
    /// The epoch of the device the buffers are of; 0 before the first.
    epoch: u32,
    /// What the skin kernel reads of the meshes with joints or morphs (task D14).
    skin: Sources,
    /// The entries with a handle: the meshes allocated and not freed ([`super::PassesState::meshes_held`]).
    held: u32,
}

/// What the skin sources' refusals are said under (`crate::refused`).
const SKIN_SOURCES: &str = "skinSources";

/// `bytes` up to the next multiple of 4, in 4-byte words.
const fn words(bytes: u32) -> usize {
    (bytes as usize).div_ceil(4)
}

impl Geometry {
    /// `mesh_alloc`: room for `mesh`'s bytes. `layout`'s low 16 bits are the `mesh_vertex_layout`, its high 16 the
    /// `mesh_streams` bits of the streams after the interleaved vertices (the module's notes). Null when the handle
    /// names no row, the layout is none, a stream is named that no draw binds as a vertex buffer, a size is 0 or not
    /// whole vertices (16-bit indices), or there is no memory.
    pub fn alloc(
        &mut self,
        mesh: u32,
        vertex_bytes: u32,
        index_bytes: u32,
        layout: u32,
    ) -> *mut u8 {
        let row = index_of(mesh) as usize;
        let targets = (layout >> TARGETS_SHIFT) as u8;
        let mask = ((layout >> 16) & 0xFF) as u16;
        let layout = layout & 0xFFFF;
        // a stream nothing reads; eight influences without the stream they widen; targets without morphs, or
        // morphs without targets
        if mask & !(streams::VERTEX_BUFFERS | streams::STORAGE_READS) != 0
            || mask & (mesh_streams::JOINTS | mesh_streams::JOINTS_8) == mesh_streams::JOINTS_8
            || (mask & mesh_streams::MORPHS != 0) != (targets != 0)
        {
            return core::ptr::null_mut();
        }
        let Some(stride) = vertex_bytes_of(layout as u16, mask, targets) else {
            return core::ptr::null_mut();
        };
        if row == 0
            || vertex_bytes == 0
            || !vertex_bytes.is_multiple_of(stride)
            || index_bytes == 0
            || !index_bytes.is_multiple_of(2)
        {
            return core::ptr::null_mut();
        }
        if row >= self.entries.len() {
            let more = row + 1 - self.entries.len();
            if self.entries.try_reserve(more).is_err() {
                return core::ptr::null_mut();
            }
            self.entries.resize_with(row + 1, Entry::default);
        }
        let entry = &mut self.entries[row];
        let total = words(vertex_bytes) + words(index_bytes);
        entry.hold_back();
        entry.staged.clear();
        if entry.staged.try_reserve_exact(total).is_err() {
            return core::ptr::null_mut();
        }
        entry.staged.resize(total, 0);
        // What the row drew with goes back to the arena at the commit; until then the row has no geometry.
        if !entry.now.is_none() {
            entry.old = core::mem::take(&mut entry.now);
        }
        entry.short &= entry.handle == mesh;
        entry.lost = false;
        // (a row handed to another mesh without a free is still one mesh held)
        self.held += u32::from(entry.handle == 0);
        entry.handle = mesh;
        entry.refused = false;
        entry.layout = layout as u16;
        entry.streams = mask;
        entry.targets = targets;
        // (what the kernel read of the row before is not this mesh's)
        self.skin.take_back(row as u32);
        entry.vertex_bytes = vertex_bytes;
        entry.index_bytes = index_bytes;
        entry.staged.as_mut_ptr().cast()
    }

    /// `mesh_commit`: `mesh`'s bytes to the device, a buffer of the arena a part; what became of them ([`Sent`]), or,
    /// asked again of a commit the device had not answered for, what has. [`Refused`] when the device refused a buffer,
    /// or the bytes of one: the bytes then stay, for another try, unless it refused them for good
    /// ([`Self::refused_for_good`]). Every buffer is taken before one is written, so a try that is refused a buffer
    /// writes nothing.
    pub fn commit<D: Device>(&mut self, device: &mut D, mesh: u32) -> Result<Sent, Refused> {
        self.attach(device.epoch());
        let row = index_of(mesh);
        // room to wait for the device's word, so a commit it has taken is never left without
        let room = self.waiting.try_reserve(1).is_ok();
        let Some(entry) = self.entries.get_mut(row as usize) else {
            return Ok(Sent::Nothing);
        };
        if entry.handle != mesh {
            return Ok(Sent::Nothing);
        }
        if !entry.now.scope.is_null() {
            return Ok(Sent::Asked);
        }
        if entry.lost {
            return Ok(Sent::Lost);
        }
        if entry.staged.is_empty() {
            return Ok(Sent::Nothing);
        }
        self.arena
            .give_all(device, core::mem::take(&mut entry.old));
        let sizes = entry.parts().map(|bytes| bytes.len() as u64);
        let taken = match self.arena.take(device, sizes) {
            Ok(mut made) => {
                if !room {
                    device.scope_forget(core::mem::take(&mut made.scope));
                }
                entry.now = made;
                if entry.short && !made.scope.is_null() {
                    self.waiting.push(row);
                    return Ok(Sent::Asked); // (nothing is written until it says yes)
                }
                entry
                    .write(device, &mut self.skin, row)
                    .map_err(|(part, error)| (part, error, device.refusal()))
            }
            Err(refused) => Err(refused),
        };
        if let Err((part, error, rule)) = taken {
            self.arena
                .give_all(device, core::mem::take(&mut entry.now));
            if for_good(error) {
                entry.staged = Vec::new();
                entry.refused = true;
            }
            return Err(Refused {
                what: "buffer",
                label: LabelText::of(part_of(part).0),
                error,
                rule,
            });
        }
        entry.staged = Vec::new();
        if entry.now.scope.is_null() {
            entry.short = false;
            return Ok(Sent::Taken);
        }
        self.waiting.push(row);
        Ok(Sent::Asked)
    }

    /// What the device has said since of the buffers the commits made (the module's notes): once a frame, after its
    /// poll and before any pass reads a mesh. A mesh there was no memory for is named, with its bytes. With nothing
    /// waiting it does nothing.
    pub fn answers<D: Device>(&mut self, device: &mut D, results: &mut Results) {
        let Self {
            entries,
            arena,
            waiting,
            skin,
            ..
        } = self;
        // the skin sources' buffer: one the device had no memory for is said once, by its bytes
        let refused = skin.answers(device);
        if refused != 0 {
            results.push_refused(
                SKIN_SOURCES,
                0u32,
                format_args!(
                    "skinned meshes draw their rest pose: the device has no memory for {refused} bytes of skin sources"
                ),
            );
        }
        waiting.retain(|&row| {
            let Some(entry) = entries.get_mut(row as usize) else {
                return false;
            };
            if entry.now.scope.is_null() {
                return false; // freed or allocated again since: its scope is given up
            }
            match device.scope_take(entry.now.scope) {
                ScopeAnswer::Waiting => return true,
                ScopeAnswer::Made => {
                    entry.now.scope = ScopeId::NULL;
                    if !entry.staged.is_empty() {
                        if entry.write(device, skin, row).is_err() {
                            // (the next commit tries again, and says what the device says to it)
                            arena.give_all(device, core::mem::take(&mut entry.now));
                            return false;
                        }
                        entry.staged = Vec::new();
                    }
                    entry.short = false;
                    results.made(super::MESH, entry.handle);
                }
                ScopeAnswer::NoMemory => {
                    // (the scope is over, so what was made in it is destroyed, and the rest goes to the arena)
                    arena.give_all(device, core::mem::take(&mut entry.now));
                    entry.short = true;
                    entry.lost = entry.staged.is_empty();
                    let bytes = u64::from(entry.vertex_bytes) + u64::from(entry.index_bytes);
                    results.push_refused(
                        super::MESH,
                        entry.handle,
                        format_args!(
                            "mesh row {row} is not drawn: the device has no memory for its {bytes} bytes"
                        ),
                    );
                }
            }
            false
        });
    }

    /// Whether the device has yet to say if it had the memory for `mesh`'s last commit.
    pub fn waits(&self, mesh: u32) -> bool {
        self.of(mesh).is_some_and(|entry| !entry.now.scope.is_null())
    }

    /// Whether the device had no memory for `mesh`'s last commit and its bytes are gone: they are to be allocated
    /// again.
    pub fn lost(&self, mesh: u32) -> bool {
        self.of(mesh).is_some_and(|entry| entry.lost)
    }

    fn of(&self, mesh: u32) -> Option<&Entry> {
        let entry = self.entries.get(index_of(mesh) as usize)?;
        (entry.handle == mesh && mesh != 0).then_some(entry)
    }

    /// Whether a device refused `mesh`'s last bytes for good: they are gone, on any device, until they are allocated
    /// again.
    pub fn refused_for_good(&self, mesh: u32) -> bool {
        self.entries
            .get(index_of(mesh) as usize)
            .is_some_and(|entry| entry.refused && entry.handle == mesh)
    }

    /// `mesh_free`: mesh `mesh`'s geometry given back, its buffers to the arena (and those of what its row held
    /// before, if not committed over yet) and its staged room to the module. False when the row holds nothing for
    /// that handle (another generation, or nothing allocated). The row draws nothing after it until the host
    /// allocates and commits again.
    pub fn free<D: Device>(&mut self, device: &mut D, mesh: u32) -> bool {
        self.attach(device.epoch());
        let Some(entry) = self.take(mesh) else {
            return false;
        };
        self.arena.give_all(device, entry.now);
        self.arena.give_all(device, entry.old);
        true
    }

    /// `mesh_free` with no device: as [`Self::free`], but the row's buffers died with the device they were made on,
    /// so nothing is given to the arena or destroyed (the next device's attach empties it). Its staged room goes back
    /// to the module.
    pub fn forget(&mut self, mesh: u32) -> bool {
        self.take(mesh).is_some()
    }

    /// Takes mesh `mesh`'s entry out of its row: held no more, its skin sources' room given back. `None` when the row
    /// holds nothing for that handle.
    fn take(&mut self, mesh: u32) -> Option<Entry> {
        let entry = self.entries.get_mut(index_of(mesh) as usize)?;
        if entry.handle != mesh || mesh == 0 {
            return None;
        }
        let entry = core::mem::take(entry);
        self.held -= 1;
        self.skin.take_back(index_of(mesh));
        Some(entry)
    }

    /// `mesh_commit` with no device: gives back the room `mesh_alloc` made for `mesh`. False when nothing was
    /// allocated for the handle. The row has no geometry after it until the host allocates and commits again.
    pub fn unstage(&mut self, mesh: u32) -> bool {
        let Some(entry) = self.entries.get_mut(index_of(mesh) as usize) else {
            return false;
        };
        if entry.handle != mesh || entry.staged.is_empty() {
            return false;
        }
        entry.hold_back();
        entry.staged = Vec::new();
        true
    }

    /// The committed geometry of mesh row `row`, if it is the one of `handle`.
    pub fn get(&self, row: u32, handle: u32) -> Option<Mesh> {
        let entry = self.entries.get(row as usize)?;
        // (bytes still staged beside buffers: a try the device has not answered for)
        if entry.handle != handle
            || handle == 0
            || entry.now.is_none()
            || !entry.staged.is_empty()
        {
            return None;
        }
        let held = &entry.now.held;
        let mut streams = [At::NONE; MESH_STREAMS];
        for (at, out) in streams.iter_mut().enumerate() {
            let buffer = held[2 + at].buffer;
            if !buffer.is_null() {
                *out = At { buffer, offset: 0 };
            }
        }
        Some(Mesh {
            layout: entry.layout,
            vertex: held[0].buffer,
            index: held[1].buffer,
            index_bytes: entry.index_bytes,
            streams,
        })
    }

    /// Where the skin kernel reads mesh row `row`'s vertices, joints and morphs, if they are those of `handle` and
    /// the mesh has joints or morphs (`skin::sources`).
    pub fn skin_source(&self, row: u32, handle: u32) -> Option<Source> {
        self.skin.get(row, handle)
    }

    /// The skin sources' buffer, as the kernel binds it; `None` while no skinned mesh was committed.
    pub fn skin_bound(&self) -> Option<Bound> {
        self.skin.bound()
    }

    /// Whether the skin sources' buffer of generation `generation` is still there (`Sources::holds`).
    pub fn skin_holds(&self, generation: u32) -> bool {
        self.skin.holds(generation)
    }

    /// Says which device the buffers are asked of from now on (its `Device::epoch`). When it is another than the
    /// one before, no buffer made on that one is this one's, and none is destroyed here (its id may name something
    /// else now): every mesh is uncommitted again and the arena is empty. A commit and a seam both say it, whichever
    /// comes first on a device.
    pub fn attach(&mut self, epoch: u32) {
        if epoch == self.epoch {
            return;
        }
        self.epoch = epoch;
        self.arena.forget();
        self.skin.forget();
        // (a scope went with its device, and what it had no memory for says nothing of this one)
        self.waiting.clear();
        for entry in &mut self.entries {
            entry.now = Buffers::default();
            entry.old = Buffers::default();
            entry.short = false;
            entry.lost = false;
        }
    }
}

impl super::PassesState {
    /// `mesh_commit` with no device (class A2): gives back the room `mesh_alloc` made for `mesh`
    /// ([`Geometry::unstage`]). Returns whether there was any.
    pub fn mesh_unstage(&mut self, mesh: u32) -> bool {
        self.geometry.unstage(mesh)
    }

    /// Whether [`super::mesh_commit`] answers false for `mesh` until its bytes are allocated again: a device refused
    /// them for good, and the core let them go ([`Geometry::refused_for_good`]).
    pub fn mesh_refused_for_good(&self, mesh: u32) -> bool {
        self.geometry.refused_for_good(mesh)
    }

    /// Whether the device has yet to say if it had the memory for what [`super::mesh_commit`] took of `mesh`
    /// ([`Geometry::waits`]): the same call, once a frame, says what became of it.
    pub fn mesh_waits(&self, mesh: u32) -> bool {
        self.geometry.waits(mesh)
    }

    /// Whether [`super::mesh_commit`] answers false for `mesh` until its bytes are allocated again because the device
    /// said after the commit that it had no memory for them ([`Geometry::lost`]).
    pub fn mesh_lost(&self, mesh: u32) -> bool {
        self.geometry.lost(mesh)
    }

    /// `mesh_free` (class A2; task D24): mesh `mesh`'s geometry given back to the arena ([`Geometry::free`]), for a
    /// mesh row the host frees. Returns whether the row held anything for that handle. Called between frames, as
    /// `mesh_commit` is.
    pub fn mesh_free<D: Device>(&mut self, device: &mut D, mesh: u32) -> bool {
        self.geometry.free(device, mesh)
    }

    /// `mesh_free` while there is no device (one lost, the next not attached yet): mesh `mesh` is held no more
    /// ([`Geometry::forget`]). Returns whether the row held anything for that handle.
    pub fn mesh_forget(&mut self, mesh: u32) -> bool {
        self.geometry.forget(mesh)
    }

    /// How many meshes the core holds anything for: those `mesh_alloc` took and `mesh_free` has not given back,
    /// committed or not, on this device or one before (the diagnostics' count, the review's K63: a host that frees
    /// what it loaded reads what it read before, and one that skips a `mesh_free` reads more).
    pub fn meshes_held(&self) -> u32 {
        self.geometry.held
    }
}

#[cfg(test)]
mod tests {
    use super::{fits, Geometry, Sent, POOL_BYTES_MOST};
    use alloc::vec::Vec;
    use render_abi::tables::mesh_vertex_layout::POSITION;
    use render_device::Device;
    use render_null::{MadeKind, NullDevice};

    use crate::scene::handles::handle;

    /// A mesh of one triangle: 36 vertex bytes and three 32-bit indices.
    const VERTEX_BYTES: u32 = 36;
    const INDEX_BYTES: u32 = 12;

    fn stage(geometry: &mut Geometry, mesh: u32) {
        let at = geometry.alloc(mesh, VERTEX_BYTES, INDEX_BYTES, u32::from(POSITION));
        assert!(!at.is_null());
    }

    /// Stages `vertices` positions' bytes for `mesh` (three floats a vertex) and three 32-bit indices.
    fn stage_sized(geometry: &mut Geometry, mesh: u32, vertices: u32) {
        let at = geometry.alloc(mesh, vertices * 12, INDEX_BYTES, u32::from(POSITION));
        assert!(!at.is_null());
    }

    /// Commits `mesh` on a device that refuses nothing, which has said so by the next call: whether there were bytes
    /// to send.
    fn commit(geometry: &mut Geometry, device: &mut NullDevice, mesh: u32) -> bool {
        let sent = geometry.commit(device, mesh).unwrap();
        device.poll();
        sent != Sent::Nothing
    }

    fn buffers(device: &NullDevice) -> usize {
        device.log().made_of(MadeKind::Buffer).count()
    }

    #[test]
    fn a_free_buffer_fits_a_part_it_holds_with_at_most_a_quarter_to_spare() {
        assert!(fits(100, 100));
        assert!(fits(125, 100));
        assert!(!fits(126, 100));
        assert!(!fits(99, 100));
        assert!(fits(12, 12) && !fits(16, 12));
    }

    #[test]
    fn a_commit_with_no_device_leaves_nothing_staged() {
        let mut geometry = Geometry::default();
        let mesh = handle(3, 1);
        stage(&mut geometry, mesh);
        assert!(geometry.unstage(mesh));
        assert!(geometry.entries[3].staged.is_empty());
        assert_eq!(
            geometry.entries[3].staged.capacity(),
            0,
            "the room is given back, not kept"
        );
        // nothing is left to give back, nor to send to a device that comes later
        assert!(!geometry.unstage(mesh));
        let mut device = NullDevice::new();
        assert!(!commit(&mut geometry, &mut device,mesh));
        assert!(device.log().writes.is_empty());
        assert_eq!(buffers(&device), 0);
        assert!(geometry.get(3, mesh).is_none());
    }

    #[test]
    fn unstaging_leaves_other_handles_and_rows_alone() {
        let mut geometry = Geometry::default();
        let (a, b) = (handle(1, 1), handle(2, 1));
        stage(&mut geometry, a);
        stage(&mut geometry, b);
        // another generation of the row, and a row never allocated: nothing to give back
        assert!(!geometry.unstage(handle(1, 2)));
        assert!(!geometry.unstage(handle(9, 1)));
        assert!(geometry.unstage(a));
        let mut device = NullDevice::new();
        assert!(!commit(&mut geometry, &mut device,a));
        assert!(commit(&mut geometry, &mut device,b));
        let sizes: alloc::vec::Vec<u64> = device
            .log()
            .writes
            .iter()
            .map(|write| write.bytes)
            .collect();
        assert_eq!(sizes, [u64::from(VERTEX_BYTES), u64::from(INDEX_BYTES)]);
        assert!(geometry.get(2, b).is_some());
    }

    #[test]
    fn a_mesh_allocated_again_after_an_unstage_commits() {
        let mut geometry = Geometry::default();
        let mesh = handle(4, 1);
        stage(&mut geometry, mesh);
        assert!(geometry.unstage(mesh));
        stage(&mut geometry, mesh);
        let mut device = NullDevice::new();
        assert!(commit(&mut geometry, &mut device,mesh));
        assert_eq!(buffers(&device), 2);
    }

    #[test]
    fn a_mesh_of_several_streams_commits_a_buffer_a_stream_and_refuses_what_no_draw_binds() {
        use render_abi::tables::mesh_streams::{COLOR, JOINTS, TANGENT, UV2};
        let mut geometry = Geometry::default();
        let mesh = handle(5, 1);
        // three vertices: positions (12 bytes), then the tangents (16) and the colours (16), and no second UV set
        let streams = TANGENT | COLOR;
        let vertex_bytes = 3 * (12 + 16 + 16);
        let layout = u32::from(POSITION) | u32::from(streams) << 16;
        // a size that is not whole vertices of the layout and its streams, and a stream nothing reads: refused
        assert!(geometry.alloc(mesh, 3 * 12, INDEX_BYTES, layout).is_null());
        let unknown = u32::from(POSITION) | 0x40 << 16;
        assert!(geometry.alloc(mesh, 3 * 12, INDEX_BYTES, unknown).is_null());
        assert!(!geometry.alloc(mesh, vertex_bytes, INDEX_BYTES, layout).is_null());
        let mut device = NullDevice::new();
        assert!(commit(&mut geometry, &mut device,mesh));
        // the parts in order: the vertices, the indices, the tangents, the colours, each its own buffer from byte 0
        let writes: alloc::vec::Vec<(u64, u64)> = device
            .log()
            .writes
            .iter()
            .map(|write| (write.offset, write.bytes))
            .collect();
        assert_eq!(writes, [(0, 36), (0, 12), (0, 48), (0, 48)]);
        assert_eq!(buffers(&device), 4);
        let got = geometry.get(5, mesh).expect("committed");
        let [tangents, uv2, colours] = got.streams;
        assert!(uv2.is_none(), "the mesh has no second UV set");
        assert_eq!(device.buffer(tangents.buffer).expect("made").size, 48);
        assert_eq!(device.buffer(colours.buffer).expect("made").size, 48);
        // a draw's mask: the streams the mesh has, or the draw is left out
        assert_eq!(got.streams_of(streams), Some([tangents, uv2, colours]));
        assert_eq!(got.streams_of(UV2), None);
        assert_eq!(
            got.streams_of(JOINTS),
            Some([uv2; 3]),
            "a storage read binds nothing"
        );
    }

    /// The layout word of a mesh of positions with four influences a vertex.
    const SKINNED: u32 = POSITION as u32 | (render_abi::tables::mesh_streams::JOINTS as u32) << 16;
    /// Bytes a vertex of it: the position, then four 16-bit joints and four weights.
    const SKINNED_VERTEX: u32 = 12 + 24;

    fn stage_skinned(geometry: &mut Geometry, mesh: u32, vertices: u32) {
        let at = geometry.alloc(mesh, vertices * SKINNED_VERTEX, INDEX_BYTES, SKINNED);
        assert!(!at.is_null());
    }

    #[test]
    fn a_skinned_mesh_commits_what_the_kernel_reads_into_the_skin_sources() {
        use crate::skin::layout::NONE;
        use crate::skin::sources::{Shape, WORDS_LEAST};
        use render_abi::tables::mesh_streams::{COLOR, JOINTS, JOINTS_8, MORPHS, TANGENT};
        use render_abi::tables::mesh_vertex_layout::POSITION_NORMAL;
        let mut geometry = Geometry::default();
        let mesh = handle(5, 1);
        // three vertices of position and normal (24 bytes), tangents (16), colours (16), four influences (24) and
        // two morph targets (24 each); the targets are the layout word's top byte
        let streams = TANGENT | COLOR | JOINTS | MORPHS;
        let layout = u32::from(POSITION_NORMAL) | u32::from(streams) << 16 | 2 << 24;
        let vertex_bytes = 3 * (24 + 16 + 16 + 24 + 2 * 24);
        // eight influences without the stream they widen, morphs without targets, targets without morphs, and a
        // size that is not whole vertices of all of it: refused
        let plain = u32::from(POSITION_NORMAL);
        assert!(geometry.alloc(mesh, 3 * 24, INDEX_BYTES, plain | u32::from(JOINTS_8) << 16).is_null());
        assert!(geometry.alloc(mesh, 3 * 48, INDEX_BYTES, plain | u32::from(MORPHS) << 16).is_null());
        assert!(geometry.alloc(mesh, 3 * 48, INDEX_BYTES, plain | 1 << 24).is_null());
        assert!(geometry.alloc(mesh, vertex_bytes - 24, INDEX_BYTES, layout).is_null());
        assert!(!geometry.alloc(mesh, vertex_bytes, INDEX_BYTES, layout).is_null());
        assert_eq!(geometry.skin_source(5, mesh), None, "nothing before the commit");
        let mut device = NullDevice::new();
        assert!(commit(&mut geometry, &mut device, mesh));
        // the draws' parts as before (the vertices, the indices, the tangents, the colours: no buffer for the joints
        // or the morphs), then the kernel's words into the sources: the vertices, the tangents, the joints, the morphs
        let writes: Vec<(u64, u64)> = device.log().writes.iter().map(|write| (write.offset, write.bytes)).collect();
        assert_eq!(
            writes,
            [(0, 72), (0, 12), (0, 48), (0, 48), (0, 72), (72, 48), (120, 72), (192, 144)]
        );
        assert_eq!(buffers(&device), 5);
        let source = geometry.skin_source(5, mesh).expect("its words");
        assert_eq!(
            source.shape,
            Shape {
                vertices: 3,
                stride: 6,
                normal: 3,
                influences: 4,
                targets: 2
            }
        );
        assert_eq!((source.at, source.words), (0, 84));
        assert_eq!((source.tangents, source.joints, source.morphs), (18, 30, 48));
        let bound = geometry.skin_bound().expect("the sources");
        assert_eq!(bound.bytes, u64::from(WORDS_LEAST) * 4);
        assert_eq!(source.born, bound.generation);
        let made = device.buffer(bound.buffer).expect("made");
        assert_ne!(made.usage & render_device::buffer_usage::STORAGE, 0);
        // a mesh with no joints and no morphs has nothing there; one of positions and joints has no normal
        let other = handle(6, 1);
        stage(&mut geometry, other);
        assert!(commit(&mut geometry, &mut device, other));
        assert_eq!(geometry.skin_source(6, other), None);
        let bare = handle(7, 1);
        stage_skinned(&mut geometry, bare, 3);
        assert!(commit(&mut geometry, &mut device, bare));
        let source = geometry.skin_source(7, bare).expect("its words");
        assert_eq!((source.at, source.shape.normal, source.tangents, source.morphs), (84, NONE, NONE, NONE));
        // freed: its words' place is the next mesh's that fits
        assert!(geometry.free(&mut device, mesh));
        assert_eq!(geometry.skin_source(5, mesh), None);
        let again = handle(5, 2);
        stage_skinned(&mut geometry, again, 3);
        assert!(commit(&mut geometry, &mut device, again));
        assert_eq!(geometry.skin_source(5, again).expect("its words").at, 0);
    }

    #[test]
    fn the_skin_sources_grow_by_a_copy_and_the_buffer_grown_out_of_lives_two_frames_more() {
        use crate::results::Results;
        use crate::skin::sources::WORDS_LEAST;
        let mut geometry = Geometry::default();
        let mut device = NullDevice::new();
        let mut results = Results::default();
        // two meshes of 5000 vertices, nine words each: the second does not fit the first buffer
        let (first, second) = (handle(1, 1), handle(2, 1));
        stage_skinned(&mut geometry, first, 5000);
        assert!(commit(&mut geometry, &mut device, first));
        let before = geometry.skin_bound().expect("the sources");
        assert_eq!(before.bytes, u64::from(WORDS_LEAST) * 4);
        stage_skinned(&mut geometry, second, 5000);
        assert!(commit(&mut geometry, &mut device, second));
        let after = geometry.skin_bound().expect("the sources");
        assert_ne!(after.buffer, before.buffer);
        assert_ne!(after.generation, before.generation);
        assert_eq!(after.bytes, 2 * before.bytes);
        // what the first buffer held was copied, and the first mesh's words are where they were
        let copies = &device.log().buffer_copies;
        assert_eq!(copies.len(), 1);
        let copy = copies[0].copy;
        assert_eq!((copy.source, copy.destination, copy.size), (before.buffer, after.buffer, 45_000 * 4));
        let (one, two) = (geometry.skin_source(1, first).unwrap(), geometry.skin_source(2, second).unwrap());
        assert_eq!((one.at, one.born), (0, before.generation));
        assert_eq!((two.at, two.born), (45_000, after.generation));
        // a kernel declared with the buffer before still finds it, for two frames
        assert!(geometry.skin_holds(before.generation) && geometry.skin_holds(after.generation));
        device.poll();
        geometry.answers(&mut device, &mut results);
        assert!(geometry.skin_holds(before.generation));
        assert!(device.buffer(before.buffer).is_some());
        geometry.answers(&mut device, &mut results);
        assert!(!geometry.skin_holds(before.generation));
        assert!(device.buffer(before.buffer).is_none(), "destroyed");
        assert!(geometry.skin_holds(after.generation));
    }

    #[test]
    fn skin_sources_the_device_has_no_memory_for_are_given_up_and_another_device_holds_none() {
        use crate::results::Results;
        let mut geometry = Geometry::default();
        let mut device = NullDevice::new();
        let mut results = Results::default();
        let mesh = handle(1, 1);
        stage_skinned(&mut geometry, mesh, 3);
        // the device says later that it had no memory: the sources are taken as made until then
        device.set_memory(Some(0));
        let _ = geometry.commit(&mut device, mesh);
        let bound = geometry.skin_bound().expect("taken as made");
        device.poll();
        geometry.answers(&mut device, &mut results);
        assert_eq!(geometry.skin_bound(), None);
        assert_eq!(geometry.skin_source(1, mesh), None);
        assert!(!geometry.skin_holds(bound.generation));
        assert!(device.buffer(bound.buffer).is_none(), "destroyed");
        // another device: the mesh is committed again, and its words are that device's
        device.set_memory(None);
        geometry.attach(device.epoch() + 1);
        assert_eq!(geometry.skin_bound(), None);
    }

    #[test]
    fn filling_freeing_and_refilling_reuses_the_rows_and_the_bytes() {
        let mut geometry = Geometry::default();
        let mut device = NullDevice::new();
        // fill: eight meshes of 10 to 80 vertices, each part a buffer of its own size
        let meshes: alloc::vec::Vec<u32> = (1..=8).map(|row| handle(row, 1)).collect();
        for (k, &mesh) in meshes.iter().enumerate() {
            stage_sized(&mut geometry, mesh, 10 * (k as u32 + 1));
            assert!(commit(&mut geometry, &mut device,mesh));
            let got = geometry.get(k as u32 + 1, mesh).expect("committed");
            assert_eq!(
                device.buffer(got.vertex).expect("made").size,
                u64::from(10 * (k as u32 + 1) * 12),
                "made at its size"
            );
        }
        let made = buffers(&device);
        assert_eq!(made, 16, "two buffers a mesh");
        let held: alloc::vec::Vec<_> = (1..=8u32)
            .map(|row| geometry.get(row, meshes[row as usize - 1]).expect("committed"))
            .collect();
        // free them all: nothing is destroyed, every buffer waits in the arena, and the rows draw nothing
        for &mesh in &meshes {
            assert!(geometry.free(&mut device, mesh));
            // a second free, or a free of another generation, holds nothing
            assert!(!geometry.free(&mut device, mesh));
        }
        assert!(!geometry.free(&mut device, handle(1, 2)));
        for (row, mesh) in (1..=8u32).zip(&meshes) {
            assert!(geometry.get(row, *mesh).is_none());
            assert!(device.buffer(held[row as usize - 1].vertex).is_some(), "kept");
        }
        assert_eq!(
            geometry.arena.pooled,
            (1..=8u64).map(|k| 10 * k * 12 + 12).sum::<u64>()
        );
        // refill the rows under new generations, in the other order and each a vertex smaller (the same index
        // bytes): no buffer is made, each part takes the smallest free buffer that fits it, written from byte 0
        let writes_before = device.log().writes.len();
        for (k, row) in (1..=8u32).rev().enumerate() {
            let mesh = handle(row, 2);
            let vertices = 10 * (8 - k as u32) - 1;
            stage_sized(&mut geometry, mesh, vertices);
            assert!(commit(&mut geometry, &mut device,mesh));
            let got = geometry.get(row, mesh).expect("committed");
            assert_eq!(
                got.vertex,
                held[7 - k].vertex,
                "the buffer of the mesh a vertex larger"
            );
        }
        assert_eq!(buffers(&device), made, "the arena gave every buffer");
        let refilled = &device.log().writes[writes_before..];
        assert_eq!(refilled.len(), 16);
        assert!(refilled.iter().all(|write| write.offset == 0));
        assert_eq!(geometry.arena.pooled, 0);
        // a part no free buffer fits (here, more than a quarter smaller than any) is made at its own size
        assert!(geometry.free(&mut device, handle(8, 2)));
        let small = handle(9, 1);
        stage_sized(&mut geometry, small, 10);
        assert!(commit(&mut geometry, &mut device,small));
        assert_eq!(buffers(&device), made + 1, "a vertex buffer; the indices fit");
        let vertex = geometry.get(9, small).expect("committed").vertex;
        assert_eq!(device.buffer(vertex).expect("made").size, 120);
    }

    #[test]
    fn a_row_committed_over_gives_its_old_buffers_to_the_arena_and_a_full_arena_destroys() {
        let mut geometry = Geometry::default();
        let mut device = NullDevice::new();
        let mesh = handle(2, 1);
        stage(&mut geometry, mesh);
        assert!(commit(&mut geometry, &mut device,mesh));
        let first = geometry.get(2, mesh).expect("committed");
        // the row's next mesh of the same sizes takes the buffers its own commit gave back
        let next = handle(2, 2);
        stage(&mut geometry, next);
        assert!(geometry.get(2, next).is_none(), "nothing drawn between the alloc and the commit");
        assert!(commit(&mut geometry, &mut device,next));
        let second = geometry.get(2, next).expect("committed");
        assert_eq!((second.vertex, second.index), (first.vertex, first.index));
        assert_eq!(buffers(&device), 2);
        // past the arena's bytes a buffer given back is destroyed
        geometry.arena.pooled = POOL_BYTES_MOST;
        assert!(geometry.free(&mut device, next));
        assert!(device.buffer(second.vertex).is_none());
        assert!(device.buffer(second.index).is_none());
    }

    #[test]
    fn another_device_empties_the_arena() {
        let mut geometry = Geometry::default();
        let mut device = NullDevice::new();
        let mesh = handle(1, 1);
        stage(&mut geometry, mesh);
        assert!(commit(&mut geometry, &mut device,mesh));
        assert!(geometry.free(&mut device, mesh));
        assert_eq!(geometry.arena.free.iter().map(Vec::len).sum::<usize>(), 2);
        geometry.attach(device.epoch() + 1);
        assert!(geometry.arena.free.iter().all(Vec::is_empty));
        assert_eq!(geometry.arena.pooled, 0);
    }
}
