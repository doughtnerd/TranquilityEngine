//! The pipeline manager (C4a; seam T10's stub for wave 5's task C4a, which owns this folder): which render pipelines
//! the frame's passes need, which exist, and which to ask the device for within `FrameSettings.pipeline_budget`, so a
//! pass whose pipeline is not ready yet is left to the host for that frame instead of stalling it.
//!
//! **A stub.** [`reserve`] grows nothing and [`run`] publishes [`PipelineOut::default`]; nothing reads it yet. It runs
//! after the GPU context, before the passes (`frame.rs`), and is timed as [`crate::frame::Stage::Pipeline`]
//! (`PlanSummary.stage_us_more[5]`).
//!
//! **Memory**, the frame's rule: [`reserve`] (in `frame_begin`) is the only place it allocates; [`run`] (in `plan`)
//! allocates nothing.

use render_abi::{Capacities, Status};

use crate::FrameContext;

/// The stage's state across frames. Empty until C4a.
#[derive(Debug, Default)]
pub struct PipelineState {}

/// What [`run`] publishes for the passes. Valid until the next `frame_begin`. Empty until C4a.
#[derive(Clone, Copy, Debug, Default)]
pub struct PipelineOut {
    /// Pipelines the frame's passes need that are not ready this frame.
    pub missing: u32,
    /// Pipelines asked of the device this frame.
    pub requested: u32,
}

/// Grows the stage's state to `capacities`. Nothing until C4a.
pub fn reserve(_state: &mut PipelineState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's pipeline decisions. Publishes [`PipelineOut::default`] until C4a. Allocates nothing.
pub fn run(_state: &mut PipelineState, frame: &mut FrameContext) {
    frame.pipeline = PipelineOut::default();
}
