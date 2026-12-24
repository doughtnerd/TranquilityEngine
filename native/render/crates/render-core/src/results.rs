//! What the host reads back (ADR 0827; `api-and-models.md` section 3.6, `proof-layouts.md` section 4): the results
//! ring (64 KiB; counters, pass times, pipelines done, frames done), the error ring (16 KiB, never overwritten) and
//! the diagnostics record. A stage that has something to report writes a record through
//! [`crate::FrameContext::results`].
//!
//! Not a stage: it has no `run`. Its [`reserve`] is called by `frame_begin` before the stages'.
//!
//! **Stub (proof task P1).** Task P3 fills this file (the plan's single-writer table; R45). Each ring starts with
//! its header record, `RingHeader` (`head, tail, capacity, lost`), and is sized by `CoreConfig` (`result_ring_bytes`,
//! `error_ring_bytes`; 0: the default above), which `core_init` reads and checks in [`crate::Core::new`]. The
//! signatures below are what `frame.rs` and `render-wasm` call.

use render_abi::Status;

use crate::{Capacities, Core};

/// The two rings.
#[derive(Debug, Default)]
pub struct Results {}

/// Makes the rings on the first call; they do not grow.
pub fn reserve(_state: &mut Results, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// `results_ptr` (class A0): the results ring's header (the `RingHeader` record), or null.
pub fn results_ptr(_state: &mut Results) -> *mut u8 {
    core::ptr::null_mut()
}

/// `results_ack` (class A0): the host has read `count` records of the results ring.
pub fn results_ack(_state: &mut Results, _count: u32) {}

/// `errors_ptr` (class A0): the error ring's header, or null.
pub fn errors_ptr(_state: &mut Results) -> *mut u8 {
    core::ptr::null_mut()
}

/// `errors_ack` (class A0): the host has read `count` records of the error ring.
pub fn errors_ack(_state: &mut Results, _count: u32) {}

/// `diagnostics` (class A0): the diagnostics record (counters, stale writes, memory, live rows by table id,
/// pipelines by state) into `out`. Returns the bytes written.
pub fn diagnostics(_core: &mut Core, _out: &mut [u8]) -> u32 {
    0
}
