//! The render core's WebAssembly boundary (ADR 0827; `docs/design/0827-render-core/api-and-models.md` section 5, with
//! the texture import of `architecture.md` section 3.2): the module's exports, and the composition root that gives
//! the core its device.
//!
//! # Calling convention
//!
//! **Plain C ABI for everything a frame calls:** `u32` in, `u32` out, where a pointer is an address in this
//! module's memory and a length is in bytes unless the export says rows. No JavaScript object crosses in a frame.
//! `wasm-bindgen` is used only for what a browser alone can give: a `GPUDevice`, a canvas, a `GPUTexture`, an image
//! (`device_attach_web`, `texture_import`, `seam_texture_import`), and for `source_hash`.
//!
//! The module keeps one core. Until `core_init` has run, an export that reports a status answers
//! [`Status::NotInitialised`] and one that returns an address, a handle or a count answers 0.
//!
//! **The addresses are 32 bits because the module is wasm32.** The crate also builds for the host, where the native
//! tests call the exports; there only 0, the null address, means anything.
//!
//! # Memory (section 4.4)
//!
//! An export of class **A0** never allocates, so it never grows the memory. **A1** may allocate, and **A2** also
//! calls the device; after either, a typed-array view the host made over this memory is stale and must be made
//! again. `frame_begin` is the only call of a frame that grows memory on purpose.
//!
//! # Where an export's body is (seam S2 of the proof's build plan)
//!
//! Every export here is a few lines that turn addresses into slices and delegate, so a task fills its own files and
//! never opens this one:
//!
//! | Exports | Body |
//! |---|---|
//! | `frame_open`, `frame_begin`, `plan`, `execute`, `arena_ptr` | `render_core::frame` |
//! | `scene_create`, `surface_create`, `table_*`, `scene_reserve`, `log_ptr` | `render_core::scene` (P3) |
//! | `asset_declare`, `mesh_*`, `shader_*`, `pipeline_*` | `render_core::passes` (P7b) |
//! | `texture_alloc`, `texture_stage`, `texture_write`, `texture_free` | `exports/textures.rs`, over `render_core::gpu`'s texture table (C15) |
//! | `results_*`, `errors_*`, `diagnostics` | `render_core::results` |
//! | `plan_views` | `render_plan` (stage b; B16) |
//! | `query_*` | `exports/queries.rs`, over `render_plan::query` (B10) |
//! | `device_attach_web`, `texture_import` | `device.rs` (P7a) |
//! | `execute_seam`, `seam_texture_import`, `seam_texture_release` | `seam.rs` (P7b; the release T3, B20) |
//! | `packet_pack`, `packet_apply`, `packet_merge` | `exports/packets.rs` (P8; B17) |
//! | `panic_ptr` | `panic.rs` |
//!
//! **One file an export group** (seam T3), so a task of stage (b) fills its own file and never opens this one:
//! `exports/lists.rs` (B6a), `exports/lights.rs` (B9), `exports/queries.rs` (B10), `exports/packets.rs` (B17) and
//! `exports/skin.rs` (B8). Section 5.1 names no export of its own for the lists, the lights or the palettes, so those
//! three files hold no export yet: each says what its group answers from and what a layout revision would have to
//! add first. Every export stays declared here.
//!
//! **The core frame's exports** (ADR 0834; seam T11), one file a task: `execute_frame` in `exports/graph.rs` (C6);
//! `present_surface_attach`, `present_surface_configure` and `present_surface_release` in `exports/present.rs` (D23);
//! `warm_request` and `warm_progress` in `exports/warm.rs` (C4b); `draw_log` in `exports/drawlog.rs` (F10); and the
//! null build's `device_attach_null` in `device.rs` (seam T15: the `null-device` feature builds the module over
//! `render-null`). Each is a stub until its task fills its own file.
//!
//! **Host buffers and readbacks** (CM3, seam S0b; in no section of the design): `buffer_alloc`, `buffer_write`,
//! `buffer_free`, `readback_request` (each A2), `buffer_stage` (A1) and `readback_take` (A0), in
//! `exports/buffers.rs`, which says why the host has them.
//!
//! Not in section 5.1 and added here: `args_ptr`, `table_capacity`, `table_stale` and `frame_open` (below). In section 5.1 and not here:
//! `device_attach_native`, which is the native host's (`render-capi`, section 5.3), not this module's.

use std::cell::{RefCell, UnsafeCell};

use render_core::{address, frame, passes, results, scene, Capacities, Core, FrameSettings};
use wasm_bindgen::prelude::*;

pub use render_abi::Status;
use render_abi::WireRecord;

mod device;
mod panic;
mod seam;

/// The export groups' glue, one file a group (seam T3; see the module's documentation).
mod exports {
    pub(crate) mod buffers;
    pub(crate) mod clusters;
    pub(crate) mod distance_field;
    pub(crate) mod drawlog;
    pub(crate) mod graph;
    pub(crate) mod kernel_texts;
    pub(crate) mod group;
    pub(crate) mod lights;
    pub(crate) mod lists;
    pub(crate) mod materials;
    pub(crate) mod occlusion;
    pub(crate) mod packets;
    pub(crate) mod passes;
    pub(crate) mod present;
    pub(crate) mod queries;
    pub(crate) mod skin;
    pub(crate) mod textures;
    pub(crate) mod warm;
}

// Layout revision 7's exports, whose bodies sit in their groups' files (the native tests call them as the others).
pub use exports::group::{execute_group, seam_masks_ptr};
pub use exports::lights::lights_block;
pub use exports::lists::{batch_writes, batch_written, local_casters};
pub use exports::occlusion::{occlusion_block, occlusion_geometry, occlusion_occluder};
pub use exports::skin::skin_palette_ptr;
pub use exports::textures::{
    texture_alloc, texture_answer, texture_free, texture_stage, texture_write,
    TEXTURE_REFUSED_FOR_GOOD,
};

// The core frame's exports (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`), stubs in their tasks' files
// until each task fills its own: the frame (C6), present surfaces (D23; the attach, which takes a canvas, is in
// `exports/present.rs`' wasm32 glue), the warm-up (C4b), the null device's draw log (F10); and the null build's
// attach (seam T15, `device.rs`).
pub use device::device_attach_null;
pub use exports::drawlog::draw_log;
pub use exports::graph::execute_frame;
pub use exports::present::{present_surface_configure, present_surface_release};
pub use exports::warm::{warm_progress, warm_request};

// Host buffers and their readbacks (CM3, seam S0b).
pub use exports::buffers::{
    buffer_alloc, buffer_free, buffer_stage, buffer_write, readback_request, readback_take,
    BUFFER_REFUSED_FOR_GOOD, HOST_BUFFERS, HOST_BUFFER_BYTES_MOST, HOST_CHANNEL,
    READBACK_HEADER_BYTES, STAGE_BYTES_MOST,
};

// Host passes (task D8a).
pub use exports::passes::{pass_declare, pass_free, pass_ran, PASS_RECORD_VERSION};

// The registry of material shaders, plugins and features (seam S0h).
pub use exports::materials::{
    material_feature, material_plugin_register, material_refusals, material_shader_register,
};
pub use exports::clusters::{
    cluster_page, cluster_pixel_error, cluster_pool_limit, cluster_records, cluster_refusals,
    cluster_state,
};

pub use exports::distance_field::mesh_field;

// The generated kernels' texts, which the browser's module loads (CM4, task KT).
pub use exports::kernel_texts::{kernel_text, kernel_text_stage, kernel_texts_wanted};

/// The source hash `build.rs` embedded.
static SOURCE_HASH: [u8; 16] = *include_bytes!(concat!(env!("OUT_DIR"), "/source_hash.bin"));

/// What [`mesh_commit`] answers of a mesh a device refused for good (its notes).
pub const MESH_REFUSED_FOR_GOOD: u32 = 2;

/// What [`mesh_commit`] answers of a mesh whose bytes the device took and has yet to say it had the memory for: the
/// same call, once a frame, says what became of it (task Q34).
pub const MESH_WAITS: u32 = 3;

/// What [`mesh_commit`] answers of a mesh whose bytes were gone when the device said it had no memory for them: the
/// host hands them over again, from `mesh_alloc` (task Q34).
pub const MESH_LOST: u32 = 4;

/// The size of the argument block at `args_ptr`.
pub const ARGS_BYTES: usize = 4096;
const _: () = assert!(ARGS_BYTES == scene::records::BLOCK);

/// What the module instance holds once `core_init` has run.
pub(crate) struct Instance {
    pub(crate) core: Core,
    pub(crate) device: device::Slot,
    /// What view planning keeps from frame to frame (`plan_views`; task B16).
    pub(crate) views: render_plan::views::ViewPlanner,
    /// The host's buffers on the device (`exports/buffers.rs`; seam S0b).
    pub(crate) buffers: exports::buffers::HostBuffers,
    /// The passes the host declared (`exports/passes.rs`; task D8a).
    pub(crate) passes: render_core::graph::spec::host::HostPasses,
}

thread_local! {
    /// The module's one core. Its address does not change while it lives, which the address `plan` returns relies
    /// on.
    static INSTANCE: RefCell<Option<Instance>> = const { RefCell::new(None) };
}

/// Runs `body` on the instance, or returns `absent` when there is none.
pub(crate) fn with<R>(absent: R, body: impl FnOnce(&mut Instance) -> R) -> R {
    INSTANCE.with(|cell| match cell.borrow_mut().as_mut() {
        Some(instance) => body(instance),
        None => absent,
    })
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    /// `performance.now()`: milliseconds, on the page and in a worker.
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn performance_now() -> f64;

    #[wasm_bindgen(js_namespace = console, js_name = error)]
    pub(crate) fn console_error(message: &str);
}

/// The core's clock in microseconds: the page's `performance.now()`.
#[cfg(target_arch = "wasm32")]
fn clock_micros() -> u64 {
    (performance_now() * 1000.0) as u64
}

/// The core's clock in microseconds, on the host: the time since the first read.
#[cfg(not(target_arch = "wasm32"))]
fn clock_micros() -> u64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_micros() as u64
}

/// The `len` bytes at address `ptr` of this module's memory; empty for a null address or no length.
///
/// # Safety
/// The host passes addresses it got from this module (or of memory it wrote for the call) and lengths inside them;
/// that is the boundary's contract. Nothing else may write the range while the slice lives, which holds because the
/// module has one thread and the slice does not outlive the export.
unsafe fn bytes<'a>(ptr: u32, len: u32) -> &'a [u8] {
    if ptr == 0 || len == 0 {
        &[]
    } else {
        core::slice::from_raw_parts(ptr as usize as *const u8, len as usize)
    }
}

/// As [`bytes`], writable.
///
/// # Safety
/// As [`bytes`].
unsafe fn bytes_mut<'a>(ptr: u32, len: u32) -> &'a mut [u8] {
    if ptr == 0 || len == 0 {
        &mut []
    } else {
        core::slice::from_raw_parts_mut(ptr as usize as *mut u8, len as usize)
    }
}

/// The address `ptr` as a pointer the delegate reads through.
fn pointer(ptr: u32) -> *mut u8 {
    ptr as usize as *mut u8
}

/// A block the host writes a call's argument records into before the call.
#[repr(C, align(16))]
struct Args(UnsafeCell<[u8; ARGS_BYTES]>);

// SAFETY: written by the host between exports and read by the export it was written for; one thread.
unsafe impl Sync for Args {}

static ARGS: Args = Args(UnsafeCell::new([0; ARGS_BYTES]));

/// `args_ptr() -> u32` (class A0; **not in section 5.1**): the address of [`ARGS_BYTES`] bytes, on a 16-byte
/// boundary, that the host fills with the records a call reads (`core_init`'s configuration, `frame_begin`'s
/// `Capacities` and `FrameSettings`, a ray, a request list) and then passes addresses inside it. Section 5.1 gives
/// those exports an address and no way to own memory before the first frame; this block is that memory. It is
/// static: valid before `core_init`, and never moved by a growth.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn args_ptr() -> u32 {
    address(ARGS.0.get())
}

/// `abi_version() -> u32` (A0): the layout's version hash, compared by the host with its generated constant before
/// any other call (section 4.3).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn abi_version() -> u32 {
    render_abi::ABI_VERSION
}

/// `core_init(cfg_ptr, cfg_len) -> u32` (A1): makes the core from the `CoreConfig` wire record (header and payload,
/// R34 and R45) in the `cfg_len` bytes at `cfg_ptr`, and installs the panic hook. A length of 0 is the defaults, the
/// record with every field 0. Returns a status: [`Status::BadArgument`] for bytes that are not that record, and for a
/// length at the null address.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn core_init(cfg_ptr: u32, cfg_len: u32) -> u32 {
    panic::install();
    if cfg_ptr == 0 && cfg_len != 0 {
        return Status::BadArgument.code();
    }
    // SAFETY: the boundary's contract (see `bytes`).
    let config = unsafe { bytes(cfg_ptr, cfg_len) };
    INSTANCE
        .with(|cell| {
            let mut slot = cell.borrow_mut();
            if slot.is_some() {
                return Status::AlreadyInitialised;
            }
            match Core::new(config, clock_micros) {
                Ok(core) => {
                    *slot = Some(Instance {
                        core,
                        device: device::Slot::default(),
                        views: render_plan::views::ViewPlanner::default(),
                        buffers: exports::buffers::HostBuffers::default(),
                        passes: Default::default(),
                    });
                    Status::Ok
                }
                Err(status) => status,
            }
        })
        .code()
}

/// `core_dispose()` (A1): drops the core, its device and everything they hold. `core_init` may run again.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn core_dispose() {
    INSTANCE.with(|cell| cell.borrow_mut().take());
    exports::queries::disposed();
}

/// `scene_create(kind) -> u32` (A1): a scene handle, 0 when refused.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn scene_create(kind: u32) -> u32 {
    with(0, |i| scene::create_scene(&mut i.core.scene, kind))
}

/// `surface_create(kind) -> u32` (A1): a surface handle, 0 when refused. A surface views one scene.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn surface_create(kind: u32) -> u32 {
    with(0, |i| scene::create_surface(&mut i.core.scene, kind))
}

/// `table_column_ptr(table, column) -> u32` (A0): a column's base address, 0 for one that does not exist. Read it
/// again after any A1 or A2 call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_column_ptr(table: u32, column: u32) -> u32 {
    with(0, |i| {
        address(scene::column_ptr(&mut i.core.scene, table, column))
    })
}

/// `table_capacity(table) -> u32` (A0; **not in section 5.1**, R38): the rows reserved for a table, which is how many
/// rows each address of `table_column_ptr` holds; 0 for a table that does not exist. The host makes its views from
/// the two. Read it again after any A1 or A2 call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_capacity(table: u32) -> u32 {
    with(0, |i| scene::capacity(&i.core.scene, table))
}

/// `table_alloc_batch(table, n, out_ptr) -> u32` (A1): writes up to `n` fresh handles as `u32` at `out_ptr` (the
/// host's pool refill, in `beginFrame`). Returns how many.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_alloc_batch(table: u32, n: u32, out_ptr: u32) -> u32 {
    if out_ptr == 0 || !out_ptr.is_multiple_of(4) || n == 0 {
        return 0;
    }
    // SAFETY: the boundary's contract (see `bytes`); the address is on a `u32` boundary.
    let out =
        unsafe { core::slice::from_raw_parts_mut(pointer(out_ptr).cast::<u32>(), n as usize) };
    with(0, |i| scene::alloc_batch(&mut i.core.scene, table, out))
}

/// `table_try_alloc(table) -> u32` (A0): one handle from the rows already reserved, 0 when they are used up. Never
/// grows memory (R7).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_try_alloc(table: u32) -> u32 {
    with(0, |i| scene::try_alloc(&mut i.core.scene, table))
}

/// `table_free(table, handle)` (A0): queues the handle to be freed. The free takes effect at the start of the next
/// `plan` (R41).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_free(table: u32, handle: u32) {
    with((), |i| scene::free(&mut i.core.scene, table, handle));
}

/// `table_stale(table, n)` (A0; **not in section 5.1**, added by proof task P3): the host's writer skipped `n` writes
/// through stale handles of `table`. The check is the host's (it compares a handle's generation with the row's `gen`
/// before it writes); this is how the core counts what it skipped in `Diagnostics.stale_writes` (section 3.2).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn table_stale(table: u32, n: u32) {
    with((), |i| scene::stale(&mut i.core.scene, table, n));
}

/// `scene_reserve(table, rows) -> u32` (A1): grows a table ahead of a load. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn scene_reserve(table: u32, rows: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        scene::reserve_rows(&mut i.core.scene, table, rows)
    })
    .code()
}

/// `log_ptr(table) -> u32` (A0): the address of the table's log of written rows (`u32 count, u32 rows[]`), 0 for a
/// table without one.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn log_ptr(table: u32) -> u32 {
    with(0, |i| address(scene::log_ptr(&mut i.core.scene, table)))
}

/// `frame_begin(capacities_ptr, settings_ptr) -> u32` (A1, R1): reads the `Capacities` and `FrameSettings` wire
/// records (header and payload, R34) at the two addresses and the frame records behind the settings
/// (`FrameSettings.frame_record_bytes` of them, `render_core::scene::records`), latches them, and reserves the tables, the frame arena and `plan`'s scratch. The only call
/// of a frame that grows memory on purpose. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn frame_begin(capacities_ptr: u32, settings_ptr: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let records = unsafe {
        (
            Capacities::decode(bytes(capacities_ptr, Capacities::STRIDE)).ok(),
            FrameSettings::decode(bytes(settings_ptr, FrameSettings::STRIDE)).ok(),
        )
    };
    let (Some(capacities), Some(settings)) = records else {
        return Status::BadArgument.code();
    };
    // (a length past the block is refused by the frame, and nothing is read for it)
    let length = settings.frame_record_bytes;
    let length = if length as usize <= scene::records::MOST { length } else { 0 };
    // SAFETY: as above: the host wrote as many bytes behind the settings, in the same block.
    let records = unsafe { bytes(settings_ptr + FrameSettings::STRIDE, length) };
    with(Status::NotInitialised, |i| {
        frame::frame_begin_records(&mut i.core, &capacities, &settings, records)
    })
    .code()
}

/// `frame_open()` (A0, **not in section 5.1**, ruling R55): opens the write window: the rows the last `plan` freed
/// return to the supply, and `world` is copied to `prev_world` for the rows it read as written. Once a plan: a second
/// call before the next `plan` does nothing, and `frame_begin` opens the window itself when nothing called this.
/// Allocates nothing, so the host's views stay good.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn frame_open() {
    with((), |i| frame::frame_open(&mut i.core));
}

/// `plan_views(requests_ptr, n) -> u32` (A0): view rows (table 7, from row 0, in draw order) from the `n` view requests
/// at `requests_ptr`, with the settings `frame_begin` latched; writes the outcome (rows written, views left out,
/// requests refused: three `u32`) right after the requests (`render_plan::views::plan_block`). Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn plan_views(requests_ptr: u32, n: u32) -> u32 {
    let Some(len) = render_plan::views::block_bytes(n) else {
        return Status::BadArgument.code();
    };
    if requests_ptr == 0 {
        return Status::BadArgument.code();
    }
    with(Status::NotInitialised, |i| {
        let table = render_abi::View::DESC.id;
        let rows = scene::capacity(&i.core.scene, table);
        let mut bases = [core::ptr::null_mut::<u8>(); render_abi::View::COLUMNS];
        for (column, base) in bases.iter_mut().enumerate() {
            *base = scene::column_ptr(&mut i.core.scene, table, column as u32);
        }
        // SAFETY: each address is the scene's column of the view table, holding `rows` rows (`table_capacity`), and
        // nothing else reads or writes the table during the call.
        let views = unsafe { render_abi::View::from_bases(bases, rows) };
        // SAFETY: the boundary's contract (see `bytes`): the host wrote `n` records there and left room for the outcome.
        let block = unsafe { bytes_mut(requests_ptr, len as u32) };
        render_plan::views::plan_block(&mut i.views, block, n, &i.core.frame.settings, &[], &views)
    })
    .code()
}

/// `plan() -> u32` (A0): culling, batching, the instance streams and the caster rows, over what was written since
/// `frame_begin`. **Allocates nothing.** Returns the address of the plan summary's wire record (`PlanSummary`,
/// header and payload, R34), 0 without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn plan() -> u32 {
    with(0, |i| {
        frame::plan(&mut i.core);
        address(i.core.frame.summary_bytes().as_ptr())
    })
}

/// `arena_ptr() -> u32` (A0): the frame arena's address, 0 while nothing is reserved. Stale after the next
/// `frame_begin`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn arena_ptr() -> u32 {
    with(0, |i| address(i.core.frame.arena.ptr()))
}

/// `execute() -> u32` (A2): draws the planned passes on the attached device and ends its frame. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn execute() -> u32 {
    with(Status::NotInitialised, |i| match i.device.device_mut() {
        Some(device) => frame::execute(&mut i.core, device),
        None => Status::NoDevice,
    })
    .code()
}

/// `execute_seam(seam, leave) -> u32` (A2): the core's passes of one seam while Babylon hosts the frame (section
/// 5.5), but those of the cascade layers in the mask `leave` (bit `n`: layer `n`; ruling R59), which Babylon draws
/// whole this frame. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn execute_seam(seam: u32, leave: u32) -> u32 {
    with(Status::NotInitialised, |i| seam::execute(i, seam, leave)).code()
}

/// `seam_texture_release(slot) -> u32` (A2; revision 6): ends the core's hold on the texture in `slot`, between
/// frames or after a frame's last seam (section 4.5). Releasing a free slot is `Ok`. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn seam_texture_release(slot: u32) -> u32 {
    with(Status::NotInitialised, |i| seam::release_texture(i, slot)).code()
}

/// `packet_pack(out_ptr, cap) -> u32` (A0): the worker transport's packet of this frame's written rows, into `cap`
/// bytes at `out_ptr`. Returns the bytes written.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn packet_pack(out_ptr: u32, cap: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let out = unsafe { bytes_mut(out_ptr, cap) };
    with(0, |i| exports::packets::packet_pack(i, out))
}

/// `packet_apply(in_ptr, len)` (A1): applies a packet to the tables.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn packet_apply(in_ptr: u32, len: u32) {
    // SAFETY: the boundary's contract (see `bytes`).
    let packet = unsafe { bytes(in_ptr, len) };
    with((), |i| exports::packets::packet_apply(i, packet));
}

/// `packet_merge(older_ptr, older_len, newer_ptr, newer_len, out_ptr, cap) -> u32` (A0): the page's packet queue
/// folds two unsent packets into one at `out_ptr` (B17). Returns the bytes written, or 0 when they cannot be merged:
/// the page then sends neither and asks for a full resync on its next frame.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn packet_merge(
    older_ptr: u32,
    older_len: u32,
    newer_ptr: u32,
    newer_len: u32,
    out_ptr: u32,
    cap: u32,
) -> u32 {
    with(0, |i| {
        exports::packets::packet_merge(
            i,
            (older_ptr, older_len),
            (newer_ptr, newer_len),
            (out_ptr, cap),
        )
    })
}

/// `results_ptr() -> u32` (A0): the results ring's header, 0 while there is none (section 3.6).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn results_ptr() -> u32 {
    with(0, |i| {
        address(results::results_ptr(&mut i.core.frame.results))
    })
}

/// `results_ack(n)` (A0): the host has read `n` records of the results ring.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn results_ack(n: u32) {
    with((), |i| results::results_ack(&mut i.core.frame.results, n));
}

/// `errors_ptr() -> u32` (A0): the error ring's header, 0 while there is none.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn errors_ptr() -> u32 {
    with(0, |i| {
        address(results::errors_ptr(&mut i.core.frame.results))
    })
}

/// `errors_ack(n)` (A0): the host has read `n` records of the error ring.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn errors_ack(n: u32) {
    with((), |i| results::errors_ack(&mut i.core.frame.results, n));
}

/// `error_text(text_id, out_ptr, out_len) -> u32` (A0): the words of an error record's `text_id`, written at
/// `out_ptr` as UTF-8, as many whole characters as `out_len` bytes hold: what the device refused, by name
/// (`render_core::refused`). Returns the bytes written; 0 for an id with no words here (the host has those of a list
/// cut short and of the clusters' queues).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn error_text(text_id: u32, out_ptr: u32, out_len: u32) -> u32 {
    with(0, |i| {
        let words = i.core.frame.results.refused(text_id).unwrap_or("");
        // SAFETY: the boundary's contract (see `bytes`).
        let out = unsafe { bytes_mut(out_ptr, out_len) };
        let mut fits = words.len().min(out.len());
        while !words.is_char_boundary(fits) {
            fits -= 1;
        }
        out[..fits].copy_from_slice(&words.as_bytes()[..fits]);
        fits as u32
    })
}

/// `errors_forget()` (A0): the host's World went: what the error ring says once is said again for the next one
/// (`Results::forget_said`). The host has read the ring first: the ids of refusals' words start again.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn errors_forget() {
    with((), |i| i.core.frame.results.forget_said());
}

/// `panic_ptr() -> u32` (A0): the 4 KiB panic buffer: a `u32` length (0: no panic), then the message. Valid without
/// a core, and after a trap.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn panic_ptr() -> u32 {
    address(panic::ptr())
}

/// `asset_declare(kind, desc_ptr) -> u32` (A1): declares a mesh or a texture. Returns its handle, 0 when refused.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn asset_declare(kind: u32, desc_ptr: u32) -> u32 {
    with(0, |i| {
        passes::asset_declare(&mut i.core.passes, kind, pointer(desc_ptr))
    })
}

/// `mesh_alloc(mesh, vertex_bytes, index_bytes, layout) -> u32` (A1): the address the decoder writes the bytes of
/// mesh row `mesh` (its handle) at, 0 when refused: `vertex_bytes` of vertices in vertex layout `layout`
/// (`MESH_VERTEX_LAYOUT_*`), then `index_bytes` of indices from the next 4-byte boundary. (Section 5.1 gives it
/// no mesh; without one `mesh_commit` could not tell which bytes are the mesh's.)
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_alloc(mesh: u32, vertex_bytes: u32, index_bytes: u32, layout: u32) -> u32 {
    with(0, |i| {
        let at = passes::mesh_alloc(&mut i.core.passes, mesh, vertex_bytes, index_bytes, layout);
        // The queries keep where the mesh's bytes are until its commit (B10).
        exports::queries::mesh_allocated(mesh, at, vertex_bytes, index_bytes, layout);
        address(at)
    })
}

/// `mesh_commit(mesh) -> u32` (A2): uploads a mesh's bytes. Without a device it gives their room back (C8b): a mesh
/// kept for picking has its copy by then, and the host allocates again for a device that comes later. Returns 1, or
/// when the device refused the bytes 0 or [`MESH_REFUSED_FOR_GOOD`]; the refusal is on the error ring once, by name
/// (`error_text`). 0: it has no room for them now. They are kept, so the host commits again without `mesh_alloc`.
/// [`MESH_REFUSED_FOR_GOOD`]: it can never hold them (a size past its limit). The core let them go, and each commit
/// answers so, on any device, until the host allocates the mesh again.
///
/// **A browser says later that it has no memory** (task Q34; `render-core`'s `passes/geometry.rs`). [`MESH_WAITS`]:
/// taken, and drawn, but its word is still to come: the host asks the same again once a frame, until the answer is 1
/// or it had not. Then the core has named the mesh on the error ring and draws it no more, and the answer is
/// [`MESH_LOST`] when its bytes were gone (hand them over again, from `mesh_alloc`; the core keeps those until the
/// device has said yes) or the next try's. A host that never asks again leaves a mesh refused so undrawn.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_commit(mesh: u32) -> u32 {
    with(1, |i| {
        // Before the device takes the bytes: the queries keep a copy of a mesh marked for picking (B10).
        exports::queries::mesh_committing(i, mesh);
        if let Some(device) = i.device.device_mut() {
            let core = &mut i.core;
            if passes::mesh_commit(&mut core.passes, &mut core.frame.results, device, mesh) {
                if core.passes.mesh_waits(mesh) {
                    MESH_WAITS
                } else {
                    1
                }
            } else if core.passes.mesh_lost(mesh) {
                MESH_LOST
            } else if core.passes.mesh_refused_for_good(mesh) {
                MESH_REFUSED_FOR_GOOD
            } else {
                0
            }
        } else {
            i.core.passes.mesh_unstage(mesh);
            1
        }
    })
}

/// `shader_register(name_ptr, name_len, src_ptr, src_len) -> u32` (A1): one WGSL module by name. Returns the
/// shader's handle, 0 when refused. (Section 5.1 gives it no result; `shader_layout` needs the handle.)
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn shader_register(name_ptr: u32, name_len: u32, src_ptr: u32, src_len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let (name, source) = unsafe { (bytes(name_ptr, name_len), bytes(src_ptr, src_len)) };
    with(0, |i| {
        passes::shader_register(&mut i.core.passes, name, source)
    })
}

/// `shader_layout(shader, out_ptr, cap) -> u32` (A0): a shader's uniform name to offset table, into `cap` bytes at
/// `out_ptr`. Returns the bytes written.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn shader_layout(shader: u32, out_ptr: u32, cap: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let out = unsafe { bytes_mut(out_ptr, cap) };
    with(0, |i| {
        passes::shader_layout(&mut i.core.passes, shader, out)
    })
}

/// `pipeline_request(keys_ptr, n)` (A1): asks for `n` pipeline keys (the warm-up set).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pipeline_request(keys_ptr: u32, n: u32) {
    // SAFETY: the boundary's contract (see `bytes`): `n` keys of four bytes each.
    let keys = unsafe { bytes(keys_ptr, n.saturating_mul(4)) };
    with((), |i| passes::pipeline_request(&mut i.core.passes, keys));
}

/// `pipeline_stats() -> u32` (A0): the address of three `u32` counters (pipelines pending, done, failed), 0 while
/// there are none.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pipeline_stats() -> u32 {
    with(0, |i| address(passes::pipeline_stats(&mut i.core.passes)))
}

/// `query_ray(ray_ptr, mask, out_ptr, cap) -> u32` (A0): the ray's hits, nearest first, into `cap` records. Returns
/// how many.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_ray(ray_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    exports::queries::ray(ray_ptr, mask, out_ptr, cap)
}

/// `query_bounds(drawable, out_ptr) -> u32` (A0): a drawable's world box at `out_ptr`. Returns 1 when written, 0
/// for a handle that is not live.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_bounds(drawable: u32, out_ptr: u32) -> u32 {
    exports::queries::bounds(drawable, out_ptr)
}

/// `query_rect(rect_ptr, mask, out_ptr, cap) -> u32` (A0): the drawables in a screen rectangle, into `cap` records.
/// Returns how many.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_rect(rect_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    exports::queries::rect(rect_ptr, mask, out_ptr, cap)
}

/// `query_probe_ray_down(grid_ptr, out_ptr) -> u32` (A0): one downward ray a cell of a grid. Returns how many hit.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn query_probe_ray_down(grid_ptr: u32, out_ptr: u32) -> u32 {
    exports::queries::probe_ray_down(grid_ptr, out_ptr)
}

/// `diagnostics(out_ptr, cap) -> u32` (A0): the diagnostics record into `cap` bytes at `out_ptr`. Returns the bytes
/// written. The core fills the record but one word: `buffers_live` (layout revision 14) counts the host's buffers,
/// which this instance holds (`exports/buffers.rs`), so it is written here.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn diagnostics(out_ptr: u32, cap: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let out = unsafe { bytes_mut(out_ptr, cap) };
    with(0, |i| {
        let written = results::diagnostics(&mut i.core, out);
        if written != 0 {
            let live = match i.device.device_mut() {
                Some(device) => i.buffers.live_count(render_device::Device::epoch(device)),
                None => 0,
            };
            diagnostics_buffers(out, live);
        }
        written
    })
}

/// Writes `live` into the `buffers_live` word of the diagnostics record the core encoded into `out`.
fn diagnostics_buffers(out: &mut [u8], live: u32) {
    use render_abi::Diagnostics;
    if let Ok(mut record) = Diagnostics::decode(out) {
        record.buffers_live = live;
        // the record was encoded into `out` a moment ago: it fits
        let _ = record.encode_into(out);
    }
}

/// `mesh_free(mesh) -> u32` (A2; task D24): mesh row `mesh`'s geometry given back (its buffers into the core's arena,
/// or with no device forgotten, as they died with theirs; the room `mesh_alloc` made) and its CPU copy for the queries,
/// for a mesh row the host frees. The core holds it no more, with a device or without (`Diagnostics.meshes_held`). 1
/// when the core held anything for that handle, else 0. Between frames, as `mesh_commit`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn mesh_free(mesh: u32) -> u32 {
    with(0, |i| {
        let freed = match i.device.device_mut() {
            Some(device) => i.core.passes.mesh_free(device, mesh),
            None => i.core.passes.mesh_forget(mesh),
        };
        // the queries' copy and remembered room for the handle go too, as the page's `mesh_free` (F-A)
        let forgotten = exports::queries::mesh_freed(mesh);
        u32::from(freed | forgotten)
    })
}

/// The source hash this module was built from: 32 lowercase hex digits (api-and-models.md section 7.4).
#[wasm_bindgen]
pub fn source_hash() -> String {
    SOURCE_HASH.iter().map(|b| format!("{b:02x}")).collect()
}

/// The exports that take a browser object. They exist in the wasm32 build only.
#[cfg(target_arch = "wasm32")]
mod web {
    use wasm_bindgen::prelude::*;

    use crate::{device, pointer, seam, with, Status};

    /// `device_attach_web(device, queue, canvas) -> Promise<number>` (A2): gives the core the host's `GPUDevice`,
    /// its queue, and a canvas to present to (`undefined`: none). The promise resolves to a status code. (Section
    /// 5.1 gives it no result; attaching through wgpu is asynchronous, so the host needs to know when it is done.)
    #[wasm_bindgen]
    pub fn device_attach_web(device: JsValue, queue: JsValue, canvas: JsValue) -> js_sys::Promise {
        device::attach_web(device, queue, canvas)
    }

    /// `texture_import(tex, source)` (A2): copies a canvas or an `ImageBitmap` into a texture
    /// (`copyExternalImageToTexture`).
    #[wasm_bindgen]
    pub fn texture_import(tex: u32, source: JsValue) {
        with((), |i| device::texture_import(i, tex, source));
    }

    /// `seam_texture_import(slot, texture, desc_ptr) -> u32` (A2; architecture.md section 3.2): makes a slot hold a
    /// `GPUTexture` that Babylon created on the shared device, read from the texture itself (size, format, usage; R37): `desc_ptr` is 0 on the web. The host calls
    /// it only when the texture a slot should hold has changed. Returns a status.
    #[wasm_bindgen]
    pub fn seam_texture_import(slot: u32, texture: JsValue, desc_ptr: u32) -> u32 {
        with(Status::NotInitialised, |i| {
            seam::import_texture(i, slot, texture, pointer(desc_ptr))
        })
        .code()
    }
}
