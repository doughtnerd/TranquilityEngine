//! The CPU geometry store (`api-and-models.md` section 5.4, `keptForPicking`): the copy of a mesh's geometry the
//! queries test rays against, kept in the module's memory after its bytes went to the device.
//!
//! **What is kept.** Positions (three `f32` a vertex, 12 bytes) and 32-bit indices, nothing else: a vertex's normal
//! and UV set are left out of the copy, and 16-bit indices are widened, so every mesh is read one way. The design's
//! estimate: 1M vertices and 3M indices cost about 24 MB.
//!
//! **Fed from the bytes the host decoded.** [`GeometryStore::keep`] takes a mesh's vertex and index bytes as
//! `mesh_alloc` lays them out (the vertices interleaved in one of `render_abi`'s `mesh_vertex_layout`s, then the
//! indices, 16 or 32 bits as the mesh row's `index_format` says), the room `mesh_commit` reads before it gives it back.
//! The glue keeps a copy of a mesh whose row has `mesh_flags::HAS_CPU_COPY`; nothing else is kept. A mesh with
//! streams after its interleaved vertices (R108) gives `keep` the interleaved block only: [`interleaved_bytes`] says
//! how long it is, for the core's glue and the page's alike.
//!
//! **By row, under a handle.** An entry is the mesh row's and remembers the handle it was kept for (index in the low
//! 22 bits, generation above). [`GeometryStore::get`] answers only for that handle, so a row freed and handed out
//! again has no geometry until a copy is kept for its new handle; keeping a copy replaces what the row held.
//!
//! **Checked once.** `keep` refuses bytes that are not whole vertices or whole indices, and an index that names no
//! vertex, keeping nothing (the row's copy before is dropped): a query then reads every index without a check.
//!
//! **Memory.** `keep` is the only call that allocates (a row's entry, its two vectors), and it asks with
//! `try_reserve`, so a refused allocation is [`Status::MemoryRefused`], never an abort. The queries allocate nothing.

use super::alloc::vec::Vec;

use render_abi::tables::{mesh_index_format, mesh_stream_bytes, mesh_streams, mesh_vertex_layout};
use render_abi::Status;

/// Bits of a handle that hold its row (the core's `handles::INDEX_BITS`).
pub const INDEX_BITS: u32 = 22;
/// The mask of a handle's row.
pub const INDEX_MASK: u32 = (1 << INDEX_BITS) - 1;

/// The `mesh_streams` bits a mesh may carry after its interleaved vertices: the streams a draw binds as vertex
/// buffers (ruling R108) and those the skin kernel reads (task D14; `render-core`'s `passes::kinds::streams`'
/// `VERTEX_BUFFERS` and `STORAGE_READS`). The core refuses any other bit, and so does the page, so that a mesh the
/// page takes is one the worker's core takes.
const STREAMS: u16 = mesh_streams::TANGENT
    | mesh_streams::UV2
    | mesh_streams::COLOR
    | mesh_streams::JOINTS
    | mesh_streams::JOINTS_8
    | mesh_streams::MORPHS;

/// The bytes one vertex of the interleaved layout `layout` takes, and the bytes it takes in all with the streams
/// `mask` after it (each stream's entry, `render_abi::tables::mesh_stream_bytes`), as the core's geometry counts
/// them: a morph target's delta once a target of `targets`. `None` for a layout that is none, a stream nothing reads,
/// eight influences without the stream they widen, and targets without morphs or morphs without targets.
fn vertex_strides(layout: u16, mask: u16, targets: u8) -> Option<(u32, u32)> {
    let wide = mask & mesh_streams::JOINTS_8 != 0;
    if mask & !STREAMS != 0
        || (wide && mask & mesh_streams::JOINTS == 0)
        || (mask & mesh_streams::MORPHS != 0) != (targets != 0)
    {
        return None;
    }
    let stride = u32::from(mesh_vertex_layout::stride(layout)?);
    let mut total = stride;
    let mut bits = mask;
    while bits != 0 {
        let bit = bits & bits.wrapping_neg();
        let entries = if bit == mesh_streams::MORPHS { u32::from(targets) } else { 1 };
        total += mesh_stream_bytes(bit, wide) * entries;
        bits &= bits - 1;
    }
    Some((stride, total))
}

/// The bytes of the interleaved vertices at the start of a mesh's `vertex_bytes`, laid out as `mesh_alloc`'s
/// `layout` word says (ruling R108, task D14): the `mesh_vertex_layout` in the low 16 bits, the `mesh_streams` bits in
/// the 8 above, the morph targets' count in the top 8; the interleaved vertices first, then each stream's entries in
/// bit order (TANGENT 16 bytes a vertex, UV2 8, COLOR 16, JOINTS 24 or 48, MORPHS 24 a target). All of `vertex_bytes`
/// for a mesh of one stream. What [`GeometryStore::keep`] is to be given: a stream holds no position (of the rest
/// pose: a morph's deltas are not one).
///
/// `None` when the word is not one a mesh's bytes can have (as the core's geometry refuses: a layout that is none,
/// streams that do not go together) or `vertex_bytes` is not whole vertices of it.
pub fn interleaved_bytes(layout: u32, vertex_bytes: u32) -> Option<u32> {
    let (stride, per_vertex) =
        vertex_strides(layout as u16, (layout >> 16) as u16 & 0xFF, (layout >> 24) as u8)?;
    if !vertex_bytes.is_multiple_of(per_vertex) {
        return None;
    }
    Some(vertex_bytes / per_vertex * stride)
}

/// One mesh row's copy.
#[derive(Debug, Default)]
struct Entry {
    /// The handle the copy was kept for; 0: none.
    handle: u32,
    /// Three `f32` a vertex.
    positions: Vec<f32>,
    indices: Vec<u32>,
}

/// A mesh's kept geometry, as a query reads it: `positions` three a vertex, `indices` three a triangle, every one
/// below `positions.len() / 3`.
#[derive(Clone, Copy, Debug)]
pub struct Geometry<'a> {
    pub positions: &'a [f32],
    pub indices: &'a [u32],
}

/// Every kept mesh's geometry, by mesh row. See the module's documentation.
#[derive(Debug, Default)]
pub struct GeometryStore {
    entries: Vec<Entry>,
}

impl GeometryStore {
    /// An empty store; allocates nothing.
    pub const fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    /// Keeps the geometry of mesh `mesh` (its handle) from `vertex` (whole vertices of `layout`) and `index` (whole
    /// indices of `index_format`, `mesh_index_format`), replacing what the row held.
    ///
    /// [`Status::BadArgument`], keeping nothing for the row: the null handle, a layout or index format that is none,
    /// bytes that are not whole vertices or indices, an index count that is not whole triangles, or an index past the
    /// last vertex. [`Status::MemoryRefused`] when the copy could not be allocated (the row is then empty too).
    pub fn keep(
        &mut self,
        mesh: u32,
        layout: u16,
        vertex: &[u8],
        index_format: u8,
        index: &[u8],
    ) -> Status {
        let row = (mesh & INDEX_MASK) as usize;
        if row == 0 {
            return Status::BadArgument;
        }
        // whatever the row held goes, kept or refused
        if let Some(entry) = self.entries.get_mut(row) {
            entry.handle = 0;
            entry.positions.clear();
            entry.indices.clear();
        }
        let Some(stride) = mesh_vertex_layout::stride(layout) else {
            return Status::BadArgument;
        };
        let index_size = match index_format {
            mesh_index_format::U16 => 2,
            mesh_index_format::U32 => 4,
            _ => return Status::BadArgument,
        };
        let stride = stride as usize;
        if vertex.len() % stride != 0 || index.len() % index_size != 0 {
            return Status::BadArgument;
        }
        let vertices = vertex.len() / stride;
        let count = index.len() / index_size;
        if count % 3 != 0 {
            return Status::BadArgument;
        }
        let read = |i: usize| -> u32 {
            let at = i * index_size;
            if index_size == 2 {
                u32::from(u16::from_le_bytes([index[at], index[at + 1]]))
            } else {
                u32::from_le_bytes([index[at], index[at + 1], index[at + 2], index[at + 3]])
            }
        };
        if (0..count).any(|i| read(i) as usize >= vertices) {
            return Status::BadArgument;
        }

        if row >= self.entries.len() {
            let more = row + 1 - self.entries.len();
            if self.entries.try_reserve(more).is_err() {
                return Status::MemoryRefused;
            }
            self.entries.resize_with(row + 1, Entry::default);
        }
        let entry = &mut self.entries[row];
        if entry.positions.try_reserve_exact(vertices * 3).is_err()
            || entry.indices.try_reserve_exact(count).is_err()
        {
            entry.positions = Vec::new();
            entry.indices = Vec::new();
            return Status::MemoryRefused;
        }
        let f32_at = |at: usize| {
            f32::from_le_bytes([vertex[at], vertex[at + 1], vertex[at + 2], vertex[at + 3]])
        };
        for v in 0..vertices {
            let at = v * stride;
            entry
                .positions
                .extend_from_slice(&[f32_at(at), f32_at(at + 4), f32_at(at + 8)]);
        }
        entry.indices.extend((0..count).map(read));
        entry.handle = mesh;
        Status::Ok
    }

    /// Drops the copy of mesh `mesh` (its handle), if the row holds one for it, and gives its memory back.
    pub fn forget(&mut self, mesh: u32) {
        if let Some(entry) = self.entries.get_mut((mesh & INDEX_MASK) as usize) {
            if entry.handle == mesh && mesh != 0 {
                *entry = Entry::default();
            }
        }
    }

    /// Drops every copy (a core disposed, or a full resync that sends the meshes again).
    pub fn clear(&mut self) {
        self.entries = Vec::new();
    }

    /// The geometry kept for mesh `mesh` (its handle), or `None`: nothing kept for the row, or kept for another
    /// handle of it.
    pub fn get(&self, mesh: u32) -> Option<Geometry<'_>> {
        let entry = self.entries.get((mesh & INDEX_MASK) as usize)?;
        if entry.handle == 0 || entry.handle != mesh {
            return None;
        }
        Some(Geometry {
            positions: &entry.positions,
            indices: &entry.indices,
        })
    }

    /// The geometry row `row` holds, whatever its handle, with that handle; `None` for none. What a query reads for a
    /// drawable's `mesh` column, which names a row (the host writes the mesh's row; the generation it checks is the
    /// mesh table's).
    pub fn at_row(&self, row: u32) -> Option<(u32, Geometry<'_>)> {
        let entry = self.entries.get((row & INDEX_MASK) as usize)?;
        if entry.handle == 0 {
            return None;
        }
        Some((
            entry.handle,
            Geometry {
                positions: &entry.positions,
                indices: &entry.indices,
            },
        ))
    }

    /// The bytes the kept copies take (their positions and indices, not the vectors' spare room).
    pub fn bytes(&self) -> usize {
        self.entries
            .iter()
            .map(|e| (e.positions.len() + e.indices.len()) * 4)
            .sum()
    }
}
