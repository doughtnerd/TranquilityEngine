//! The skin palette arena (task B8) through the frame a host runs: `frame_begin` sizes it from
//! `Capacities.palette_joints` (never shrinking, keeping what the host wrote, new joints the identity, the header
//! naming the count), the host writes palettes at its address, and `plan` publishes exactly what was written, without
//! allocating. The page's copy and its equality with the animation module's output are `Palettes.test.ts`'s.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_core::skin::{self, FLOATS_PER_JOINT, HEADER_JOINTS, MOST_JOINTS};
use render_core::{frame, Capacities, Status};

thread_local! {
    /// Allocations and reallocations made by this thread.
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

const J: usize = FLOATS_PER_JOINT as usize;
const IDENTITY: [f32; J] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn joints(n: u32) -> Capacities {
    Capacities {
        palette_joints: n,
        ..Capacities::default()
    }
}

/// The arena as the host sees it at `skin_palette_ptr`: `n` joints from the address.
fn arena(core: &mut render_core::Core) -> &mut [f32] {
    let at = skin::arena_ptr(&mut core.skin);
    if at.is_null() {
        return &mut [];
    }
    // SAFETY: the header's first word is the joints the block holds; read before the next frame_begin.
    let held = unsafe { at.cast::<u32>().read() } as usize;
    unsafe { std::slice::from_raw_parts_mut(at, held * J) }
}

/// A palette of `n` joints whose floats are `seed`, `seed + 1`, … (as an animation module's matrices are distinct).
fn palette(seed: f32, n: usize) -> Vec<f32> {
    (0..n * J).map(|k| seed + k as f32 * 0.25).collect()
}

/// A small generator for the seeded cases (xorshift).
fn next(state: &mut u32) -> u32 {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    *state
}

#[test]
fn no_joint_asked_is_no_arena_and_no_palette() {
    let mut core = core();
    assert_eq!(begin(&mut core, &joints(0), 1), Status::Ok);
    assert!(skin::arena_ptr(&mut core.skin).is_null());
    frame::plan(&mut core);
    let out = core.frame.skin;
    assert_eq!((out.joints, out.copied_bytes), (0, 0));
    // SAFETY: after the plan that published it.
    assert!(unsafe { out.palette(HEADER_JOINTS, 1) }.is_empty());
}

#[test]
fn the_arena_holds_the_header_then_identity_joints_and_publishes_what_the_host_wrote() {
    let mut core = core();
    assert_eq!(begin(&mut core, &joints(9), 1), Status::Ok);
    {
        let a = arena(&mut core);
        assert_eq!(a.len(), 9 * J);
        assert_eq!(a[0].to_bits(), 9, "the header's first word is the count");
        assert!(a[1..J].iter().all(|&f| f == 0.0));
        for joint in 1..9 {
            assert_eq!(a[joint * J..(joint + 1) * J], IDENTITY, "joint {joint}");
        }
        // two palettes, at joints 1 (three joints) and 5 (four)
        a[J..4 * J].copy_from_slice(&palette(1.0, 3));
        a[5 * J..9 * J].copy_from_slice(&palette(100.0, 4));
    }
    frame::plan(&mut core);
    let out = core.frame.skin;
    assert_eq!(out.joints, 9);
    // SAFETY: after the plan that published it, before the next frame_begin.
    unsafe {
        assert_eq!(out.palette(1, 3), palette(1.0, 3).as_slice());
        assert_eq!(out.palette(5, 4), palette(100.0, 4).as_slice());
        assert_eq!(
            out.palette(4, 1),
            IDENTITY.as_slice(),
            "a joint nothing wrote"
        );
        assert!(out.palette(0, 1).is_empty(), "offset 0 is no palette");
        assert!(out.palette(6, 4).is_empty(), "past the arena");
    }
}

#[test]
fn growing_keeps_what_the_host_wrote_and_a_smaller_ask_never_shrinks_it() {
    // seeded: palettes written, the arena grown by a random amount, everything written still there
    for seed in [1u32, 7, 42, 1234, 99_991] {
        let mut state = seed;
        let mut core = core();
        let mut held = 1 + next(&mut state) % 32;
        assert_eq!(begin(&mut core, &joints(held), 1), Status::Ok);
        let mut written: Vec<(usize, Vec<f32>)> = Vec::new();
        for number in 2..12 {
            {
                let a = arena(&mut core);
                let first =
                    (HEADER_JOINTS + next(&mut state) % (held - HEADER_JOINTS).max(1)) as usize;
                if first < held as usize {
                    let n = 1 + next(&mut state) as usize % (held as usize - first);
                    let p = palette(number as f32 * 1000.0 + seed as f32, n);
                    a[first * J..(first + n) * J].copy_from_slice(&p);
                    written.retain(|(at, q)| at + q.len() / J <= first || *at >= first + n);
                    written.push((first, p));
                }
            }
            // half the frames ask for more, the others for fewer
            let ask = if next(&mut state) % 2 == 0 {
                held + next(&mut state) % 64
            } else {
                next(&mut state) % held
            };
            assert_eq!(begin(&mut core, &joints(ask), number), Status::Ok);
            held = held.max(ask);
            frame::plan(&mut core);
            let out = core.frame.skin;
            assert_eq!(out.joints, held, "seed {seed} frame {number}");
            assert_eq!(arena(&mut core)[0].to_bits(), held);
            for (at, p) in &written {
                // SAFETY: after the plan that published it.
                let got = unsafe { out.palette(*at as u32, (p.len() / J) as u32) };
                assert_eq!(
                    got,
                    p.as_slice(),
                    "seed {seed} frame {number} palette at {at}"
                );
            }
        }
    }
}

#[test]
fn a_reserve_past_the_address_space_is_refused_and_the_arena_kept() {
    let mut core = core();
    assert_eq!(begin(&mut core, &joints(4), 1), Status::Ok);
    arena(&mut core)[J..2 * J].copy_from_slice(&palette(5.0, 1));
    assert_eq!(
        skin::reserve(&mut core.skin, &joints(MOST_JOINTS + 1)),
        Status::MemoryRefused
    );
    let a = arena(&mut core);
    assert_eq!(a.len(), 4 * J);
    assert_eq!(a[J..2 * J], palette(5.0, 1)[..]);
}

#[test]
fn the_stage_allocates_nothing_in_plan() {
    let mut core = core();
    assert_eq!(begin(&mut core, &joints(256), 1), Status::Ok);
    for number in 2..6 {
        assert_eq!(begin(&mut core, &joints(256), number), Status::Ok);
        let a = arena(&mut core);
        a[J..65 * J].copy_from_slice(&palette(number as f32, 64));
        assert_eq!(
            allocations(|| {
                frame::plan(&mut core);
            }),
            0,
            "frame {number}"
        );
    }
}
