//! Stage 2, bounds and the frustum cull (ADR 0827; `api-and-models.md` section 3.3's `cull` and `bounds` loops,
//! `architecture.md` section 1.2, `proof-layouts.md` sections 2.1 and 2.5): the world bounds of the rows the log
//! names (timed as [`crate::Stage::Bounds`]), then each view's planes against every live row's bounds, which sets the
//! row's bit of `vis_mask` (timed as [`crate::Stage::Cull`]). Both loops run over columns, written for the shared
//! 4-wide vector with a scalar reference that gives the same bits.
//!
//! **Stub (proof task P1).** Task P4a fills this folder. The signatures below are what `frame.rs` calls; they stay
//! as they are.

use render_abi::Status;

use crate::{Capacities, FrameContext};

/// The cull's own state: its scratch.
#[derive(Debug, Default)]
pub struct CullState {}

/// What [`run`] publishes for the later stages. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct CullOut {}

/// Grows the cull's scratch to `capacities`. The only place the cull allocates in a frame.
pub fn reserve(_state: &mut CullState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Bounds of written rows, then the cull of each view. Allocates nothing.
pub fn run(_state: &mut CullState, _frame: &mut FrameContext) {}
