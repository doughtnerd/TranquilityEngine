//! One table's memory (ruling R38): a single block holding every column of the table for the rows reserved, laid out
//! by the layout rule of `myco-wire` (`TableDesc::column_offset`), which is the rule the host's views follow.
//!
//! The block is allocated here, grows only through [`Store::grow`], and never shrinks. Growing moves it: every
//! column's rows are copied to the new block and the rows added are zero. A refused grow keeps the old block as it
//! was (R42). Every address this gives out is derived from the block's own pointer, never from a reference, so the
//! host and the stages may write through an address while the scene holds the store.

use alloc::alloc::{alloc_zeroed, dealloc, Layout};
use core::ptr;

use render_abi::{Status, FAMILY};

/// The alignment of every block: the widest a column asks for (a matrix column, `api-and-models.md` section 4.2).
const BLOCK_ALIGN: usize = 64;

/// The most columns a table has (`myco-wire`'s own limit, which its macro checks).
pub const MAX_COLUMNS: usize = 32;

/// One table's block.
#[derive(Debug)]
pub struct Store {
    /// The table's index in [`FAMILY`]'s tables: its id minus one.
    table: usize,
    block: *mut u8,
    bytes: usize,
    rows: u32,
    /// Each column's first byte, from the start of the block, for `rows` rows.
    offsets: [u32; MAX_COLUMNS],
}

impl Store {
    /// The store of table `id`, with nothing reserved.
    pub const fn new(id: u32) -> Self {
        Store {
            table: id as usize - 1,
            block: ptr::null_mut(),
            bytes: 0,
            rows: 0,
            offsets: [0; MAX_COLUMNS],
        }
    }

    /// How many columns the table has, a row table's hidden ones included.
    #[inline]
    pub fn columns(&self) -> usize {
        FAMILY.tables[self.table].columns.len()
    }

    /// A row's bytes in column `column`.
    #[inline]
    pub fn stride(&self, column: usize) -> usize {
        FAMILY.tables[self.table].columns[column].stride() as usize
    }

    /// The rows reserved: how many each column holds.
    #[inline]
    pub fn rows(&self) -> u32 {
        self.rows
    }

    /// The bytes reserved.
    #[inline]
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// The block's first byte, or null while nothing is reserved.
    #[inline]
    pub fn block(&self) -> *mut u8 {
        self.block
    }

    /// The first byte of column `column`, or null for a column the table does not have and while nothing is
    /// reserved.
    #[inline]
    pub fn column(&self, column: usize) -> *mut u8 {
        if self.block.is_null() || column >= self.columns() {
            return ptr::null_mut();
        }
        // SAFETY: the offset is inside the block: `grow` computed it for this block's row count.
        unsafe { self.block.add(self.offsets[column] as usize) }
    }

    /// Column `column` as `rows()` values of `T`.
    ///
    /// # Safety
    /// `T` is the column's row type, and no other reference to the column is alive while the slice is used. The
    /// host writes columns only outside the calls into the core, so a slice made and dropped inside one call meets
    /// this.
    #[inline]
    pub unsafe fn slice<'a, T>(&self, column: usize) -> &'a mut [T] {
        let base = self.column(column);
        if base.is_null() {
            return &mut [];
        }
        debug_assert_eq!(core::mem::size_of::<T>(), self.stride(column));
        core::slice::from_raw_parts_mut(base.cast::<T>(), self.rows as usize)
    }

    /// Grows the block to hold at least `rows` rows. Never shrinks. Returns whether the block moved, or the refusal,
    /// after which nothing has changed.
    pub fn grow(&mut self, rows: u32) -> Result<bool, Status> {
        if rows <= self.rows {
            return Ok(false);
        }
        let desc = &FAMILY.tables[self.table];
        let Ok(bytes) = usize::try_from(desc.block_bytes(rows)) else {
            return Err(Status::MemoryRefused);
        };
        // the offsets are `u32`: a block the host could not address is refused like one the allocator has no room for
        if bytes > u32::MAX as usize {
            return Err(Status::MemoryRefused);
        }
        let Ok(layout) = Layout::from_size_align(bytes, BLOCK_ALIGN) else {
            return Err(Status::MemoryRefused);
        };
        debug_assert!(desc.block_align() as usize <= BLOCK_ALIGN);
        // SAFETY: `bytes` is not zero: `rows` is at least 1 and every table has a column.
        let block = unsafe { alloc_zeroed(layout) };
        if block.is_null() {
            return Err(Status::MemoryRefused);
        }
        let mut offsets = [0u32; MAX_COLUMNS];
        for (column, offset) in offsets.iter_mut().enumerate().take(desc.columns.len()) {
            *offset = desc.column_offset(column, rows) as u32;
            if !self.block.is_null() {
                // SAFETY: both ranges are inside their blocks (the layout rule, for each block's row count), and the
                // blocks are different allocations.
                unsafe {
                    ptr::copy_nonoverlapping(
                        self.block.add(self.offsets[column] as usize),
                        block.add(*offset as usize),
                        self.rows as usize * desc.columns[column].stride() as usize,
                    );
                }
            }
        }
        self.release();
        self.block = block;
        self.bytes = bytes;
        self.rows = rows;
        self.offsets = offsets;
        Ok(true)
    }

    /// Zeroes row `row` in every column but `keep`.
    pub fn clear_row(&mut self, row: u32, keep: usize) {
        if row >= self.rows {
            return;
        }
        for column in 0..self.columns() {
            if column == keep {
                continue;
            }
            let stride = self.stride(column);
            // SAFETY: the row is inside the column (`row < rows`), and nothing else holds the column in this call.
            unsafe {
                ptr::write_bytes(
                    self.block
                        .add(self.offsets[column] as usize + row as usize * stride),
                    0,
                    stride,
                );
            }
        }
    }

    fn release(&mut self) {
        if !self.block.is_null() {
            // SAFETY: the block was allocated in `grow` with this size and alignment.
            unsafe {
                dealloc(
                    self.block,
                    Layout::from_size_align_unchecked(self.bytes, BLOCK_ALIGN),
                );
            }
            self.block = ptr::null_mut();
        }
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        self.release();
    }
}

/// A table's log of written rows as the host writes it (R40; `api-and-models.md` section 3.1): a `u32` count, then
/// the rows. The count may pass the capacity: a writer that finds the log full still counts the row, and that is how
/// the core learns the log overflowed.
#[derive(Debug)]
pub struct Log {
    words: *mut u32,
    /// The rows the log holds; the block is one word more.
    capacity: u32,
}

impl Log {
    /// A log with nothing reserved.
    pub const fn new() -> Self {
        Log {
            words: ptr::null_mut(),
            capacity: 0,
        }
    }

    /// The log's first byte (its count), or null while nothing is reserved.
    #[inline]
    pub fn ptr(&self) -> *mut u8 {
        self.words.cast()
    }

    /// The rows the log holds.
    #[inline]
    pub fn capacity(&self) -> u32 {
        self.capacity
    }

    /// The bytes reserved.
    #[inline]
    pub fn bytes(&self) -> usize {
        if self.words.is_null() {
            0
        } else {
            4 * (self.capacity as usize + 1)
        }
    }

    fn layout(capacity: u32) -> Option<Layout> {
        Layout::from_size_align(4usize.checked_mul(capacity as usize + 1)?, 16).ok()
    }

    /// Makes the log hold at least `rows` rows, keeping what is in it. Never shrinks. Returns whether it moved, or
    /// the refusal, after which nothing has changed.
    pub fn grow(&mut self, rows: u32) -> Result<bool, Status> {
        if !self.words.is_null() && rows <= self.capacity {
            return Ok(false);
        }
        let Some(layout) = Self::layout(rows) else {
            return Err(Status::MemoryRefused);
        };
        // SAFETY: the layout is at least one word.
        let words = unsafe { alloc_zeroed(layout) }.cast::<u32>();
        if words.is_null() {
            return Err(Status::MemoryRefused);
        }
        if !self.words.is_null() {
            // SAFETY: the old block is `capacity + 1` words, the new one is larger, and they are different blocks.
            unsafe { ptr::copy_nonoverlapping(self.words, words, self.capacity as usize + 1) };
        }
        self.release();
        self.words = words;
        self.capacity = rows;
        Ok(true)
    }

    /// The count the host wrote: the rows written since the log was cleared, which is more than [`Self::capacity`]
    /// when the log overflowed.
    #[inline]
    pub fn count(&self) -> u32 {
        if self.words.is_null() {
            0
        } else {
            // SAFETY: the block has at least its count word.
            unsafe { self.words.read() }
        }
    }

    /// The rows in the log: the first `count()` of them, or the whole log when it overflowed.
    ///
    /// # Safety
    /// The host is not writing the log, which holds inside a call into the core.
    #[inline]
    pub unsafe fn rows<'a>(&self) -> &'a [u32] {
        if self.words.is_null() {
            return &[];
        }
        core::slice::from_raw_parts(self.words.add(1), self.count().min(self.capacity) as usize)
    }

    /// Empties the log.
    #[inline]
    pub fn clear(&mut self) {
        if !self.words.is_null() {
            // SAFETY: the block has at least its count word.
            unsafe { self.words.write(0) };
        }
    }

    fn release(&mut self) {
        if let (false, Some(layout)) = (self.words.is_null(), Self::layout(self.capacity)) {
            // SAFETY: the block was allocated in `grow` with this layout.
            unsafe { dealloc(self.words.cast(), layout) };
            self.words = ptr::null_mut();
        }
    }
}

impl Drop for Log {
    fn drop(&mut self) {
        self.release();
    }
}
