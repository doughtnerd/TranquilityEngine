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
//!
//! - [`views`]: view planning's input and output types and [`views::plan_views`], the typed function task B16
//!   fills; [`plan_views`] below is the export's adapter until then.
//! - [`query`]: the live queries (task B10).

#![no_std]

use render_abi::Status;

pub mod query;
pub mod views;

/// `plan_views` (class A0): reads `count` view requests at `requests` and writes the view rows. The export's
/// adapter: B16 has it read the requests ([`views::ViewRequests::new`]) and call [`views::plan_views`] with the
/// planner and the view table the module's glue keeps (`render-wasm`), and makes the export's arguments say where the
/// frame times are.
pub fn plan_views(_requests: *const u8, _count: u32) -> Status {
    Status::NotImplemented
}

