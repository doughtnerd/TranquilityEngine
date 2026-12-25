//! The live queries' glue (`api-and-models.md` section 5.1, R10; task B10): `query_ray`, `query_bounds`,
//! `query_rect` and `query_probe_ray_down`, which `lib.rs` declares and delegates here. Each turns the export's
//! addresses into pointers and calls `render_plan::query`, which has no body before B10 (every query answers 0).
//!
//! **Task B10's file** (seam T3): a live query sees every write made before it, so B10 hands the query the scene's
//! rows and log from here (the instance's core, through `crate::with`), which `render_plan::query` cannot reach on
//! its own. In the worker build the same queries run in the page-side module over its staging store.

use crate::pointer;

/// `query_ray` (class A0): the hits of the ray at `ray_ptr` among drawables whose layers meet `mask`, nearest first,
/// into the `cap` hit records at `out_ptr`. Returns how many it wrote.
pub(crate) fn ray(ray_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    render_plan::query::ray(pointer(ray_ptr), mask, pointer(out_ptr), cap)
}

/// `query_bounds` (class A0): writes `drawable`'s world box at `out_ptr`. Returns 1 when it did, 0 for a handle that
/// is not live.
pub(crate) fn bounds(drawable: u32, out_ptr: u32) -> u32 {
    render_plan::query::bounds(drawable, pointer(out_ptr))
}

/// `query_rect` (class A0): the drawables inside the screen rectangle at `rect_ptr` (box select), into the `cap`
/// records at `out_ptr`. Returns how many it wrote.
pub(crate) fn rect(rect_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    render_plan::query::rect(pointer(rect_ptr), mask, pointer(out_ptr), cap)
}

/// `query_probe_ray_down` (class A0): one downward ray for each cell of the grid at `grid_ptr`, heights into
/// `out_ptr`. Returns how many cells hit.
pub(crate) fn probe_ray_down(grid_ptr: u32, out_ptr: u32) -> u32 {
    render_plan::query::probe_ray_down(pointer(grid_ptr), pointer(out_ptr))
}
