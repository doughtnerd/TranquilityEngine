//! The pipeline manager (task C4a; design row C4a, `architecture.md` sections 2.3 and 5.2, `api-and-models.md`
//! section 6.5): which render pipelines the passes need, which exist, and which to ask the device for this frame, so
//! a draw whose pipeline is not ready is drawn with a fallback or skipped, counted, and never waits for a compile.
//!
//! - **Asynchronous creation, paced.** A pipeline is asked of the device and polled (`Device::render_pipeline_request`,
//!   `render_pipeline_state`). A frame starts at most its budget ([`pacing`]: two; one after a frame gap over 100 ms;
//!   two again after 30 frames under 40 ms; `FrameSettings.pipeline_budget` caps it), makes at most
//!   [`MODULES_A_FRAME`] modules, and keeps at most [`COMPILING_AT_ONCE`] compiling. Creation is the stall, not the
//!   compile (`boot/README.md`), so spreading it is what keeps frame gaps under the 250 ms gate.
//! - **Key dedupe.** A key asked for twice has one slot and is made once; keys whose modules resolve to the same text
//!   share one module ([`manager`]).
//! - **The fallback.** A key names another's slot as its fallback; its draws use the fallback's pipeline while it
//!   compiles or after it failed ([`Pipelines::resolve`]), counted in [`PipelineOut::fallback_draws`].
//! - **Through the GPU context.** Modules and pipelines are made with `GpuContext::shader` and
//!   `GpuContext::render_pipeline`, under the source's three-part label (ruling R24).
//!
//! **In a frame.** [`reserve`] (in `frame_begin`) makes room; [`run`] (in `plan`, after the GPU context, before the
//! passes; timed as [`crate::frame::Stage::Pipeline`], `PlanSummary.stage_us_more[5]`) sets the frame's budget from
//! the gap since the last frame and publishes the last frame's counts in [`PipelineOut`]; a pass asks for its keys
//! ([`Pipelines::request`]) and resolves its draws' slots ([`Pipelines::resolve`]) when it plans and draws, and
//! [`service`] moves the keys along on the device in `execute`, after the device's poll.
//!
//! **Memory**, the frame's rule: [`reserve`] is the only place it allocates; [`run`], `request` and `resolve`
//! allocate nothing, and neither does `service` once every key's module is made.
//!
//! **Keys a pass** (seam T16): [`keys`] gives each pass a range of keys (the high byte is the pass), and the core
//! frame's one dispatching source (`render_core::passes::core_pipelines`) routes a key to the [`PipelineSource`] in
//! its pass's own file. A pass adds pipelines by editing that file alone; neither this folder nor `passes/mod.rs`
//! changes.

mod index;
pub mod keys;
mod manager;
pub mod pacing;

use render_abi::{Capacities, Status};
use render_device::{Device, DeviceResult};

use crate::gpu::GpuContext;
use crate::FrameContext;

pub use manager::{
    Counts, KeyState, PipelineSource, Pipelines, COMPILING_AT_ONCE, DONE_FAILED, DONE_READY,
    KEY_ROOM, MODULES_A_FRAME, NO_SLOT, TEXT_ROOM,
};
pub use pacing::Pacing;

/// The stage's state across frames.
#[derive(Debug, Default)]
pub struct PipelineState {
    /// The frame budget's rule.
    pub pacing: Pacing,
    /// The keys, the modules and the queue.
    pub pipelines: Pipelines,
}

/// What [`run`] publishes for the passes and the host. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PipelineOut {
    /// Pipelines this frame may start ([`pacing`]).
    pub budget: u32,
    /// Keys a draw of the last frame asked for that were not ready (each key once).
    pub missing: u32,
    /// Pipelines asked of the device in the last frame.
    pub requested: u32,
    /// Shader modules made in the last frame.
    pub modules: u32,
    /// Draws of the last frame drawn with their key's fallback.
    pub fallback_draws: u32,
    /// Draws of the last frame skipped: neither their pipeline nor its fallback ready.
    pub skipped_draws: u32,
    /// Keys requested or compiling, ready, and failed, as the last [`service`] left them.
    pub pending: u32,
    pub ready: u32,
    pub failed: u32,
}

/// Makes room for the manager's keys. The only place the stage allocates.
pub fn reserve(state: &mut PipelineState, _capacities: &Capacities) -> Status {
    state.pipelines.reserve()
}

/// Sets the frame's budget from the gap since the last frame (the frame's clock) and `FrameSettings.pipeline_budget`,
/// and publishes the last frame's counts. Allocates nothing.
pub fn run(state: &mut PipelineState, frame: &mut FrameContext) {
    let budget = state
        .pacing
        .next(frame.now_micros(), frame.settings.pipeline_budget);
    let counts = state.pipelines.begin_frame(budget);
    let [pending, ready, failed] = *state.pipelines.stats();
    frame.pipeline = PipelineOut {
        budget,
        missing: counts.missing,
        requested: counts.started,
        modules: counts.modules,
        fallback_draws: counts.fallback_draws,
        skipped_draws: counts.skipped_draws,
        pending,
        ready,
        failed,
    };
}

/// Moves the keys along on `device` ([`Pipelines::service`]): called from `execute`, after `Device::poll`, by
/// whoever draws with the manager's pipelines, with the GPU context the core keeps (`core.gpu.context`).
pub fn service<D: Device, S: PipelineSource>(
    state: &mut PipelineState,
    gpu: &mut GpuContext,
    frame: &mut FrameContext,
    device: &mut D,
    source: &S,
) -> DeviceResult<()> {
    state.pipelines.service(device, gpu, frame, source)
}
