//! Stage 4, the caster rows (ADR 0827; `proof-layouts.md` sections 2.7 and 3.3, `architecture.md` section 8): one row
//! a casting instance and submesh, with an id that stays the same while its drawable lives, and the list of the rows
//! that moved, taken from the dirty log, so the virtual shadow maps' caster table needs no hash and no second matrix
//! product. The cascades' caster culling is `vis-cull`'s rule (ADR 0739), linked into this module. Timed as
//! [`crate::Stage::Casters`].
//!
//! **Stub (proof task P1).** Task P4c fills this folder. The signatures below are what `frame.rs` calls; they stay
//! as they are.

use render_abi::Status;

use crate::{Capacities, FrameContext};

/// The casters' own state: the ids kept between frames. The caster rows (table 11) and the moved list (table 12) are
/// the scene's memory (R38): this stage takes them from the scene as accessors and owns what it writes there.
#[derive(Debug, Default)]
pub struct CastersState {}

/// What [`run`] publishes for the later stages: where the caster rows and the moved list are. Valid until the next
/// `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct CastersOut {}

/// Grows the stage's own state to `capacities`. The only place the casters allocate in a frame; the scene's `reserve`
/// sizes the caster rows and the moved list (`capacities.casters` rows each), R38 and R44.
pub fn reserve(_state: &mut CastersState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// The caster rows and the moved list. Allocates nothing.
pub fn run(_state: &mut CastersState, _frame: &mut FrameContext) {}
