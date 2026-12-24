//! View planning and queries (ADR 0827; `api-and-models.md` sections 3.5 and 5.1, `architecture.md` section 3.1's view
//! plan table and 3.5): `plan_views` turns view requests into view rows (sizes, matrices, planes) without any culling
//! result, and the queries answer rays, bounds and rectangles against the scene's rows.
//!
//! The crate has **no GPU dependency** and depends on `render-abi` only, so the page-side module of the worker build
//! links it without the core (section 3.7).
//!
//! **Stub (proof task P1).** The proof's view rows are written by TypeScript (`proof-layouts.md` section 9, item 3)
//! and its picking stays where it is, so nothing here has a body before stage (b). Each function is the place its
//! export of section 5.1 delegates to; the arguments are the export's, with addresses as pointers.

#![no_std]

use render_abi::Status;

/// `plan_views` (class A0): reads `count` view requests at `requests` and writes the view rows.
pub fn plan_views(_requests: *const u8, _count: u32) -> Status {
    Status::NotImplemented
}

/// The live queries (api-and-models.md section 5.1, R10): each sees every write made before it.
pub mod query {
    /// `query_ray`: the hits of the ray at `ray` among drawables whose layers meet `mask`, nearest first, into the
    /// `cap` hit records at `out`. Returns how many it wrote.
    pub fn ray(_ray: *const u8, _mask: u32, _out: *mut u8, _cap: u32) -> u32 {
        0
    }

    /// `query_bounds`: writes `drawable`'s world box at `out`. Returns 1 when it did, 0 for a handle that is not
    /// live.
    pub fn bounds(_drawable: u32, _out: *mut u8) -> u32 {
        0
    }

    /// `query_rect`: the drawables inside the screen rectangle at `rect` (box select), into the `cap` records at
    /// `out`. Returns how many it wrote.
    pub fn rect(_rect: *const u8, _mask: u32, _out: *mut u8, _cap: u32) -> u32 {
        0
    }

    /// `query_probe_ray_down`: one downward ray for each cell of the grid at `grid` (the editor's `castRaysDown`),
    /// heights into `out`. Returns how many cells hit.
    pub fn probe_ray_down(_grid: *const u8, _out: *mut u8) -> u32 {
        0
    }
}
