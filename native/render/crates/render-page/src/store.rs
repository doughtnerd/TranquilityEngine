//! The page-side store: the four tables view planning and the queries read (drawable 1, mesh 3, submesh 4, view 7),
//! each one block holding every column for the rows reserved, **laid out by `myco-wire`'s rule**
//! (`TableDesc::column_offset`), the rule the core's own store (`render-core`'s `scene::storage`) and the host's
//! typed-array views follow. So the page's writers address these columns exactly as they address the core's.
//!
//! A block grows only through [`Tables::reserve`] and never shrinks. Growing moves it: every column's rows are copied
//! to the new block and the rows added are zero. A refused grow keeps the old block as it was. Every address given out
//! is derived from the block's own pointer, so the host may write through it while the store holds the block.
//!
//! The other tables of the family are the worker's (culling, batching, passes, lists): the page has no rows of them,
//! and [`Tables::column_ptr`] and [`Tables::capacity`] answer 0 for them, as the core does for a table that does not
//! exist.

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ptr;

use render_abi::{Drawable, Mesh, Status, Submesh, View};

/// The alignment of every block: the widest a column asks for (a matrix column).
const BLOCK_ALIGN: usize = 64;

/// The most columns a table has (`myco-wire`'s own limit).
const MAX_COLUMNS: usize = 32;

/// The numbers of one table's layout, made at compile time: a descriptor read at run time would keep every column's
/// name and documentation in the module (`render-core`'s `scene::storage` keeps numbers for the same reason).
#[derive(Clone, Copy, Debug)]
struct TableLayout {
    id: u32,
    columns: u8,
    strides: [u16; MAX_COLUMNS],
    aligns: [u8; MAX_COLUMNS],
}

impl TableLayout {
    const fn of(desc: &myco_wire::TableDesc) -> Self {
        assert!(desc.columns.len() <= MAX_COLUMNS);
        assert!(desc.block_align() as usize <= BLOCK_ALIGN);
        let mut layout = TableLayout {
            id: desc.id,
            columns: desc.columns.len() as u8,
            strides: [0; MAX_COLUMNS],
            aligns: [1; MAX_COLUMNS],
        };
        let mut c = 0;
        while c < desc.columns.len() {
            assert!(desc.columns[c].stride() <= u16::MAX as u32);
            assert!(desc.columns[c].base_align() <= u8::MAX as u32);
            layout.strides[c] = desc.columns[c].stride() as u16;
            layout.aligns[c] = desc.columns[c].base_align() as u8;
            c += 1;
        }
        layout
    }

    /// Where column `column` starts, in bytes from the block's start, for `rows` rows: the layout rule.
    const fn offset(&self, column: usize, rows: u32) -> u64 {
        let mut at = 0u64;
        let mut i = 0;
        while i <= column {
            at = at.div_ceil(self.aligns[i] as u64) * self.aligns[i] as u64;
            if i == column {
                break;
            }
            at += rows as u64 * self.strides[i] as u64;
            i += 1;
        }
        at
    }

    /// The block's bytes for `rows` rows.
    const fn bytes(&self, rows: u32) -> u64 {
        if self.columns == 0 {
            return 0;
        }
        let last = self.columns as usize - 1;
        self.offset(last, rows) + rows as u64 * self.strides[last] as u64
    }
}

/// The page's tables, in this order: drawable, mesh, submesh, view.
const LAYOUTS: [TableLayout; 4] = [
    TableLayout::of(&Drawable::DESC),
    TableLayout::of(&Mesh::DESC),
    TableLayout::of(&Submesh::DESC),
    TableLayout::of(&View::DESC),
];

// The numbers follow the layout rule: the descriptors' own offsets, checked when this compiles.
const _: () = {
    let descs = [&Drawable::DESC, &Mesh::DESC, &Submesh::DESC, &View::DESC];
    let rows = [1u32, 7, 1000, 4_194_304];
    let mut t = 0;
    while t < descs.len() {
        let mut r = 0;
        while r < rows.len() {
            let mut c = 0;
            while c < descs[t].columns.len() {
                assert!(LAYOUTS[t].offset(c, rows[r]) == descs[t].column_offset(c, rows[r]));
                c += 1;
            }
            assert!(LAYOUTS[t].bytes(rows[r]) == descs[t].block_bytes(rows[r]));
            r += 1;
        }
        t += 1;
    }
};

/// The index in [`LAYOUTS`] of table `id`, or `None` for a table the page does not hold.
const fn slot_of(id: u32) -> Option<usize> {
    let mut t = 0;
    while t < LAYOUTS.len() {
        if LAYOUTS[t].id == id {
            return Some(t);
        }
        t += 1;
    }
    None
}

/// One table's block.
#[derive(Debug)]
struct Block {
    at: *mut u8,
    bytes: usize,
    rows: u32,
}

impl Block {
    const EMPTY: Block = Block {
        at: ptr::null_mut(),
        bytes: 0,
        rows: 0,
    };
}

/// The page's four tables. See the module's documentation.
#[derive(Debug)]
pub struct Tables {
    blocks: [Block; 4],
}

impl Default for Tables {
    fn default() -> Self {
        Tables {
            blocks: [Block::EMPTY, Block::EMPTY, Block::EMPTY, Block::EMPTY],
        }
    }
}

impl Tables {
    /// Grows table `id` to at least `rows` rows (row 0, the null handle's, among them). [`Status::BadArgument`] for a
    /// table the page does not hold; [`Status::MemoryRefused`] when the block could not be made (the old one kept).
    pub fn reserve(&mut self, id: u32, rows: u32) -> Status {
        let Some(t) = slot_of(id) else {
            return Status::BadArgument;
        };
        let (layout, block) = (&LAYOUTS[t], &mut self.blocks[t]);
        if rows <= block.rows {
            return Status::Ok;
        }
        let Ok(bytes) = usize::try_from(layout.bytes(rows)) else {
            return Status::MemoryRefused;
        };
        let Ok(shape) = Layout::from_size_align(bytes.max(1), BLOCK_ALIGN) else {
            return Status::MemoryRefused;
        };
        // SAFETY: the layout has a non-zero size.
        let at = unsafe { alloc_zeroed(shape) };
        if at.is_null() {
            return Status::MemoryRefused;
        }
        if !block.at.is_null() {
            for c in 0..layout.columns as usize {
                let (from, to) = (layout.offset(c, block.rows), layout.offset(c, rows));
                let len = block.rows as usize * layout.strides[c] as usize;
                // SAFETY: both ranges are column `c` inside their blocks (the layout rule), and the blocks are apart.
                unsafe {
                    ptr::copy_nonoverlapping(block.at.add(from as usize), at.add(to as usize), len)
                };
            }
            // SAFETY: allocated by this function with this size and alignment.
            unsafe {
                dealloc(
                    block.at,
                    Layout::from_size_align_unchecked(block.bytes.max(1), BLOCK_ALIGN),
                )
            };
        }
        *block = Block { at, bytes, rows };
        Status::Ok
    }

    /// The rows reserved for table `id` (how many rows each of its column addresses holds); 0 for a table the page
    /// does not hold.
    pub fn capacity(&self, id: u32) -> u32 {
        slot_of(id).map_or(0, |t| self.blocks[t].rows)
    }

    /// Column `column` of table `id`'s first byte; null for a column or table that does not exist, or before the table
    /// has rows.
    pub fn column_ptr(&self, id: u32, column: u32) -> *mut u8 {
        let Some(t) = slot_of(id) else {
            return ptr::null_mut();
        };
        let (layout, block) = (&LAYOUTS[t], &self.blocks[t]);
        if block.at.is_null() || column >= u32::from(layout.columns) {
            return ptr::null_mut();
        }
        // SAFETY: the offset of a column of the block lies inside it (the layout rule).
        unsafe {
            block
                .at
                .add(layout.offset(column as usize, block.rows) as usize)
        }
    }

    /// Column `column` of table `id` as a slice of its rows (empty before the table has any).
    ///
    /// The slice is made from the block's pointer: the host writes the columns between calls, never during one, and
    /// nothing here writes them, so a shared slice that lives for one call reads what the host wrote.
    pub fn column<T>(&self, id: u32, column: usize) -> &[T] {
        let at = self.column_ptr(id, column as u32);
        if at.is_null() {
            return &[];
        }
        // SAFETY: the column holds `capacity` rows of its row type from an address on the column's alignment, which
        // is at least `T`'s for the columns the callers name (checked in debug builds).
        debug_assert!(at.cast::<T>().is_aligned());
        unsafe { std::slice::from_raw_parts(at.cast::<T>(), self.capacity(id) as usize) }
    }

    /// The view table's accessor over its columns (what `render_plan::views` writes through).
    pub fn views(&self) -> View {
        let id = View::DESC.id;
        let mut bases = [ptr::null_mut::<u8>(); View::COLUMNS];
        for (c, base) in bases.iter_mut().enumerate() {
            *base = self.column_ptr(id, c as u32);
        }
        // SAFETY: each address is the view table's column, holding `capacity` rows.
        unsafe { View::from_bases(bases, self.capacity(id)) }
    }
}

impl Drop for Tables {
    fn drop(&mut self) {
        for block in &mut self.blocks {
            if !block.at.is_null() {
                // SAFETY: allocated by `reserve` with this size and alignment.
                unsafe {
                    dealloc(
                        block.at,
                        Layout::from_size_align_unchecked(block.bytes.max(1), BLOCK_ALIGN),
                    )
                };
                *block = Block::EMPTY;
            }
        }
    }
}
