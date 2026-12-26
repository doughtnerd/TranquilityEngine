//! The frame graph, v0 (task C6; design row C6 of `docs/design/0827-render-core/core-frame.md` §5,
//! `architecture.md` §4): the core frame's passes declared (`PassSpec`), their resources by name ([`names`]), and the
//! order and the targets they are executed with. **Empty until C6** (seam T14): the state, its reserve and the two
//! calls the core frame's dispatcher (`render_core::passes::execute_core_frame`) makes are here with their final
//! signatures and no body.
//!
//! **A frame of the graph**, as the dispatcher drives it:
//! 1. [`begin`]: forget the last frame's declarations;
//! 2. each pass's `setup`, in frame order (geometry, colour, tone map, present), declares what it reads and writes
//!    into the [`GraphState`] by name: the declaration API is C6's to add here (frozen by seam T17 at C6's merge);
//! 3. [`compile`]: decide the targets and the passes that run;
//! 4. each pass's `execute`, in frame order, reads its targets from the [`GraphState`].
//!
//! **Memory**, the frame's rule: [`reserve`] (from `frame_begin`) is the only place the graph allocates; [`begin`],
//! the declarations and [`compile`] allocate nothing.
//!
//! The files of this folder are C6's (wave 1) and then D1's; `lib.rs`, `frame.rs` and `passes/mod.rs` call only what
//! is declared here.

use render_abi::{Capacities, Status};
use render_device::Device;

use crate::gpu::GpuContext;
use crate::FrameContext;

pub mod names;

/// The graph's state across frames: the declarations, the resources, the compiled order. Empty until C6.
#[derive(Debug, Default)]
pub struct GraphState {}

/// Grows the graph's declarations and resources to `capacities` (from `frame_begin`, after the passes reserve). The
/// only place the graph allocates. Until C6: nothing to grow, `Ok`.
pub fn reserve(_state: &mut GraphState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Starts the frame's declarations (the dispatcher's first call). Allocates nothing. Until C6: does nothing.
pub fn begin(_state: &mut GraphState, _frame: &FrameContext) {}

/// Compiles the frame's declarations into the passes that run and their targets, after every pass's `setup`: the
/// targets come from `gpu`'s pools on `device` (`GpuContext::texture`, labelled by name). Allocates nothing on the
/// core's heap. A status other than `Ok` runs no pass this frame. Until C6: nothing declared, `Ok`.
pub fn compile<D: Device>(
    _state: &mut GraphState,
    _frame: &mut FrameContext,
    _gpu: &mut GpuContext,
    _device: &mut D,
) -> Status {
    Status::Ok
}
