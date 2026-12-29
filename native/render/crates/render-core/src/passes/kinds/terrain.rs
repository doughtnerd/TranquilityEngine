//! The terrain's patches (task D17a; `crate::terrain` says who does what and where the maps are bound).
//!
//! **One pass of its own**, [`FRAME_PASS`], before the shadow passes: it makes the frame's buffer of records
//! ([`FRAME`], `terrain::layout`) and, kept from frame to frame, the patch's grid mesh ([`VERTICES`], [`INDICES`],
//! `terrain::grid`), and uploads them.
//!
//! **The draws.** In a view, one instanced draw a terrain and stitch mask: the instances are the run's patch
//! records, the indices the mask's run of the grid. In a shadow row that draws still casters, one instanced draw a
//! casting terrain: the patches the core chose for that row (`terrain::select`, ruling R136), over the grid's bare
//! run. Every draw names the terrain's material row (a view's as its material, a caster's as its own row), whose
//! own textures are the height and splat maps, and a view's names the two layer arrays as its own textures.
//!
//! **The template's instance.** The chunks say where a vertex is from the records alone (the terrain's matrix is in
//! its record: `terrain::placing`); the instance buffer the templates bind ([`INSTANCE`], the casters' [`WORLDS`])
//! is one record nobody reads, there because a draw's instance index is its patch record's, not a packed
//! instance's. A terrain whose matrix mirrors draws with the front face turned round.
//!
//! **A terrain's surface** is opaque, one-sided, and never cut out: its material row's surface columns (metal,
//! roughness, the reflectance) are read as any material's, the colour and the normal are the layers'
//! (`terrain_surface.wgsl`). A material's own shader is not read: a terrain is drawn with the built-in one.

use alloc::vec::Vec;

use render_abi::tables::{caster_key, mesh_vertex_layout, pass_name};
use render_device::{buffer_usage, Device};
use render_shader::geometry::GeometryVariant;

use super::{
    key, raster, Buffer, BufferSlot, Call, CasterPlan, DataLayout, DrawRecord, DrawTextures, Hook, Hooks, Instances,
    Kind, Run, Setup, ViewPlan,
};
use crate::graph::{BufferDecl, GraphState, PassId};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::results::SaidIn;
use crate::terrain::chunks::{CASTER_VERTEX, SURFACE, VARYINGS, VERTEX};
use crate::terrain::grid::{self, Indices};
use crate::terrain::names::{FRAME, FRAME_PASS, INDICES, INSTANCE, VERTICES, WORLDS};
use crate::terrain::plan::{LeftOut, Plan, Slot, MASKS, ROWS_MOST};
use crate::{Capacities, FrameContext, Status};

const INSTANCE_BYTES: u64 = render_shader::geometry::INSTANCE_STRIDE as u64;
const WORLD_BYTES: u64 = 64;
const ERROR_SEVERITY_PASS: u8 = 1;

/// The terrain's patches.
#[derive(Debug, Default)]
pub struct Terrain {
    plan: Plan,
    indices: Indices,
    /// The grid's vertices, made once.
    vertices: Vec<f32>,
    frame_pass: PassId,
    /// What was left out when it was last reported, in the host's World `world`.
    said: LeftOut,
    world: SaidIn,
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes<T: Copy>(words: &[T]) -> &[u8] {
    // SAFETY: `T` is a `u32`, a `u16` or an `f32` here: no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl Terrain {
    /// The module of the core frame its pass is declared before: the shadow passes, which draw its casters.
    pub const BEFORE: Pass = Pass::Shadows;

    /// The frame's terrains, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    /// A record of the grid's run `run` over the patch records `first` on, `count` of them, but for its instance
    /// buffer and its surface.
    fn record(&self, run: usize, slots: &mut dyn FnMut(Buffer) -> BufferSlot) -> DrawRecord {
        let (start, count) = self.indices.run(run);
        let data = [slots(Buffer::Graph(FRAME))];
        DrawRecord::own(key::TERRAIN, slots(Buffer::Graph(VERTICES)), slots(Buffer::Graph(INDICES)))
            .with_vertices(mesh_vertex_layout::POSITION_NORMAL, 0, false)
            .with_indices(start, count)
            .with_call(Call::Direct)
            .with_data(&data)
    }

    /// The raster bits of a terrain's draws: a matrix that mirrors turns the grid's triangles round, so its draws
    /// take the pipeline whose front face is turned round, as a mirrored mesh's range does.
    fn raster(slot: &Slot) -> u8 {
        if slot.placing.mirrors() {
            raster::MIRRORED
        } else {
            0
        }
    }

    /// Reports what the frame left out on the error ring, once a World for each set of counts: `text_id` the reason
    /// (1 terrains, 2 maps, 3 patches, 4 casters: [`LeftOut`]'s order), `arg` how many.
    fn say<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let left = self.plan.left_out;
        if self.world.moved(&frame.frame.results) {
            self.said = LeftOut::default();
        }
        if left == self.said {
            return;
        }
        let counts = |l: LeftOut| [l.terrains, l.maps, l.patches, l.casters];
        for (reason, (now, said)) in counts(left).into_iter().zip(counts(self.said)).enumerate() {
            if now != said && now != 0 {
                frame.frame.results.push_error(&render_abi::Error {
                    severity: ERROR_SEVERITY_PASS,
                    code: Status::BadArgument as u16,
                    text_id: reason as u32 + 1,
                    arg: now,
                });
            }
        }
        self.said = left;
    }

    /// [`FRAME_PASS`]'s work: the frame's records each frame, the grid and the casters' matrix when their buffers
    /// are new.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let id = |name| targets.buffer(name).map(|buffer| buffer.id);
        let (records, vertices, indices, worlds) = (id(FRAME), id(VERTICES), id(INDICES), id(WORLDS));
        let fresh = |name| !frame.graph.history_valid(name);
        let (fresh_vertices, fresh_indices, fresh_worlds) = (fresh(VERTICES), fresh(INDICES), fresh(WORLDS));
        let device = &mut *frame.device;
        let mut ok = true;
        if let Some(records) = records {
            ok &= device.buffer_write(records, 0, bytes(self.plan.words())).is_ok();
        }
        if let (Some(vertices), true) = (vertices, fresh_vertices) {
            ok &= device.buffer_write(vertices, 0, bytes(&self.vertices)).is_ok();
        }
        if let (Some(indices), true) = (indices, fresh_indices) {
            ok &= device.buffer_write(indices, 0, bytes(self.indices.words())).is_ok();
        }
        if let (Some(worlds), true) = (worlds, fresh_worlds) {
            let identity: [f32; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
            ok &= device.buffer_write(worlds, 0, bytes(&identity)).is_ok();
        }
        self.say(frame);
        // what the host reads as `Diagnostics.terrain_patches` and `terrain_tiles` (the review's K37)
        let (patches, tiles) = self.plan.drawn();
        frame.frame.results.terrain_drew(frame.frame.settings.frame, patches, tiles);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

impl Kind for Terrain {
    const NAME: &'static str = Pass::Terrain.name();
    const KEY: u8 = key::TERRAIN;
    const PASS_NAME: u32 = pass_name::TERRAIN;
    const KEYS: Option<u8> = Some(Pass::Terrain.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no terrain keeps nothing
        if capacities.terrains == 0 {
            return true;
        }
        let floats = grid::VERTEX_COUNT as usize * grid::VERTEX_FLOATS;
        if !self.plan.reserve(capacities)
            || !self.indices.reserve()
            || self.vertices.try_reserve_exact(floats.saturating_sub(self.vertices.len())).is_err()
        {
            return false;
        }
        if self.vertices.is_empty() {
            self.vertices.resize(floats, 0.0);
            grid::vertices(&mut self.vertices);
        }
        self.indices.build();
        true
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        usize::from(before == Self::BEFORE && Plan::wanted(frame))
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.frame_pass = PassId::NONE;
        // built already where a camera's draws were planned
        self.plan.build(setup.frame);
        // (a frame that draws no terrain and left one out still has the pass, which says so)
        let left_out = self.plan.left_out != LeftOut::default();
        if !(self.plan.draws() || left_out) || !self.indices.built() {
            return;
        }
        // a size that follows the patches by powers of two, so that one patch more makes no buffer anew
        let words = (self.plan.words().len() as u64).next_power_of_two();
        let mut pass = setup.graph.add_pass(FRAME_PASS);
        pass.create_buffer(FRAME, BufferDecl::array(4, words))
            .create_buffer(VERTICES, BufferDecl::new(grid::VERTEX_BYTES).usage(buffer_usage::VERTEX).persistent())
            .create_buffer(INDICES, BufferDecl::new(Indices::BYTES).usage(buffer_usage::INDEX).persistent())
            .create_buffer(INSTANCE, BufferDecl::new(INSTANCE_BYTES).persistent())
            .create_buffer(WORLDS, BufferDecl::new(WORLD_BYTES).persistent());
        for name in [FRAME, VERTICES, INDICES, WORLDS] {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.has(self.frame_pass) {
            self.upload(frame)
        } else {
            Status::Ok
        }
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.plan.build(plan.frame);
        if !self.plan.draws() || !self.indices.built() {
            return;
        }
        for row in 1..ROWS_MOST {
            let slot = *self.plan.slot(row);
            if !slot.drawn {
                continue;
            }
            for mask in 0..MASKS {
                let run = self.plan.run(row, mask);
                if run.count == 0 {
                    continue;
                }
                let instance = plan.buffer(Buffer::Graph(INSTANCE));
                let record = self
                    .record(mask, &mut |buffer| plan.buffer(buffer))
                    .with_instances(Instances::Buffers {
                        buffers: [instance, BufferSlot::NONE],
                        first: run.first,
                        count: run.count,
                    })
                    .with_surface(slot.material, GeometryVariant::NORMAL, Self::raster(&slot))
                    .with_textures(slot.arrays);
                plan.push(record);
            }
        }
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        if !self.indices.built() {
            return;
        }
        for at in 0..self.plan.shadows().len() {
            let shadow = self.plan.shadows()[at];
            if shadow.pass as usize != plan.row {
                continue;
            }
            let slot = *self.plan.slot(shadow.terrain as usize);
            let worlds = plan.buffer(Buffer::Graph(WORLDS));
            // a solid caster (material 0), bound with the terrain's row for its height map
            let record = self
                .record(grid::RUN_BARE, &mut |buffer| plan.buffer(buffer))
                .with_instances(Instances::Buffers {
                    buffers: [worlds, BufferSlot::NONE],
                    first: shadow.run.first,
                    count: shadow.run.count,
                })
                .with_surface(0, caster_key::NORMAL as u16, Self::raster(&slot))
                .with_own(slot.material);
            // (a caster the list is full for is left out and counted there)
            plan.push(record);
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::Vertex, VERTEX)
            .with(Hook::Varyings, VARYINGS)
            .with(Hook::Surface, SURFACE)
            .with(Hook::CasterVertex, CASTER_VERTEX)
    }

    /// The frame's records, which the surface reads too.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(1).with_fragment(0)
    }

    /// The layers' albedo and normal arrays.
    fn draw_textures(&self) -> DrawTextures {
        DrawTextures::PLAIN.with_array(0).with_array(1)
    }
}
