//! Growing a table of the scene, through the interface the host uses (ADR 0827 section 10.1, task B13;
//! `api-and-models.md` sections 3.1, 4.2 and 4.4): `scene_reserve` (`scene::reserve_rows`), `table_column_ptr`
//! (`scene::column_ptr`) and `table_capacity` (`scene::capacity`), for **every table of the family**, 18 at revision 6.
//!
//! - Every column's address is the first column's plus the layout rule's offset for the capacity the core reports, and
//!   is aligned to its column.
//! - Growing from `a` rows to `b` keeps every byte of every column's `a` rows, at the place the rule puts the column
//!   for `b`; the rows added are zero; nothing outside the columns is written (the padding stays zero).
//! - A request for no more than the table has changes nothing (the same addresses) and allocates nothing.
//! - A growth the allocator refuses returns `Status::MemoryRefused` and leaves the table whole: the same addresses,
//!   the same bytes, the same capacity. So does a block the host could not address (more than `u32::MAX` bytes), which
//!   is refused without asking the allocator.
//! - A table is never shrunk, and a request of 0 rows does nothing.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_abi::{Status, FAMILY};
use render_core::scene::{self, SceneState};

thread_local! {
    /// The largest allocation this thread is given; a larger one is refused.
    static LARGEST: Cell<usize> = const { Cell::new(usize::MAX) };
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Refusing;

fn refused(size: usize) -> bool {
    size > LARGEST.try_with(Cell::get).unwrap_or(usize::MAX)
}

fn count() {
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
}

// SAFETY: every call goes to the system allocator unchanged, or returns null, which is an allocator's way to refuse.
unsafe impl GlobalAlloc for Refusing {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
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

fn refusing_above<T>(bytes: usize, body: impl FnOnce() -> T) -> T {
    LARGEST.with(|largest| largest.set(bytes));
    let out = body();
    LARGEST.with(|largest| largest.set(usize::MAX));
    out
}

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

/// splitmix64.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

/// What a table holds, as the host sees it: each column's address and the rows.
fn columns_of(state: &mut SceneState, id: u32, columns: usize) -> (Vec<*mut u8>, u32) {
    let ptrs = (0..columns)
        .map(|c| scene::column_ptr(state, id, c as u32))
        .collect();
    (ptrs, scene::capacity(state, id))
}

/// Every byte of every column, copied out.
fn snapshot(state: &mut SceneState, id: u32) -> Vec<Vec<u8>> {
    let desc = FAMILY.tables.iter().find(|t| t.id == id).unwrap();
    let (ptrs, rows) = columns_of(state, id, desc.columns.len());
    desc.columns
        .iter()
        .zip(ptrs)
        .map(|(column, ptr)| {
            if ptr.is_null() {
                return Vec::new();
            }
            // SAFETY: the column holds `rows` rows of `stride` bytes at `ptr`, and nothing writes it meanwhile.
            unsafe { std::slice::from_raw_parts(ptr, rows as usize * column.stride() as usize) }
                .to_vec()
        })
        .collect()
}

#[test]
fn every_table_grows_by_the_layout_rule_keeping_its_rows() {
    let mut rng = Rng(0x7ab1e);
    let mut state = SceneState::default();
    for desc in FAMILY.tables {
        let id = desc.id;
        let n = desc.columns.len();
        assert_eq!(
            scene::capacity(&state, id),
            0,
            "{}: before any reserve",
            desc.name
        );
        assert!(
            scene::column_ptr(&mut state, id, 0).is_null(),
            "{}",
            desc.name
        );

        let mut rows = 0u32;
        for step in 0..6 {
            let want = rows + 1 + (rng.next() % 200) as u32;
            let before = snapshot(&mut state, id);
            let old_rows = scene::capacity(&state, id);
            assert_eq!(
                scene::reserve_rows(&mut state, id, want),
                Status::Ok,
                "{} to {want}",
                desc.name
            );
            let got = scene::capacity(&state, id);
            assert!(got >= want, "{}: asked for {want}, has {got}", desc.name);
            assert_eq!(
                got, want,
                "{}: exact, the table grows to what was asked",
                desc.name
            );
            // where the rule puts each column, from the first
            let (ptrs, _) = columns_of(&mut state, id, n);
            let first = ptrs[0] as usize;
            assert_eq!(first % desc.block_align() as usize, 0, "{}", desc.name);
            for (c, column) in desc.columns.iter().enumerate() {
                let label = format!("{}.{} at {got} rows, step {step}", desc.name, column.name);
                assert_eq!(
                    ptrs[c] as usize - first,
                    desc.column_offset(c, got) as usize,
                    "{label}"
                );
                assert_eq!(
                    ptrs[c] as usize % column.base_align() as usize,
                    0,
                    "{label}"
                );
            }
            assert!(
                scene::column_ptr(&mut state, id, n as u32).is_null(),
                "{}: no column past the last",
                desc.name
            );

            // the old rows are where they were, the new rows zero
            let after = snapshot(&mut state, id);
            for (c, column) in desc.columns.iter().enumerate() {
                let old = &before[c];
                assert_eq!(old.len(), old_rows as usize * column.stride() as usize);
                assert_eq!(
                    &after[c][..old.len()],
                    &old[..],
                    "{}.{}: the old rows",
                    desc.name,
                    column.name
                );
                assert!(
                    after[c][old.len()..].iter().all(|&b| b == 0),
                    "{}.{}: the rows added are zero",
                    desc.name,
                    column.name
                );
            }
            // the padding between the columns is untouched: write every column whole, then the bytes outside the
            // columns, read through the block, are the zero they were made with
            let block_bytes = desc.block_bytes(got) as usize;
            // SAFETY: the block is `block_bytes` long from its first column, and nothing else touches it here.
            let block = unsafe { std::slice::from_raw_parts_mut(ptrs[0], block_bytes) };
            let mut inside = vec![false; block_bytes];
            for (c, column) in desc.columns.iter().enumerate() {
                let at = ptrs[c] as usize - first;
                let len = got as usize * column.stride() as usize;
                inside[at..at + len].fill(true);
            }
            for (i, byte) in block.iter().enumerate() {
                assert!(
                    inside[i] || *byte == 0,
                    "{}: byte {i} outside every column",
                    desc.name
                );
            }
            // fill with a pattern the next growth must carry across
            for (c, column) in desc.columns.iter().enumerate() {
                let at = ptrs[c] as usize - first;
                let len = got as usize * column.stride() as usize;
                for (i, byte) in block[at..at + len].iter_mut().enumerate() {
                    *byte = ((i as u64)
                        .wrapping_mul(31)
                        .wrapping_add(c as u64 * 7 + step) as u8)
                        | 1;
                }
            }
            rows = got;
        }
    }
}

#[test]
fn a_request_for_no_more_changes_nothing_and_allocates_nothing() {
    let mut state = SceneState::default();
    for desc in FAMILY.tables {
        let id = desc.id;
        assert_eq!(scene::reserve_rows(&mut state, id, 100), Status::Ok);
        let n = desc.columns.len();
        let (ptrs, rows) = columns_of(&mut state, id, n);
        let bytes = snapshot(&mut state, id);
        for ask in [0u32, 1, 50, 99, 100] {
            let mut status = Status::BadArgument;
            let made = allocations(|| status = scene::reserve_rows(&mut state, id, ask));
            assert_eq!(status, Status::Ok, "{} asking {ask}", desc.name);
            assert_eq!(made, 0, "{} asking {ask}: allocated", desc.name);
            assert_eq!(
                columns_of(&mut state, id, n),
                (ptrs.clone(), rows),
                "{} asking {ask}",
                desc.name
            );
            assert_eq!(snapshot(&mut state, id), bytes, "{}", desc.name);
        }
    }
}

#[test]
fn a_growth_the_allocator_refuses_leaves_the_table_whole() {
    let mut state = SceneState::default();
    for desc in FAMILY.tables {
        let id = desc.id;
        let n = desc.columns.len();
        assert_eq!(scene::reserve_rows(&mut state, id, 64), Status::Ok);
        // fill it so a lost byte shows
        let (ptrs, rows) = columns_of(&mut state, id, n);
        for (c, column) in desc.columns.iter().enumerate() {
            // SAFETY: the column holds `rows` rows at its address.
            let bytes = unsafe {
                std::slice::from_raw_parts_mut(ptrs[c], rows as usize * column.stride() as usize)
            };
            for (i, byte) in bytes.iter_mut().enumerate() {
                *byte = (i as u8).wrapping_add(c as u8) | 1;
            }
        }
        let before = snapshot(&mut state, id);
        // more rows than the allocator will give a block for: the block of 64 rows fits, a block of 4,096 does not
        let limit = desc.block_bytes(64) as usize + 1;
        let status = refusing_above(limit, || scene::reserve_rows(&mut state, id, 4096));
        assert_eq!(status, Status::MemoryRefused, "{}", desc.name);
        assert_eq!(
            columns_of(&mut state, id, n),
            (ptrs.clone(), rows),
            "{}: the same block",
            desc.name
        );
        assert_eq!(
            snapshot(&mut state, id),
            before,
            "{}: the same bytes",
            desc.name
        );
        // and when the memory is there, the same request is granted, with the rows kept
        assert_eq!(
            scene::reserve_rows(&mut state, id, 4096),
            Status::Ok,
            "{}",
            desc.name
        );
        let after = snapshot(&mut state, id);
        for (c, column) in desc.columns.iter().enumerate() {
            assert_eq!(
                &after[c][..before[c].len()],
                &before[c][..],
                "{}.{}",
                desc.name,
                column.name
            );
        }
    }
}

#[test]
fn a_block_the_host_could_not_address_is_refused_before_the_allocator_is_asked() {
    let mut state = SceneState::default();
    for desc in FAMILY.tables {
        let id = desc.id;
        // one row more than a 32-bit address range holds, for this table
        let (mut lo, mut hi) = (1u32, u32::MAX);
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if desc.block_bytes(mid) > u64::from(u32::MAX) {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        assert!(desc.block_bytes(lo) > u64::from(u32::MAX), "{}", desc.name);
        let mut status = Status::Ok;
        let made = allocations(|| status = scene::reserve_rows(&mut state, id, lo));
        assert_eq!(status, Status::MemoryRefused, "{} at {lo} rows", desc.name);
        assert_eq!(made, 0, "{}: the allocator was asked", desc.name);
        assert_eq!(scene::capacity(&state, id), 0, "{}", desc.name);
        assert!(
            scene::column_ptr(&mut state, id, 0).is_null(),
            "{}",
            desc.name
        );
    }
    // a table that does not exist is refused as a bad argument
    assert_eq!(scene::reserve_rows(&mut state, 0, 10), Status::BadArgument);
    // (31 tables since layout revision 11)
    assert_eq!(scene::reserve_rows(&mut state, 32, 10), Status::BadArgument);
}
