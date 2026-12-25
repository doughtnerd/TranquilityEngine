//! The render core's page-side module (ADR 0827, ADR 0831; `architecture.md` section 4, "Worker build", and its W4;
//! design row B18): view planning and the live queries of `render-plan`, over a store of the four tables they read,
//! built to WebAssembly **without any GPU crate** (no `render-core`, `render-device`, `render-wgpu`, `wgpu` or
//! `web-sys`; `tests/dependencies.rs` reads the resolved dependency tree). In the worker build the page plans its views
//! and answers queries here without waiting on the worker; in the page build the core answers the same calls.
//!
//! # Calling convention
//!
//! The core module's (`render-wasm`): plain C ABI, `u32` in and out, a pointer an address in this module's memory and
//! a length in bytes. No `wasm-bindgen`: the module is instantiated with `WebAssembly.instantiate` and needs no
//! import. **An export named as one of the core's has the core's contract** (arguments, records, status codes, what 0
//! means), so the host's calls and its typed-array views serve both modules; the tables are laid out by the same rule
//! (`store.rs`). Until `page_init` has run, an export that reports a status answers [`Status::NotInitialised`] and one
//! that returns an address or a count answers 0.
//!
//! | Export | Class | Body |
//! |---|---|---|
//! | `args_ptr`, `abi_version` | A0 | here, as the core's |
//! | `page_init`, `page_dispose` | A1 | here (the core's `core_init` and `core_dispose`; the page reads no configuration) |
//! | `scene_reserve`, `frame_begin` | A1 | [`Page::reserve`], [`Page::frame_begin`] |
//! | `table_column_ptr`, `table_capacity` | A0 | [`Page::column_ptr`], [`Page::capacity`] |
//! | `plan_views` | A0 | [`Page::plan_views`] (`render_plan::views::plan_block`) |
//! | `mesh_alloc`, `mesh_commit` | A1 | [`Page::mesh_alloc`], [`Page::mesh_commit`] (the geometry store) |
//! | `query_ray`, `query_bounds`, `query_rect`, `query_probe_ray_down` | A0 | [`Page`]'s queries (`render_plan::query`) |
//!
//! **The addresses are 32 bits because the module is wasm32.** The crate also builds for the host, where the native
//! tests call [`Page`]; there an export's address means nothing but 0.
//!
//! # Memory
//!
//! As the core's (section 4.4): an **A0** export never allocates, so it never grows the memory; after an **A1** one a
//! typed-array view the host made over this memory is stale and must be made again.

pub use render_abi::Status;
use render_abi::{Capacities, FrameSettings, WireRecord};
use render_plan::query::{DownGrid, QueryRay, QueryRect, RayHit, DOWN_BYTES_PER_RAY};

mod page;
mod store;

pub use page::Page;

use std::cell::{RefCell, UnsafeCell};

/// The size of the argument block at `args_ptr` (the core's).
pub const ARGS_BYTES: usize = 4096;

thread_local! {
    /// The module's one page.
    static PAGE: RefCell<Option<Page>> = const { RefCell::new(None) };
}

/// Runs `body` on the page, or returns `absent` when there is none.
fn with<R>(absent: R, body: impl FnOnce(&mut Page) -> R) -> R {
    PAGE.with(|cell| match cell.borrow_mut().as_mut() {
        Some(page) => body(page),
        None => absent,
    })
}

/// `ptr` as an address of this module's memory (wasm32: exact; the host: meaningless but for null).
fn address<T>(ptr: *const T) -> u32 {
    ptr as usize as u32
}

/// The `len` bytes at address `ptr`; empty for a null address or no length.
///
/// # Safety
/// The boundary's contract, as the core's: the host passes addresses of this module's memory it got from it or wrote
/// for the call, and nothing else touches the range during the call (one thread).
unsafe fn bytes_mut<'a>(ptr: u32, len: usize) -> &'a mut [u8] {
    if ptr == 0 || len == 0 {
        &mut []
    } else {
        core::slice::from_raw_parts_mut(ptr as usize as *mut u8, len)
    }
}

/// The record at `ptr`, or `None` for the null address. Read unaligned: the contract does not promise alignment.
fn record<T: Copy>(ptr: u32) -> Option<T> {
    // SAFETY: the boundary's contract (see `bytes_mut`).
    (ptr != 0).then(|| unsafe { core::ptr::read_unaligned(ptr as usize as *const T) })
}

/// `cap` records of `T` at `ptr` to write, or an empty list for the null address or one off `T`'s alignment.
fn records<'a, T>(ptr: u32, cap: usize) -> &'a mut [T] {
    let at = ptr as usize as *mut T;
    if ptr == 0 || cap == 0 || !at.is_aligned() {
        return &mut [];
    }
    // SAFETY: the boundary's contract: `cap` records of room at `ptr`, which nothing else touches during the call.
    unsafe { core::slice::from_raw_parts_mut(at, cap) }
}

/// A block the host writes a call's argument records into before the call.
#[repr(C, align(16))]
struct Args(UnsafeCell<[u8; ARGS_BYTES]>);

// SAFETY: written by the host between exports and read by the export it was written for; one thread.
unsafe impl Sync for Args {}

static ARGS: Args = Args(UnsafeCell::new([0; ARGS_BYTES]));

/// `args_ptr() -> u32` (A0): the address of [`ARGS_BYTES`] bytes on a 16-byte boundary for a call's records (the
/// core's). Static: valid before `page_init`, never moved by a growth.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn args_ptr() -> u32 {
    address(ARGS.0.get())
}

/// `abi_version() -> u32` (A0): the layout's version hash, the core's; the host compares it before any other call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn abi_version() -> u32 {
    render_abi::ABI_VERSION
}

/// `page_init() -> u32` (A1): makes the page, with no rows reserved. [`Status::AlreadyInitialised`] when there is one.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn page_init() -> u32 {
    PAGE.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_some() {
            return Status::AlreadyInitialised;
        }
        *slot = Some(Page::new());
        Status::Ok
    })
    .code()
}

/// `page_dispose()` (A1): drops the page, its tables and its kept geometry. `page_init` may run again.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn page_dispose() {
    PAGE.with(|cell| cell.borrow_mut().take());
}

/// `scene_reserve(table, rows) -> u32` (A1): grows table 1, 3, 4 or 7. Returns a status ([`Status::BadArgument`] for
/// any other table: the page holds none).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn scene_reserve(table: u32, rows: u32) -> u32 {
    with(Status::NotInitialised, |p| p.reserve(table, rows)).code()
}

/// `table_column_ptr(table, column) -> u32` (A0): a column's base address, 0 for one the page does not hold. Read it
/// again after any A1 call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_column_ptr(table: u32, column: u32) -> u32 {
    with(0, |p| address(p.column_ptr(table, column)))
}

/// `table_capacity(table) -> u32` (A0): the rows each of the table's column addresses holds; 0 for a table the page
/// does not hold.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_capacity(table: u32) -> u32 {
    with(0, |p| p.capacity(table))
}

/// `frame_begin(capacities_ptr, settings_ptr) -> u32` (A1): reads the `Capacities` and `FrameSettings` wire records
/// (header and payload) at the two addresses, latches the settings and grows the page's tables. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn frame_begin(capacities_ptr: u32, settings_ptr: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes_mut`); read only.
    let records = unsafe {
        (
            Capacities::decode(bytes_mut(capacities_ptr, Capacities::STRIDE as usize)).ok(),
            FrameSettings::decode(bytes_mut(settings_ptr, FrameSettings::STRIDE as usize)).ok(),
        )
    };
    let (Some(capacities), Some(settings)) = records else {
        return Status::BadArgument.code();
    };
    with(Status::NotInitialised, |p| {
        p.frame_begin(&capacities, &settings)
    })
    .code()
}

/// `plan_views(requests_ptr, n) -> u32` (A0): view rows (table 7, from row 0, in draw order) from the `n` view
/// requests at `requests_ptr` with the settings `frame_begin` latched, and the outcome (rows written, views left out,
/// requests refused: three `u32`) right after the requests. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn plan_views(requests_ptr: u32, n: u32) -> u32 {
    let Some(len) = render_plan::views::block_bytes(n) else {
        return Status::BadArgument.code();
    };
    if requests_ptr == 0 {
        return Status::BadArgument.code();
    }
    with(Status::NotInitialised, |p| {
        // SAFETY: the boundary's contract: the host wrote `n` records there and left room for the outcome.
        p.plan_views(unsafe { bytes_mut(requests_ptr, len) }, n)
    })
    .code()
}

/// `mesh_alloc(mesh, vertex_bytes, index_bytes, layout) -> u32` (A1): the address the decoder writes mesh row
/// `mesh`'s bytes at (vertices, then indices from the next 4-byte boundary), 0 when refused.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_alloc(mesh: u32, vertex_bytes: u32, index_bytes: u32, layout: u32) -> u32 {
    with(0, |p| {
        p.mesh_alloc(mesh, vertex_bytes, index_bytes, layout)
            .map_or(0, |room| address(room.as_ptr()))
    })
}

/// `mesh_commit(mesh)` (A1): keeps the mesh's positions and indices for the queries when its row has
/// `HAS_CPU_COPY`, and gives its room back.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_commit(mesh: u32) {
    with((), |p| p.mesh_commit(mesh));
}

/// `query_ray(ray_ptr, mask, out_ptr, cap) -> u32` (A0): the hits of the `QueryRay` at `ray_ptr`, nearest first, into
/// the `cap` `RayHit` records at `out_ptr`. Returns how many it wrote.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_ray(ray_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    let Some(ray) = record::<QueryRay>(ray_ptr) else {
        return 0;
    };
    let out = records::<RayHit>(out_ptr, cap as usize);
    with(0, |p| p.query_ray(&ray, mask, out))
}

/// `query_bounds(drawable, out_ptr) -> u32` (A0): the drawable's world box as six `f32` at `out_ptr`. Returns 1 when
/// it wrote it, 0 for a handle that is not live.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_bounds(drawable: u32, out_ptr: u32) -> u32 {
    let out = records::<f32>(out_ptr, 6);
    if out.len() < 6 {
        return 0;
    }
    with(0, |p| match p.query_bounds(drawable) {
        Some(b) => {
            out.copy_from_slice(&b);
            1
        }
        None => 0,
    })
}

/// `query_rect(rect_ptr, mask, out_ptr, cap) -> u32` (A0): the visible drawables inside the `QueryRect` at `rect_ptr`
/// (box select), into the `cap` handles at `out_ptr`. Returns how many it wrote.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_rect(rect_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    let Some(rect) = record::<QueryRect>(rect_ptr) else {
        return 0;
    };
    let out = records::<u32>(out_ptr, cap as usize);
    with(0, |p| p.query_rect(&rect, mask, out))
}

/// `query_probe_ray_down(grid_ptr, out_ptr) -> u32` (A0): one downward ray a cell of the `DownGrid` at `grid_ptr`,
/// answered in the `DOWN_BYTES_PER_RAY` bytes a ray at `out_ptr` (on an 8-byte boundary). Returns how many hit.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_probe_ray_down(grid_ptr: u32, out_ptr: u32) -> u32 {
    let Some(grid) = record::<DownGrid>(grid_ptr) else {
        return 0;
    };
    let words =
        (render_plan::query::down_rays(&grid) as usize * DOWN_BYTES_PER_RAY as usize).div_ceil(8);
    let out = records::<u64>(out_ptr, words);
    with(0, |p| p.query_probe_ray_down(&grid, out))
}
