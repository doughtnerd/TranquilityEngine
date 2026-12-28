//! Ranges of one buffer handed out and taken back (task D14 part 1): the skin sources' words and the skin outputs'
//! vertices. First fit over the ranges held, kept in order; a range keeps its place for as long as it is held, so
//! what was written into it stays where its reader looks.

use alloc::vec::Vec;

/// The ranges held, by where they start.
#[derive(Debug, Default)]
pub struct Ranges {
    /// Each range's start and length, in the order of their starts.
    held: Vec<(u32, u32)>,
}

impl Ranges {
    /// Room for `count` ranges: [`Self::take`] never allocates. False when there is no memory.
    pub fn reserve(&mut self, count: usize) -> bool {
        self.held.try_reserve(count.saturating_sub(self.held.len())).is_ok()
    }

    /// A range of `length` units at or after `floor` and ending at or before `limit`: the first gap that holds it.
    /// `None` when there is none, when `length` is 0, or when the list has no room for another range.
    pub fn take(&mut self, length: u32, floor: u32, limit: u32) -> Option<u32> {
        if length == 0 || self.held.len() == self.held.capacity() {
            return None;
        }
        let mut start = floor;
        let mut at = self.held.len();
        for (index, &(first, count)) in self.held.iter().enumerate() {
            if first >= start && first - start >= length {
                at = index;
                break;
            }
            start = start.max(first.saturating_add(count));
        }
        if limit < start || limit - start < length {
            return None;
        }
        self.held.insert(at, (start, length));
        Some(start)
    }

    /// Gives back the range that starts at `first`. False when none does.
    pub fn give(&mut self, first: u32) -> bool {
        match self.held.binary_search_by_key(&first, |&(start, _)| start) {
            Ok(index) => {
                self.held.remove(index);
                true
            }
            Err(_) => false,
        }
    }

    /// One past the last unit held; 0 when nothing is.
    pub fn end(&self) -> u32 {
        self.held.last().map_or(0, |&(first, count)| first + count)
    }

    /// How many ranges are held.
    pub fn len(&self) -> usize {
        self.held.len()
    }

    /// Whether no range is held.
    pub fn is_empty(&self) -> bool {
        self.held.is_empty()
    }

    /// Gives every range back.
    pub fn clear(&mut self) {
        self.held.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_range_given_back_is_the_first_gap_the_next_one_that_fits_takes() {
        let mut ranges = Ranges::default();
        assert!(ranges.reserve(4));
        assert_eq!(ranges.take(10, 1, 100), Some(1));
        assert_eq!(ranges.take(20, 1, 100), Some(11));
        assert_eq!(ranges.take(5, 1, 100), Some(31));
        assert_eq!(ranges.end(), 36);
        assert!(ranges.give(11));
        assert!(!ranges.give(11), "given once");
        // too long for the gap: after the last; short enough: in the gap, and the others keep their places
        assert_eq!(ranges.take(21, 1, 100), Some(36));
        assert!(ranges.give(36));
        assert_eq!(ranges.take(20, 1, 100), Some(11));
        assert_eq!(ranges.end(), 36);
    }

    #[test]
    fn nothing_is_taken_past_the_limit_or_under_the_floor() {
        let mut ranges = Ranges::default();
        assert!(ranges.reserve(4));
        assert_eq!(ranges.take(0, 1, 100), None);
        assert_eq!(ranges.take(100, 1, 100), None);
        assert_eq!(ranges.take(99, 1, 100), Some(1));
        assert_eq!(ranges.take(1, 1, 100), None);
        ranges.clear();
        assert!(ranges.is_empty());
        assert_eq!(ranges.take(1, 1, 100), Some(1));
    }
}
