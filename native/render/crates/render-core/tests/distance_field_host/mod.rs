//! A scene for the distance field's kind on the null device: the core's tables written as a host writes them, the engine's
//! own kinds, and what each frame wrote and dispatched by the names a reader knows.

#![allow(dead_code)]

use crate::gbuffer_host::{common, errors, Host, ViewRow, Watched};
use render_abi::tables::{
    drawable_flags, field_instance_flags, field_shape, mesh_flags, static_block_flags, terrain_flags, texture_format,
    tier_flags, view_flags,
};
use render_abi::{Drawable, FieldInstance, GlobalIllumination, Mesh, MeshField, StaticBlock, Terrain, View, WireRecord};
use render_core::kernels::field::layout;
use render_core::passes::distance_field::DistanceField;
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::{frame, scene, Status};
use render_device::{BufferId, Caps, TextureDimension};
use render_null::{MadeKind, NullDevice, DEFAULT_CAPS};

/// A desktop GPU's: what the merge needs beyond WebGPU's floor.
pub const DESKTOP: Caps = Caps {
    max_storage_buffers: 16,
    texture_formats_tier1: true,
    ..DEFAULT_CAPS
};

pub const ALL: u8 = 1;
/// The buffers the field's frame writes from memory.
pub const WRITTEN: [&str; 8] = [
    "field.uniforms",
    "field.merge_params",
    "field.instances",
    "field.entries",
    "field.bricks",
    "field.pairs",
    "field.counters",
    "field.heightmaps",
];

/// One dispatch of the field's: its kernel, and the workgroups.
pub type Dispatched = (String, [u32; 3]);

/// What a frame's field did on the device.
#[derive(Debug, Default)]
pub struct Seen {
    pub dispatches: Vec<Dispatched>,
    /// Each write of a buffer of [`WRITTEN`]: its name, the byte it is at and its words.
    pub writes: Vec<(&'static str, u64, Vec<u32>)>,
    /// Bytes of every write into a page of the atlas.
    pub texels: Vec<u64>,
}

impl Seen {
    /// The merges by clipmap: their bricks.
    pub fn merges(&self) -> [u32; 4] {
        let mut merged = [0; 4];
        for (label, groups) in &self.dispatches {
            if let Some(k) = label.strip_prefix("field.merge_") {
                merged[k[..1].parse::<usize>().unwrap()] += groups[0];
            }
        }
        merged
    }
    pub fn merged(&self) -> u32 {
        self.merges().iter().sum()
    }
    /// The words written to `name`, over what was there.
    pub fn bytes_of(&self, name: &str) -> usize {
        self.writes.iter().filter(|write| write.0 == name).map(|write| write.2.len() * 4).sum()
    }
    /// The last words written at byte `at` of `name`.
    pub fn words(&self, name: &str, at: u64, count: usize) -> Option<&[u32]> {
        self.writes.iter().rev().find_map(|(of, first, words)| {
            let from = at.checked_sub(*first)? as usize / 4;
            (*of == name && from + count <= words.len()).then(|| &words[from..from + count])
        })
    }
    pub fn is_nothing(&self) -> bool {
        self.dispatches.is_empty() && self.writes.is_empty() && self.texels.is_empty()
    }
}

pub struct World {
    /// (on the heap: a test's thread has a small stack)
    pub host: Box<Host>,
    pub device: Watched,
    pub kinds: BuiltIn,
    pub eye: [f64; 3],
    pub origin: [f64; 3],
    pub gi: GlobalIllumination,
    pub on: bool,
}

/// `low`'s field (`gi/giRules.ts`).
pub const LOW: GlobalIllumination = {
    // (a record has no constant default)
    GlobalIllumination {
        field_size: 128,
        field_steps: 32,
        field_atlas_bytes: 32 << 20,
        field_instances: 65536,
        field_meshes: 4096,
        voxel_size: 0,
        voxels_per_brick: 0,
        voxel_lights: 0,
        probe_grid: [0; 3],
        gather: 0,
        probes_per_frame: 0,
        probe_rays: 0,
        gather_screen_steps: 0,
        reflection_rays: 0,
        reserved: 0,
        gather_direction_share: 0.0,
        gather_trace_distance: 0.0,
        reflection_roughness_most: 0.0,
        reflection_trace_distance: 0.0,
    }
};

/// Moves by `t`, scaled by `s`.
pub fn at(t: [f32; 3], s: f32) -> [f32; 16] {
    [s, 0.0, 0.0, 0.0, 0.0, s, 0.0, 0.0, 0.0, 0.0, s, 0.0, t[0], t[1], t[2], 1.0]
}

impl World {
    pub fn new() -> World {
        World::on(DESKTOP)
    }

    /// With a first frame begun, in which the caller writes the scene; [`World::end`] ends it.
    pub fn on(caps: Caps) -> World {
        let mut host = Box::new(Host::new());
        host.capacities.field_instances = 64;
        host.capacities.drawables = 64;
        host.capacities.meshes = 64;
        host.capacities.static_blocks = 8;
        host.capacities.terrains = 4;
        host.capacities.log_rows = 256;
        host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
        // (a World has a field where something reads it)
        host.settings.tier_flags |= tier_flags::MANY_LIGHTS;
        let mut device = Watched::new();
        device.inner = NullDevice::with_caps(caps);
        host.present_on(&mut device);
        frame::device_attached(&mut host.core, render_device::Device::epoch(&device));
        let mut world = World {
            host,
            device,
            kinds: Default::default(),
            eye: [0.0; 3],
            origin: [0.0; 3],
            gi: LOW,
            on: true,
        };
        world.begin();
        world
    }

    pub fn field(&self) -> &DistanceField {
        &self.kinds.1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .0
    }

    /// Another device in the place of this one.
    pub fn replace_device(&mut self, caps: Caps) {
        self.device = Watched::new();
        self.device.inner = NullDevice::with_caps(caps);
        self.host.present_on(&mut self.device);
        frame::device_attached(&mut self.host.core, render_device::Device::epoch(&self.device));
    }

    pub fn begin(&mut self) {
        self.host.records.clear();
        if self.on {
            self.host.records.extend_from_slice(&self.gi.encode());
        }
        self.host.settings.render_origin = self.origin;
        self.host.begin();
        assert!(self.kinds.reserve(&self.host.capacities));
        let eye = self.eye.map(|e| -e as f32);
        self.write(View::DESC.id, View::flags.index(), 0, view_flags::MAIN);
        self.write(View::DESC.id, View::view_matrix.index(), 0, at(eye, 1.0));
    }

    fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    /// A write a stage is told of.
    pub fn set<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let rows = self.host.capacities.log_rows;
        common::write(&mut self.host.core, table, column, common::row(handle), value, group, rows);
    }

    fn alloc(&mut self, table: u32) -> u32 {
        let handle = scene::try_alloc(&mut self.host.core.scene, table);
        assert_ne!(handle, 0, "table {table} has room");
        handle
    }

    pub fn free(&mut self, table: u32, handle: u32) {
        scene::free(&mut self.host.core.scene, table, handle);
    }

    pub fn mesh(&mut self, shape: u8) -> u32 {
        let mesh = self.alloc(Mesh::DESC.id);
        self.set(Mesh::DESC.id, Mesh::flags.index(), mesh, mesh_flags::LIVE, ALL);
        self.set(Mesh::DESC.id, Mesh::field_shape.index(), mesh, shape, ALL);
        mesh
    }

    /// A mesh of its own voxels, not sent yet.
    pub fn baked(&mut self) -> u32 {
        self.mesh(field_shape::MESH)
    }

    /// Sends `mesh` a field of `side` voxels of 0.1 m a side round its middle, every byte `value`.
    pub fn send(&mut self, mesh: u32, side: u16, value: u8) -> Status {
        let record = MeshField {
            mesh,
            min: [-0.05 * f32::from(side); 3],
            voxel: 0.1,
            dims: [side; 3],
            flags: 0,
        };
        let cube = |side: usize| side * side * side;
        let bytes = vec![value; cube(side.into()) + cube(usize::from(side).div_ceil(2))];
        let field = &mut self.kinds.1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .0;
        field.send_mesh_field(&record, &bytes, None)
    }

    /// A drawable of `mesh` and its row in the field: the drawable, the row.
    pub fn put(&mut self, mesh: u32, world: [f32; 16]) -> [u32; 2] {
        self.put_in(mesh, world, 0)
    }

    /// [`World::put`] of a static block's row.
    pub fn put_in(&mut self, mesh: u32, world: [f32; 16], block: u32) -> [u32; 2] {
        let drawable = self.alloc(Drawable::DESC.id);
        let table = Drawable::DESC.id;
        self.set(table, Drawable::flags.index(), drawable, drawable_flags::LIVE, common::group("FLAGS"));
        self.set(table, Drawable::world.index(), drawable, world, common::group("TRANSFORM"));
        self.set(table, Drawable::mesh.index(), drawable, mesh, common::group("MESH"));
        self.set(table, Drawable::block.index(), drawable, common::row(block) as u32, common::group("IDENTITY"));
        let row = self.row();
        self.set(FieldInstance::DESC.id, FieldInstance::drawable.index(), row, drawable, ALL);
        [drawable, row]
    }

    /// A row of the field that is live and enabled, of nothing yet.
    pub fn row(&mut self) -> u32 {
        let row = self.alloc(FieldInstance::DESC.id);
        let on = field_instance_flags::LIVE | field_instance_flags::ENABLED;
        self.set(FieldInstance::DESC.id, FieldInstance::flags.index(), row, on, ALL);
        row
    }

    pub fn place(&mut self, drawable: u32, world: [f32; 16]) {
        let group = common::group("TRANSFORM");
        self.set(Drawable::DESC.id, Drawable::world.index(), drawable, world, group);
    }

    pub fn block(&mut self, proxy: bool, fade: f32) -> u32 {
        let block = self.alloc(StaticBlock::DESC.id);
        let flags = static_block_flags::LIVE | if proxy { static_block_flags::PROXY } else { 0 };
        self.set(StaticBlock::DESC.id, StaticBlock::flags.index(), block, flags, ALL);
        self.set(StaticBlock::DESC.id, StaticBlock::layer_mask.index(), block, u32::MAX, ALL);
        self.fade(block, fade);
        block
    }

    pub fn fade(&mut self, block: u32, fade: f32) {
        self.set(StaticBlock::DESC.id, StaticBlock::fade.index(), block, fade, ALL);
    }

    /// A height texture of `side` samples a side, whole on the device.
    pub fn heights(&mut self, side: u32) -> u32 {
        let context = &mut self.host.core.gpu.context;
        let size = [side, side, 1];
        let handle = context.texture_alloc(Some(&mut self.device), size, texture_format::RGBA8, 1);
        assert_ne!(handle, 0);
        self.fill(handle, side);
        handle
    }

    pub fn fill(&mut self, texture: u32, side: u32) {
        let context = &mut self.host.core.gpu.context;
        let bytes = vec![128; (side * side * 4) as usize];
        assert_eq!(context.texture_write_layer(&mut self.device, texture, 0, 0, &bytes), Status::Ok);
    }

    /// A terrain of 32 × 16 m, 8 m high, and its row in the field: the terrain, the row.
    pub fn terrain(&mut self, texture: u32, side: u32) -> [u32; 2] {
        let terrain = self.alloc(Terrain::DESC.id);
        let table = Terrain::DESC.id;
        self.set(table, Terrain::flags.index(), terrain, terrain_flags::LIVE, ALL);
        self.set(table, Terrain::size.index(), terrain, [32.0, 16.0, 8.0, side as f32], ALL);
        self.set(table, Terrain::height.index(), terrain, texture, ALL);
        self.set(table, Terrain::world.index(), terrain, at([-16.0, -4.0, -8.0], 1.0), ALL);
        let row = self.row();
        self.set(FieldInstance::DESC.id, FieldInstance::terrain.index(), row, terrain, ALL);
        [terrain, row]
    }

    /// Plans and draws the frame begun.
    pub fn end(&mut self) -> Seen {
        self.host.plan();
        self.device.take_writes();
        self.device.inner.take_log();
        let status = self.execute();
        assert_eq!(status, Status::Ok, "{:?}", self.host.core.graph.error());
        self.seen()
    }

    /// `frame::execute_frame_with` of the frame planned.
    pub fn execute(&mut self) -> Status {
        frame::execute_frame_with(&mut self.host.core, &mut self.kinds, &mut self.device, self.host.surface)
    }

    /// A frame in which nothing is written.
    pub fn frame(&mut self) -> Seen {
        self.begin();
        self.end()
    }

    /// Frames until a frame does nothing; what they did together.
    pub fn settle(&mut self) -> Vec<Seen> {
        let mut all = Vec::new();
        for _ in 0..200 {
            let seen = self.frame();
            if seen.is_nothing() && self.field().settled() {
                return all;
            }
            all.push(seen);
        }
        panic!("the field does not settle: {:?}", self.field().stats());
    }

    pub fn buffer(&self, name: &str) -> Option<BufferId> {
        Some(self.host.core.graph.buffer_in(name, 0)?.id)
    }

    fn seen(&mut self) -> Seen {
        let mut seen = Seen::default();
        let ids = WRITTEN.map(|name| (name, self.buffer(name)));
        for (buffer, offset, bytes) in self.device.take_writes() {
            if let Some((name, _)) = ids.iter().find(|(_, id)| *id == Some(buffer)) {
                let words = bytes.chunks_exact(4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
                seen.writes.push((name, offset, words.collect()));
            }
        }
        let log = self.device.inner.log();
        for pass in log.computes.iter().filter(|pass| pass.label.starts_with("distance_field/")) {
            assert!(pass.submitted);
            for dispatch in &pass.dispatches {
                let pipeline = self.device.inner.compute_pipeline(dispatch.pipeline).expect("a pipeline");
                seen.dispatches.push((pipeline.label.clone(), dispatch.groups));
            }
        }
        for write in &log.texture_writes {
            let volume = self.device.inner.texture(write.texture).is_some_and(|t| t.dimension == TextureDimension::D3 && t.width == layout::ATLAS_PAGE_SIZE);
            if volume {
                seen.texels.push(write.bytes);
            }
        }
        seen
    }

    /// The labels of the textures the last frame made.
    pub fn made(&self) -> Vec<String> {
        let log = self.device.inner.log();
        log.made_of(MadeKind::Texture).map(|made| made.label.clone()).collect()
    }

    /// What the error ring says was refused.
    pub fn said(&mut self) -> Vec<String> {
        let results = &mut self.host.core.frame.results;
        let errors = errors(results);
        errors.iter().filter_map(|error| Some(results.refused(error.text_id)?.to_string())).collect()
    }

    /// The kernels' row of field row `row`, as the last write of it in `seen` says.
    pub fn instance(seen: &[Seen], row: u32) -> Option<Vec<u32>> {
        let words = layout::instance::WORDS as usize;
        let at = common::row(row) * words * 4;
        let mut found = seen.iter().rev().filter_map(|seen| seen.words("field.instances", at as u64, words));
        found.next().map(<[u32]>::to_vec)
    }
}
