//! The geometry the passes draw with (`api-and-models.md` section 5.3, `mesh_alloc` and `mesh_commit`): for a mesh
//! row, the vertex and index bytes the host decoded, then the device's two buffers.
//!
//! **The two calls.** `mesh_alloc(mesh, vertex_bytes, index_bytes, layout)` makes room in the module's memory and
//! returns where it is: the vertex bytes first, then the index bytes from the next 4-byte boundary, so the host can
//! lay a `Float32Array` on the one and a `Uint16Array` or `Uint32Array` on the other. `mesh_commit(mesh)` makes the
//! two buffers on the device, writes the bytes, and gives the room back: the core keeps no copy. A mesh is drawn
//! from the commit on.
//!
//! **A vertex** is 32-bit floats, interleaved, in the order its layout names (`render_abi`'s `mesh_vertex_layout`):
//! position, normal, UV. **An index** is 16 or 32 bits, as the mesh row's `index_format` says; the index bytes
//! are a whole number of 16-bit values either way.
//!
//! **A mesh of several streams** (CM3's seam S0e; `layouts.md` section 12, "Meshes of several streams"). The
//! `layout` argument's low 16 bits are the `mesh_vertex_layout`, its high 16 the `mesh_streams` bits of the streams
//! that follow the interleaved vertices in the vertex bytes, in bit order, one entry a vertex each: the streams a
//! draw binds as vertex buffers (`kinds::streams::VERTEX_BUFFERS`: tangents, a second UV set, colours). The commit
//! gives each a buffer of its own, and a committed mesh says where each is ([`Mesh::streams`]: a buffer and a byte
//! offset, so task D24's arena, which keeps many meshes in one buffer, changes this file and no pass). The streams a
//! compute kernel reads as storage (joints, morphs) are not taken here yet: task D14 says how they cross.
//!
//! **A row used again.** The entry is the mesh row's, and remembers the handle it was filled for: a batch that
//! names the row under another handle (the row was freed and given out again) finds no geometry until the host
//! allocates and commits for the new handle. The buffers of the handle before are destroyed by that commit.
//!
//! **A new device.** Every buffer is the device's that made it. When a commit or a seam is handed another device
//! ([`Geometry::attach`]) each mesh is as it was before its commit, without its bytes: the host allocates and
//! commits its meshes again, as it did for the first device.
//!
//! **A commit with no device** ([`Geometry::unstage`], task C8b): the bytes are given back, not kept for a device
//! that may never come. The queries have taken their copy by then (`mesh_commit` copies a mesh marked for picking
//! first), and no caller counts on staged bytes: the cascades' upload commits only once the core has its device, and
//! after a lost device it allocates and commits every mesh again for the next (`babylon/casterGeometry.ts`). A
//! commit with a device after that finds nothing to send, as for a mesh never allocated.

use alloc::vec::Vec;

use render_abi::tables::mesh_vertex_layout;
use render_device::{buffer_usage, BufferDesc, BufferId, Device};

use super::kinds::streams::{self, At, MESH_STREAMS};
use crate::scene::handles::index_of;

/// The buffers a mesh row has at most: its vertices, its indices, and one a stream.
const BUFFERS: usize = 2 + MESH_STREAMS;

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
    vertex: BufferId,
    index: BufferId,
    /// The streams' buffers, by index of `streams::MESH`; null for a stream the mesh has not.
    stream_buffers: [BufferId; MESH_STREAMS],
    /// The buffers of what the row held before, until the next commit destroys them.
    old: [BufferId; BUFFERS],
}

/// A committed mesh, as a draw needs it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Mesh {
    pub layout: u16,
    pub vertex: BufferId,
    pub index: BufferId,
    pub index_bytes: u32,
    /// Where each of the mesh's vertex-buffer streams is, by index of `streams::MESH`; none for a stream the mesh
    /// has not.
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

/// Every mesh row's geometry, by row.
#[derive(Debug, Default)]
pub(super) struct Geometry {
    entries: Vec<Entry>,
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
        // What the row drew with is destroyed by the commit; until then the row has no geometry.
        if !entry.vertex.is_null() {
            entry.old = [BufferId::NULL; BUFFERS];
            entry.old[0] = entry.vertex;
            entry.old[1] = entry.index;
            entry.old[2..].copy_from_slice(&entry.stream_buffers);
            entry.vertex = BufferId::NULL;
            entry.index = BufferId::NULL;
            entry.stream_buffers = [BufferId::NULL; MESH_STREAMS];
        }
        entry.handle = mesh;
        entry.layout = layout as u16;
        entry.streams = mask;
        entry.vertex_bytes = vertex_bytes;
        entry.index_bytes = index_bytes;
        entry.staged.as_mut_ptr().cast()
    }

    /// `mesh_commit`: `mesh`'s bytes to the device. False when nothing was allocated for the handle, or the device
    /// refused a buffer; the bytes then stay, for another try.
    pub fn commit<D: Device>(&mut self, device: &mut D, mesh: u32) -> bool {
        self.attach(device.epoch());
        let Some(entry) = self.entries.get_mut(index_of(mesh) as usize) else {
            return false;
        };
        if entry.handle != mesh || entry.staged.is_empty() {
            return false;
        }
        for old in core::mem::take(&mut entry.old) {
            if !old.is_null() {
                device.buffer_destroy(old);
            }
        }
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
        // what the mesh's buffers are made of, in the order of `made`: the vertices, the indices, each stream
        let mut parts: [(&'static str, u32, &[u8]); BUFFERS] = [("", 0, &[]); BUFFERS];
        parts[0] = ("cascades/casters/vertices", buffer_usage::VERTEX, vertices);
        parts[1] = ("cascades/casters/indices", buffer_usage::INDEX, indices);
        for (at, stream) in streams::MESH.iter().enumerate() {
            if entry.streams & stream.bit != 0 {
                let bytes = (count * stream.stride as usize).min(rest.len());
                let (part, after) = rest.split_at(bytes);
                parts[2 + at] = (stream.label, buffer_usage::VERTEX, part);
                rest = after;
            }
        }
        let mut made = [BufferId::NULL; BUFFERS];
        let mut refused = false;
        for (buffer, (label, usage, bytes)) in made.iter_mut().zip(parts) {
            if bytes.is_empty() {
                continue;
            }
            let created = device
                .buffer_create(&BufferDesc {
                    label,
                    size: bytes.len() as u64,
                    usage: usage | buffer_usage::COPY_DST,
                })
                .and_then(|id| {
                    *buffer = id;
                    device.buffer_write(id, 0, bytes)
                });
            if created.is_err() {
                refused = true;
                break;
            }
        }
        if refused {
            for buffer in made {
                if !buffer.is_null() {
                    device.buffer_destroy(buffer);
                }
            }
            return false;
        }
        entry.vertex = made[0];
        entry.index = made[1];
        entry.stream_buffers.copy_from_slice(&made[2..]);
        entry.staged = Vec::new();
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
        (entry.handle == handle && handle != 0 && !entry.vertex.is_null()).then_some(Mesh {
            layout: entry.layout,
            vertex: entry.vertex,
            index: entry.index,
            index_bytes: entry.index_bytes,
            streams: entry.stream_buffers.map(At::whole),
        })
    }

    /// Says which device the buffers are asked of from now on (its `Device::epoch`). When it is another than the
    /// one before, no buffer made on that one is this one's, and none is destroyed here (its id may name something
    /// else now): every mesh is uncommitted again. A commit and a seam both say it, whichever comes first on a
    /// device.
    pub fn attach(&mut self, epoch: u32) {
        if epoch == self.epoch {
            return;
        }
        self.epoch = epoch;
        for entry in &mut self.entries {
            entry.vertex = BufferId::NULL;
            entry.index = BufferId::NULL;
            entry.stream_buffers = [BufferId::NULL; MESH_STREAMS];
            entry.old = [BufferId::NULL; BUFFERS];
        }
    }
}

impl super::PassesState {
    /// `mesh_commit` with no device (class A2): gives back the room `mesh_alloc` made for `mesh`
    /// ([`Geometry::unstage`]). Returns whether there was any.
    pub fn mesh_unstage(&mut self, mesh: u32) -> bool {
        self.geometry.unstage(mesh)
    }
}

#[cfg(test)]
mod tests {
    use super::Geometry;
    use render_abi::tables::mesh_vertex_layout::POSITION;
    use render_null::{MadeKind, NullDevice};

    use crate::scene::handles::handle;

    /// A mesh of one triangle: 36 vertex bytes and three 32-bit indices.
    const VERTEX_BYTES: u32 = 36;
    const INDEX_BYTES: u32 = 12;

    fn stage(geometry: &mut Geometry, mesh: u32) {
        let at = geometry.alloc(mesh, VERTEX_BYTES, INDEX_BYTES, u32::from(POSITION));
        assert!(!at.is_null());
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
        assert!(!geometry.commit(&mut device, mesh));
        assert!(device.log().writes.is_empty());
        assert_eq!(device.log().made_of(MadeKind::Buffer).count(), 0);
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
        assert!(!geometry.commit(&mut device, a));
        assert!(geometry.commit(&mut device, b));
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
        assert!(geometry.commit(&mut device, mesh));
        assert_eq!(device.log().made_of(MadeKind::Buffer).count(), 2);
    }

    #[test]
    fn a_mesh_of_several_streams_commits_a_buffer_a_stream_and_names_each_by_its_bit() {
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
        assert!(geometry.alloc(mesh, 3 * (12 + 24), INDEX_BYTES, skinned).is_null());
        let at = geometry.alloc(mesh, vertex_bytes, INDEX_BYTES, layout);
        assert!(!at.is_null());
        let mut device = NullDevice::new();
        assert!(geometry.commit(&mut device, mesh));
        let sizes: alloc::vec::Vec<u64> = device
            .log()
            .writes
            .iter()
            .map(|write| write.bytes)
            .collect();
        assert_eq!(sizes, [36, u64::from(INDEX_BYTES), 48, 48]);
        let got = geometry.get(5, mesh).expect("committed");
        assert_eq!(device.buffer(got.vertex).expect("made").size, 36);
        let [tangents, uv2, colours] = got.streams;
        assert!(uv2.is_none(), "the mesh has no second UV set");
        assert_eq!(device.buffer(tangents.buffer).expect("made").size, 48);
        assert_eq!(device.buffer(colours.buffer).expect("made").size, 48);
        assert_ne!(tangents.buffer, colours.buffer);
        // a draw's mask: the streams the mesh has, or the draw is left out
        assert_eq!(got.streams_of(streams), Some([tangents, uv2, colours]));
        assert_eq!(got.streams_of(TANGENT).expect("has it")[2], uv2, "not named: none");
        assert_eq!(got.streams_of(UV2), None);
        assert_eq!(got.streams_of(JOINTS), Some([uv2; 3]), "a storage read binds nothing");
        // allocated again with fewer streams: the old buffers are destroyed by the commit, the streams' too
        let layout = u32::from(POSITION);
        assert!(!geometry.alloc(mesh, 36, INDEX_BYTES, layout).is_null());
        assert!(geometry.commit(&mut device, mesh));
        assert!(device.buffer(tangents.buffer).is_none());
        assert!(device.buffer(colours.buffer).is_none());
        assert_eq!(geometry.get(5, mesh).expect("committed").streams, [uv2; 3]);
    }
}
