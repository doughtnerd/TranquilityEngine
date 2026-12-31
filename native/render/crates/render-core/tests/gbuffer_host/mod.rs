//! A World-less scene for the geometry pass's tests (task C7b), written through the core's writers as the TypeScript
//! writer writes it (in place, the dirty bit, the log: ruling R40): meshes uploaded through `passes::mesh_alloc` and
//! `mesh_commit`, materials, batches, drawables, camera views and their geometry pass rows (kind 7) on frames with
//! `frame_flags::CORE_FRAME`, planned by the product's `frame::plan` (batching and the cull real) and drawn by
//! `frame::execute_frame`. [`Watched`] wraps the null device to keep each render pass's commands, which the null
//! device's log does not (viewports, scissors, bind groups and their offsets): the test's own device.

#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;

use std::any::Any;
use std::cell::Cell;

use render_abi::tables::{
    batch_flags, drawable_flags, frame_flags, material_surface, mesh_flags, mesh_index_format,
    mesh_streams, mesh_vertex_layout, pass_kind, surface_flags,
};
use render_abi::{Batch, Drawable, Material, Mesh, Pass, Submesh, View};
use render_core::{frame, passes, scene, Capacities, Core, FrameSettings, Status};
use render_device::{
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc, BufferId, Caps,
    Device, DeviceResult, EncoderId, PassCommand, PipelineId, PipelineState, RenderPassDesc,
    RenderPipelineDesc, SamplerDesc, SamplerId, ScopeAnswer, ScopeId, ShaderDesc, ShaderId, SurfaceDesc, SurfaceId,
    TextureDesc, TextureFormat, TextureId, TextureViewDesc, TextureViewId, TextureWrite, Timestamp,
};
use render_null::NullDevice;

/// The errors on `results`' ring, which nobody has acknowledged since the core was made.
pub fn errors(results: &mut render_core::results::Results) -> Vec<render_abi::Error> {
    use render_abi::{RingHeader, WireRecord};
    let ring = render_core::results::errors_ptr(results);
    assert!(!ring.is_null());
    // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header.
    let header = unsafe { std::slice::from_raw_parts(ring, RingHeader::STRIDE as usize) };
    let header = RingHeader::decode(header).unwrap();
    assert_eq!((header.lost, header.tail), (0, 0));
    // SAFETY: as above; the ring holds `head` bytes from its start (nothing was acknowledged).
    let data = unsafe {
        std::slice::from_raw_parts(
            ring.add(render_core::results::RING_DATA as usize),
            header.head as usize,
        )
    };
    data.chunks(render_abi::Error::STRIDE as usize)
        .map(|record| render_abi::Error::decode(record).unwrap())
        .collect()
}

pub const DRAWABLE: u32 = 1;
pub const BATCH: u32 = 2;
pub const MESH: u32 = 3;
pub const SUBMESH: u32 = 4;
pub const MATERIAL: u32 = 5;
pub const VIEWS: u32 = 7;
pub const PASSES: u32 = 8;

/// The one dirty group of the batch, mesh, submesh and material tables.
const ALL: u8 = 1;

/// The render pass the geometry pass records.
pub const PASS_LABEL: &str = "gbuffer/draw/scene";

/// The targets f1 writes (`View.geometry_targets`: view depth, normal, velocity, reflectivity, albedo).
pub const F1_TARGETS: u16 = 0x37;

/// A matrix that moves by `x` along X.
pub fn at_x(x: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
    m[12] = x;
    m
}

/// A camera view: its rectangle (fractions from the bottom left), its planes (six of `a, b, c, d`, inside where
/// `a·x + b·y + c·z + d ≥ 0`; zeros keep everything), what targets it wants and its far plane (metres).
#[derive(Clone, Copy, Debug)]
pub struct ViewRow {
    pub rect: [f32; 4],
    pub planes: [f32; 24],
    pub targets: u16,
    pub far: f32,
}

/// The far plane of [`ViewRow::camera`].
pub const FAR: f32 = 100.0;

impl ViewRow {
    pub fn camera(rect: [f32; 4]) -> ViewRow {
        ViewRow {
            rect,
            planes: [0.0; 24],
            targets: F1_TARGETS,
            far: FAR,
        }
    }
}

pub struct Host {
    pub core: Core,
    pub capacities: Capacities,
    pub views: Vec<ViewRow>,
    /// What each frame's settings hold beside the frame, its views and the core frame's flag.
    pub settings: FrameSettings,
    /// The surface the frames present to; 0, none ([`Host::present_on`]).
    pub surface: u32,
    /// The frame records every frame has behind its settings.
    pub records: Vec<u8>,
    /// Each drawable made and whether batching's columns were written for it.
    made: Vec<(u32, u32)>,
    listed: usize,
    number: u32,
}

impl Host {
    pub fn new() -> Host {
        let capacities = Capacities {
            drawables: 32,
            batches: 16,
            meshes: 16,
            submeshes: 32,
            materials: 16,
            views: 4,
            passes: 8,
            instances: 64,
            ranges: 64,
            casters: 64,
            log_rows: 64,
            ..Capacities::default()
        };
        let mut core = common::core();
        core.graph.set_surface_size(640, 360);
        Host {
            core,
            capacities,
            views: Vec::new(),
            settings: FrameSettings::default(),
            surface: 0,
            records: Vec::new(),
            made: Vec::new(),
            listed: 0,
            number: 0,
        }
    }

    /// Gives the frames a surface of `device` to present to, of the graph's size, as a World's frames have. A frame that
    /// writes what a later one reads (a persistent buffer) needs one: without, the graph leaves its colour pass out.
    pub fn present_on<D: Device>(&mut self, device: &mut D) {
        self.surface = passes::present_surface_attach(&mut self.core.passes, device, Box::new(()));
        assert_ne!(self.surface, 0);
        let [width, height] = self.core.graph.surface_size();
        let (passes, graph) = (&mut self.core.passes, &mut self.core.graph);
        let configured =
            passes::present_surface_configure(passes, graph, Some(device), self.surface, width, height);
        assert_eq!(configured, Status::Ok);
    }

    fn write<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let log_rows = self.capacities.log_rows;
        common::write(
            &mut self.core,
            table,
            column,
            common::row(handle),
            value,
            group,
            log_rows,
        );
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.core, table, column, row).write(value) };
    }

    fn alloc(&mut self, table: u32) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, table);
        assert_ne!(handle, 0, "no row left in table {table}");
        handle
    }

    /// `frame_begin` (a core frame), then the rows the host writes every frame: the views and one geometry pass row
    /// for each, in view order.
    pub fn begin(&mut self) {
        self.number += 1;
        let settings = FrameSettings {
            frame: self.number,
            flags: self.settings.flags | frame_flags::CORE_FRAME,
            view_count: self.views.len() as u16,
            pass_count: self.views.len() as u16,
            frame_record_bytes: self.records.len() as u32,
            ..self.settings
        };
        assert_eq!(
            frame::frame_begin_records(&mut self.core, &self.capacities, &settings, &self.records),
            Status::Ok
        );
        let identity = at_x(0.0);
        for (row, view) in self.views.clone().into_iter().enumerate() {
            self.put(VIEWS, View::kind.index(), row, 0u8);
            self.put(VIEWS, View::rect.index(), row, view.rect);
            self.put(VIEWS, View::view_projection.index(), row, identity);
            self.put(VIEWS, View::prev_view_projection.index(), row, identity);
            self.put(VIEWS, View::view_matrix.index(), row, identity);
            self.put(VIEWS, View::projection.index(), row, identity);
            self.put(VIEWS, View::planes.index(), row, view.planes);
            self.put(VIEWS, View::geometry_targets.index(), row, view.targets);
            self.put(VIEWS, View::far.index(), row, view.far);
            self.put(PASSES, Pass::kind.index(), row, pass_kind::GEOMETRY);
            self.put(PASSES, Pass::which.index(), row, 0u8);
            self.put(PASSES, Pass::flags.index(), row, 0u16);
            self.put(PASSES, Pass::view.index(), row, row as u16);
            self.put(PASSES, Pass::layer_mask_lo.index(), row, u32::MAX);
            self.put(PASSES, Pass::layer_mask_hi.index(), row, u32::MAX);
        }
    }

    /// A cube mesh (position, normal, UV; 32-bit indices), uploaded and committed on `device`.
    pub fn cube<D: Device>(&mut self, device: &mut D) -> u32 {
        self.cube_with(device, mesh_vertex_layout::POSITION_NORMAL_UV)
    }

    /// A cube mesh in vertex layout `layout` (`mesh_vertex_layout`; a colour is a grey), uploaded and committed.
    pub fn cube_with<D: Device>(&mut self, device: &mut D, layout: u16) -> u32 {
        self.cube_streams(device, layout, 0)
    }

    /// A cube mesh in vertex layout `layout` with the streams `streams` (`mesh_streams`' vertex-buffer bits: a
    /// tangent along +X, a second UV set of zeros, a white colour), uploaded and committed: the stream mask is in
    /// the mesh row and in the high half of `mesh_alloc`'s layout, and each stream's bytes follow the interleaved
    /// vertices in bit order.
    pub fn cube_streams<D: Device>(&mut self, device: &mut D, layout: u16, streams: u16) -> u32 {
        let mesh = self.alloc(MESH);
        self.write(MESH, Mesh::streams.index(), mesh, streams, ALL);
        self.write(MESH, Mesh::flags.index(), mesh, mesh_flags::LIVE, ALL);
        let local = [-0.5f32, -0.5, -0.5, 0.5, 0.5, 0.5];
        self.write(MESH, Mesh::local_bounds.index(), mesh, local, ALL);
        self.write(MESH, Mesh::vertex_layout.index(), mesh, layout, ALL);
        self.write(
            MESH,
            Mesh::index_format.index(),
            mesh,
            mesh_index_format::U32,
            ALL,
        );
        self.write(MESH, Mesh::vertex_count.index(), mesh, 24u32, ALL);
        self.write(MESH, Mesh::index_count.index(), mesh, 36u32, ALL);
        self.cube_commit(device, mesh, layout, streams);
        mesh
    }

    /// Commits the cube `mesh` (made by [`Self::cube_streams`] with `layout` and `streams`) to `device`: its bytes
    /// given to the core and uploaded. What a host does again for each mesh after a device is lost and another
    /// attached.
    pub fn cube_commit<D: Device>(&mut self, device: &mut D, mesh: u32, layout: u16, streams: u16) {
        let (mut vertices, indices) = cube_in(layout);
        for (bit, entry) in [
            (mesh_streams::TANGENT, &[1.0f32, 0.0, 0.0, 1.0][..]),
            (mesh_streams::UV2, &[0.0, 0.0][..]),
            (mesh_streams::COLOR, &[1.0, 1.0, 1.0, 1.0][..]),
        ] {
            if streams & bit != 0 {
                for _ in 0..24 {
                    vertices.extend_from_slice(entry);
                }
            }
        }
        let vertex_bytes = vertices.len() * 4;
        let room = passes::mesh_alloc(
            &mut self.core.passes,
            mesh,
            vertex_bytes as u32,
            (indices.len() * 4) as u32,
            u32::from(layout) | u32::from(streams) << 16,
        );
        assert!(!room.is_null(), "room for the cube");
        // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
        unsafe {
            let at = room.cast::<f32>();
            for (i, &value) in vertices.iter().enumerate() {
                at.add(i).write(value);
            }
            let at = room.add(vertex_bytes.next_multiple_of(4)).cast::<u32>();
            for (i, &index) in indices.iter().enumerate() {
                at.add(i).write(index);
            }
        }
        passes::mesh_commit(&mut self.core.passes, &mut self.core.frame.results, device, mesh);
    }

    /// A material the core frame can draw, of surface `surface` (`material_surface`) and flags `flags`.
    pub fn material(&mut self, surface: u8, flags: u8) -> u32 {
        let material = self.alloc(MATERIAL);
        self.write(MATERIAL, Material::surface.index(), material, surface, ALL);
        self.write(MATERIAL, Material::flags.index(), material, flags, ALL);
        let cutoff = if surface == material_surface::CUTOUT {
            0.5f32
        } else {
            0.0
        };
        self.write(
            MATERIAL,
            Material::alpha_cutoff.index(),
            material,
            cutoff,
            ALL,
        );
        self.write(
            MATERIAL,
            Material::base_color.index(),
            material,
            [1.0f32; 4],
            ALL,
        );
        self.write(MATERIAL, Material::roughness.index(), material, 1.0f32, ALL);
        self.write(
            MATERIAL,
            Material::normal_scale.index(),
            material,
            1.0f32,
            ALL,
        );
        self.write(
            MATERIAL,
            Material::uv_transform.index(),
            material,
            [1.0f32, 1.0, 0.0, 0.0],
            ALL,
        );
        self.write(
            MATERIAL,
            Material::surface_flags.index(),
            material,
            surface_flags::CORE_COMPOSES,
            ALL,
        );
        material
    }

    /// `material`'s texture `which` (`MATERIAL_TEXTURE_*`: 0 base colour, 1 normal, 2 metal and roughness, 3 emissive)
    /// set to the texture table's handle `handle` (0: none), as the host's material writer sets it.
    pub fn material_texture(&mut self, material: u32, which: usize, handle: u32) {
        let column = [
            Material::base_color_texture.index(),
            Material::normal_texture.index(),
            Material::metal_rough_texture.index(),
            Material::emissive_texture.index(),
        ][which];
        self.write(MATERIAL, column, material, handle, ALL);
    }

    /// `material`'s `surface_flags` column (`surface_flags` bits; [`Host::material`] writes `CORE_COMPOSES`).
    pub fn material_surface_flags(&mut self, material: u32, flags: u16) {
        self.write(
            MATERIAL,
            Material::surface_flags.index(),
            material,
            flags,
            ALL,
        );
    }

    /// `material`'s `flags` column (`material_flags` bits).
    pub fn material_flags(&mut self, material: u32, flags: u8) {
        self.write(MATERIAL, Material::flags.index(), material, flags, ALL);
    }

    /// `material`'s `uv_rotation` column (radians).
    pub fn material_uv_rotation(&mut self, material: u32, radians: f32) {
        self.write(
            MATERIAL,
            Material::uv_rotation.index(),
            material,
            radians,
            ALL,
        );
    }

    /// `material`'s `sampler` column (`material_sampler` bits, four a texture).
    pub fn material_sampler(&mut self, material: u32, bits: u16) {
        self.write(MATERIAL, Material::sampler.index(), material, bits, ALL);
    }

    /// A batch of `mesh`'s whole cube (one submesh) drawn with `material`.
    pub fn batch(&mut self, mesh: u32, material: u32) -> u32 {
        let submesh = self.alloc(SUBMESH);
        self.write(SUBMESH, Submesh::index_start.index(), submesh, 0u32, ALL);
        self.write(SUBMESH, Submesh::index_count.index(), submesh, 36u32, ALL);
        self.write(SUBMESH, Submesh::material_slot.index(), submesh, 0u16, ALL);
        let batch = self.alloc(BATCH);
        self.write(BATCH, Batch::flags.index(), batch, batch_flags::LIVE, ALL);
        self.write(BATCH, Batch::mesh.index(), batch, mesh, ALL);
        self.write(BATCH, Batch::material.index(), batch, material, ALL);
        let first = common::row(submesh) as u32;
        self.write(BATCH, Batch::submesh_first.index(), batch, first, ALL);
        self.write(BATCH, Batch::submesh_count.index(), batch, 1u16, ALL);
        self.write(BATCH, Batch::material_count.index(), batch, 1u16, ALL);
        batch
    }

    /// A batch of `mesh`'s cube in two halves (two submeshes, material slots 0 and 1), drawn with the two materials
    /// `materials`, whose rows are consecutive as a multi-material's are.
    pub fn two_slot_batch(&mut self, mesh: u32, materials: [u32; 2]) -> u32 {
        assert_eq!(common::row(materials[1]), common::row(materials[0]) + 1);
        let batch = self.batch(mesh, materials[0]);
        let first: u32 = common::read(
            &mut self.core,
            BATCH,
            Batch::submesh_first.index(),
            common::row(batch),
        );
        let second = self.alloc(SUBMESH);
        assert_eq!(common::row(second), first as usize + 1);
        self.write(SUBMESH, Submesh::index_start.index(), second, 18u32, ALL);
        self.write(SUBMESH, Submesh::index_count.index(), second, 18u32, ALL);
        self.write(SUBMESH, Submesh::material_slot.index(), second, 1u16, ALL);
        self.write(BATCH, Batch::submesh_count.index(), batch, 2u16, ALL);
        self.write(BATCH, Batch::material_count.index(), batch, 2u16, ALL);
        batch
    }

    /// [`Host::batch`] as a crossfade's (`batch_flags::FADE`): the shadow plan counts its casters as always moving.
    pub fn fade_batch(&mut self, mesh: u32, material: u32) -> u32 {
        let batch = self.batch(mesh, material);
        let flags = batch_flags::LIVE | batch_flags::FADE;
        self.write(BATCH, Batch::flags.index(), batch, flags, ALL);
        batch
    }

    /// `batch`'s crossfade twin, as the host writes one: a batch of the same mesh, submesh and material under
    /// `batch_flags::FADE`, named by its `fade_batch`.
    pub fn twin(&mut self, batch: u32) -> u32 {
        let row = common::row(batch);
        let mesh = common::read(&mut self.core, BATCH, Batch::mesh.index(), row);
        let material = common::read(&mut self.core, BATCH, Batch::material.index(), row);
        let twin = self.fade_batch(mesh, material);
        let named = common::row(twin) as u32;
        self.write(BATCH, Batch::fade_batch.index(), batch, named, ALL);
        twin
    }

    /// Lists `drawable` in `batch` from the frame begun on, in the views and as a caster, once a plan has listed it
    /// ([`Host::plan`]): what the batch stage does with the twin of a row that starts to fade.
    pub fn relist(&mut self, drawable: u32, batch: u32) {
        let batches = [common::row(batch) as u32; 8];
        let group = common::group("MESH");
        self.write(DRAWABLE, Drawable::level_batch.index(), drawable, batches, group);
        self.write(DRAWABLE, Drawable::caster_batch.index(), drawable, batches, group);
    }

    /// A drawable of `batch` at `world`.
    pub fn drawable(&mut self, batch: u32, world: [f32; 16]) -> u32 {
        let handle = self.alloc(DRAWABLE);
        let mesh: u32 = common::read(
            &mut self.core,
            BATCH,
            Batch::mesh.index(),
            common::row(batch),
        );
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE;
        self.write(
            DRAWABLE,
            Drawable::flags.index(),
            handle,
            flags,
            common::group("FLAGS"),
        );
        self.write(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        self.write(
            DRAWABLE,
            Drawable::world.index(),
            handle,
            world,
            common::group("TRANSFORM"),
        );
        self.made.push((handle, batch));
        handle
    }

    /// The frame's plan by the product's `plan`, after each new drawable gets what batching reads: every layer, no
    /// visibility slot, a `sort_id` in the order made, its batch at every level.
    pub fn plan(&mut self) {
        let log_rows = self.capacities.log_rows;
        let (flags, mesh) = (common::group("FLAGS"), common::group("MESH"));
        for at in self.listed..self.made.len() {
            let (handle, batch) = self.made[at];
            let row = common::row(handle);
            let batches = [common::row(batch) as u32; 8];
            let core = &mut self.core;
            let w = |core: &mut Core, column: usize, value: u32, group: u8| {
                common::write(core, DRAWABLE, column, row, value, group, log_rows)
            };
            w(core, Drawable::layer_mask.index(), u32::MAX, flags);
            w(core, Drawable::vis_slot.index(), u32::MAX, flags);
            w(core, Drawable::sort_id.index(), at as u32 + 1, flags);
            let level = Drawable::level_batch.index();
            common::write(core, DRAWABLE, level, row, batches, mesh, log_rows);
            let caster = Drawable::caster_batch.index();
            common::write(core, DRAWABLE, caster, row, batches, mesh, log_rows);
        }
        self.listed = self.made.len();
        frame::plan(&mut self.core);
    }

    /// `execute_frame` on `device`.
    pub fn execute<D: Device>(&mut self, device: &mut D) {
        assert_eq!(frame::execute_frame(&mut self.core, device, self.surface), Status::Ok);
    }

    /// A whole frame: begin, plan, execute.
    pub fn frame<D: Device>(&mut self, device: &mut D) {
        self.begin();
        self.plan();
        self.execute(device);
    }
}

/// A unit cube around the origin in the layout with normals and a UV set: 24 vertices and 36 indices, each face wound
/// clockwise seen from outside (the engine's winding).
pub fn cube() -> (Vec<f32>, Vec<u32>) {
    cube_in(mesh_vertex_layout::POSITION_NORMAL_UV)
}

/// The cube of [`cube`] in vertex layout `layout`: the position, then what the layout has of the normal, the UV set
/// and a colour (a grey, opaque).
pub fn cube_in(layout: u16) -> (Vec<f32>, Vec<u32>) {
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
            if mesh_vertex_layout::has_normal(layout) {
                vertices.extend_from_slice(n);
            }
            if mesh_vertex_layout::has_uv(layout) {
                vertices.extend_from_slice(&[0.5 * (s + 1.0), 0.5 * (t + 1.0)]);
            }
            if mesh_vertex_layout::has_color(layout) {
                vertices.extend_from_slice(&[0.5, 0.5, 0.5, 1.0]);
            }
        }
        let base = 4 * face as u32;
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (vertices, indices)
}

/// One view's part of a recorded render pass: from its viewport to the next.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SeenView {
    /// x, y, width, height.
    pub viewport: [f32; 4],
    pub scissor: [u32; 4],
    /// The view group's dynamic offset (the view's record).
    pub view_offset: Option<u32>,
    /// Each draw: its pipeline, its first instance and its instance count.
    pub draws: Vec<(PipelineId, u32, u32)>,
}

/// A recorded render pass: its label and its commands.
#[derive(Clone, Debug)]
pub struct SeenPass {
    pub label: String,
    pub commands: Vec<PassCommand>,
    pub offsets: Vec<u32>,
}

impl SeenPass {
    /// The pass's views, split at each viewport.
    pub fn views(&self) -> Vec<SeenView> {
        let mut views: Vec<SeenView> = Vec::new();
        let mut pipeline = PipelineId::NULL;
        for command in &self.commands {
            match *command {
                PassCommand::SetViewport {
                    x,
                    y,
                    width,
                    height,
                    ..
                } => views.push(SeenView {
                    viewport: [x, y, width, height],
                    ..SeenView::default()
                }),
                PassCommand::SetScissor {
                    x,
                    y,
                    width,
                    height,
                } => views.last_mut().unwrap().scissor = [x, y, width, height],
                PassCommand::SetBindGroup {
                    index: 0,
                    offset_first,
                    offset_count: 1,
                    ..
                } => {
                    views.last_mut().unwrap().view_offset =
                        Some(self.offsets[offset_first as usize])
                }
                PassCommand::SetPipeline(id) => pipeline = id,
                PassCommand::DrawIndexed {
                    first_instance,
                    instance_count,
                    ..
                } => {
                    views
                        .last_mut()
                        .unwrap()
                        .draws
                        .push((pipeline, first_instance, instance_count))
                }
                _ => {}
            }
        }
        views
    }
}

/// The first of the `Lighting` rows in the last write of them (`bytes` from the row's first on).
pub fn lighting_row(bytes: &[u8]) -> render_shader::lighting::LightingRow {
    assert!(bytes.len() >= render_shader::lighting::LIGHTING_BYTES);
    // SAFETY: a `repr(C)` struct of numbers, every bit pattern of which is a value, inside `bytes` (above).
    unsafe { bytes.as_ptr().cast::<render_shader::lighting::LightingRow>().read_unaligned() }
}

/// The colour pass's render passes, as the device labels them.
pub const LIT_LABEL: &str = "colour/draw/scene";

thread_local! {
    /// Whether a call into [`Watched`] is running on this thread (an allocation counter leaves those out).
    pub static IN_DEVICE: Cell<bool> = const { Cell::new(false) };
}

/// The null device, with every geometry render pass's commands kept. Every call marks [`IN_DEVICE`] while it runs, so
/// an allocation test counts the core's allocations and not the recording device's.
pub struct Watched {
    pub inner: NullDevice,
    pub passes: Vec<SeenPass>,
    /// Every colour render pass's ([`LIT_LABEL`]), likewise.
    pub lit: Vec<SeenPass>,
    /// Every buffer write's buffer, offset and bytes, since the last [`Watched::take_writes`].
    pub writes: Vec<(BufferId, u64, Vec<u8>)>,
    /// Every shader module made, with the text the device was given for it.
    pub shaders: Vec<(ShaderId, String)>,
    /// Every sampler made, with how it filters across texels and between levels, and the last level it reads.
    pub samplers: Vec<(SamplerId, [render_device::FilterMode; 2], f32)>,
    /// Every bind group layout made, with the label and the entries the device was given for it.
    pub layouts: Vec<(BindGroupLayoutId, String, Vec<render_device::BindGroupLayoutEntry>)>,
    /// While set, every buffer write is refused (nothing written).
    pub refuse_writes: bool,
    /// While set, every render pipeline asked for answers that the device is lost.
    pub lose_pipelines: bool,
    /// The label of the bind groups given to the device without their last entry, which it refuses.
    pub refuse_group: Option<&'static str>,
    /// The start of the labels of the render pipelines given to the device without their layouts, which fail.
    pub bare_pipelines: Option<&'static str>,
    /// The start of the labels of the compute pipelines given to the device without their layouts, which fail.
    pub bare_kernels: Option<&'static str>,
    /// What a frame's kernels would have written, which the null device does not run: the buffer and its first bytes,
    /// there before each submit's copies and readbacks run.
    pub kernels_wrote: Option<(BufferId, Vec<u8>)>,
}

impl Watched {
    pub fn new() -> Watched {
        Watched {
            inner: NullDevice::new(),
            passes: Vec::new(),
            lit: Vec::new(),
            writes: Vec::new(),
            shaders: Vec::new(),
            samplers: Vec::new(),
            layouts: Vec::new(),
            refuse_writes: false,
            lose_pipelines: false,
            refuse_group: None,
            bare_pipelines: None,
            bare_kernels: None,
            kernels_wrote: None,
        }
    }

    /// The label and the entries the device was given for the bind group layout `layout`.
    pub fn layout(&self, layout: BindGroupLayoutId) -> (&str, &[render_device::BindGroupLayoutEntry]) {
        self.layouts
            .iter()
            .rev()
            .find(|(id, _, _)| *id == layout)
            .map(|(_, label, entries)| (label.as_str(), entries.as_slice()))
            .expect("a layout the device made")
    }

    /// The module text the device was given for the pipeline `pipeline`: what the frame's own pipeline source
    /// composed for its key.
    pub fn module_text(&self, pipeline: PipelineId) -> &str {
        let shader = self.inner.pipeline(pipeline).expect("a pipeline").shader;
        self.shaders
            .iter()
            .rev()
            .find(|(id, _)| *id == shader)
            .map(|(_, text)| text.as_str())
            .expect("the pipeline's module")
    }

    /// The buffer writes since the last call.
    pub fn take_writes(&mut self) -> Vec<(BufferId, u64, Vec<u8>)> {
        std::mem::take(&mut self.writes)
    }

    /// The geometry passes, and the decals', recorded since the last call.
    pub fn take(&mut self) -> Vec<SeenPass> {
        std::mem::take(&mut self.passes)
    }
}

/// Runs `call` with [`IN_DEVICE`] set.
fn quiet<R>(call: impl FnOnce() -> R) -> R {
    let was = IN_DEVICE.with(|flag| flag.replace(true));
    let out = call();
    IN_DEVICE.with(|flag| flag.set(was));
    out
}

impl Device for Watched {
    fn caps(&self) -> Caps {
        quiet(|| self.inner.caps())
    }
    fn epoch(&self) -> u32 {
        quiet(|| self.inner.epoch())
    }
    fn refusal(&self) -> Option<&'static str> {
        self.inner.refusal()
    }
    fn poll(&mut self) {
        quiet(|| self.inner.poll())
    }
    fn scope_open(&mut self) -> DeviceResult<ScopeId> {
        quiet(|| self.inner.scope_open())
    }
    fn scope_close(&mut self) {
        quiet(|| self.inner.scope_close())
    }
    fn scope_take(&mut self, scope: ScopeId) -> ScopeAnswer {
        quiet(|| self.inner.scope_take(scope))
    }
    fn scope_forget(&mut self, scope: ScopeId) {
        quiet(|| self.inner.scope_forget(scope))
    }
    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        quiet(|| self.inner.buffer_create(desc))
    }
    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        if self.refuse_writes {
            return Err(render_device::DeviceError::OutOfMemory);
        }
        quiet(|| {
            self.writes.push((buffer, offset, data.to_vec()));
            self.inner.buffer_write(buffer, offset, data)
        })
    }
    fn buffer_destroy(&mut self, buffer: BufferId) {
        quiet(|| self.inner.buffer_destroy(buffer))
    }
    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        quiet(|| self.inner.texture_create(desc))
    }
    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()> {
        quiet(|| self.inner.texture_write(texture, write, data))
    }
    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        quiet(|| self.inner.texture_view_create(texture, desc))
    }
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn Any,
        desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        quiet(|| self.inner.texture_import(slot, source, desc))
    }
    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        quiet(|| self.inner.texture_imported(slot))
    }
    fn texture_view_destroy(&mut self, view: TextureViewId) {
        quiet(|| self.inner.texture_view_destroy(view))
    }
    fn texture_destroy(&mut self, texture: TextureId) {
        quiet(|| self.inner.texture_destroy(texture))
    }
    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        quiet(|| {
            let sampler = self.inner.sampler_create(desc)?;
            self.samplers.push((sampler, [desc.mag, desc.mip], desc.lod_max));
            Ok(sampler)
        })
    }
    fn sampler_destroy(&mut self, sampler: SamplerId) {
        quiet(|| self.inner.sampler_destroy(sampler))
    }
    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        quiet(|| {
            let shader = self.inner.shader_create(desc)?;
            self.shaders.push((shader, desc.wgsl.to_string()));
            Ok(shader)
        })
    }
    fn shader_destroy(&mut self, shader: ShaderId) {
        quiet(|| self.inner.shader_destroy(shader))
    }
    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        quiet(|| {
            let layout = self.inner.bind_group_layout_create(desc)?;
            self.layouts
                .push((layout, String::from(desc.label), desc.entries.to_vec()));
            Ok(layout)
        })
    }
    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId) {
        quiet(|| self.inner.bind_group_layout_destroy(layout))
    }
    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        let mut given = *desc;
        if self.refuse_group == Some(desc.label) {
            given.entries = &desc.entries[..desc.entries.len() - 1];
        }
        quiet(|| self.inner.bind_group_create(&given))
    }
    fn bind_group_destroy(&mut self, group: BindGroupId) {
        quiet(|| self.inner.bind_group_destroy(group))
    }
    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        if self.lose_pipelines {
            return Err(render_device::DeviceError::Lost);
        }
        let mut given = *desc;
        if self.bare_pipelines.is_some_and(|start| desc.label.starts_with(start)) {
            given.layouts = &[];
        }
        quiet(|| self.inner.render_pipeline_request(&given))
    }
    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        quiet(|| self.inner.render_pipeline_state(pipeline))
    }
    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        self.inner.pipeline_error(pipeline)
    }
    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        quiet(|| self.inner.render_pipeline_destroy(pipeline))
    }
    fn compute_pipeline_request(
        &mut self,
        desc: &render_device::ComputePipelineDesc<'_>,
    ) -> DeviceResult<render_device::ComputePipelineId> {
        let mut given = *desc;
        if self.bare_kernels.is_some_and(|start| desc.label.starts_with(start)) {
            given.layouts = &[];
        }
        quiet(|| self.inner.compute_pipeline_request(&given))
    }
    fn compute_pipeline_state(&self, pipeline: render_device::ComputePipelineId) -> PipelineState {
        quiet(|| self.inner.compute_pipeline_state(pipeline))
    }
    fn compute_pipeline_error(&self, pipeline: render_device::ComputePipelineId) -> Option<&str> {
        self.inner.compute_pipeline_error(pipeline)
    }
    fn compute_pipeline_destroy(&mut self, pipeline: render_device::ComputePipelineId) {
        quiet(|| self.inner.compute_pipeline_destroy(pipeline))
    }
    fn compute_pass(
        &mut self,
        encoder: EncoderId,
        desc: &render_device::ComputePassDesc<'_>,
        commands: &[render_device::ComputeCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        quiet(|| {
            self.inner
                .compute_pass(encoder, desc, commands, dynamic_offsets)
        })
    }
    fn encoder_begin(&mut self, label: &str) -> DeviceResult<EncoderId> {
        quiet(|| self.inner.encoder_begin(label))
    }
    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        quiet(|| {
            let kept = match desc.label {
                LIT_LABEL => Some(&mut self.lit),
                PASS_LABEL => Some(&mut self.passes),
                label if label.starts_with("decals/") => Some(&mut self.passes),
                _ => None,
            };
            if let Some(kept) = kept {
                kept.push(SeenPass {
                    label: String::from(desc.label),
                    commands: commands.to_vec(),
                    offsets: dynamic_offsets.to_vec(),
                });
            }
            self.inner
                .render_pass(encoder, desc, commands, dynamic_offsets)
        })
    }
    fn texture_copy_region(
        &mut self,
        encoder: EncoderId,
        copy: &render_device::TextureRegionCopy,
    ) -> DeviceResult<()> {
        quiet(|| self.inner.texture_copy_region(encoder, copy))
    }
    fn texture_copy(
        &mut self,
        encoder: EncoderId,
        copy: &render_device::TextureCopy,
    ) -> DeviceResult<()> {
        quiet(|| self.inner.texture_copy(encoder, copy))
    }
    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        quiet(|| {
            if let Some((buffer, bytes)) = &self.kernels_wrote {
                self.inner.buffer_write(*buffer, 0, bytes)?;
            }
            self.inner.submit(encoder)
        })
    }
    fn frame_end(&mut self) -> DeviceResult<()> {
        quiet(|| self.inner.frame_end())
    }
    fn surface_create(&mut self, target: &dyn Any) -> DeviceResult<SurfaceId> {
        quiet(|| self.inner.surface_create(target))
    }
    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        quiet(|| self.inner.surface_format(surface))
    }
    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        quiet(|| self.inner.surface_configure(surface, desc))
    }
    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
        quiet(|| self.inner.surface_acquire(surface))
    }
    fn surface_destroy(&mut self, surface: SurfaceId) {
        quiet(|| self.inner.surface_destroy(surface))
    }
    fn timestamps_take(&mut self, out: &mut [Timestamp]) -> usize {
        quiet(|| self.inner.timestamps_take(out))
    }
    fn buffer_copy(
        &mut self,
        encoder: EncoderId,
        copy: &render_device::BufferCopy,
    ) -> DeviceResult<()> {
        quiet(|| self.inner.buffer_copy(encoder, copy))
    }
    fn readback_request(
        &mut self,
        encoder: EncoderId,
        desc: &render_device::ReadbackDesc,
    ) -> DeviceResult<render_device::ReadbackId> {
        quiet(|| self.inner.readback_request(encoder, desc))
    }
    fn readback_state(&self, readback: render_device::ReadbackId) -> render_device::ReadbackState {
        quiet(|| self.inner.readback_state(readback))
    }
    fn readback_next_in(&self, first: u32, last: u32) -> Option<render_device::Readback> {
        quiet(|| self.inner.readback_next_in(first, last))
    }
    fn readback_take(
        &mut self,
        readback: render_device::ReadbackId,
        out: &mut [u8],
    ) -> DeviceResult<usize> {
        quiet(|| self.inner.readback_take(readback, out))
    }
    fn readback_cancel(&mut self, readback: render_device::ReadbackId) {
        quiet(|| self.inner.readback_cancel(readback))
    }
}
