//! The render core (ADR 0827; `docs/design/0827-render-core/api-and-models.md` sections 3 and 5.2, `architecture.md`
//! sections 1 and 3.1, and for the proof stage `proof-layouts.md`): the scene's tables, what a frame derives from
//! them (bounds, visibility, batch lists, instance streams, caster rows) and the passes that draw them.
//!
//! `no_std` with `alloc`. The crate **never names wgpu** or a browser type: it draws through
//! [`render_device::Device`], and `render-wasm` is the composition root that gives it one.
//!
//! # The frame's stages (seam S2 of the proof's build plan)
//!
//! A frame is [`frame::frame_begin`], the host's writes, then [`frame::plan`], then [`frame::execute`]. Each stage
//! of a frame is a module in its own folder, and **every stage module exposes the same pair**:
//!
//! ```text
//! pub fn reserve(state: &mut <Stage>State, capacities: &Capacities) -> Status
//! pub fn run(state: &mut <Stage>State, frame: &mut FrameContext)
//! ```
//!
//! `reserve` grows the stage's columns and scratch to the frame's capacities; it is the only place a stage
//! allocates. `run` does the stage's work for one frame and **allocates nothing**. [`frame`] calls them in a fixed
//! order:
//!
//! | Order | Module | Does | Task |
//! |---|---|---|---|
//! | 1 | [`scene`] | the memory of every declared table (R38; 20 at layout revision 7), the handles and the logs; the frees, the log and `prev_world` | P3, T3 |
//! | 2 | [`cull`] | world bounds of written rows; each view's frustum cull | P4a |
//! | 3 | [`lod`] | each view's level and crossfade for each drawable (with `frame_flags::LOD_SELECT`; else the host's levels) | B4 |
//! | 4 | [`occlusion`] | each view's occluded drawables (with `frame_flags::OCCLUSION`) | B5 |
//! | 5 | [`batch`] | every pass's instance lists, then the instance streams | P4b |
//! | 6 | [`lights`] | each view's lights, the cluster grid, fog volumes and probes (with `frame_flags::LIGHTS`) | B9 |
//! | 7 | [`casters`] | caster rows and the list of the ones that moved; the local lights' face lists (with `LOCAL_CASTERS`) | P4c, C18 |
//! | 8 | [`skin`] | the skinning palettes, copied once a frame (stub until B8) | B8 |
//! | 9 | [`gpu`] | the GPU context: buffer and texture pools, the bind-group cache, labels (R24) | C3 |
//! | 10 | [`pipeline`] | the pipeline manager (stub until C4a) | C4a |
//! | 11 | [`passes`] | what the core draws (the main light's cascades), and drawing it | P7b |
//! | 12 | [`graph`] | the frame graph: the core frame's passes declared, their targets by name (reserve only; it runs in `execute_frame`) | C6 |
//!
//! **The core frame** (ADR 0834; seam T14): [`frame::execute_frame`] draws a whole frame alone, once a frame after
//! `plan`, through [`passes::execute_core_frame`]: the [`graph`] and the core frame's passes (`passes::CORE_FRAME`:
//! geometry, colour, tone map, present), each in its own file. The hybrid frame's [`frame::execute`],
//! [`frame::execute_seam`] and [`frame::execute_group`] are unchanged beside it.
//!
//! The order is `architecture.md` section 3.1's: views and sizes (`render-plan`, before `plan`), visibility (the cull),
//! LOD, then occlusion over the levels LOD chose (layout revision 7; the TypeScript's order, and the wave 2 review's
//! finding 2), batch and sort, light and caster lists, and the palettes last of the extraction; then the GPU context
//! and the pipelines the passes need. A stage's switch and inputs are read from the layout by [`frame`], which calls the
//! stage's own input functions (`docs/plans/2026-12-render-core-stages-rev7.md` section 5). A stub stage
//! publishes the default of its `Out`, which leaves every stage after it doing what it did before the stub existed.
//!
//! A stage's state is its own: plain structs over columns, no trait object, no heap object for a drawable and no
//! hash lookup for a drawable (architecture.md section 1.2). **The tables' memory is the scene's** (ruling R38): every
//! declared table, the lists the later stages fill included, are sized in [`scene::reserve`] and answered by
//! `table_column_ptr`; a stage keeps only its scratch. What a later stage needs of an earlier one is **published** in
//! the [`FrameContext`]: each stage has an `<Stage>Out` struct there, defined in the stage's own file. The scene's
//! ([`scene::SceneOut`]) holds the tables, the frame's written rows, and each list's columns for the stage that fills
//! it; the others hold the counts of what their stage wrote and, for a stage whose output is per view and per drawable
//! (LOD, occlusion, lights, skin), the columns of its own scratch it publishes ([`published::Published`]). So a task
//! fills its own module's files and opens neither this file nor `frame.rs`.
//!
//! [`frame::frame_open`] opens the write window ([`scene::open`], once a plan; R55), and [`frame::frame_begin`] opens
//! it once every reserve has succeeded when nothing did since the last plan (R42); a free the host queued takes
//! effect in [`scene::run`], at the start of `plan` (R41).

#![no_std]

extern crate alloc;

pub mod batch;
pub mod casters;
pub mod clusters;
mod colour_space;
pub mod crowds;
pub mod cull;
// (CM4's D13a: a folder of `passes/`, whose own list of modules is the coordinator's)
#[path = "passes/environment/mod.rs"]
pub mod environment;
pub mod frame;
pub mod gpu;
pub mod graph;
pub mod instance_cull;
pub mod lights;
pub mod lod;
pub mod occlusion;
pub mod passes;
pub mod pipeline;
pub mod published;
pub mod refused;
pub mod results;
pub mod scene;
pub mod skin;
pub mod terrain;

pub use frame::{Clock, FrameArena, FrameContext, Stage};
pub use render_abi::Status;
use render_abi::WireRecord;
pub use render_abi::{frame_flags, plan_flags, Capacities, CoreConfig, FrameSettings, PlanSummary};

/// One core: every stage's state and the frame they share. `render-wasm` keeps one a module instance.
#[derive(Debug)]
pub struct Core {
    /// What `core_init` was given (R45), with the defaults for an empty one. The rings are sized from it.
    pub config: CoreConfig,
    pub scene: scene::SceneState,
    pub cull: cull::CullState,
    pub occlusion: occlusion::OcclusionState,
    pub lod: lod::LodState,
    pub batch: batch::BatchState,
    pub lights: lights::LightsState,
    pub casters: casters::CastersState,
    pub skin: skin::SkinState,
    pub gpu: gpu::GpuState,
    pub pipeline: pipeline::PipelineState,
    pub passes: passes::PassesState,
    /// The frame graph of the core frame (C6).
    pub graph: graph::GraphState,
    /// What the stages share for one frame, and the frame arena.
    pub frame: FrameContext,
}

impl Core {
    /// `core_init` (class A1): a core with nothing reserved. `config` is the host's configuration, the wire record
    /// [`CoreConfig`] (header and payload, R34 and R45), or empty for the defaults (the all-zero record: a field of 0
    /// asks for the core's default). Bytes that are not that record (too short, another record's header, another
    /// version) are refused with [`Status::BadArgument`], as `frame_begin` refuses a bad record. `clock` is the
    /// host's clock, which the stage timers read.
    ///
    /// The record is kept ([`Core::config`]). The rings take their sizes from it (`result_ring_bytes`,
    /// `error_ring_bytes`) and are made by the first `frame_begin`. `initial_arena_bytes` and `tier` are kept and
    /// not used yet.
    pub fn new(config: &[u8], clock: Clock) -> Result<Core, Status> {
        let config = if config.is_empty() {
            CoreConfig::default()
        } else {
            CoreConfig::decode(config).map_err(|_| Status::BadArgument)?
        };
        let mut frame = FrameContext::new(clock);
        frame.results = results::Results::new(&config);
        Ok(Core {
            config,
            scene: scene::SceneState::default(),
            cull: cull::CullState::default(),
            occlusion: occlusion::OcclusionState::default(),
            lod: lod::LodState::default(),
            batch: batch::BatchState::default(),
            lights: lights::LightsState::default(),
            casters: casters::CastersState::default(),
            skin: skin::SkinState::default(),
            gpu: gpu::GpuState::default(),
            pipeline: pipeline::PipelineState::default(),
            passes: passes::PassesState::default(),
            graph: graph::GraphState::default(),
            frame,
        })
    }
}

/// An address as the host reads it: the low 32 bits. The module is `wasm32`, where that is the whole address; on a
/// 64-bit host (the native tests) it is not an address, and code there uses the pointer itself.
#[inline]
pub fn address<T>(ptr: *const T) -> u32 {
    ptr as usize as u32
}
