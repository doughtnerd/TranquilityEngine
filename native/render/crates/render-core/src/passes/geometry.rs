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
//! **A row used again.** The entry is the mesh row's, and remembers the handle it was filled for: a batch that
//! names the row under another handle (the row was freed and given out again) finds no geometry until the host
//! allocates and commits for the new handle. The buffers of the handle before are destroyed by that commit.
//!
//! **A new device.** Every buffer is the device's that made it. When a commit or a seam is handed another device
//! ([`Geometry::attach`]) each mesh is as it was before its commit, without its bytes: the host allocates and
//! commits its meshes again, as it did for the first device.

use alloc::vec::Vec;

use render_abi::tables::mesh_vertex_layout;
use render_device::{buffer_usage, BufferDesc, BufferId, Device};

use crate::scene::handles::index_of;

/// One mesh row's geometry.
#[derive(Debug, Default)]
struct Entry {
    /// The mesh handle the bytes are of; 0: the row has none.
    handle: u32,
    layout: u16,
    vertex_bytes: u32,
    index_bytes: u32,
    /// The room `mesh_alloc` made, in 4-byte words so both parts are aligned. Empty once committed.
    staged: Vec<u32>,
    vertex: BufferId,
    index: BufferId,
    /// The buffers of what the row held before, until the next commit destroys them.
    old: [BufferId; 2],
}

/// A committed mesh, as a draw needs it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Mesh {
    pub layout: u16,
    pub vertex: BufferId,
    pub index: BufferId,
    pub index_bytes: u32,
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
    /// `mesh_alloc`: room for `mesh`'s bytes. Null when the handle names no row, the layout is none, a size is 0
    /// or not whole vertices (16-bit indices), or there is no memory.
    pub fn alloc(
        &mut self,
        mesh: u32,
        vertex_bytes: u32,
        index_bytes: u32,
        layout: u32,
    ) -> *mut u8 {
        let row = index_of(mesh) as usize;
        let stride = u16::try_from(layout)
            .ok()
            .and_then(mesh_vertex_layout::stride);
        let Some(stride) = stride else {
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
            entry.old = [entry.vertex, entry.index];
            entry.vertex = BufferId::NULL;
            entry.index = BufferId::NULL;
        }
        entry.handle = mesh;
        entry.layout = layout as u16;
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
        let made = (|| {
            let vertex = device.buffer_create(&BufferDesc {
                label: "cascades/casters/vertices",
                size: vertices.len() as u64,
                usage: buffer_usage::VERTEX | buffer_usage::COPY_DST,
            })?;
            let index = match device.buffer_create(&BufferDesc {
                label: "cascades/casters/indices",
                size: indices.len() as u64,
                usage: buffer_usage::INDEX | buffer_usage::COPY_DST,
            }) {
                Ok(index) => index,
                Err(error) => {
                    device.buffer_destroy(vertex);
                    return Err(error);
                }
            };
            let written = device
                .buffer_write(vertex, 0, vertices)
                .and_then(|()| device.buffer_write(index, 0, indices));
            if let Err(error) = written {
                device.buffer_destroy(vertex);
                device.buffer_destroy(index);
                return Err(error);
            }
            Ok((vertex, index))
        })();
        let Ok((vertex, index)) = made else {
            return false;
        };
        entry.vertex = vertex;
        entry.index = index;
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
            entry.old = [BufferId::NULL; 2];
        }
    }
}
