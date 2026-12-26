//! A set of a frame's passes, by index or by position in the order they run: the bits of a few words, as many as
//! [`MAX_PASSES`] needs. What the compiler keeps per pass (the roots, the passes that run, a resource's span, a held
//! texture's busy passes); the graph's own, never in its API. A set of resources stays a `u64`
//! ([`super::MAX_RESOURCES`] is 64).

use super::MAX_PASSES;

/// The words of a set.
const WORDS: usize = MAX_PASSES.div_ceil(64);

/// A set of passes, by index (or position): pass `at` is bit `at % 64` of word `at / 64`. An index past
/// [`MAX_PASSES`] is in no set.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct PassSet([u64; WORDS]);

impl PassSet {
    /// No pass.
    pub(super) const EMPTY: PassSet = PassSet([0; WORDS]);
    /// Every pass the graph has room for (a history or persistent resource's span: the whole frame).
    pub(super) const FULL: PassSet = PassSet([u64::MAX; WORDS]);

    /// Adds pass `at`.
    pub(super) fn insert(&mut self, at: usize) {
        if let Some(word) = self.0.get_mut(at / 64) {
            *word |= 1 << (at % 64);
        }
    }

    /// Whether pass `at` is in the set.
    pub(super) fn contains(&self, at: usize) -> bool {
        self.0
            .get(at / 64)
            .is_some_and(|word| word & (1 << (at % 64)) != 0)
    }

    /// The passes `first..=last` (`last` past the room reaches its end).
    pub(super) fn range(first: usize, last: usize) -> PassSet {
        let mut set = PassSet::EMPTY;
        for (at, word) in set.0.iter_mut().enumerate() {
            let low = at * 64;
            // the word's bits at `first` and above, and at `last` and below
            let from = match first.checked_sub(low) {
                None => u64::MAX,
                Some(shift) if shift < 64 => u64::MAX << shift,
                Some(_) => 0,
            };
            let to = match last.checked_sub(low) {
                None => 0,
                Some(above) if above < 64 => u64::MAX >> (63 - above),
                Some(_) => u64::MAX,
            };
            *word = from & to;
        }
        set
    }

    /// Whether no pass is in the set.
    pub(super) fn is_empty(&self) -> bool {
        self.0.iter().all(|&word| word == 0)
    }

    /// Whether the two sets share a pass.
    pub(super) fn intersects(&self, other: &PassSet) -> bool {
        self.0.iter().zip(&other.0).any(|(a, b)| a & b != 0)
    }

    /// Adds every pass of `other`.
    pub(super) fn union_with(&mut self, other: &PassSet) {
        for (word, other) in self.0.iter_mut().zip(&other.0) {
            *word |= other;
        }
    }

    /// How many passes are in the set.
    pub(super) fn len(&self) -> u32 {
        self.0.iter().map(|word| word.count_ones()).sum()
    }

    /// The lowest pass in the set.
    pub(super) fn first(&self) -> Option<usize> {
        self.0
            .iter()
            .enumerate()
            .find(|(_, &word)| word != 0)
            .map(|(at, word)| at * 64 + word.trailing_zeros() as usize)
    }

    /// The highest pass in the set.
    pub(super) fn last(&self) -> Option<usize> {
        self.0
            .iter()
            .enumerate()
            .rev()
            .find(|(_, &word)| word != 0)
            .map(|(at, word)| at * 64 + 63 - word.leading_zeros() as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::{PassSet, MAX_PASSES};

    /// The passes of `set`, lowest first.
    fn members(set: &PassSet) -> alloc::vec::Vec<usize> {
        (0..MAX_PASSES + 64)
            .filter(|&at| set.contains(at))
            .collect()
    }

    #[test]
    fn a_set_holds_each_pass_the_graph_has_room_for_and_none_past_it() {
        let mut set = PassSet::EMPTY;
        assert!(set.is_empty());
        for at in [0, 1, 62, 63, 64, 65, 127, 128, 191, 192, MAX_PASSES - 1] {
            set.insert(at);
            assert!(set.contains(at), "{at}");
        }
        set.insert(MAX_PASSES);
        assert!(!set.contains(MAX_PASSES));
        assert_eq!(
            members(&set),
            [0, 1, 62, 63, 64, 65, 127, 128, 191, 192, MAX_PASSES - 1]
        );
        assert_eq!(set.len(), 11);
        assert_eq!(set.first(), Some(0));
        assert_eq!(set.last(), Some(MAX_PASSES - 1));
        assert_eq!(PassSet::EMPTY.first(), None);
        assert_eq!(PassSet::EMPTY.last(), None);
        assert_eq!(PassSet::FULL.len() as usize, MAX_PASSES.div_ceil(64) * 64);
    }

    #[test]
    fn a_range_is_each_pass_from_its_first_to_its_last_across_the_words() {
        for (first, last) in [
            (0, 0),
            (0, 63),
            (0, 64),
            (5, 70),
            (63, 64),
            (64, 127),
            (60, 200),
            (127, 128),
            (0, MAX_PASSES - 1),
            (200, MAX_PASSES + 10),
        ] {
            let set = PassSet::range(first, last);
            let expected: alloc::vec::Vec<usize> = (first..=last.min(MAX_PASSES - 1)).collect();
            assert_eq!(members(&set), expected, "{first}..={last}");
            assert_eq!(set.first(), Some(first), "{first}..={last}");
            assert_eq!(
                set.last(),
                Some(last.min(MAX_PASSES - 1)),
                "{first}..={last}"
            );
        }
        assert_eq!(PassSet::range(0, MAX_PASSES - 1), {
            let mut every = PassSet::EMPTY;
            (0..MAX_PASSES).for_each(|at| every.insert(at));
            every
        });
    }

    #[test]
    fn sets_meet_only_where_they_share_a_pass() {
        let low = PassSet::range(0, 63);
        let high = PassSet::range(64, 127);
        assert!(!low.intersects(&high));
        let mut both = low;
        both.union_with(&high);
        assert_eq!(both, PassSet::range(0, 127));
        assert!(both.intersects(&high) && both.intersects(&low));
        let mut one = PassSet::EMPTY;
        one.insert(128);
        assert!(!both.intersects(&one));
        assert!(PassSet::FULL.intersects(&one));
    }
}
