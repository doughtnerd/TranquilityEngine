//! Transport T1 beside the packets (the worker proof, part B; `api-and-models.md` section 3.7): the render core on a
//! **shared** `WebAssembly.Memory`. A worker instantiates this module and runs the core's frame (`frame_begin`,
//! `plan`); the page never calls it: it holds views of the same memory and writes the drawables' columns, their dirty
//! bytes and the log in place, as the TypeScript writers do on the page thread today.
//!
//! No `wasm-bindgen` and no device: the proof's own module (`../proof`) is not built for a shared memory here, so
//! this one has the core's frame and nothing that draws. The standard library it links is the toolchain's, built
//! without the atomics feature: sound here because one worker makes every call into the module, and the page touches
//! the memory through views only.

use core::cell::UnsafeCell;

use render_abi::{Drawable, WireRecord};
use render_core::{frame, scene, Capacities, Core, FrameSettings};

/// The drawable table's id.
const DRAWABLE: u32 = Drawable::DESC.id;

/// What one thread owns: only the worker calls into this module.
struct Owned<T>(UnsafeCell<T>);
// SAFETY: one worker calls every export, one call at a time; the page touches the memory through views only.
unsafe impl<T> Sync for Owned<T> {}

static CORE: Owned<Option<Core>> = Owned(UnsafeCell::new(None));

/// The two records `frame_begin` reads, written by the worker: `Capacities` at 0, `FrameSettings` at 128.
#[repr(C, align(16))]
struct Args([u8; 1024]);
static ARGS: Owned<Args> = Owned(UnsafeCell::new(Args([0; 1024])));
const SETTINGS_AT: usize = 128;

fn clock_micros() -> u64 {
    0
}

fn with<R>(none: R, run: impl FnOnce(&mut Core) -> R) -> R {
    // SAFETY: see `Owned`.
    match unsafe { (*CORE.0.get()).as_mut() } {
        Some(core) => run(core),
        None => none,
    }
}

/// Makes the core. 0: made.
#[no_mangle]
pub extern "C" fn init() -> u32 {
    match Core::new(&[], clock_micros) {
        Ok(core) => {
            // SAFETY: see `Owned`.
            unsafe { *CORE.0.get() = Some(core) };
            0
        }
        Err(status) => status.code(),
    }
}

/// The layout version, for the page's check against its generated layouts.
#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    render_abi::ABI_VERSION
}

/// The address of the argument block: the `Capacities` record at byte 0 and the `FrameSettings` record at byte 128,
/// each with its header.
#[no_mangle]
pub extern "C" fn args_ptr() -> u32 {
    ARGS.0.get() as u32
}

/// `frame_begin` with the two records of the argument block. Returns the status' code.
#[no_mangle]
pub extern "C" fn frame_begin() -> u32 {
    // SAFETY: see `Owned`.
    let args = unsafe { &(*ARGS.0.get()).0 };
    let records = (
        Capacities::decode(&args[..SETTINGS_AT]).ok(),
        FrameSettings::decode(&args[SETTINGS_AT..]).ok(),
    );
    let (Some(capacities), Some(settings)) = records else {
        return u32::MAX;
    };
    with(u32::MAX, |core| {
        frame::frame_begin(core, &capacities, &settings).code()
    })
}

/// `plan`. Returns how many drawable rows the plan read as written.
#[no_mangle]
pub extern "C" fn plan() -> u32 {
    with(0, |core| {
        frame::plan(core);
        core.frame.scene.written(DRAWABLE).count()
    })
}

/// The address of column `column` of table `table`.
#[no_mangle]
pub extern "C" fn table_column_ptr(table: u32, column: u32) -> u32 {
    with(0, |core| {
        scene::column_ptr(&mut core.scene, table, column) as u32
    })
}

/// The rows table `table` holds.
#[no_mangle]
pub extern "C" fn table_capacity(table: u32) -> u32 {
    with(0, |core| scene::capacity(&core.scene, table))
}

/// The address of table `table`'s log: its count, then its rows.
#[no_mangle]
pub extern "C" fn log_ptr(table: u32) -> u32 {
    with(0, |core| scene::log_ptr(&mut core.scene, table) as u32)
}

/// Up to `n` fresh handles of table `table` as `u32` at `out`. Returns how many.
///
/// # Safety
/// `out` is the address of `n` `u32` in this module's memory, on a 4-byte boundary.
#[no_mangle]
pub unsafe extern "C" fn table_alloc_batch(table: u32, n: u32, out: *mut u32) -> u32 {
    if out.is_null() || n == 0 {
        return 0;
    }
    let out = core::slice::from_raw_parts_mut(out, n as usize);
    with(0, |core| scene::alloc_batch(&mut core.scene, table, out))
}

/// The address of the frame arena (the room the handles above are written to), valid until the next `frame_begin`.
#[no_mangle]
pub extern "C" fn arena_ptr() -> u32 {
    with(0, |core| core.frame.arena.ptr() as u32)
}

/// The checksum of `rows` rows of the drawables' `world` from row `first`, as the proof's other module computes it.
#[no_mangle]
pub extern "C" fn world_checksum(first: u32, rows: u32) -> u32 {
    with(0, |core| {
        let reserved = scene::capacity(&core.scene, DRAWABLE);
        let base = scene::column_ptr(&mut core.scene, DRAWABLE, Drawable::world.index() as u32);
        if base.is_null() || first.checked_add(rows).is_none_or(|end| end > reserved) {
            return 0;
        }
        // SAFETY: the rows are inside the column, whose rows are 16 `f32` on a 64-byte boundary.
        let words = unsafe {
            core::slice::from_raw_parts(
                base.cast::<u32>().add(first as usize * 16),
                rows as usize * 16,
            )
        };
        let mut sum = 0u32;
        for &word in words {
            sum = (sum.rotate_left(5) ^ word).wrapping_mul(0x9E37_79B1);
        }
        sum
    })
}

/// What the core counted of refused rows (`Diagnostics.stale_writes`).
#[no_mangle]
pub extern "C" fn stale_writes() -> u32 {
    with(0, |core| scene::counts(&core.scene).stale_writes)
}
