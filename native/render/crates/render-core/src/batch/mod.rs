//! Stage 3, batch lists and instance streams (ADR 0827; `proof-layouts.md` sections 2.2, 2.6 and 3.2, after
//! `meshBatches.ts`): for every pass the host wrote, the ranges of instances it draws, by batch row and in ascending
//! `sort_id` (timed as [`crate::Stage::Lists`]), then the instance streams those ranges index: world matrix,
//! previous matrix, fade, lightmap rectangle and drawable row (timed as [`crate::Stage::Streams`]), in the format the
//! Babylon adapter uploads today.
//!
//! **Stub (proof task P1).** Task P4b fills this folder. The signatures below are what `frame.rs` calls; they stay
//! as they are.

use render_abi::Status;

use crate::{Capacities, FrameContext};

/// Batching's own state: the ranges, the streams and the sort's scratch.
#[derive(Debug, Default)]
pub struct BatchState {}

/// What [`run`] publishes for the later stages: where the ranges and the streams are. Valid until the next
/// `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct BatchOut {}

/// Grows the ranges, the streams and the scratch to `capacities`. The only place batching allocates in a frame.
pub fn reserve(_state: &mut BatchState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Every pass's lists, then the streams. Allocates nothing.
pub fn run(_state: &mut BatchState, _frame: &mut FrameContext) {}
