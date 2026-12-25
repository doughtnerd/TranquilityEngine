//! What a stage publishes of its own scratch (seam T3): a column of plain values the stage's state owns, named in the
//! stage's `<Stage>Out` so the stages after it read it without reaching the state.
//!
//! The rule every `Out` already follows for the scene's tables applies: a column is valid from the `plan` that
//! published it to the next `frame_begin`, whose reserves may move the block. Nothing here can check that, so reading
//! one is `unsafe` and the reader states it in a `SAFETY` comment.
//!
//! No heap object, hash or comparison per drawable: a column is one block, indexed by row (or by view and row, a
//! block of `rows` entries a view, view-major), and a bit set is `u32` words, bit `i % 32` of word `i / 32`.

use core::ptr;

/// A column of `len` values of `T` that a stage's state owns: the address and the count, and nothing else.
/// [`Published::EMPTY`] (the default) names no block and reads as an empty slice.
#[derive(Debug)]
pub struct Published<T> {
    at: *const T,
    len: u32,
}

impl<T> Clone for Published<T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<T> Copy for Published<T> {}

impl<T> Default for Published<T> {
    fn default() -> Self {
        Self::EMPTY
    }
}

impl<T> Published<T> {
    /// No column: what a stage publishes before its task fills it, and on a frame it skipped.
    pub const EMPTY: Self = Published {
        at: ptr::null(),
        len: 0,
    };

    /// Names `values`, which the publishing stage's state keeps until its next `reserve`. Entries past `u32::MAX`
    /// are not named.
    #[inline]
    pub fn of(values: &[T]) -> Self {
        Published {
            at: values.as_ptr(),
            len: u32::try_from(values.len()).unwrap_or(u32::MAX),
        }
    }

    /// How many values the column holds.
    #[inline]
    pub fn len(&self) -> u32 {
        self.len
    }

    /// The column holds nothing.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The values.
    ///
    /// # Safety
    ///
    /// Read between the `plan` that published the column and the next `frame_begin`, and not while the publishing
    /// stage's `run` writes it.
    #[inline]
    pub unsafe fn get(&self) -> &[T] {
        if self.at.is_null() {
            &[]
        } else {
            // SAFETY: the publishing stage named `len` values it keeps until its next reserve; the caller reads
            // before then.
            unsafe { core::slice::from_raw_parts(self.at, self.len as usize) }
        }
    }
}

/// Whether bit `index` is set in the bit set `words` (bit `index % 32` of word `index / 32`); false past its end.
#[inline]
pub fn bit(words: &[u32], index: u32) -> bool {
    words
        .get((index / 32) as usize)
        .is_some_and(|word| word & (1 << (index % 32)) != 0)
}

/// The `u32` words a bit set of `bits` bits takes.
#[inline]
pub const fn words_for(bits: u32) -> u32 {
    bits.div_ceil(32)
}
