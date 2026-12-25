//! The GPU context (C3, `GpuContext`; seam T10's stub for wave 4's task C3, which owns this folder): the per-frame
//! GPU-side state the core's own passes share once the core draws whole frames (the frame's uniform ring, the bind
//! groups that change once a frame, the device's frame index), as the batching stage's streams are the instance data.
//!
//! **A stub.** [`reserve`] grows nothing and [`run`] publishes [`GpuOut::default`]; nothing reads it yet. It runs after
//! the skin stage, before the pipeline manager and the passes (`frame.rs`), and is timed as
//! [`crate::frame::Stage::Gpu`] (`PlanSummary.stage_us_more[4]`).
//!
//! **Memory**, the frame's rule: [`reserve`] (in `frame_begin`) is the only place it allocates; [`run`] (in `plan`)
//! allocates nothing.

use render_abi::{Capacities, Status};

use crate::FrameContext;

/// The stage's state across frames. Empty until C3.
#[derive(Debug, Default)]
pub struct GpuState {}

/// What [`run`] publishes for the pipeline manager and the passes. Valid until the next `frame_begin`. Empty until
/// C3.
#[derive(Clone, Copy, Debug, Default)]
pub struct GpuOut {
    /// Bytes of per-frame uniforms written this frame.
    pub uniform_bytes: u32,
}

/// Grows the stage's state to `capacities`. Nothing until C3.
pub fn reserve(_state: &mut GpuState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's GPU-side state. Publishes [`GpuOut::default`] until C3. Allocates nothing.
pub fn run(_state: &mut GpuState, frame: &mut FrameContext) {
    frame.gpu = GpuOut::default();
}
