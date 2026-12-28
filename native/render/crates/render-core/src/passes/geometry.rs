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
//!   UV and colour as the layout names them, interleaved, 32-bit floats: 12 to 48 bytes a vertex), its high 16 the
//!   `mesh_streams` bits of the streams that follow the interleaved vertices. Only the streams a draw binds as vertex
//!   buffers are taken here (`kinds::streams::VERTEX_BUFFERS`: `TANGENT` f32×4, 16 bytes a vertex; `UV2` f32×2, 8;
//!   `COLOR` f32×4, 16, linear rgba, for a mesh whose layout holds no colour); a `layout` naming any other stream
//!   (joints, morphs: task D14's kernel reads those as storage) is refused.
//! - **`vertex_bytes`**: the interleaved vertices (`vertex_count × stride`), then each stream the high bits name, **in
//!   bit order**, `vertex_count` entries each, back to back. Every stride is a multiple of 4, so each stream starts on
//!   4 bytes. `vertex_bytes` must be a whole number of (stride + the streams' bytes) vertices.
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
//! host's next commit, without allocating, until a device takes them or the mesh is freed or allocated again. Only
//! what a device refuses as it is asked: a browser that finds no memory for a buffer says so later, as an uncaptured
//! error (counted by the device's owner), and the mesh counts as sent.

use alloc::vec::Vec;

use render_abi::tables::mesh_vertex_layout;
use render_device::{buffer_usage, BufferDesc, BufferId, Device, DeviceError, DeviceResult};

use super::kinds::streams::{self, At, MESH_STREAMS};
use crate::gpu::LabelText;
use crate::refused::Refused;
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

impl Held {
    const NONE: Held = Held {
        buffer: BufferId::NULL,
        size: 0,
    };
}

/// The arena's free lists: buffers given back, by part, for the next commit to take.
#[derive(Debug, Default)]
struct Arena {
    free: [Vec<Held>; BUFFERS],
    /// The bytes `free` holds.
    pooled: u64,
}

impl Arena {
    /// A buffer of part `part` for `bytes` bytes: the smallest free one that [`fits`], else a new one of `bytes`.
    fn take<D: Device>(&mut self, device: &mut D, part: usize, bytes: u64) -> DeviceResult<Held> {
        let list = &mut self.free[part];
        let mut best: Option<usize> = None;
        for (at, held) in list.iter().enumerate() {
            if fits(held.size, bytes) && best.is_none_or(|b| held.size < list[b].size) {
                best = Some(at);
            }
        }
        if let Some(at) = best {
            let held = list.swap_remove(at);
            self.pooled -= held.size;
            return Ok(held);
        }
        let (label, usage) = part_of(part);
        let buffer = device.buffer_create(&BufferDesc {
            label,
            size: bytes,
            usage: usage | buffer_usage::COPY_DST,
        })?;
        Ok(Held {
            buffer,
            size: bytes,
        })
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

    /// Every buffer of `held` given back.
    fn give_all<D: Device>(&mut self, device: &mut D, held: [Held; BUFFERS]) {
        for (part, held) in held.into_iter().enumerate() {
            self.give(device, part, held);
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
    /// All the vertex bytes: the interleaved vertices, then the streams.
    vertex_bytes: u32,
    index_bytes: u32,
    /// The room `mesh_alloc` made, in 4-byte words so both parts are aligned. Empty once committed.
    staged: Vec<u32>,
    /// A device refused these bytes for good: their room is given back, and nothing is asked again of any device
    /// until the mesh is allocated again.
    refused: bool,
    /// The buffers, by part (the vertices, the indices, each stream); null: none.
    held: [Held; BUFFERS],
    /// The buffers of what the row held before, until the next commit (or a free) gives them back.
    old: [Held; BUFFERS],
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
fn vertex_bytes_of(layout: u16, mask: u16) -> Option<u32> {
    let mut bytes = mesh_vertex_layout::stride(layout)?;
    for stream in &streams::MESH {
        if mask & stream.bit != 0 {
            bytes += stream.stride;
        }
    }
    Some(bytes)
}

/// Every mesh row's geometry, by row, and the arena its buffers come from.
#[derive(Debug, Default)]
pub(super) struct Geometry {
    entries: Vec<Entry>,
    arena: Arena,
    /// The epoch of the device the buffers are of; 0 before the first.
    epoch: u32,
}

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
        let mask = (layout >> 16) as u16;
        let layout = layout & 0xFFFF;
        if mask & !streams::VERTEX_BUFFERS != 0 {
            return core::ptr::null_mut();
        }
        let Some(stride) = vertex_bytes_of(layout as u16, mask) else {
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
        entry.staged.clear();
        if entry.staged.try_reserve_exact(total).is_err() {
            return core::ptr::null_mut();
        }
        entry.staged.resize(total, 0);
        // What the row drew with goes back to the arena at the commit; until then the row has no geometry.
        if !entry.held[0].buffer.is_null() {
            entry.old = core::mem::replace(&mut entry.held, [Held::NONE; BUFFERS]);
        }
        entry.handle = mesh;
        entry.refused = false;
        entry.layout = layout as u16;
        entry.streams = mask;
        entry.vertex_bytes = vertex_bytes;
        entry.index_bytes = index_bytes;
        entry.staged.as_mut_ptr().cast()
    }

    /// `mesh_commit`: `mesh`'s bytes to the device, a buffer of the arena a part. False when nothing was allocated
    /// for the handle. [`Refused`] when the device refused a buffer, or the bytes of one: the bytes then stay, for
    /// another try, unless it refused them for good ([`Self::refused_for_good`]). Every buffer is taken before one is
    /// written, so a try that is refused a buffer writes nothing.
    pub fn commit<D: Device>(&mut self, device: &mut D, mesh: u32) -> Result<bool, Refused> {
        self.attach(device.epoch());
        let Some(entry) = self.entries.get_mut(index_of(mesh) as usize) else {
            return Ok(false);
        };
        if entry.handle != mesh || entry.staged.is_empty() {
            return Ok(false);
        }
        self.arena
            .give_all(device, core::mem::replace(&mut entry.old, [Held::NONE; BUFFERS]));
        let split = words(entry.vertex_bytes);
        // SAFETY: the words are plain bytes, and the slice is the vector's own length.
        let bytes: &[u8] = unsafe {
            core::slice::from_raw_parts(entry.staged.as_ptr().cast(), entry.staged.len() * 4)
        };
        let (vertices, indices) = bytes.split_at(split * 4);
        // the vertex bytes: the interleaved vertices, then each stream the mesh has, one entry a vertex
        let each = vertex_bytes_of(entry.layout, entry.streams).unwrap_or(u32::MAX);
        let count = (entry.vertex_bytes / each) as usize;
        let interleaved = count * mesh_vertex_layout::stride(entry.layout).unwrap_or(0) as usize;
        let (vertices, mut rest) = vertices.split_at(interleaved.min(vertices.len()));
        // the bytes of each part, in the order of `held`: the vertices, the indices, each stream
        let mut parts: [&[u8]; BUFFERS] = [&[]; BUFFERS];
        parts[0] = vertices;
        parts[1] = indices;
        for (at, stream) in streams::MESH.iter().enumerate() {
            if entry.streams & stream.bit != 0 {
                let bytes = (count * stream.stride as usize).min(rest.len());
                let (part, after) = rest.split_at(bytes);
                parts[2 + at] = part;
                rest = after;
            }
        }
        let mut made = [Held::NONE; BUFFERS];
        let mut taken = Ok(());
        for (part, (held, bytes)) in made.iter_mut().zip(parts).enumerate() {
            if taken.is_ok() && !bytes.is_empty() {
                taken = match self.arena.take(device, part, bytes.len() as u64) {
                    Ok(buffer) => {
                        *held = buffer;
                        Ok(())
                    }
                    Err(error) => Err((part, error)),
                };
            }
        }
        for (part, (held, bytes)) in made.iter().zip(parts).enumerate() {
            if taken.is_ok() && !bytes.is_empty() {
                taken = device
                    .buffer_write(held.buffer, 0, bytes)
                    .map_err(|error| (part, error));
            }
        }
        if let Err((part, error)) = taken {
            // the rule first: giving the buffers back asks more of the device
            let refused = Refused {
                what: "buffer",
                label: LabelText::of(part_of(part).0),
                error,
                rule: device.refusal(),
            };
            self.arena.give_all(device, made);
            if for_good(error) {
                entry.staged = Vec::new();
                entry.refused = true;
            }
            return Err(refused);
        }
        entry.held = made;
        entry.staged = Vec::new();
        Ok(true)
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
        let Some(entry) = self.entries.get_mut(index_of(mesh) as usize) else {
            return false;
        };
        if entry.handle != mesh || mesh == 0 {
            return false;
        }
        let entry = core::mem::take(entry);
        self.arena.give_all(device, entry.held);
        self.arena.give_all(device, entry.old);
        true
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
        entry.staged = Vec::new();
        true
    }

    /// The committed geometry of mesh row `row`, if it is the one of `handle`.
    pub fn get(&self, row: u32, handle: u32) -> Option<Mesh> {
        let entry = self.entries.get(row as usize)?;
        if entry.handle != handle || handle == 0 || entry.held[0].buffer.is_null() {
            return None;
        }
        let mut streams = [At::NONE; MESH_STREAMS];
        for (at, out) in streams.iter_mut().enumerate() {
            let buffer = entry.held[2 + at].buffer;
            if !buffer.is_null() {
                *out = At { buffer, offset: 0 };
            }
        }
        Some(Mesh {
            layout: entry.layout,
            vertex: entry.held[0].buffer,
            index: entry.held[1].buffer,
            index_bytes: entry.index_bytes,
            streams,
        })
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
        for entry in &mut self.entries {
            entry.held = [Held::NONE; BUFFERS];
            entry.old = [Held::NONE; BUFFERS];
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

    /// `mesh_free` (class A2; task D24): mesh `mesh`'s geometry given back to the arena ([`Geometry::free`]), for a
    /// mesh row the host frees. Returns whether the row held anything for that handle. Called between frames, as
    /// `mesh_commit` is.
    pub fn mesh_free<D: Device>(&mut self, device: &mut D, mesh: u32) -> bool {
        self.geometry.free(device, mesh)
    }
}

#[cfg(test)]
mod tests {
    use super::{fits, Geometry, POOL_BYTES_MOST};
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

    /// Commits `mesh` on a device that refuses nothing: whether there were bytes to send.
    fn commit(geometry: &mut Geometry, device: &mut NullDevice, mesh: u32) -> bool {
        geometry.commit(device, mesh).unwrap()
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
        // a size that is not whole vertices of the layout and its streams, and a stream no draw binds: refused
        assert!(geometry.alloc(mesh, 3 * 12, INDEX_BYTES, layout).is_null());
        let skinned = u32::from(POSITION) | u32::from(JOINTS) << 16;
        assert!(geometry
            .alloc(mesh, 3 * (12 + 24), INDEX_BYTES, skinned)
            .is_null());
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
