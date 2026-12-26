//! A set of a frame's passes, by index or by position in the order they run, and a set of its resources, by index:
//! the bits of a few words, as many as [`MAX_PASSES`] and [`MAX_RESOURCES`] need. What the compiler keeps per pass
//! (the roots, the passes that run, a resource's span, a held texture's busy passes) and, while it culls, the
//! resources a later pass still reads; the graph's own, never in its API.
//!
//! Both are one type of a number of words ([`Set`]), so a set of resources is as wide as the graph's room for them
//! (CM3, seam S0b: it was the bits of one `u64`, which held the graph to 64 resources a frame), as G1 made the pass
//! set.

use super::{MAX_PASSES, MAX_RESOURCES};

/// A set of passes, by index (or position): pass `at` is bit `at % 64` of word `at / 64`. An index past
/// [`MAX_PASSES`] is in no set.
pub(super) type PassSet = Set<{ MAX_PASSES.div_ceil(64) }>;

/// A set of resources, by index, as [`PassSet`] is of passes: an index past [`MAX_RESOURCES`] is in no set.
pub(super) type ResourceSet = Set<{ MAX_RESOURCES.div_ceil(64) }>;

/// A set of small indices in `WORDS` words: index `at` is bit `at % 64` of word `at / 64`, and an index past the
/// words is in no set. "Pass" below is a member, whichever it is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Set<const WORDS: usize>([u64; WORDS]);

impl<const WORDS: usize> Default for Set<WORDS> {
    fn default() -> Self {
        Self::EMPTY
    }
}

impl<const WORDS: usize> Set<WORDS> {
    /// No pass.
    pub(super) const EMPTY: Self = Set([0; WORDS]);
    /// Every pass the graph has room for (a history or persistent resource's span: the whole frame).
    pub(super) const FULL: Self = Set([u64::MAX; WORDS]);

    /// Adds pass `at`.
    pub(super) fn insert(&mut self, at: usize) {
        if let Some(word) = self.0.get_mut(at / 64) {
            *word |= 1 << (at % 64);
        }
    }

    /// Takes pass `at` out.
    pub(super) fn remove(&mut self, at: usize) {
        if let Some(word) = self.0.get_mut(at / 64) {
            *word &= !(1 << (at % 64));
        }
    }

    /// Whether pass `at` is in the set.
    pub(super) fn contains(&self, at: usize) -> bool {
        self.0
            .get(at / 64)
            .is_some_and(|word| word & (1 << (at % 64)) != 0)
    }

    /// The passes `first..=last` (`last` past the room reaches its end).
    pub(super) fn range(first: usize, last: usize) -> Self {
        let mut set = Self::EMPTY;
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
    pub(super) fn intersects(&self, other: &Self) -> bool {
        self.0.iter().zip(&other.0).any(|(a, b)| a & b != 0)
    }

    /// Adds every pass of `other`.
    pub(super) fn union_with(&mut self, other: &Self) {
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
    use super::{PassSet, ResourceSet, MAX_PASSES, MAX_RESOURCES};

    #[test]
    fn a_set_of_resources_holds_the_64th_the_65th_and_the_last_the_graph_has_room_for() {
        // the graph's room is past one word: what the set was before it was widened
        assert!(MAX_RESOURCES >= 256);
        let mut set = ResourceSet::EMPTY;
        for at in [0, 63, 64, 65, MAX_RESOURCES - 1] {
            assert!(!set.contains(at), "{at}");
            set.insert(at);
            assert!(set.contains(at), "{at}");
        }
        // each is its own bit: the 65th (index 64) is not the first, as it was in a `u64` shifted past its width
        assert_eq!(set.len(), 5);
        set.remove(64);
        assert!(set.contains(0) && set.contains(63) && set.contains(65));
        assert!(!set.contains(64));
        set.remove(0);
        assert!(!set.contains(0) && set.contains(MAX_RESOURCES - 1));
        // past the room: in no set, and taking it out changes nothing
        set.insert(MAX_RESOURCES);
        assert!(!set.contains(MAX_RESOURCES));
        set.remove(MAX_RESOURCES);
        assert_eq!(set.len(), 3);
    }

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
