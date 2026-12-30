//! A core frame with a terrain's details in it, for the details' frame tests: `terrain_host`'s world (a camera at
//! `(0, 2, -10)` looking along +Z, a sun with two cascades, a spot and a point light, still cubes that cast, a
//! terrain) plus what the host half makes of the plugin's detail chunks: a cube mesh of two submeshes and a run of
//! two material rows, a host buffer of instance slots ([`Details::slots`]), and three rows of table 30.
//!
//! | Row | Where | Distance | Casts | Mesh | Instances |
//! |---|---|---|---|---|---|
//! | [`NEAR`] | about the scene's origin | 40 m | yes | two submeshes | 3 |
//! | [`FAR`] | 58 m from the camera | 40 m: past it | yes | two submeshes | 2 |
//! | [`SIDE`] | 20 m to the right | 100 m | no | two submeshes | 4 |

#![allow(dead_code)]

use crate::gbuffer_host::common;
use crate::terrain_host::{self, World, CORNER};
use render_abi::tables::{material_flags, material_surface, mesh_streams, mesh_vertex_layout, terrain_detail_flags};
use render_abi::{Mesh, Submesh, TerrainDetail, View};
use render_core::graph::spec::Given;
use render_core::passes::kinds::{BuiltIn, HostBuffer, Kinds, TerrainDetails};
use render_core::terrain::details::layout::*;
use render_core::Status;
use render_device::{buffer_usage, BufferDesc, BufferId, Device};
use render_null::{DrawLog, DrawRecord};

/// The host buffer's handle, as the host's `buffer_alloc` would answer.
pub const ARENA: u32 = 0x51;
/// The slots the buffer holds.
pub const SLOTS: u32 = 32;

pub const NEAR: usize = 0;
pub const FAR: usize = 1;
pub const SIDE: usize = 2;

/// A row of table 30 as the host half writes it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Chunk {
    /// The row's handle.
    pub handle: u32,
    pub flags: u16,
    pub bounds: [f32; 6],
    pub distance: f32,
    /// The slot of its first instance and its instances.
    pub first: u32,
    pub count: u32,
    pub healthy: [f32; 3],
    pub dry: [f32; 3],
    /// What its row says of its kind: sway, density, mesh height.
    pub kind: [f32; 3],
    /// The rows of its material run.
    pub materials: u16,
}

/// What the host says of a frame beside the rows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Inputs {
    pub time: f64,
    pub wind: [f32; 4],
    pub pulse: f32,
    pub origin: [f64; 3],
    /// The camera's eye, origin-relative (it looks along +Z).
    pub eye: [f32; 3],
}

pub struct Details {
    pub world: World,
    pub given: Vec<HostBuffer>,
    /// The cube's row, handle and layout, its two submesh rows from `submesh`, and the run of two material rows
    /// from `material` (a handle).
    pub mesh: (u32, u32, u16),
    pub submesh: u32,
    pub material: u32,
    pub chunks: [Chunk; 3],
    pub inputs: Inputs,
    /// The bytes the host's buffer holds.
    pub slots: Vec<u32>,
}

/// The engine's table's details kind.
pub fn details(kinds: &BuiltIn) -> &TerrainDetails {
    &kinds.1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .0
}

/// The matrix of an instance `scale` wide at `at` (metres from the terrain's corner).
pub fn matrix(at: [f32; 3], scale: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    (m[0], m[5], m[10], m[15]) = (scale, scale, scale, 1.0);
    m[12..15].copy_from_slice(&at);
    m
}

fn view_at(eye: [f32; 3]) -> [f32; 16] {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -eye[0], -eye[1], -eye[2], 1.0]
}

impl Details {
    /// The world's first frames ended with `kinds`, and a frame left begun in which the mesh, the materials, the
    /// buffer and the three rows were made.
    pub fn new(kinds: &mut BuiltIn) -> Details {
        let mut world = World::new(kinds, vec![terrain_host::patch(1, 1, 0)]);
        world.scene.host.capacities.terrain_details = 16;
        assert!(Kinds::reserve(kinds, &world.scene.host.capacities));
        assert_eq!(world.end(kinds), Status::Ok);
        world.begin();

        // a cube of two submeshes, and a run of two material rows
        let layout = mesh_vertex_layout::POSITION_NORMAL_UV;
        let mesh = world.scene.host.cube_streams(&mut world.scene.device, layout, mesh_streams::TANGENT);
        let core = &mut world.scene.host.core;
        let first = render_core::scene::try_alloc(&mut core.scene, Submesh::DESC.id);
        let second = render_core::scene::try_alloc(&mut core.scene, Submesh::DESC.id);
        assert_eq!(common::row(second), common::row(first) + 1, "a run of submesh rows");
        let log_rows = world.scene.host.capacities.log_rows;
        for (at, (handle, start)) in [(first, 0u32), (second, 18)].into_iter().enumerate() {
            let (table, row) = (Submesh::DESC.id, common::row(handle));
            common::write(core, table, Submesh::index_start.index(), row, start, 1, log_rows);
            common::write(core, table, Submesh::index_count.index(), row, 18u32, 1, log_rows);
            common::write(core, table, Submesh::material_slot.index(), row, at as u16, 1, log_rows);
        }
        let (table, row) = (Mesh::DESC.id, common::row(mesh));
        common::write(core, table, Mesh::submesh_first.index(), row, common::row(first) as u32, 1, log_rows);
        common::write(core, table, Mesh::submesh_count.index(), row, 2u16, 1, log_rows);
        let material = world.scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
        let other = world.scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
        assert_eq!(common::row(other), common::row(material) + 1, "a run of material rows");

        let casts = terrain_detail_flags::LIVE | terrain_detail_flags::CASTS;
        let chunk = |flags, bounds, distance, first, count| Chunk {
            handle: 0,
            flags,
            bounds,
            distance,
            first,
            count,
            healthy: [0.2, 0.6, 0.1],
            dry: [0.6, 0.5, 0.2],
            kind: [0.75, 0.9, 1.25],
            materials: 2,
        };
        let chunks = [
            // (the near row's mesh is the plugin's clump, as the host flags it)
            chunk(casts | terrain_detail_flags::KEEPS_NORMALS, [-4.0, 0.0, -4.0, 4.0, 1.0, 4.0], 40.0, 2, 3),
            chunk(casts, [30.0, 0.0, 40.0, 38.0, 1.0, 48.0], 40.0, 6, 2),
            chunk(terrain_detail_flags::LIVE, [18.0, 0.0, -2.0, 22.0, 1.0, 2.0], 100.0, 9, 4),
        ];
        let inputs = Inputs { time: 0.0, wind: [1.0, 0.0, 0.5, 0.25], pulse: 0.2, origin: [0.0; 3], eye: [0.0, 2.0, -10.0] };
        let mut details = Details {
            world,
            given: Vec::new(),
            mesh: (common::row(mesh) as u32, mesh, layout),
            submesh: common::row(first) as u32,
            material,
            chunks,
            inputs,
            slots: vec![0; (SLOTS as usize) * DETAIL_SLOT_WORDS],
        };
        for at in 0..3 {
            let core = &mut details.world.scene.host.core;
            details.chunks[at].handle = render_core::scene::try_alloc(&mut core.scene, TerrainDetail::DESC.id);
            assert_ne!(details.chunks[at].handle, 0);
            details.fill(at);
            details.write(at);
        }
        details.give(1, SLOTS);
        details.apply();
        details
    }

    /// Another cube with the first's two submeshes, in a frame begun: its handle.
    pub fn another_mesh(&mut self) -> u32 {
        let scene = &mut self.world.scene;
        let mesh = scene.host.cube_streams(&mut scene.device, self.mesh.2, mesh_streams::TANGENT);
        let log_rows = scene.host.capacities.log_rows;
        let (table, row) = (Mesh::DESC.id, common::row(mesh));
        common::write(&mut scene.host.core, table, Mesh::submesh_first.index(), row, self.submesh, 1, log_rows);
        common::write(&mut scene.host.core, table, Mesh::submesh_count.index(), row, 2u16, 1, log_rows);
        mesh
    }

    /// Writes a mesh row's flags, in a frame begun.
    pub fn mesh_flags(&mut self, mesh: u32, flags: u16) {
        let log_rows = self.world.scene.host.capacities.log_rows;
        let (table, row) = (Mesh::DESC.id, common::row(mesh));
        common::write(&mut self.world.scene.host.core, table, Mesh::flags.index(), row, flags, 1, log_rows);
    }

    /// The table's row of chunk `at`.
    pub fn row(&self, at: usize) -> u32 {
        common::row(self.chunks[at].handle) as u32
    }

    /// Chunk `at`'s instances in [`Details::slots`], as the host half lays a range out: instance `i` at the
    /// chunk's box's low corner plus `i` metres along x, in the terrain's own space (the terrain stands upright at
    /// [`CORNER`]).
    pub fn fill(&mut self, at: usize) {
        let chunk = self.chunks[at];
        let row = self.row(at);
        for i in 0..chunk.count {
            let slot = (chunk.first + i) as usize * DETAIL_SLOT_WORDS;
            let own = [0, 1, 2].map(|k| chunk.bounds[k] - CORNER[k]);
            let m = matrix([own[0] + i as f32, own[1], own[2]], 0.5);
            for (word, value) in self.slots[slot..slot + DETAIL_SLOT_WORDS].iter_mut().zip(m) {
                *word = value.to_bits();
            }
            self.slots[slot + DETAIL_INSTANCE_RANDOM] = (i as f32 / 8.0).to_bits();
            self.slots[slot + DETAIL_INSTANCE_NOISE] = (0.25 + i as f32 / 8.0).to_bits();
            self.slots[slot + DETAIL_INSTANCE_ROW] = row;
            self.slots[slot + 15] = 0;
        }
    }

    /// Writes chunk `at`'s row, in a frame begun.
    pub fn write(&mut self, at: usize) {
        let chunk = self.chunks[at];
        let (terrain, mesh, material) = (self.world.terrain, self.mesh.1, self.material);
        let [h, d] = [chunk.healthy, chunk.dry];
        self.put(at, TerrainDetail::terrain.index(), terrain);
        self.put(at, TerrainDetail::bounds.index(), chunk.bounds);
        self.put(at, TerrainDetail::distance.index(), chunk.distance);
        self.put(at, TerrainDetail::mesh.index(), mesh);
        self.put(at, TerrainDetail::material.index(), material);
        self.put(at, TerrainDetail::healthy.index(), [h[0], h[1], h[2], 0.0]);
        self.put(at, TerrainDetail::dry.index(), [d[0], d[1], d[2], 0.0]);
        self.put(at, TerrainDetail::first_instance.index(), chunk.first);
        self.put(at, TerrainDetail::sway.index(), chunk.kind[0]);
        self.put(at, TerrainDetail::density.index(), chunk.kind[1]);
        self.put(at, TerrainDetail::mesh_height.index(), chunk.kind[2]);
        self.put(at, TerrainDetail::material_count.index(), chunk.materials);
        self.put(at, TerrainDetail::instance_count.index(), chunk.count);
        self.put(at, TerrainDetail::instances.index(), ARENA);
        self.put(at, TerrainDetail::flags.index(), chunk.flags);
    }

    /// Writes a column of chunk `at`'s row, in a frame begun.
    pub fn put<T>(&mut self, at: usize, column: usize, value: T) {
        let log_rows = self.world.scene.host.capacities.log_rows;
        let (table, row) = (TerrainDetail::DESC.id, common::row(self.chunks[at].handle));
        common::write(&mut self.world.scene.host.core, table, column, row, value, 1, log_rows);
    }

    /// A buffer of the host's of `slots` slots with [`Details::slots`] in it (what fits), given under [`ARENA`]
    /// from this frame on in the place of the one before.
    pub fn give(&mut self, generation: u32, slots: u32) -> BufferId {
        let size = u64::from(slots) * DETAIL_SLOT_BYTES;
        let device = &mut self.world.scene.device;
        let buffer = device
            .buffer_create(&BufferDesc {
                label: "host/buffer/details",
                size,
                usage: buffer_usage::STORAGE | buffer_usage::COPY_SRC | buffer_usage::COPY_DST,
            })
            .expect("a buffer");
        self.given = vec![HostBuffer { handle: ARENA, given: Given { buffer, generation: generation as _, size } }];
        let words = (slots as usize * DETAIL_SLOT_WORDS).min(self.slots.len());
        self.upload(0, words as u32 / DETAIL_SLOT_WORDS as u32);
        buffer
    }

    /// Writes the slots `first..first + count` of [`Details::slots`] into the host's buffer, as the host half's
    /// `buffer_write` does when a chunk changes.
    pub fn upload(&mut self, first: u32, count: u32) {
        let range = first as usize * DETAIL_SLOT_WORDS..(first + count) as usize * DETAIL_SLOT_WORDS;
        let bytes: Vec<u8> = self.slots[range].iter().flat_map(|word| word.to_le_bytes()).collect();
        let buffer = self.given[0].given.buffer;
        let at = u64::from(first) * DETAIL_SLOT_BYTES;
        self.world.scene.device.buffer_write(buffer, at, &bytes).expect("a write inside the buffer");
    }

    /// The frame's time, wind, pulse, render origin and camera, in the frame begun.
    fn apply(&mut self) {
        let inputs = self.inputs;
        let core = &mut self.world.scene.host.core;
        let settings = &mut core.frame.settings;
        settings.time = inputs.time;
        settings.detail_wind = inputs.wind;
        settings.detail_pulse = inputs.pulse;
        settings.render_origin = inputs.origin;
        // SAFETY: `cell` checked the row; the column is sixteen floats.
        unsafe { common::cell::<[f32; 16]>(core, View::DESC.id, View::view_matrix.index(), 0).write(view_at(inputs.eye)) };
    }

    pub fn begin(&mut self) {
        self.world.begin();
        self.apply();
    }

    /// Plans and draws the frame begun.
    pub fn end(&mut self, kinds: &mut BuiltIn) -> Status {
        terrain_host::registry(kinds).give(self.given.iter().copied());
        self.world.end(kinds)
    }

    pub fn frame(&mut self, kinds: &mut BuiltIn) {
        self.begin();
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.world.scene.host.core.graph.error());
    }

    /// The frame begun in [`Details::new`] and `terrain_host::WARM` more.
    pub fn warm(&mut self, kinds: &mut BuiltIn) {
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.world.scene.host.core.graph.error());
        for _ in 0..terrain_host::WARM {
            self.frame(kinds);
        }
    }

    /// What the device recorded in the frame begun, ended now.
    pub fn finish(&mut self, kinds: &mut BuiltIn) -> DrawLog {
        self.world.scene.device.inner.take_log();
        self.world.scene.device.take_writes();
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.world.scene.host.core.graph.error());
        self.world.scene.device.inner.take_log()
    }

    /// What the device recorded in one more frame.
    pub fn next(&mut self, kinds: &mut BuiltIn) -> DrawLog {
        self.begin();
        self.finish(kinds)
    }
}

/// The details' draws in the passes labelled `label`: the draws whose module is the details'.
pub fn draws<'a>(details: &Details, log: &'a DrawLog, label: &str) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| details.world.scene.device.module_text(draw.pipeline).contains("detail_slots"))
        .collect()
}
