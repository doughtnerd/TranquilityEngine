//! A host for the passes' tests, on the casters' host (`casters_host`, which stands in for batching; `plan_whole`
//! runs the product's own plan instead, with batching real): it writes what the feed writes for the cascade pass
//! (the cascade views' matrices, biases and layers; a mesh's layout, counts and geometry; a material's cutout
//! values; a batch's submeshes) through the addresses
//! `table_column_ptr` gives and the passes' own entry points (`mesh_alloc`, `mesh_commit`), runs the frame's plan
//! as far as `passes::run`, and calls the seams through `frame::execute_seam`. Nothing here reaches inside a stage.
//!
//! The seam proof's page (`spikes/render-core/seam`) builds this file into its module, so it names nothing a
//! browser lacks.

#![allow(dead_code)]

#[path = "../casters_host/mod.rs"]
pub mod casters_host;

use casters_host::cull_host::common;
use casters_host::{Cascade, Host, BATCH, CASCADE, DRAWABLE, INSTANCES, MATERIAL, MESH, SUBMESH};
use render_abi::tables::{mesh_index_format, mesh_vertex_layout};
use render_abi::{Batch, CascadeView, Drawable, Instance, Material, Mesh, Submesh};
use render_core::{frame, passes, Capacities, Status};
use render_device::Device;

/// The one dirty group of the batch, mesh, submesh and material tables.
const ALL: u8 = 1;

/// What the feed writes of a cascade view for the pass.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub layer: u8,
    pub flags: u16,
    pub slot: u16,
    pub view_projection: [f32; 16],
    pub depth_bias: f32,
    pub normal_bias: f32,
    pub min_z: f32,
    pub max_z: f32,
    /// The direction the light travels.
    pub light: [f32; 3],
}

/// A submesh of a batch: its indices and its material slot.
#[derive(Clone, Copy, Debug)]
pub struct Part {
    pub index_start: u32,
    pub index_count: u32,
    pub slot: u16,
}

pub struct Scene {
    pub host: Host,
    views: Vec<View>,
    /// A drawable row's fade, for the instance streams.
    fades: Vec<(u32, f32)>,
    /// Each drawable made, by handle, with its batch's handle; and how many of them have what batching reads.
    made: Vec<(u32, u32)>,
    listed: usize,
}

impl Scene {
    pub fn new(capacities: Capacities) -> Scene {
        Scene {
            host: Host::new(capacities),
            views: Vec::new(),
            fades: Vec::new(),
            made: Vec::new(),
            listed: 0,
        }
    }

    /// A cascade view that keeps every caster. Returns its row.
    pub fn view(&mut self, view: View) -> u16 {
        self.host.cascades.push(Cascade {
            planes: Vec::new(),
            size: [0.0; 4],
        });
        self.views.push(view);
        (self.views.len() - 1) as u16
    }

    pub fn set_view(&mut self, row: u16, view: View) {
        self.views[row as usize] = view;
    }

    /// A cascade pass over cascade view `view`. Returns its row.
    pub fn pass(&mut self, view: u16, which: u8) -> usize {
        self.host.cascade_pass(view, which, 0)
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            table,
            column,
            row,
            value,
            ALL,
            log_rows,
        );
    }

    /// `frame_begin`, then the rows the host writes every frame: the passes and the cascade views.
    pub fn begin(&mut self) {
        self.host.begin();
        for (row, view) in self.views.clone().into_iter().enumerate() {
            self.put(CASCADE, CascadeView::layer.index(), row, view.layer);
            self.put(CASCADE, CascadeView::flags.index(), row, view.flags);
            self.put(CASCADE, CascadeView::texture_slot.index(), row, view.slot);
            self.put(
                CASCADE,
                CascadeView::view_projection.index(),
                row,
                view.view_projection,
            );
            self.put(
                CASCADE,
                CascadeView::depth_bias.index(),
                row,
                view.depth_bias,
            );
            self.put(
                CASCADE,
                CascadeView::normal_bias.index(),
                row,
                view.normal_bias,
            );
            self.put(CASCADE, CascadeView::min_z.index(), row, view.min_z);
            self.put(CASCADE, CascadeView::max_z.index(), row, view.max_z);
            let [x, y, z] = view.light;
            self.put(CASCADE, CascadeView::light_dir.index(), row, [x, y, z, 0.0]);
        }
    }

    /// A mesh row for `vertices` in layout `layout` and `indices` (32 bits each when `wide`, else 16): its box, its
    /// layout, its index format and its counts. The geometry itself is [`Self::upload`]'s.
    pub fn mesh(&mut self, layout: u16, vertices: &[f32], indices: &[u32], wide: bool) -> u32 {
        let stride = mesh_vertex_layout::stride(layout).expect("a vertex layout") as usize / 4;
        let mut local = [f32::MAX, f32::MAX, f32::MAX, f32::MIN, f32::MIN, f32::MIN];
        for vertex in vertices.chunks_exact(stride) {
            for axis in 0..3 {
                local[axis] = local[axis].min(vertex[axis]);
                local[3 + axis] = local[3 + axis].max(vertex[axis]);
            }
        }
        let mesh = self.host.mesh(local, 0);
        let row = common::row(mesh);
        self.write(MESH, Mesh::vertex_layout.index(), row, layout);
        let format = if wide {
            mesh_index_format::U32
        } else {
            mesh_index_format::U16
        };
        self.write(MESH, Mesh::index_format.index(), row, format);
        let count = (vertices.len() / stride) as u32;
        self.write(MESH, Mesh::vertex_count.index(), row, count);
        self.write(MESH, Mesh::index_count.index(), row, indices.len() as u32);
        mesh
    }

    /// `mesh_alloc`, the bytes, `mesh_commit`. False when the core gave no room.
    pub fn upload<D: Device>(
        &mut self,
        device: &mut D,
        mesh: u32,
        layout: u16,
        vertices: &[f32],
        indices: &[u32],
        wide: bool,
    ) -> bool {
        let vertex_bytes = vertices.len() * 4;
        let index_bytes = indices.len() * if wide { 4 } else { 2 };
        let room = passes::mesh_alloc(
            &mut self.host.core.passes,
            mesh,
            vertex_bytes as u32,
            index_bytes as u32,
            u32::from(layout),
        );
        if room.is_null() {
            return false;
        }
        // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
        unsafe {
            let at = room.cast::<f32>();
            for (i, &value) in vertices.iter().enumerate() {
                at.add(i).write(value);
            }
            let at = room.add(vertex_bytes.next_multiple_of(4));
            for (i, &index) in indices.iter().enumerate() {
                if wide {
                    at.cast::<u32>().add(i).write(index);
                } else {
                    at.cast::<u16>().add(i).write(index as u16);
                }
            }
        }
        let core = &mut self.host.core;
        passes::mesh_commit(&mut core.passes, &mut core.frame.results, device, mesh);
        true
    }

    /// A material row: its surface and flags, and its cutout values (`texture`: the alpha texture's id, 0 for
    /// none; `uv`: scale x, y, offset x, y).
    pub fn material(
        &mut self,
        surface: u8,
        flags: u8,
        cutoff: f32,
        texture: u32,
        uv: [f32; 4],
    ) -> u32 {
        let material = self.host.material(surface, flags);
        let row = common::row(material);
        self.write(MATERIAL, Material::alpha_cutoff.index(), row, cutoff);
        self.write(MATERIAL, Material::alpha_slot.index(), row, texture);
        self.write(MATERIAL, Material::alpha_uv.index(), row, uv);
        material
    }

    /// A batch that casts, with the flags `flags` besides: `mesh` in `parts`, each part drawn with the material
    /// row `material` plus its slot, of `materials` rows.
    pub fn batch(
        &mut self,
        flags: u16,
        mesh: u32,
        material: u32,
        materials: u16,
        parts: &[Part],
    ) -> u32 {
        let slots: Vec<u16> = parts.iter().map(|part| part.slot).collect();
        let first = self.host.submeshes(&slots);
        for (i, part) in parts.iter().enumerate() {
            let row = first as usize + i;
            self.write(SUBMESH, Submesh::index_start.index(), row, part.index_start);
            self.write(SUBMESH, Submesh::index_count.index(), row, part.index_count);
        }
        let batch = self
            .host
            .batch(flags, mesh, material, first, parts.len() as u16);
        self.write(
            BATCH,
            Batch::material_count.index(),
            common::row(batch),
            materials,
        );
        batch
    }

    /// A drawable that casts with `batch` at `world`, with the flags `flags` besides; `fade` is its entry of the
    /// fade stream where its batch crossfades.
    pub fn instance(&mut self, batch: u32, world: [f32; 16], flags: u16, fade: f32) -> u32 {
        let handle = self.host.caster(batch, world, flags);
        self.fades.push((common::row(handle) as u32, fade));
        self.made.push((handle, batch));
        handle
    }

    /// The frame's plan by the product's own `plan`: every stage real, batching included. Before it, each new
    /// drawable gets what batching reads and the casters' host does not write: every layer, no visibility slot, a
    /// `sort_id` in the order the drawables were made, and its batch at every level, drawn and cast. (A crossfade
    /// needs a visibility slot and the view's inputs; this host writes none, so no instance fades here.)
    pub fn plan_whole(&mut self) {
        let log_rows = self.host.capacities.log_rows;
        let flags = common::group("FLAGS");
        let mesh = common::group("MESH");
        for at in self.listed..self.made.len() {
            let (handle, batch) = self.made[at];
            let row = common::row(handle);
            let batches = [common::row(batch) as u32; 8];
            let core = &mut self.host.core;
            let layers = Drawable::layer_mask.index();
            common::write(core, DRAWABLE, layers, row, u32::MAX, flags, log_rows);
            let slot = Drawable::vis_slot.index();
            common::write(core, DRAWABLE, slot, row, u32::MAX, flags, log_rows);
            let sort = Drawable::sort_id.index();
            common::write(core, DRAWABLE, sort, row, at as u32 + 1, flags, log_rows);
            let level = Drawable::level_batch.index();
            common::write(core, DRAWABLE, level, row, batches, mesh, log_rows);
            let caster = Drawable::caster_batch.index();
            common::write(core, DRAWABLE, caster, row, batches, mesh, log_rows);
        }
        self.listed = self.made.len();
        frame::plan(&mut self.host.core);
    }

    /// The frame's plan: the stages before the casters and batching's part (the casters' host), the casters
    /// stage, then the passes'.
    pub fn plan(&mut self) {
        self.host.prepare();
        // batching writes each instance's fade; the casters' host writes a marker there
        let entries = self.host.core.frame.batch.instances as usize;
        for at in 0..entries {
            let row: u32 = common::read(
                &mut self.host.core,
                INSTANCES,
                Instance::inst_row.index(),
                at,
            );
            let fade = self
                .fades
                .iter()
                .find(|entry| entry.0 == row)
                .map_or(0.0, |entry| entry.1);
            self.put(INSTANCES, Instance::inst_fade.index(), at, fade);
        }
        self.host.stage();
        passes::run(&mut self.host.core.passes, &mut self.host.core.frame);
    }

    /// `begin`, `write`, `plan`.
    pub fn frame(&mut self, write: impl FnOnce(&mut Scene)) {
        self.begin();
        write(self);
        self.plan();
    }

    /// `execute_seam`, every layer drawn.
    pub fn seam<D: Device>(&mut self, device: &mut D, which: u32) -> Status {
        frame::execute_seam(&mut self.host.core, device, which, 0)
    }

    /// `execute_seam`, the layers in `leave` left to the host (ruling R59).
    #[allow(dead_code)] // not every test crate that includes this module leaves a layer
    pub fn seam_leaving<D: Device>(&mut self, device: &mut D, which: u32, leave: u32) -> Status {
        frame::execute_seam(&mut self.host.core, device, which, leave)
    }
}

/// A unit cube around the origin in the layout with normals and a UV set: 24 vertices (8 floats each: position,
/// normal, UV) and 36 indices, each face wound clockwise seen from outside (the engine's winding).
pub fn cube() -> (Vec<f32>, Vec<u32>) {
    // each face: its normal, and two axes with `u × v = normal`
    const FACES: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
        ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
        ([-1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]),
        ([0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
        ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
        ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
        ([0.0, 0.0, -1.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]),
    ];
    let mut vertices = Vec::new();
    let mut indices = Vec::new();
    for (face, (n, u, v)) in FACES.iter().enumerate() {
        for (s, t) in [(-1.0f32, -1.0f32), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)] {
            for axis in 0..3 {
                vertices.push(0.5 * (n[axis] + s * u[axis] + t * v[axis]));
            }
            vertices.extend_from_slice(n);
            vertices.extend_from_slice(&[0.5 * (s + 1.0), 0.5 * (t + 1.0)]);
        }
        let base = 4 * face as u32;
        // counter-clockwise seen from outside in a right-handed frame is clockwise in the engine's left-handed one
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (vertices, indices)
}

/// `vertices` of layout `from` (position, normal, UV) cut down to layout `to`.
pub fn cut(vertices: &[f32], to: u16) -> Vec<f32> {
    let mut out = Vec::new();
    for vertex in vertices.as_chunks::<8>().0 {
        out.extend_from_slice(&vertex[..3]);
        if mesh_vertex_layout::has_normal(to) {
            out.extend_from_slice(&vertex[3..6]);
        }
        if mesh_vertex_layout::has_uv(to) {
            out.extend_from_slice(&vertex[6..8]);
        }
    }
    out
}
