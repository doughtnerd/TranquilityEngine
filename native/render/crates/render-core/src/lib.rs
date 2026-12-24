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
//! | Order | Module | Does | Proof task |
//! |---|---|---|---|
//! | 1 | [`scene`] | the tables, handles and logs; the log and `prev_world` | P3 |
//! | 2 | [`cull`] | world bounds of written rows; each view's frustum cull | P4a |
//! | 3 | [`batch`] | every pass's instance lists, then the instance streams | P4b |
//! | 4 | [`casters`] | caster rows and the list of the ones that moved | P4c |
//! | 5 | [`passes`] | what the core draws (the main light's cascades), and drawing it | P7b |
//!
//! A stage's state is its own: plain structs over columns, no trait object, no heap object for a drawable and no
//! hash lookup for a drawable (architecture.md section 1.2). What a later stage needs of an earlier one is
//! **published** in the [`FrameContext`]: each stage has an `<Stage>Out` struct there, defined in the stage's own
//! file, holding the addresses and counts of what it wrote. So a task fills its own module's files and opens neither
//! this file nor `frame.rs`.

#![no_std]

extern crate alloc;

pub mod batch;
pub mod casters;
pub mod cull;
pub mod frame;
pub mod passes;
pub mod results;
pub mod scene;

pub use frame::{Clock, FrameArena, FrameContext, Stage};
pub use render_abi::Status;
use render_abi::WireRecord;
pub use render_abi::{frame_flags, plan_flags, Capacities, CoreConfig, FrameSettings, PlanSummary};

/// One core: every stage's state and the frame they share. `render-wasm` keeps one a module instance.
#[derive(Debug)]
pub struct Core {
    pub scene: scene::SceneState,
    pub cull: cull::CullState,
    pub batch: batch::BatchState,
    pub casters: casters::CastersState,
    pub passes: passes::PassesState,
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
    /// The record is read and checked here and nothing is sized from it yet: the rings are task P3's
    /// (`results.rs`), which takes `result_ring_bytes` and `error_ring_bytes` from it here.
    pub fn new(config: &[u8], clock: Clock) -> Result<Core, Status> {
        let _config = if config.is_empty() {
            CoreConfig::default()
        } else {
            CoreConfig::decode(config).map_err(|_| Status::BadArgument)?
        };
        Ok(Core {
            scene: scene::SceneState::default(),
            cull: cull::CullState::default(),
            batch: batch::BatchState::default(),
            casters: casters::CastersState::default(),
            passes: passes::PassesState::default(),
            frame: FrameContext::new(clock),
        })
    }
}

/// An address as the host reads it: the low 32 bits. The module is `wasm32`, where that is the whole address; on a
/// 64-bit host (the native tests) it is not an address, and code there uses the pointer itself.
#[inline]
pub fn address<T>(ptr: *const T) -> u32 {
    ptr as usize as u32
}
