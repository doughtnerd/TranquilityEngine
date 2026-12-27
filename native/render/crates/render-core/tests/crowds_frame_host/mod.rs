//! A core frame with a crowd in it, for the crowds' frame tests: `kinds_host`'s scene (a camera, a sun with two
//! cascades, a spot and a point light, still cubes) plus an archetype row over `crowds_host`'s bake, which is a host
//! buffer given to the registry as the boundary gives its live ones before each frame, and agent rows.

#![allow(dead_code)]

use crate::crowds_host;
use crate::gbuffer_host::common;
use crate::kinds_host::Scene;
use render_abi::tables::{crowd_agent_flags, crowd_archetype_flags, material_flags, material_surface};
use render_abi::{CrowdAgent, CrowdArchetype};
use render_core::graph::spec::Given;
use render_core::passes::kinds::{HostBuffer, Kinds, Registry};
use render_core::Status;
use render_device::{buffer_usage, BindingResource, BufferDesc, BufferId, Device};
use render_null::{ComputeRecord, DrawLog, DrawRecord};

/// Frames before the one asserted on.
pub const WARM: usize = 24;
/// The bake's handle, as the boundary's `buffer_alloc` would name it.
pub const BAKE: u32 = (1 << 16) | 9;

#[derive(Clone, Copy)]
pub struct Agent {
    pub at: [f32; 3],
    pub tier: u32,
    pub flags: u16,
    pub archetype: u16,
    pub phases: u32,
}

/// A casting agent of the archetype at `at`.
pub fn agent(at: [f32; 3], tier: u32) -> Agent {
    Agent { at, tier, flags: crowd_agent_flags::CASTS, archetype: crowds_host::ROW as u16, phases: 0 }
}

pub struct World {
    pub scene: Scene,
    pub agents: Vec<Agent>,
    /// The host's buffers given before each frame.
    pub given: Vec<HostBuffer>,
    /// Frames the host counted that the scene did not begin (refused ones).
    pub skipped: u32,
}

impl World {
    /// The scene's first frame ended with `kinds`, then the archetype written in its second, which is left begun.
    pub fn new<K: Kinds>(kinds: &mut K, agents: Vec<Agent>) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.crowd_archetypes = 4;
        scene.host.capacities.crowd_agents = 256;
        assert!(kinds.reserve(&scene.host.capacities));
        scene.end(kinds);
        scene.begin();
        let material = scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
        let mut world = World { scene, agents, given: Vec::new(), skipped: 0 };
        world.give_bake(1);
        let row = render_core::scene::try_alloc(&mut world.scene.host.core.scene, CrowdArchetype::DESC.id);
        assert_eq!(common::row(row), crowds_host::ROW as usize);
        world.archetype(crowd_archetype_flags::LIVE | crowd_archetype_flags::CASTS);
        world.put(CrowdArchetype::meshes.index(), crowds_host::meshes());
        world.put(CrowdArchetype::material.index(), material);
        world.put(CrowdArchetype::impostor_material.index(), material);
        world.put(CrowdArchetype::lod1.index(), 15.0f32);
        world.put(CrowdArchetype::max_distance.index(), 0.0f32);
        world.put(CrowdArchetype::size.index(), [0.4f32, 1.8]);
        world.put(CrowdArchetype::clips.index(), BAKE);
        world.write_agents();
        world
    }

    /// A buffer of the host's with the bake in it, given from the next frame on in the place of the one before.
    pub fn give_bake(&mut self, generation: u32) -> BufferId {
        let words = crowds_host::bake();
        let size = (words.len() * 4) as u64;
        let buffer = self
            .scene
            .device
            .buffer_create(&BufferDesc {
                label: "host/buffer/crowds",
                size,
                usage: buffer_usage::STORAGE | buffer_usage::COPY_SRC | buffer_usage::COPY_DST,
            })
            .expect("a buffer");
        let generation = generation as _;
        self.given = vec![HostBuffer { handle: BAKE, given: Given { buffer, generation, size } }];
        buffer
    }

    /// Writes a column of the archetype's row, in a frame begun.
    pub fn put<T>(&mut self, column: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        let table = CrowdArchetype::DESC.id;
        let row = crowds_host::ROW as usize;
        common::write(&mut self.scene.host.core, table, column, row, value, common::all_groups(), log_rows);
    }

    /// The archetype's flags.
    pub fn archetype(&mut self, flags: u16) {
        self.put(CrowdArchetype::flags.index(), flags);
    }

    /// The agent list and its count, which the host rewrites every frame.
    fn write_agents(&mut self) {
        let core = &mut self.scene.host.core;
        core.frame.settings.crowd_agent_count = self.agents.len() as u32;
        let table = CrowdAgent::DESC.id;
        for (row, a) in self.agents.iter().enumerate() {
            // SAFETY: `cell` checked the row; each column is written with its own row type.
            unsafe {
                common::cell::<[f32; 3]>(core, table, CrowdAgent::position.index(), row).write(a.at);
                common::cell::<f32>(core, table, CrowdAgent::heading.index(), row).write(0.0);
                common::cell::<u32>(core, table, CrowdAgent::clips.index(), row).write(0);
                common::cell::<u32>(core, table, CrowdAgent::phases.index(), row).write(a.phases);
                common::cell::<u32>(core, table, CrowdAgent::look.index(), row).write(a.tier << 16);
                common::cell::<u16>(core, table, CrowdAgent::archetype.index(), row).write(a.archetype);
                common::cell::<u16>(core, table, CrowdAgent::flags.index(), row).write(a.flags);
            }
        }
    }

    pub fn begin(&mut self) {
        self.scene.begin();
        self.scene.host.core.frame.settings.frame += self.skipped;
        self.write_agents();
    }

    /// Plans and draws the frame begun; `registry` finds the table's.
    pub fn end<K: Kinds>(&mut self, kinds: &mut K, registry: fn(&mut K) -> &mut Registry) -> Status {
        registry(kinds).give(self.given.iter().copied());
        self.scene.host.plan();
        self.scene.execute(kinds)
    }

    pub fn frame<K: Kinds>(&mut self, kinds: &mut K, registry: fn(&mut K) -> &mut Registry) {
        self.begin();
        let status = self.end(kinds, registry);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
    }

    /// The frame begun in [`World::new`] and [`WARM`] more.
    pub fn warm<K: Kinds>(&mut self, kinds: &mut K, registry: fn(&mut K) -> &mut Registry) {
        let status = self.end(kinds, registry);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        for _ in 0..WARM {
            self.frame(kinds, registry);
        }
    }

    /// What the device recorded in one more frame.
    pub fn next<K: Kinds>(&mut self, kinds: &mut K, registry: fn(&mut K) -> &mut Registry) -> DrawLog {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.frame(kinds, registry);
        self.scene.device.inner.take_log()
    }

    /// The buffer bound at `binding` of group `group` of a draw or a dispatch's groups.
    pub fn bound(&self, groups: &[render_device::BindGroupId], group: usize, binding: u32) -> BufferId {
        let entries = self.scene.device.inner.bind_group(groups[group]).expect("a bind group");
        match entries.iter().find(|entry| entry.binding == binding).expect("the binding").resource {
            BindingResource::Buffer { buffer, .. } => buffer,
            other => panic!("binding {binding} is {other:?}"),
        }
    }
}

pub fn computes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a ComputeRecord> {
    log.computes.iter().filter(|pass| pass.label == label).collect()
}

/// The indirect draws of the passes labelled `label`: the crowd's, in these scenes.
pub fn indirect<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.indirect.is_some())
        .collect()
}

/// The words written to `buffer` in `writes`, put together from its start.
pub fn written(writes: &[(BufferId, u64, Vec<u8>)], buffer: BufferId) -> Vec<u32> {
    let mut out = Vec::new();
    for (_, at, bytes) in writes.iter().filter(|(id, _, _)| *id == buffer) {
        let end = *at as usize + bytes.len();
        if out.len() < end {
            out.resize(end, 0u8);
        }
        out[*at as usize..end].copy_from_slice(bytes);
    }
    out.chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect()
}
