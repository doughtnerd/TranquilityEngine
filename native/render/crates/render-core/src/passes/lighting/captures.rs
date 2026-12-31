//! The buffer `captures` (`graph::names::CAPTURES`) and its part of the row: the records of reflection probes, planar
//! probes, probe volumes and cookies, all of them small, few and read by the same pixels, in one binding.
//!
//! **This module is the buffer's one maker.** A module that has records of a kind keeps them itself, as the words its
//! WGSL reads, and gives them a frame as that kind's [`Records`] (`super::Given`; `passes/mod.rs`). This puts the kinds one
//! after another in the order of [`super::Given::captures`], says in the row how many there are of each and where the
//! first begins, and writes what changed: a steady frame writes nothing. No kind knows of another.
//!
//! **A record is whole `vec4u`s,** as many as its kind says, and `capture_first` is counted in them: record `n` of the
//! cookies begins at `captures[lighting.capture_first.w + n * COOKIE_RECORD]`. A kind given no records has a count of 0
//! and, where it has a flag, a clear one, so its WGSL reads nothing. A view's own records (its fog volumes: `super::fog`)
//! stand behind them all ([`Captures::add`]).

use alloc::vec::Vec;

use render_device::{Device, DeviceResult};
use render_shader::lighting::{flag, LightingRow};

use super::sent::Sent;
use crate::gpu::PooledBuffer;

/// The records of one kind this frame. [`Default`]: none.
#[derive(Clone, Copy, Debug, Default)]
pub struct Records<'a> {
    /// How many there are.
    pub count: u32,
    /// Their words, each record the same number of whole `vec4u`s.
    pub words: &'a [u32],
}

/// The kinds, by their lane of the row's `captures` and `capture_first`.
pub(super) const KINDS: usize = 4;
/// The flag of each lane's kind; a planar probe is chosen by its instance, not by a pixel, and has none.
const FLAGS: [u32; KINDS] = [flag::CAPTURES, 0, flag::PROBE_VOLUMES, flag::COOKIES];

/// The frame's records together, and what the device has of them.
#[derive(Debug, Default)]
pub(super) struct Captures {
    words: Vec<u32>,
    sent: Sent,
}

impl Captures {
    /// Puts the frame's records together and writes the row's counts, first places and flags. Allocates when a World has
    /// more than it ever had; where memory is refused the frame has none.
    pub(super) fn pack(&mut self, row: &mut LightingRow, kinds: [Records<'_>; KINDS]) {
        self.words.clear();
        let words = kinds.iter().map(|kind| kind.words.len()).sum();
        if self.words.try_reserve(words).is_err() || !self.sent.reserve(words) {
            return;
        }
        for (lane, kind) in kinds.iter().enumerate() {
            debug_assert!(
                match kind.count as usize {
                    0 => kind.words.is_empty(),
                    count => !kind.words.is_empty() && kind.words.len().is_multiple_of(4 * count),
                },
                "a record is whole vec4u's"
            );
            row.captures[lane] = kind.count;
            row.capture_first[lane] = (self.words.len() / 4) as u32;
            if kind.count != 0 {
                row.counts[0] |= FLAGS[lane];
            }
            self.words.extend_from_slice(kind.words);
        }
    }

    /// Room for `words` words of records of the views' own.
    pub(super) fn reserve(&mut self, words: usize) -> bool {
        self.words.try_reserve_exact(words.saturating_sub(self.words.len())).is_ok() && self.sent.reserve(words)
    }

    /// Adds a record of a view's, after [`Self::pack`]; the place of its first `vec4u`. None where memory is refused.
    pub(super) fn add(&mut self, record: &[u32]) -> Option<u32> {
        let first = self.words.len();
        debug_assert!(record.len().is_multiple_of(4), "a record is whole vec4u's");
        if self.words.try_reserve(record.len()).is_err() || !self.sent.reserve(first + record.len()) {
            return None;
        }
        self.words.extend_from_slice(record);
        Some((first / 4) as u32)
    }

    /// The bytes of the frame's records.
    pub(super) fn bytes(&self) -> usize {
        self.words.len() * 4
    }

    /// Writes what changed of them into `buffer`, which holds what it was last written with when `kept`.
    pub(super) fn write<D: Device>(&mut self, device: &mut D, buffer: PooledBuffer, kept: bool) -> DeviceResult<()> {
        self.sent.write(device, buffer, kept, &self.words)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kinds_records_follow_the_kinds_before_it_and_a_kind_with_none_has_no_flag() {
        let mut captures = Captures::default();
        let mut row = LightingRow::NONE;
        captures.pack(&mut row, Default::default());
        assert_eq!((row, captures.bytes()), (LightingRow::NONE, 0));

        // probes of two vec4u's, a planar probe of one, cookies of three
        let (probes, planar, cookies) = ([1; 3 * 8], [2; 4], [3; 5 * 12]);
        let kinds = [
            Records { count: 3, words: &probes },
            Records { count: 1, words: &planar },
            Records::default(),
            Records { count: 5, words: &cookies },
        ];
        captures.pack(&mut row, kinds);
        assert_eq!(row.captures, [3, 1, 0, 5]);
        assert_eq!(row.capture_first, [0, 6, 7, 7]);
        assert_eq!(row.counts[0], flag::CAPTURES | flag::COOKIES);
        assert_eq!(captures.words, [&probes[..], &planar, &cookies].concat());

        // and none of them is left the frame after
        let mut row = LightingRow::NONE;
        captures.pack(&mut row, Default::default());
        assert_eq!((row, captures.bytes()), (LightingRow::NONE, 0));
    }
}
