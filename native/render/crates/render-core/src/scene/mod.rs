//! Stage 1, the scene store (ADR 0827; `api-and-models.md` sections 3.1 to 3.3, `proof-layouts.md` section 2): the
//! tables as columns the host writes in place, the handles (first-in-first-out free list, retirement, section 3.2),
//! each table's dirty masks and log of written rows, and the record blocks a frame's views, passes and cascades are
//! written into.
//!
//! In a frame (ruling R36): [`reserve`] (in `frame_begin`) grows the tables to the capacities, applies queued frees,
//! and copies `world` to `prev_world` for the rows the last [`run`] kept, before the host writes again; the host then
//! writes `world` in place; [`run`] (in `plan`) reads this frame's log and keeps its rows for that next [`reserve`],
//! gives a row created this frame `prev_world = world` (timed as [`crate::Stage::Log`]), and publishes the tables'
//! addresses in [`SceneOut`] for the stages after it. `run` cannot copy `prev_world` for a written row itself: by
//! `plan` the host has overwritten the value the copy needs.
//!
//! **Stub (proof task P1).** Task P3 fills this folder. The signatures below are what `frame.rs` and `render-wasm`
//! call; they stay as they are.

use render_abi::Status;

use crate::{Capacities, FrameContext};

/// The scene's own state: the tables' memory, the handle pools, the logs.
#[derive(Debug, Default)]
pub struct SceneState {}

/// What [`run`] publishes for the later stages: the addresses and capacities of the tables and the frame's written
/// rows. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct SceneOut {}

/// Grows the tables, their logs and the record blocks to `capacities`. The only place the scene allocates in a frame.
pub fn reserve(_state: &mut SceneState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// The log and `prev_world`. Allocates nothing.
pub fn run(_state: &mut SceneState, _frame: &mut FrameContext) {}

/// `scene_create` (class A1): a new scene of `kind`. Returns its handle, 0 when refused.
pub fn create_scene(_state: &mut SceneState, _kind: u32) -> u32 {
    0
}

/// `surface_create` (class A1): a new surface of `kind`. Returns its handle, 0 when refused.
pub fn create_surface(_state: &mut SceneState, _kind: u32) -> u32 {
    0
}

/// `table_column_ptr` (class A0): the base address of `column` of `table`, or null for one that does not exist. The
/// host reads it again after any call that can grow memory.
pub fn column_ptr(_state: &mut SceneState, _table: u32, _column: u32) -> *mut u8 {
    core::ptr::null_mut()
}

/// `table_capacity` (class A0, R38): the rows reserved for `table`, which is how many rows each of its columns holds
/// at the address [`column_ptr`] gives; 0 for a table that does not exist, and before the first `frame_begin`. A list
/// answers the rows it was sized for (R44: view inputs `views × vis_slots`, pass ranges `ranges`, casters and moved
/// `casters`, instances `instances`). The host reads it again after any call that can grow memory.
pub fn capacity(_state: &SceneState, _table: u32) -> u32 {
    0
}

/// `table_alloc_batch` (class A1): fills `out` with fresh handles of `table` (the host's pool refill). Returns how
/// many it wrote.
pub fn alloc_batch(_state: &mut SceneState, _table: u32, _out: &mut [u32]) -> u32 {
    0
}

/// `table_try_alloc` (class A0): one handle of `table` from the rows already reserved, or 0 when they are used up.
/// Never grows memory (R7).
pub fn try_alloc(_state: &mut SceneState, _table: u32) -> u32 {
    0
}

/// `table_free` (class A0): queues `handle` of `table` to be freed. Applied at the start of the next frame.
pub fn free(_state: &mut SceneState, _table: u32, _handle: u32) {}

/// `scene_reserve` (class A1): grows `table` to at least `rows` ahead of a load.
pub fn reserve_rows(_state: &mut SceneState, _table: u32, _rows: u32) -> Status {
    Status::NotImplemented
}

/// `log_ptr` (class A0): the address of `table`'s log of written rows (`u32 count, u32 rows[]`), or null.
pub fn log_ptr(_state: &mut SceneState, _table: u32) -> *mut u8 {
    core::ptr::null_mut()
}
