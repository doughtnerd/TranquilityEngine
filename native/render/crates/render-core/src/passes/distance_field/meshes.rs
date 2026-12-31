//! The meshes' own fields as the host sends them (the record [`MeshField`] and its voxels), by the scene's mesh rows.
//! The core keeps the voxels: a mesh that comes near the camera again, a repacked atlas and a new device write them
//! again, and none of the three can ask the host.

use alloc::boxed::Box;
use alloc::vec::Vec;

use render_abi::{MeshField, Status};

use super::atlas::{FieldBox, Upload, PAGE_SIZE};
use super::instances::Bounds;
use crate::scene::handles::{generation_of, index_of};

/// A mesh's field.
#[derive(Debug)]
struct Sent {
    field: FieldBox,
    /// Level 0, then its mip.
    voxels: Vec<u8>,
    /// From the space the mesh is drawn in to the one its field is baked in, when they are two.
    unpose: Option<[f32; 16]>,
}

/// A row of the mesh table.
#[derive(Debug, Default)]
struct Row {
    /// The mesh the field is of; 0: it has none.
    mesh: u32,
    /// Sent since the table was last followed ([`Meshes::follow`]).
    new: bool,
    /// It is among the rows told.
    told: bool,
    sent: Option<Box<Sent>>,
}

/// The fields, by mesh row.
#[derive(Debug, Default)]
pub struct Meshes {
    rows: Vec<Row>,
    /// Mesh rows whose field came, changed or went, each once.
    told: Vec<u32>,
    count: u32,
    bytes: u64,
}

impl Meshes {
    /// A mesh's field (`MeshField`'s notes say the voxels), in place of the one it had; one with an empty side takes
    /// it away. `unpose`: the matrix from the mesh's space to its field's, when the mesh is drawn in its node's space
    /// (the inverse of `babylon/distanceFieldFeed.ts`' pose). [`Status::BadArgument`], and nothing changed, for no
    /// mesh, a box that is none or has more than 256 voxels a side, or voxels that are not as many as it says.
    pub fn send(&mut self, record: &MeshField, voxels: &[u8], unpose: Option<&[f32; 16]>) -> Status {
        let row = index_of(record.mesh) as usize;
        let field = FieldBox {
            min: record.min,
            voxel: record.voxel,
            dims: record.dims.map(u32::from),
        };
        let none = field.dims.contains(&0);
        let boxed = field.min.iter().all(|v| v.is_finite()) && field.voxel.is_finite() && field.voxel > 0.0;
        let fits = field.dims.iter().all(|&d| d <= PAGE_SIZE);
        let posed = unpose.is_none_or(|m| m.iter().all(|v| v.is_finite()));
        let whole = if none { 0 } else { field.bytes(0) + field.bytes(1) };
        if row == 0 || voxels.len() as u64 != whole || !(none || boxed && fits && posed) {
            return Status::BadArgument;
        }
        let mut kept = Vec::new();
        let rows = self.rows.len().max(row + 1);
        if kept.try_reserve_exact(voxels.len()).is_err()
            || self.rows.try_reserve(rows - self.rows.len()).is_err()
            || self.told.try_reserve(rows - self.told.len()).is_err()
        {
            return Status::MemoryRefused;
        }
        self.rows.resize_with(rows, Row::default);
        self.drop_row(row);
        if !none {
            kept.extend_from_slice(voxels);
            self.count += 1;
            self.bytes += kept.len() as u64;
            let sent = Sent { field, voxels: kept, unpose: unpose.copied() };
            let held = &mut self.rows[row];
            (held.mesh, held.new, held.sent) = (record.mesh, true, Some(Box::new(sent)));
        }
        Status::Ok
    }

    fn drop_row(&mut self, row: usize) {
        let held = &mut self.rows[row];
        held.mesh = 0;
        if let Some(sent) = held.sent.take() {
            self.count -= 1;
            self.bytes -= sent.voxels.len() as u64;
        }
        if !core::mem::replace(&mut held.told, true) {
            self.told.push(row as u32);
        }
    }

    /// Drops the fields of meshes the scene freed: `generations` is the mesh table's. Of a page made again
    /// (`new_page`) only what it sent itself stays.
    pub fn follow(&mut self, generations: &[u16], new_page: bool) {
        for row in 0..self.rows.len() {
            let Row { mesh, new, .. } = &mut self.rows[row];
            if *mesh == 0 {
                continue;
            }
            let new = core::mem::take(new);
            let lives = generations.get(row) == Some(&generation_of(*mesh));
            if !lives || new_page && !new {
                self.drop_row(row);
            }
        }
    }

    /// The next mesh row whose field came, changed or went and that was not handed over yet.
    pub fn next_told(&mut self) -> Option<usize> {
        let row = self.told.pop()? as usize;
        self.rows[row].told = false;
        Some(row)
    }

    /// Mesh `row`'s measures.
    pub fn field(&self, row: usize) -> Option<&FieldBox> {
        Some(&self.rows.get(row)?.sent.as_ref()?.field)
    }

    /// The box and the pose of the field of mesh `handle`, when it has one.
    pub fn of(&self, handle: u32) -> Option<(Bounds, Option<&[f32; 16]>)> {
        let held = self.rows.get(index_of(handle) as usize)?;
        let sent = held.sent.as_ref()?;
        let FieldBox { min, voxel, dims } = sent.field;
        let bounds = core::array::from_fn(|i| match i < 3 {
            true => min[i],
            false => (f64::from(min[i - 3]) + f64::from(dims[i - 3]) * f64::from(voxel)) as f32,
        });
        (held.mesh == handle).then_some((bounds, sent.unpose.as_ref()))
    }

    /// The bytes of a box of the atlas; none when the mesh has another field by now.
    pub fn voxels(&self, upload: &Upload) -> Option<&[u8]> {
        let sent = self.rows.get(upload.mesh as usize)?.sent.as_ref()?;
        let first = sent.field.bytes(0) as usize;
        let voxels = match upload.level {
            0 => &sent.voxels[..first],
            _ => &sent.voxels[first..],
        };
        (voxels.len() as u64 == upload.dims.iter().map(|&d| u64::from(d)).product()).then_some(voxels)
    }

    /// Meshes with a field, and the bytes kept of them.
    pub fn held(&self) -> (u32, u64) {
        (self.count, self.bytes)
    }
}
