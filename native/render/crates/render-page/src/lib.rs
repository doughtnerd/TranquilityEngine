//! The render core's page-side module (ADR 0827, ADR 0831; `architecture.md` section 4, "Worker build", and its W4;
//! design rows B18 and W2): the staging store of the worker build (every table of the family, the row tables'
//! handles, dirty masks and logs, the write window), the worker's packet writer, view planning and the live queries of
//! `render-plan`, built to WebAssembly **without any GPU crate** (no `render-core`, `render-device`, `render-wgpu`,
//! `wgpu` or `web-sys`; `tests/dependencies.rs` reads the resolved dependency tree). With the core frame in a worker,
//! the page's row writers write into this module's tables, its frame ends with `packet_pack` and the packet goes to
//! the worker; the page plans its views and answers queries here without waiting on the worker. In the page build the
//! core answers the same calls.
//!
//! # The scene is the core's own source
//!
//! The store, the handles, the logs and the packet are `render-core`'s `scene` module (`render-core/src/scene/`),
//! compiled into this crate from that source (`#[path]` below), not a copy and not a dependency on the crate: the core
//! links its device, which this module must not. So a row written here and packed is, byte for byte, what the page
//! core of W1 packed (`tests/parity.test.mjs` compares the two modules' packets), and the worker's `packet_apply`
//! takes it unchanged. The module names three things of the core's crate root, which `frame.rs` gives it.
//!
//! # Calling convention
//!
//! The core module's (`render-wasm`): plain C ABI, `u32` in and out, a pointer an address in this module's memory and
//! a length in bytes. No `wasm-bindgen`: the module is instantiated with `WebAssembly.instantiate` and needs no
//! import. **An export named as one of the core's has the core's contract** (arguments, records, status codes, what 0
//! means), so the host's calls, its handle pool and its typed-array views serve both modules; the tables are laid out
//! by the same rule. Until `core_init` (or `page_init`) has run, an export that reports a status answers
//! [`Status::NotInitialised`] and one that returns an address or a count answers 0.
//!
//! | Export | Class | Body |
//! |---|---|---|
//! | `args_ptr`, `abi_version` | A0 | here, as the core's |
//! | `core_init`, `core_dispose` (and `page_init`, `page_dispose`) | A1 | here (the page reads no configuration) |
//! | `scene_reserve`, `frame_begin`, `table_alloc_batch` | A1 | [`Page::reserve`], [`Page::frame_begin`], [`Page::alloc_batch`] |
//! | `table_column_ptr`, `table_capacity`, `log_ptr` | A0 | [`Page::column_ptr`], [`Page::capacity`], [`Page::log_ptr`] |
//! | `frame_open`, `table_try_alloc`, `table_free`, `table_stale` | A0 | the scene's, as the core's |
//! | `arena_ptr`, `packet_pack` | A0 | the frame arena, [`Page::pack`] (the scene's stage and the packet) |
//! | `diagnostics` | A0 | [`Page::diagnostics`] |
//! | `results_ptr`, `errors_ptr`, `seam_masks_ptr` | A0 | 0: the page has none of them |
//! | `skin_palette_ptr` | A0 | the page's palette arena (`palettes.rs`, task W12b) |
//! | `results_ack`, `errors_ack` | A0 | nothing |
//! | `plan_views` | A0 | [`Page::plan_views`] (`render_plan::views::plan_block`) |
//! | `mesh_alloc`, `mesh_commit` | A1 | [`Page::mesh_alloc`], [`Page::mesh_commit`] (the geometry store) |
//! | `query_ray`, `query_bounds`, `query_rect`, `query_probe_ray_down` | A0 | [`Page`]'s queries (`render_plan::query`) |
//! | `texture_alloc`, `texture_stage` | A1 | the page's texture handles, the staging block a level is written into (`textures.rs`, task W11) |
//! | `texture_write`, `texture_free` | A0 | whether a level is taken; a handle ended (`textures.rs`) |
//!
//! **The addresses are 32 bits because the module is wasm32.** The crate also builds for the host, where the native
//! tests call [`Page`]; there an export's address means nothing but 0.
//!
//! # Memory
//!
//! As the core's (section 4.4): an **A0** export never allocates, so it never grows the memory; after an **A1** one a
//! typed-array view the host made over this memory is stale and must be made again.

extern crate alloc;

pub use render_abi::Capacities;
pub use render_abi::Status;
use render_abi::{FrameSettings, WireRecord};
use render_plan::query::{DownGrid, QueryRay, QueryRect, RayHit, DOWN_BYTES_PER_RAY};

mod frame;
mod page;
mod palettes;
/// The core's scene module, from its own source (see the crate's doc). Parts of it the page never calls (the packet's
/// `apply` and `merge`, the published table accessors) are compiled and left unused.
#[allow(dead_code, unused_imports, clippy::all)]
#[path = "../../render-core/src/scene/mod.rs"]
mod scene;
mod textures;

use frame::{Core, FrameContext, Stage};
pub use page::Page;
use scene::records::MOST as MOST_RECORDS;

use std::cell::{RefCell, UnsafeCell};

/// The size of the argument block at `args_ptr` (the core's).
pub const ARGS_BYTES: usize = 4096;
const _: () = assert!(ARGS_BYTES == scene::records::BLOCK);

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

/// `core_init(cfg_ptr, cfg_len) -> u32` (A1): the core's name for [`page_init`], so a host that makes a core makes the
/// page. The page reads no configuration: the record is not read ([`Status::BadArgument`] for a length at the null
/// address, as the core answers).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn core_init(cfg_ptr: u32, cfg_len: u32) -> u32 {
    if cfg_ptr == 0 && cfg_len != 0 {
        return Status::BadArgument.code();
    }
    page_init()
}

/// `core_dispose()` (A1): the core's name for [`page_dispose`].
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn core_dispose() {
    page_dispose();
}

/// `scene_reserve(table, rows) -> u32` (A1): grows a table ahead of a load, as the core's. Returns a status
/// ([`Status::BadArgument`] for a table that does not exist).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn scene_reserve(table: u32, rows: u32) -> u32 {
    with(Status::NotInitialised, |p| p.reserve(table, rows)).code()
}

/// `table_column_ptr(table, column) -> u32` (A0): a column's base address, 0 for one that does not exist. Read it
/// again after any A1 call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_column_ptr(table: u32, column: u32) -> u32 {
    with(0, |p| address(p.column_ptr(table, column)))
}

/// `table_capacity(table) -> u32` (A0): the rows each of the table's column addresses holds; 0 for a table that does
/// not exist.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_capacity(table: u32) -> u32 {
    with(0, |p| p.capacity(table))
}

/// `log_ptr(table) -> u32` (A0): the row table's log of written rows (`u32 count, u32 rows[]`), 0 for a table without
/// one and before the table has a row.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn log_ptr(table: u32) -> u32 {
    with(0, |p| address(p.log_ptr(table)))
}

/// `table_alloc_batch(table, n, out_ptr) -> u32` (A1): up to `n` fresh handles as `u32` at `out_ptr` (the host's pool
/// refill). Returns how many.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_alloc_batch(table: u32, n: u32, out_ptr: u32) -> u32 {
    let out = records::<u32>(out_ptr, n as usize);
    if out.is_empty() {
        return 0;
    }
    with(0, |p| p.alloc_batch(table, out))
}

/// `table_try_alloc(table) -> u32` (A0): one handle from the rows already reserved, 0 when they are used up.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_try_alloc(table: u32) -> u32 {
    with(0, |p| p.try_alloc(table))
}

/// `table_free(table, handle)` (A0): queues the handle to be freed at the next `packet_pack` (R41).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_free(table: u32, handle: u32) {
    with((), |p| p.free(table, handle));
}

/// `table_stale(table, n)` (A0): the host's writer skipped `n` writes through stale handles of `table`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_stale(table: u32, n: u32) {
    with((), |p| p.stale(table, n));
}

/// `frame_open()` (A0, ruling R55): opens the write window, once a pack.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn frame_open() {
    with((), Page::frame_open);
}

/// `arena_ptr() -> u32` (A0): the frame arena's address, 0 while nothing is reserved. Stale after the next
/// `frame_begin`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn arena_ptr() -> u32 {
    with(0, |p| address(p.arena_ptr()))
}

/// `packet_pack(out_ptr, cap) -> u32` (A0): the page's end of frame (the scene's stage, in place of `plan`) and the
/// worker's packet of it into `cap` bytes at `out_ptr` (the frame arena's, or any span of this module's memory).
/// Returns the bytes written, 0 when they did not fit.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn packet_pack(out_ptr: u32, cap: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes_mut`).
    let out = unsafe { bytes_mut(out_ptr, cap as usize) };
    with(0, |p| p.pack(out))
}

/// `diagnostics(out_ptr, cap) -> u32` (A0): the `Diagnostics` record into `cap` bytes at `out_ptr`. Returns the bytes
/// written.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn diagnostics(out_ptr: u32, cap: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes_mut`).
    let out = unsafe { bytes_mut(out_ptr, cap as usize) };
    with(0, |p| p.diagnostics(out))
}

/// `results_ptr() -> u32` (A0): 0, the page has no results ring (a core answers 0 while it has none).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn results_ptr() -> u32 {
    0
}

/// `results_ack(n)` (A0): nothing to acknowledge.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn results_ack(_n: u32) {}

/// `errors_ptr() -> u32` (A0): 0, the page has no error ring.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn errors_ptr() -> u32 {
    0
}

/// `errors_ack(n)` (A0): nothing to acknowledge.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn errors_ack(_n: u32) {}

/// `seam_masks_ptr() -> u32` (A0): 0, the page runs no group call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn seam_masks_ptr() -> u32 {
    0
}

/// `skin_palette_ptr() -> u32` (A0): the page's palette arena, 0 before a frame asked for a joint (as the core's).
/// Stale after the next `frame_begin`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn skin_palette_ptr() -> u32 {
    with(0, |p| address(p.palette_ptr()))
}

/// `frame_begin(capacities_ptr, settings_ptr) -> u32` (A1): reads the `Capacities` and `FrameSettings` wire records
/// (header and payload) at the two addresses and the frame records behind the settings, latches them and grows the frame arena, the tables and the view
/// planner, as the core's. Returns a status.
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
    // (a length past the block is refused by the frame, and nothing is read for it)
    let length = settings.frame_record_bytes;
    let length = if length as usize <= MOST_RECORDS { length } else { 0 };
    // SAFETY: as above: the host wrote as many bytes behind the settings, in the same block.
    let records = unsafe { bytes_mut(settings_ptr + FrameSettings::STRIDE, length as usize) };
    with(Status::NotInitialised, |p| {
        p.frame_begin_records(&capacities, &settings, records)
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

/// `texture_alloc(w, h, d, fmt, mips) -> u32` (A1: its slots may grow the memory; no table moves): a handle for a material texture, as the core's (`textures.rs`); 0 when refused. Nothing is made: the worker's core
/// makes the texture from the levels the host sends it.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_alloc(w: u32, h: u32, d: u32, fmt: u32, mips: u32) -> u32 {
    with(0, |p| p.textures.alloc(w, h, d, fmt, mips))
}

/// `texture_stage(len) -> u32` (A1): the address of `len` bytes where the host writes one level before
/// `texture_write` names it. Valid until the next `texture_stage`, `texture_write` or `texture_free`; 0 when refused.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_stage(len: u32) -> u32 {
    with(0, |p| address(p.textures.stage(len)))
}

/// `texture_write(tex, mip, ptr, len, layer) -> u32` (A0): 1 when level `mip` of layer `layer` of `tex` takes `len`
/// bytes (as the core with a device answers; `layer` last, so a call of four names a plain texture's layer 0), 0
/// when not. The bytes are not read: the host copies them out for the worker first. Gives the staging block back.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_write(tex: u32, mip: u32, _ptr: u32, len: u32, layer: u32) -> u32 {
    with(0, |p| p.textures.write(tex, mip, layer, len))
}

/// `texture_free(tex) -> u32` (A0): ends `tex`; its slot goes to a later texture with the next generation. A status:
/// `NotInitialised` without a page, `BadArgument` for a handle that is not live, `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn texture_free(tex: u32) -> u32 {
    with(Status::NotInitialised, |p| {
        if p.textures.free(tex) {
            Status::Ok
        } else {
            Status::BadArgument
        }
    })
    .code()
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

/// `mesh_free(mesh) -> u32` (A2; task D24): mesh row `mesh`'s room and picking copy given back, for a mesh row the
/// host frees (the worker's core frees its geometry: `CoreMemory`'s tap). 1 when the page held either, else 0.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_free(mesh: u32) -> u32 {
    with(0, |p| u32::from(p.mesh_free(mesh)))
}
