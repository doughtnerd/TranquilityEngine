//! Stage 3, batch lists and instance streams (ADR 0827; `proof-layouts.md` sections 2.2, 2.6 and 3.2, after
//! `meshBatches.ts`): for every pass the host wrote, the ranges of instances it draws, by batch row and in ascending
//! `sort_id` (timed as [`crate::Stage::Lists`]), then the instance streams those ranges index: world matrix,
//! previous matrix, fade, lightmap rectangle and drawable row (timed as [`crate::Stage::Streams`]), in the format the
//! Babylon adapter uploads today.
//!
//! **What batching builds, and what the casters stage builds (ruling R46).** Batching builds the ranges and the
//! streams of the passes of kind 0 (a view) and kind 1 (casters). The casters stage, which runs next, builds the
//! caster rows from the casters pass's instances and then the ranges and streams of the passes of kind 2 (a cascade),
//! appended after batching's in the same two lists: a cascade's split into still and moving casters needs the caster
//! rows' flags, which do not exist before that stage. The host writes its pass rows with kinds 0 and 1 before any of
//! kind 2, so the range list stays sorted by pass. [`BatchOut`] is the contract between the two stages.
//!
//! **Stub (proof task P1).** Task P4b fills this folder. The signatures below are what `frame.rs` calls; they stay
//! as they are.

use core::{ptr, slice};

use render_abi::Status;

use crate::{Capacities, FrameContext};

/// Batching's own state: the sort's scratch. The pass ranges (table 10) and the instance streams (table 13) are the
/// scene's memory (R38): batching takes them from the scene as accessors and owns what it writes there.
#[derive(Debug, Default)]
pub struct BatchState {}

/// One pass's part of the pass ranges (table 10) and of the instance streams (table 13), by the pass's row.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct PassSpan {
    /// The pass's first row of table 10.
    pub first_range: u32,
    /// How many rows of table 10 are the pass's. 0: the pass draws nothing, or batching did not build it (kind 2).
    pub ranges: u32,
    /// The pass's first entry of the instance streams.
    pub first_instance: u32,
    /// How many entries of the streams are the pass's, all its ranges back to back.
    pub instances: u32,
}

/// What [`run`] publishes for the later stages (ruling R46): how much of the range list and of the streams batching
/// wrote, and each pass's part of them. Valid until the next `frame_begin`.
///
/// The casters stage reads the casters pass's span (the first pass row of kind 1; the proof's frame has one), appends
/// the cascade passes' ranges at row [`BatchOut::ranges`] of table 10 and their instances at entry
/// [`BatchOut::instances`] of the streams, and publishes the two lists' totals in its own `CastersOut`.
#[derive(Clone, Copy, Debug)]
pub struct BatchOut {
    /// Rows `0..ranges` of table 10 are this frame's, for the passes of kinds 0 and 1, sorted by pass, then by batch
    /// row.
    pub ranges: u32,
    /// Entries `0..instances` of the instance streams are this frame's, for the same passes.
    pub instances: u32,
    /// A list or a stream was full, and what did not fit was left out (counted in the diagnostics).
    pub truncated: bool,
    spans: *const PassSpan,
    passes: u32,
}

impl Default for BatchOut {
    fn default() -> Self {
        BatchOut {
            ranges: 0,
            instances: 0,
            truncated: false,
            spans: ptr::null(),
            passes: 0,
        }
    }
}

impl BatchOut {
    /// What [`run`] publishes: the totals, and one span a pass row, kept in the batching state's scratch.
    ///
    /// # Safety
    /// `spans` must stay where it is, unchanged, until the next `frame_begin`.
    pub unsafe fn new(ranges: u32, instances: u32, truncated: bool, spans: &[PassSpan]) -> Self {
        BatchOut {
            ranges,
            instances,
            truncated,
            spans: spans.as_ptr(),
            passes: spans.len() as u32,
        }
    }

    /// Each pass's span, by pass row. Empty before the first [`run`] and on a skipped frame.
    pub fn spans(&self) -> &[PassSpan] {
        if self.spans.is_null() {
            return &[];
        }
        // SAFETY: `new`'s contract: the scratch holds `passes` spans until the next `frame_begin`, and this value is
        // only read by the stages that run after batching in the same `plan` (a skipped frame resets it).
        unsafe { slice::from_raw_parts(self.spans, self.passes as usize) }
    }
}

/// Grows the scratch to `capacities`. The only place batching allocates in a frame; the scene's `reserve` sizes the
/// ranges (`capacities.ranges` rows) and the streams (`capacities.instances`), R38 and R44.
pub fn reserve(_state: &mut BatchState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Every pass's lists, then the streams. Allocates nothing.
pub fn run(_state: &mut BatchState, _frame: &mut FrameContext) {}
