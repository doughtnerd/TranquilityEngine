//! How the frame arena grows (ADR 0827 section 10.1, task B13; `api-and-models.md` sections 2.2, 4.4 and 5.1,
//! `frame.rs`'s `FrameArena`). The arena is one block the host writes a frame's records into after `plan`, reserved by
//! `frame_begin` from `Capacities.arena_bytes` and by nothing else. Through the interface `render-wasm` uses
//! (`render_core::frame`, `Core::frame.arena.ptr()`), these hold:
//!
//! - **By what factor:** none. The block is whole 64-byte lines, `ceil(arena_bytes / 64)` of them, exactly: a frame
//!   that asks for a byte more than the lines it has grows it by one line, and a frame that asks for no more than it
//!   has allocates nothing. (The design's "(1 GiB desktop, 256 MiB Android)" are the host's `arena_bytes`, not a
//!   doubling of the core's.)
//! - **When:** only in `frame_begin`. `plan` and `execute` (classes A0 and A2) never grow it, and a frame asking for
//!   more is not granted it until the next `frame_begin`.
//! - **What a view taken before the growth sees:** the block may move, so the pointer is stale after any
//!   `frame_begin` that grew it; one taken before a frame that did not grow it, or whose growth was refused, is the
//!   block's address still, with what was written in it.
//! - **Refused at the memory limit:** `frame_begin` returns `Status::MemoryRefused`, the block is what it was (the
//!   same address, the same bytes, the same size), the frame is skipped and `plan` says so with
//!   `plan_flags::MEMORY_REFUSED` and counts nothing else. The next frame that fits is a frame.
//! - **A record larger than the block:** the block is fixed within a frame, so the host asks for the size of its
//!   largest frame; a record the block cannot hold is the host's to count (`feature/arena.ts`, `add` returns false).
//!   The core's part is that the next frame's `frame_begin` can grow the block to hold it.
//!
//! Nothing in the core resets the arena: its contents do not survive the next `frame_begin` (the host's writer starts
//! at the block's first byte each frame), and the core neither reads nor zeroes it.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::{frame, plan_flags, Capacities, Core, FrameSettings, PlanSummary, Status};
use render_null::NullDevice;

thread_local! {
    /// The largest allocation this thread is given; a larger one is refused.
    static LARGEST: Cell<usize> = const { Cell::new(usize::MAX) };
}

fn clock() -> u64 {
    0
}

/// The system allocator, refusing what the running test told it to.
struct Refusing;

fn refused(size: usize) -> bool {
    size > LARGEST.try_with(Cell::get).unwrap_or(usize::MAX)
}

// SAFETY: every call goes to the system allocator unchanged, or returns null, which is an allocator's way to refuse.
unsafe impl GlobalAlloc for Refusing {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if refused(new_size) {
            return std::ptr::null_mut();
        }
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Refusing = Refusing;

/// Runs `body` with every allocation of this thread above `bytes` refused.
fn refusing_above<T>(bytes: usize, body: impl FnOnce() -> T) -> T {
    LARGEST.with(|largest| largest.set(bytes));
    let out = body();
    LARGEST.with(|largest| largest.set(usize::MAX));
    out
}

fn arena_of(bytes: u32) -> Capacities {
    Capacities {
        arena_bytes: bytes,
        ..Capacities::default()
    }
}

fn settings(frame: u32) -> FrameSettings {
    FrameSettings {
        frame,
        ..FrameSettings::default()
    }
}

/// A core whose first frame has run, so the rings (made once, by the first `frame_begin`) are not in what a later
/// frame allocates. Returns the core and the number of the next frame.
fn warmed(bytes: u32) -> (Core, u32) {
    let mut core = Core::new(&[], clock).unwrap();
    assert_eq!(
        frame::frame_begin(&mut core, &arena_of(bytes), &settings(1)),
        Status::Ok
    );
    frame::plan(&mut core);
    (core, 2)
}

/// Whether a `frame_begin` for `bytes` of arena succeeds when the allocator gives nothing: whether the block already
/// holds them.
fn fits_without_allocating(core: &mut Core, bytes: u32, number: u32) -> bool {
    refusing_above(0, || {
        frame::frame_begin(core, &arena_of(bytes), &settings(number)) == Status::Ok
    })
}

/// The bytes written through `ptr`, as the host writes a frame's records.
fn write(ptr: *mut u8, bytes: usize, value: u8) {
    // SAFETY: the callers reserved at least `bytes` at `ptr` and nothing else reads the block in these tests.
    unsafe { std::slice::from_raw_parts_mut(ptr, bytes) }.fill(value);
}

fn read(ptr: *mut u8, bytes: usize) -> Vec<u8> {
    // SAFETY: as `write`.
    unsafe { std::slice::from_raw_parts(ptr, bytes) }.to_vec()
}

#[test]
fn the_block_is_whole_64_byte_lines_and_holds_what_was_asked_for_at_every_size() {
    let mut core = Core::new(&[], clock).unwrap();
    assert!(
        core.frame.arena.ptr().is_null(),
        "nothing is reserved before the first frame"
    );
    // sizes around each line boundary, ascending (the block never shrinks, so each is a growth or a keep)
    let sizes = [
        1u32,
        63,
        64,
        65,
        127,
        128,
        129,
        1000,
        4096,
        4097,
        65_536,
        65_537,
        1 << 20,
    ];
    for (i, &bytes) in sizes.iter().enumerate() {
        let number = i as u32 + 1;
        assert_eq!(
            frame::frame_begin(&mut core, &arena_of(bytes), &settings(number)),
            Status::Ok,
            "{bytes} bytes"
        );
        let ptr = core.frame.arena.ptr();
        assert!(!ptr.is_null(), "{bytes}");
        assert_eq!(ptr as usize % 64, 0, "{bytes}: starts on a line");
        // all of what was asked for is the host's to write, to the last byte
        write(ptr, bytes as usize, (number as u8) | 1);
        assert!(read(ptr, bytes as usize)
            .iter()
            .all(|&b| b == (number as u8) | 1));
        frame::plan(&mut core);
        // the lines it has: exactly the bytes asked for, rounded up to a line, and no more
        let lines = (bytes as usize).div_ceil(64);
        let held = lines * 64;
        assert!(
            fits_without_allocating(&mut core, held as u32, 1000 + number),
            "{bytes}: its lines"
        );
        assert!(
            !fits_without_allocating(&mut core, held as u32 + 1, 2000 + number),
            "{bytes}: a byte past its lines needs one more, so there was no spare room"
        );
        // that refused frame left the block alone
        assert_eq!(core.frame.arena.ptr(), ptr);
    }
}

#[test]
fn it_grows_in_frame_begin_only() {
    let (mut core, mut number) = warmed(4096);
    let ptr = core.frame.arena.ptr();
    write(ptr, 4096, 0x5A);

    // the host asks for more, and `plan` and `execute` (which allocate nothing) are not where it is given
    let bigger = arena_of(1 << 20);
    refusing_above(0, || {
        frame::plan(&mut core);
        frame::execute(&mut core, &mut NullDevice::new());
    });
    assert_eq!(
        core.frame.arena.ptr(),
        ptr,
        "plan and execute left the block"
    );
    assert_eq!(read(ptr, 4096), vec![0x5A; 4096]);
    // not even the lines it holds more of: the block is what the last `frame_begin` made it
    assert!(!fits_without_allocating(&mut core, 4097, number));
    number += 1;

    // the next frame_begin that asks for it grows the block to what was asked
    assert_eq!(
        frame::frame_begin(&mut core, &bigger, &settings(number)),
        Status::Ok
    );
    let grown = core.frame.arena.ptr();
    assert_eq!(grown as usize % 64, 0);
    write(grown, 1 << 20, 0xC3);
    assert!(read(grown, 1 << 20).iter().all(|&b| b == 0xC3));
}

#[test]
fn a_frame_that_asks_for_less_or_the_same_keeps_the_block_where_it_is() {
    let (mut core, mut number) = warmed(8192);
    let ptr = core.frame.arena.ptr();
    write(ptr, 8192, 0x11);
    for bytes in [8192u32, 8000, 4096, 64, 1, 0, 8192, 8193 - 1] {
        // with every allocation refused: a frame that fits needs none
        assert!(fits_without_allocating(&mut core, bytes, number), "{bytes}");
        number += 1;
        assert_eq!(
            core.frame.arena.ptr(),
            ptr,
            "{bytes}: the same block, never shrunk"
        );
        // `plan` and `execute` do not touch what the host wrote
        refusing_above(0, || {
            frame::plan(&mut core);
            frame::execute(&mut core, &mut NullDevice::new());
        });
        assert_eq!(
            read(ptr, 8192),
            vec![0x11; 8192],
            "{bytes}: the host's bytes"
        );
    }
}

#[test]
fn a_growth_the_host_refuses_leaves_the_block_it_had_and_the_frame_is_skipped_and_counted() {
    let (mut core, mut number) = warmed(4096);
    // at the limit exactly: the block of that many lines is given; one line more is not
    let limit = 64 * 1024;
    assert_eq!(
        refusing_above(limit, || frame::frame_begin(
            &mut core,
            &arena_of(limit as u32),
            &settings(number)
        )),
        Status::Ok,
        "a block of exactly the limit"
    );
    number += 1;
    let at_limit = core.frame.arena.ptr();
    write(at_limit, limit, 0x77);

    let refused = refusing_above(limit, || {
        frame::frame_begin(&mut core, &arena_of(limit as u32 + 1), &settings(number))
    });
    assert_eq!(refused, Status::MemoryRefused);
    // the block is what it was: the same address, the same bytes
    assert_eq!(
        core.frame.arena.ptr(),
        at_limit,
        "the pointer the host took before the refused growth is good"
    );
    assert_eq!(read(at_limit, limit), vec![0x77; limit]);

    // the frame is skipped and says why, once and again
    let summary = *frame::plan(&mut core);
    assert_eq!(
        summary,
        PlanSummary {
            frame: number,
            flags: plan_flags::MEMORY_REFUSED,
            ..PlanSummary::default()
        }
    );
    assert_eq!(*frame::plan(&mut core), summary);
    // and the latched capacities are the ones asked for, so the host's next frame is judged on its own
    assert_eq!(core.frame.capacities.arena_bytes, limit as u32 + 1);

    // a frame that fits is a frame again, and the refusal is not remembered
    number += 1;
    assert_eq!(
        refusing_above(limit, || frame::frame_begin(
            &mut core,
            &arena_of(limit as u32),
            &settings(number)
        )),
        Status::Ok
    );
    let summary = *frame::plan(&mut core);
    assert_eq!(summary.frame, number);
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    assert_eq!(core.frame.arena.ptr(), at_limit);

    // once the memory is there, the growth that was refused is given
    number += 1;
    assert_eq!(
        frame::frame_begin(&mut core, &arena_of(limit as u32 + 1), &settings(number)),
        Status::Ok
    );
    write(core.frame.arena.ptr(), limit + 1, 0x01);
}

#[test]
fn a_refusal_in_a_frame_after_a_growth_that_moved_the_block_keeps_the_new_block() {
    // grow, write, then be refused for more: the block the growth made is the one that stays
    let (mut core, mut number) = warmed(1024);
    assert_eq!(
        frame::frame_begin(&mut core, &arena_of(32 * 1024), &settings(number)),
        Status::Ok
    );
    number += 1;
    let moved = core.frame.arena.ptr();
    write(moved, 32 * 1024, 0x42);
    let status = refusing_above(32 * 1024, || {
        frame::frame_begin(&mut core, &arena_of(1 << 22), &settings(number))
    });
    assert_eq!(status, Status::MemoryRefused);
    assert_eq!(core.frame.arena.ptr(), moved);
    assert_eq!(read(moved, 32 * 1024), vec![0x42; 32 * 1024]);
}

#[test]
fn the_arena_asks_for_nothing_the_frame_does_not_need() {
    // an arena of 0 reserves no block, and a core that never asked for one has none
    let mut core = Core::new(&[], clock).unwrap();
    assert_eq!(
        frame::frame_begin(&mut core, &arena_of(0), &settings(1)),
        Status::Ok
    );
    assert!(core.frame.arena.ptr().is_null());
    frame::plan(&mut core);
    assert_eq!(
        frame::frame_begin(&mut core, &arena_of(1), &settings(2)),
        Status::Ok
    );
    assert!(!core.frame.arena.ptr().is_null());
}
