//! `wire_columns!` through its public interface: the layout rule on hand-computed cases, a property test of the rule
//! over random table shapes (a small seeded generator, no dependency), and the accessor over a real block.

use std::alloc::{alloc_zeroed, dealloc, Layout};

use myco_wire::columns::{COLUMN_ALIGN, HIDDEN_DIRTY, HIDDEN_GEN, MAX_COLUMNS};
use myco_wire::{wire_columns, ColumnDesc, Heat, Scalar, TableDesc, Writer};

wire_columns! {
    /// A table of every kind of column.
    pub table Shapes: family(0x70, 1), id(3), rows(u32), align(16) {
        /// A byte.
        cold  a: u8 @ Ts;
        /// A 64-bit key.
        cold  b: u64 @ Core;
        /// A matrix on 64.
        dirty m: [f32; 16] @ Ts, loop(upload), group(TRANSFORM), align(64);
        /// A half.
        hot   c: u16 @ Both, loop(cull, batch), group(FLAGS);
        /// A double pair.
        cold  d: [f64; 2] @ Core;
        /// A signed byte.
        cold  e: i8 @ Ts;
    }
    dirty_groups { TRANSFORM, FLAGS }
}

#[test]
fn the_layout_rule_on_a_hand_computed_table() {
    // capacity 10: dirty 0..10; gen at 16..36; a at 48..58; b at 64..144; m at 192..832 (a multiple of 64);
    // c at 832..852; d at 864..1024; e at 1024..1034.
    let offsets: Vec<u64> = (0..Shapes::COLUMNS)
        .map(|i| Shapes::DESC.column_offset(i, 10))
        .collect();
    assert_eq!(offsets, [0, 16, 48, 64, 192, 832, 864, 1024]);
    assert_eq!(Shapes::block_bytes(10), 1034);
    assert_eq!(Shapes::DESC.block_align(), 64);
    assert_eq!(Shapes::COLUMNS, 8);
    // The indices are the declaration order after the two hidden columns.
    assert_eq!(Shapes::dirty.index(), 0);
    assert_eq!(Shapes::gen.index(), 1);
    assert_eq!(Shapes::a.index(), 2);
    assert_eq!(Shapes::e.index(), 7);
}

#[test]
fn a_column_describes_itself() {
    let d = &Shapes::DESC;
    assert_eq!((d.name, d.id, d.family, d.version), ("Shapes", 3, 0x70, 1));
    assert_eq!(d.groups, ["TRANSFORM", "FLAGS"]);
    let m = &d.columns[Shapes::m.index()];
    assert_eq!((m.name, m.scalar, m.lanes, m.stride()), ("m", Scalar::F32, 16, 64));
    assert_eq!((m.align, m.base_align()), (64, 64));
    assert_eq!((m.writer, m.heat, m.group), (Writer::Ts, Heat::Dirty, Some("TRANSFORM")));
    assert_eq!(m.loops, ["upload"]);
    let c = &d.columns[Shapes::c.index()];
    assert_eq!((c.writer, c.heat, c.loops), (Writer::Both, Heat::Hot, &["cull", "batch"][..]));
    assert_eq!(c.align, COLUMN_ALIGN);
    // The hidden columns come first, as the layout rule says.
    assert_eq!(d.columns[0].name, HIDDEN_DIRTY.name);
    assert_eq!(d.columns[1].name, HIDDEN_GEN.name);
    assert_eq!((d.columns[0].scalar, d.columns[1].scalar), (Scalar::U8, Scalar::U16));
}

/// A xorshift64* generator: the seeded randomness of the property tests.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

const SCALARS: [Scalar; 9] = [
    Scalar::U8,
    Scalar::I8,
    Scalar::U16,
    Scalar::I16,
    Scalar::U32,
    Scalar::I32,
    Scalar::F32,
    Scalar::U64,
    Scalar::F64,
];

/// A random table of up to the most columns a table may have.
fn random_table(rng: &mut Rng) -> TableDesc {
    let mut columns = vec![HIDDEN_DIRTY, HIDDEN_GEN];
    for _ in 0..rng.below(MAX_COLUMNS as u64 - 1) {
        let aligns = [16, 16, 16, 32, 64, 128, 256];
        columns.push(ColumnDesc {
            name: "c",
            doc: "",
            scalar: SCALARS[rng.below(9) as usize],
            lanes: [1, 1, 1, 2, 3, 4, 8, 16, 32][rng.below(9) as usize],
            align: aligns[rng.below(7) as usize],
            writer: Writer::Ts,
            heat: Heat::Cold,
            loops: &[],
            group: None,
        });
    }
    TableDesc {
        name: "Random",
        doc: "",
        family: 1,
        version: 1,
        id: 1,
        rows: Scalar::U32,
        align: [16, 64][rng.below(2) as usize],
        columns: Box::leak(columns.into_boxed_slice()),
        groups: &[],
    }
}

#[test]
fn the_layout_rule_holds_over_random_shapes() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for _ in 0..2000 {
        let table = random_table(&mut rng);
        let capacity = [0, 1, 2, 7, 100, 4096, 100_000, 4_194_304][rng.below(8) as usize];
        // A model of the rule, written differently: the next free byte, rounded up by arithmetic on u128.
        let mut free: u128 = 0;
        let mut previous_end = 0u64;
        for (i, column) in table.columns.iter().enumerate() {
            let align = column.align.max(16) as u128;
            let start = free.div_ceil(align) * align;
            let at = table.column_offset(i, capacity);
            assert_eq!(at as u128, start, "column {i} starts where the rule says");
            assert_eq!(at % column.align.max(16) as u64, 0, "column {i} is aligned");
            assert!(at >= previous_end, "column {i} does not overlap the one before");
            let size = capacity as u64 * (column.lanes * column.scalar.size()) as u64;
            assert_eq!(size, capacity as u64 * column.stride() as u64);
            previous_end = at + size;
            free = previous_end as u128;
        }
        assert_eq!(table.block_bytes(capacity), previous_end);
        assert_eq!(table.block_align() % 16, 0);
        assert!(table.block_align() >= table.align);
        for column in table.columns {
            assert_eq!(table.block_align() % column.base_align(), 0);
        }
    }
}

/// A block of `capacity` rows of `Shapes`, aligned as the table asks, freed on drop.
struct Block {
    ptr: *mut u8,
    layout: Layout,
}

impl Block {
    fn new(capacity: u32) -> Block {
        let layout = Layout::from_size_align(
            Shapes::block_bytes(capacity).max(1) as usize,
            Shapes::DESC.block_align() as usize,
        )
        .unwrap();
        // SAFETY: the layout has a non-zero size.
        let ptr = unsafe { alloc_zeroed(layout) };
        assert!(!ptr.is_null());
        Block { ptr, layout }
    }
}

impl Drop for Block {
    fn drop(&mut self) {
        // SAFETY: allocated by `new` with this layout.
        unsafe { dealloc(self.ptr, self.layout) };
    }
}

#[test]
fn the_accessor_addresses_equal_the_const_fn_and_never_overlap() {
    let mut rng = Rng(42);
    for _ in 0..200 {
        let capacity = rng.below(300) as u32;
        let block = Block::new(capacity);
        // SAFETY: the block is `block_bytes(capacity)` long and aligned to `block_align()`.
        let shapes = unsafe { Shapes::from_block(block.ptr, capacity) };
        assert_eq!(shapes.capacity(), capacity);
        let mut end_of_previous = 0usize;
        for i in 0..Shapes::COLUMNS {
            let at = shapes.ptr_at(i) as usize - block.ptr as usize;
            assert_eq!(at as u64, Shapes::DESC.column_offset(i, capacity));
            assert!(at >= end_of_previous);
            end_of_previous = at + capacity as usize * Shapes::DESC.columns[i].stride() as usize;
        }
        assert_eq!(end_of_previous as u64, Shapes::block_bytes(capacity));
    }
}

#[test]
fn values_written_through_one_column_never_show_in_another() {
    let capacity = 37u32;
    let block = Block::new(capacity);
    // SAFETY: as above.
    let t = unsafe { Shapes::from_block(block.ptr, capacity) };
    // SAFETY: each column is borrowed once; the columns do not overlap.
    unsafe {
        for (i, v) in t.column_mut(Shapes::dirty).iter_mut().enumerate() {
            *v = i as u8 | 0x80;
        }
        for (i, v) in t.column_mut(Shapes::gen).iter_mut().enumerate() {
            *v = 0xA000 + i as u16;
        }
        for (i, v) in t.column_mut(Shapes::b).iter_mut().enumerate() {
            *v = 0xDEAD_BEEF_0000_0000 + i as u64;
        }
        for (i, v) in t.column_mut(Shapes::m).iter_mut().enumerate() {
            for (lane, x) in v.iter_mut().enumerate() {
                *x = (i * 100 + lane) as f32;
            }
        }
        for (i, v) in t.column_mut(Shapes::d).iter_mut().enumerate() {
            *v = [i as f64 + 0.5, -(i as f64)];
        }
        for (i, v) in t.column_mut(Shapes::e).iter_mut().enumerate() {
            *v = -(i as i8);
        }
        for i in 0..capacity as usize {
            assert_eq!(t.column(Shapes::dirty)[i], i as u8 | 0x80);
            assert_eq!(t.column(Shapes::gen)[i], 0xA000 + i as u16);
            assert_eq!(t.column(Shapes::b)[i], 0xDEAD_BEEF_0000_0000 + i as u64);
            assert_eq!(t.column(Shapes::m)[i][15], (i * 100 + 15) as f32);
            assert_eq!(t.column(Shapes::d)[i], [i as f64 + 0.5, -(i as f64)]);
            assert_eq!(t.column(Shapes::e)[i], -(i as i8));
            // Untouched columns are still zero.
            assert_eq!(t.column(Shapes::a)[i], 0);
            assert_eq!(t.column(Shapes::c)[i], 0);
        }
        assert_eq!(t.column(Shapes::m).len(), capacity as usize);
    }
    // The matrix column starts on a multiple of 64 in the real address space too.
    assert_eq!(t.ptr_at(Shapes::m.index()) as usize % 64, 0);
}

#[test]
fn an_empty_table_has_no_rows_and_a_zero_capacity_accessor_is_safe() {
    let t = unsafe { Shapes::from_block(std::ptr::NonNull::<u8>::dangling().as_ptr(), 0) };
    // SAFETY: zero rows: nothing is read.
    unsafe {
        assert!(t.column(Shapes::b).is_empty());
        assert!(t.column_mut(Shapes::m).is_empty());
    }
    assert_eq!(Shapes::block_bytes(0), Shapes::DESC.column_offset(Shapes::COLUMNS - 1, 0));
}
