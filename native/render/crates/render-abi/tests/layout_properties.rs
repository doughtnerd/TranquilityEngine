//! Properties of the layout rule over **every table and record of `FAMILY`** (ADR 0827 section 10.1, task B13): not
//! examples but statements that hold for each table at each capacity of a seeded range, including 0, 1, the
//! alignment boundaries and the largest capacity a block can have. `layout.rs` (task B1) holds the examples; the rule
//! itself is `myco_wire::columns` ("the layout rule", `api-and-models.md` sections 3.3 and 4.2).
//!
//! For a table at capacity `n`:
//!
//! 1. every column's offset is a multiple of `max(16, align)` and of its scalar's size, so a typed array over it is
//!    aligned, and its stride is `lanes x scalar size`;
//! 2. the first column is at 0, columns follow in declaration order with the smallest padding the alignment needs
//!    (no hidden gap), and so never overlap;
//! 3. every column ends inside the block, and the block ends where the last column does;
//! 4. the block's alignment is at least every column's, and every column's divides it;
//! 5. growing from `a` to `b` rows only adds: every column's offset and the block grow or stay (the rows of the old
//!    block fit the new column), and a copy of each column's old rows into the new block leaves the old rows' values
//!    in place, the new rows zero and the padding untouched.
//!
//! And for each record: its fields follow each other in declaration order from the 4-byte header, each aligned to its
//! own scalar, and its stride is the end of the last field rounded to the widest scalar (at least 4).

use std::alloc::{alloc_zeroed, dealloc, Layout};

use myco_wire::columns::{COLUMN_ALIGN, MAX_COLUMNS, MAX_GROUPS};
use myco_wire::record::{HEADER_BYTES, STRIDE_ALIGN};
use myco_wire::{TableDesc, TableKind};
use render_abi::FAMILY;

/// splitmix64: a seeded source that is the same on every machine.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

fn align_up(at: u64, to: u64) -> u64 {
    at.div_ceil(to) * to
}

/// The largest capacity whose block `desc` can hold in a `u32` address range (the scene refuses a larger one).
fn largest_capacity(desc: &TableDesc) -> u32 {
    let (mut lo, mut hi) = (0u32, u32::MAX);
    while lo < hi {
        let mid = lo + (hi - lo).div_ceil(2);
        if desc.block_bytes(mid) <= u64::from(u32::MAX) {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo
}

/// The capacities every table is held to: the boundaries of each alignment, a spread of round numbers, 160 seeded
/// ones, and the largest a block can have (and one past it, and `u32::MAX`, where only the arithmetic is checked).
fn capacities(desc: &TableDesc, rng: &mut Rng) -> Vec<u32> {
    let mut out = vec![
        0, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65,
    ];
    for shift in 7..=24 {
        let n = 1u32 << shift;
        out.extend([n - 1, n, n + 1]);
    }
    out.extend([1000, 1_000_003, 4_194_304]);
    for _ in 0..160 {
        // across the decades, so small capacities are as common as large ones
        let bits = 1 + rng.below(26) as u32;
        out.push(rng.below(1u64 << bits) as u32);
    }
    let largest = largest_capacity(desc);
    out.extend([
        largest.saturating_sub(1),
        largest,
        largest.saturating_add(1),
        u32::MAX,
    ]);
    out.sort_unstable();
    out.dedup();
    out
}

#[test]
fn the_family_has_tables_and_every_one_is_well_formed() {
    assert!(FAMILY.tables.len() >= 18, "revision 6 declares 18 tables");
    for desc in FAMILY.tables {
        assert!(
            (1..=MAX_COLUMNS).contains(&desc.columns.len()),
            "{}: {} columns",
            desc.name,
            desc.columns.len()
        );
        assert!(desc.groups.len() <= MAX_GROUPS, "{}", desc.name);
        for (i, column) in desc.columns.iter().enumerate() {
            assert_eq!(
                column.stride(),
                column.lanes * column.scalar.size(),
                "{}.{}",
                desc.name,
                column.name
            );
            assert!(column.lanes >= 1, "{}.{}", desc.name, column.name);
            // alignments are powers of two, so the larger always divides by the smaller
            assert!(
                column.align.is_power_of_two(),
                "{}.{}",
                desc.name,
                column.name
            );
            assert!(column.base_align() >= COLUMN_ALIGN);
            assert_eq!(column.base_align() % column.scalar.size(), 0);
            // a column's name is its table's own
            assert!(
                desc.columns[..i].iter().all(|c| c.name != column.name),
                "{}.{} twice",
                desc.name,
                column.name
            );
        }
        match desc.kind {
            TableKind::Row => {
                assert_eq!(desc.columns[0].name, "dirty", "{}", desc.name);
                assert_eq!(desc.columns[1].name, "gen", "{}", desc.name);
            }
            TableKind::List => {
                assert!(desc.groups.is_empty(), "{}", desc.name);
                assert!(
                    desc.columns.iter().all(|c| c.group.is_none()),
                    "{}",
                    desc.name
                );
            }
        }
    }
}

#[test]
fn every_column_is_aligned_packed_in_order_and_inside_its_block_at_every_capacity() {
    let mut rng = Rng(0x1ab5_1234);
    for desc in FAMILY.tables {
        let widest = desc.columns.iter().map(|c| c.base_align()).max().unwrap();
        // 4: the block's alignment is at least every column's, and every column's divides it
        assert!(
            u64::from(desc.block_align()) >= u64::from(widest),
            "{}",
            desc.name
        );
        for column in desc.columns {
            assert_eq!(desc.block_align() % column.base_align(), 0, "{}", desc.name);
        }
        for n in capacities(desc, &mut rng) {
            let at = |i: usize| desc.column_offset(i, n);
            let block = desc.block_bytes(n);
            // 2: the first column starts the block
            assert_eq!(at(0), 0, "{} at {n}", desc.name);
            for (i, column) in desc.columns.iter().enumerate() {
                let label = format!("{}.{} at {n}", desc.name, column.name);
                // 1: aligned for the typed array and for the column's own alignment
                assert_eq!(at(i) % u64::from(column.base_align()), 0, "{label}");
                assert_eq!(at(i) % u64::from(column.scalar.size()), 0, "{label}");
                let end = at(i) + u64::from(n) * u64::from(column.stride());
                // 3: inside the block
                assert!(end <= block, "{label}: ends at {end}, block {block}");
                // 2: the next column starts at the first aligned place at or after this one's end (no overlap, and
                // no gap that the alignment does not need)
                if let Some(next) = desc.columns.get(i + 1) {
                    assert_eq!(
                        at(i + 1),
                        align_up(end, u64::from(next.base_align())),
                        "{label}: the next column"
                    );
                    assert!(at(i + 1) >= end, "{label}: overlap");
                    assert!(
                        at(i + 1) - end < u64::from(next.base_align()),
                        "{label}: a gap the alignment does not need"
                    );
                } else {
                    // 3: the block ends where the last column does
                    assert_eq!(block, end, "{label}: the block's end");
                }
            }
            if n == 0 {
                assert_eq!(block, 0, "{}: an empty table holds no bytes", desc.name);
            }
        }
    }
}

#[test]
fn the_block_never_shrinks_and_every_column_only_moves_forward_as_the_capacity_grows() {
    let mut rng = Rng(0xfeed_f00d);
    for desc in FAMILY.tables {
        let sizes = capacities(desc, &mut rng);
        for pair in sizes.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            assert!(
                desc.block_bytes(a) <= desc.block_bytes(b),
                "{}: {a} to {b}",
                desc.name
            );
            for (i, column) in desc.columns.iter().enumerate() {
                let (from, to) = (desc.column_offset(i, a), desc.column_offset(i, b));
                assert!(from <= to, "{}.{}: {a} to {b}", desc.name, column.name);
                // the old rows fit the new column, which is where the grow copies them
                let old = u64::from(a) * u64::from(column.stride());
                let new = u64::from(b) * u64::from(column.stride());
                assert!(old <= new);
                assert!(
                    to + old <= desc.block_bytes(b),
                    "{}.{}",
                    desc.name,
                    column.name
                );
            }
        }
    }
}

/// A block of `bytes` zeroed bytes on `align`.
struct Block {
    ptr: *mut u8,
    layout: Layout,
}

impl Block {
    fn new(bytes: usize, align: usize) -> Block {
        let layout = Layout::from_size_align(bytes.max(1), align).unwrap();
        // SAFETY: the layout has a non-zero size.
        let ptr = unsafe { alloc_zeroed(layout) };
        assert!(!ptr.is_null());
        Block { ptr, layout }
    }

    fn bytes(&mut self, len: usize) -> &mut [u8] {
        // SAFETY: `len` is at most what the block was made with, and the block is not shared.
        unsafe { std::slice::from_raw_parts_mut(self.ptr, len) }
    }
}

impl Drop for Block {
    fn drop(&mut self) {
        // SAFETY: allocated with this layout.
        unsafe { dealloc(self.ptr, self.layout) };
    }
}

/// The value the byte `byte` of row `row` of column `column` holds in a table filled for `salt`: never zero, so a byte
/// that is zero in the grown block was not written.
fn pattern(salt: u64, column: usize, row: u32, byte: u32) -> u8 {
    let mut h = salt ^ (column as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    h ^= u64::from(row).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    h ^= u64::from(byte).wrapping_mul(0x94D0_49BB_1331_11EB);
    h = (h ^ (h >> 31)).wrapping_mul(0xD6E8_FEB8_6659_FD93);
    ((h >> 40) as u8) | 1
}

#[test]
fn growing_a_table_keeps_every_row_and_moves_nothing_it_should_not() {
    let mut rng = Rng(0xc0ff_ee11);
    for desc in FAMILY.tables {
        let align = desc.block_align() as usize;
        // a few (from, to) pairs, small enough to fill: 0 to something, across an alignment boundary, a big step
        let mut pairs = vec![
            (0u32, 1u32),
            (1, 2),
            (1, 16),
            (15, 16),
            (16, 17),
            (63, 64),
            (64, 65),
        ];
        for _ in 0..20 {
            let a = rng.below(300) as u32;
            pairs.push((a, a + 1 + rng.below(300) as u32));
        }
        for (a, b) in pairs {
            let (bytes_a, bytes_b) = (desc.block_bytes(a) as usize, desc.block_bytes(b) as usize);
            let mut old = Block::new(bytes_a, align);
            let mut new = Block::new(bytes_b, align);
            let salt = rng.next();
            // fill every row of every column of the old block, through the rule's offsets
            let old_bytes = old.bytes(bytes_a);
            for (i, column) in desc.columns.iter().enumerate() {
                let base = desc.column_offset(i, a) as usize;
                let stride = column.stride() as usize;
                for row in 0..a {
                    for byte in 0..stride as u32 {
                        old_bytes[base + row as usize * stride + byte as usize] =
                            pattern(salt, i, row, byte);
                    }
                }
            }
            // the padding between columns holds what it was made with
            let mut filled = vec![false; bytes_a];
            for (i, column) in desc.columns.iter().enumerate() {
                let base = desc.column_offset(i, a) as usize;
                filled[base..base + a as usize * column.stride() as usize].fill(true);
            }
            for (at, byte) in old_bytes.iter().enumerate() {
                assert!(
                    filled[at] || *byte == 0,
                    "{}: padding written at {at}",
                    desc.name
                );
            }
            // the grow: each column's rows to the new block's place for it (what `Store::grow` does)
            let new_bytes = new.bytes(bytes_b);
            for (i, column) in desc.columns.iter().enumerate() {
                let (from, to) = (
                    desc.column_offset(i, a) as usize,
                    desc.column_offset(i, b) as usize,
                );
                let len = a as usize * column.stride() as usize;
                new_bytes[to..to + len].copy_from_slice(&old_bytes[from..from + len]);
            }
            // every old row is where the new rule puts it, with its values; the rows added are zero
            let mut covered = vec![false; bytes_b];
            for (i, column) in desc.columns.iter().enumerate() {
                let base = desc.column_offset(i, b) as usize;
                let stride = column.stride() as usize;
                for row in 0..b {
                    for byte in 0..stride as u32 {
                        let got = new_bytes[base + row as usize * stride + byte as usize];
                        let want = if row < a {
                            pattern(salt, i, row, byte)
                        } else {
                            0
                        };
                        assert_eq!(
                            got, want,
                            "{}.{} row {row} byte {byte} growing {a} to {b}",
                            desc.name, column.name
                        );
                    }
                }
                covered[base..base + b as usize * stride].fill(true);
            }
            // and nothing outside a column was written
            for (at, byte) in new_bytes.iter().enumerate() {
                assert!(
                    covered[at] || *byte == 0,
                    "{}: byte {at} outside every column, growing {a} to {b}",
                    desc.name
                );
            }
        }
    }
}

#[test]
fn a_record_is_its_header_then_its_fields_in_order_each_aligned_to_its_scalar() {
    for record in FAMILY.records {
        let n = record.fields.len();
        assert_eq!(record.types.len(), n, "{}", record.name);
        assert_eq!(record.docs.len(), n, "{}", record.name);
        assert!(
            record.lanes.is_empty() || record.lanes.len() == n,
            "{}",
            record.name
        );
        // the sum the rule gives, worked out here from the types and lanes alone
        let mut at = HEADER_BYTES;
        let mut widest = STRIDE_ALIGN;
        for i in 0..n {
            let size = record.types[i].size();
            at = at.div_ceil(size) * size;
            assert_eq!(record.offset(i), at, "{}.{}", record.name, record.fields[i]);
            assert_eq!(
                record.offset(i) % size,
                0,
                "{}.{}",
                record.name,
                record.fields[i]
            );
            assert!(record.lanes(i) >= 1);
            at += size * record.lanes(i);
            widest = widest.max(size);
        }
        let stride = at.div_ceil(widest) * widest;
        assert_eq!(record.stride, stride, "{}: the record's size", record.name);
        assert_eq!(record.stride % STRIDE_ALIGN, 0, "{}", record.name);
        assert!(record.stride >= HEADER_BYTES, "{}", record.name);
        // a field's end is inside the record
        for i in 0..n {
            assert!(
                record.offset(i) + record.types[i].size() * record.lanes(i) <= record.stride,
                "{}.{}",
                record.name,
                record.fields[i]
            );
        }
        // the records' opcodes are unique, and carry the family
        assert_eq!(record.opcode >> 8, u16::from(FAMILY.id), "{}", record.name);
    }
    let mut opcodes: Vec<u16> = FAMILY.records.iter().map(|r| r.opcode).collect();
    opcodes.sort_unstable();
    opcodes.dedup();
    assert_eq!(opcodes.len(), FAMILY.records.len());
}
