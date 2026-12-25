//! What batching wrote this frame (task B6b): which entries of each instance stream, as runs an upload can take
//! ([`Written`], by [`Stream`]), and how much, counted ([`Writes`]).
//!
//! **Marking.** Every write to the streams marks the entries it wrote in a bit set of its kind, one bit an entry:
//! the matrices (`inst_world` and `inst_prev`, always written together), `inst_row`, `inst_fade`, `inst_st`, and the
//! bookkeeping of revision 4 (`inst_from` and `inst_run`). A run of entries costs a word a 32 of them, and the
//! lowest and highest word marked bound what is read back. An entry written twice in a frame (a new instance whose
//! row also has new values) is one entry.
//!
//! **The runs.** Once the streams are written, each kind's bits are read back into runs of entries, in ascending
//! order. Two runs less than [`GAP`] entries apart are one: a write to a GPU buffer is a call with a cost of its own
//! (a few microseconds for `writeBuffer` on the web, a staging copy and a command) against about a microsecond for
//! 10 kB at a GPU's upload rate, and the largest gap merged is 16 entries, 1 kB of a matrix stream. Past [`MOST`] runs
//! a kind is published as one run, from the first entry written to the last: past 64 calls a frame (a camera that
//! moves most ranges, a membership change that shifts the streams behind it) the calls would cost more than the
//! bytes, and what changed is then most of the span anyway. A run of all the streams' entries is the whole stream.
//!
//! The bits are cleared as they are read, so a frame that writes nothing reads nothing.

use alloc::vec::Vec;

use super::grow;

/// The kinds of writes, each with its bit set: the streams written together share one.
const MATRICES: usize = 0;
const ROW: usize = 1;
const FADE: usize = 2;
const ST: usize = 3;
const BOOK: usize = 4;
const KINDS: usize = 5;

/// Runs closer than this many entries are one run.
pub const GAP: u32 = 16;
/// The most runs a stream publishes; past it, one run from the first entry written to the last.
pub const MOST: usize = 64;

/// One stream of the instance table (table 13).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stream {
    World,
    Prev,
    Fade,
    St,
    Row,
    From,
    Run,
}

impl Stream {
    /// Every stream, in the table's column order.
    pub const ALL: [Stream; 7] = [
        Stream::World,
        Stream::Prev,
        Stream::Fade,
        Stream::St,
        Stream::Row,
        Stream::From,
        Stream::Run,
    ];

    /// Bytes of one entry.
    pub const fn bytes(self) -> u32 {
        match self {
            Stream::World | Stream::Prev => 64,
            Stream::St => 16,
            Stream::Fade | Stream::Row | Stream::From | Stream::Run => 4,
        }
    }

    const fn kind(self) -> usize {
        match self {
            Stream::World | Stream::Prev => MATRICES,
            Stream::Row => ROW,
            Stream::Fade => FADE,
            Stream::St => ST,
            Stream::From | Stream::Run => BOOK,
        }
    }
}

/// Entries `first..first + count` of a stream, written this frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct Written {
    pub first: u32,
    pub count: u32,
}

impl Written {
    /// The bytes of `stream` the entries are: the offset of the first and the length, for a buffer that holds the
    /// stream from its entry 0.
    pub fn bytes(&self, stream: Stream) -> (u64, u64) {
        let size = u64::from(stream.bytes());
        (u64::from(self.first) * size, u64::from(self.count) * size)
    }
}

/// What a frame wrote, counted. Read through [`super::BatchOut::writes`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Writes {
    /// Rows of table 10 written (their every column; a row the same as last frame's is not written).
    pub ranges: u32,
    /// Entries of the streams written from the drawable rows: instances new to their range, and instances whose
    /// row has new values.
    pub written: u32,
    /// Entries moved from where they were in the streams: the instances of a range that moved because a range
    /// before it gained or lost instances (the membership rule, `batch/mod.rs`).
    pub moved: u32,
    /// Entries of `inst_from` and `inst_run` written: revision 4's bookkeeping of the ranges flagged `changed`.
    pub carried: u32,
    /// Bytes of the streams written, every stream, an entry written twice counted once.
    pub bytes: u64,
    /// Drawable rows the list rules were asked about, every pass's: every drawn row in a walk; the rows of the
    /// changes when the lists were made from last frame's.
    pub asked: u32,
}

/// The bit sets, and the runs read back from them.
#[derive(Debug, Default)]
pub(super) struct Dirty {
    bits: [Vec<u32>; KINDS],
    /// The lowest and highest word marked, by kind; `low > high` while none is.
    low: [usize; KINDS],
    high: [usize; KINDS],
    runs: [Vec<Written>; KINDS],
    lens: [usize; KINDS],
    /// Entries marked, by kind, as the runs were read.
    entries: [u32; KINDS],
    /// What [`Writes`] counts of the streams, as the writes go.
    pub written: u32,
    pub moved: u32,
    pub carried: u32,
}

impl Dirty {
    /// Grows the bit sets to `instances` entries. Returns whether they hold them.
    pub fn reserve(&mut self, instances: usize) -> bool {
        let words = instances.div_ceil(32);
        let mut fits = true;
        for kind in 0..KINDS {
            fits &= grow(&mut self.bits[kind], words).is_ok();
            fits &= grow(&mut self.runs[kind], MOST).is_ok();
        }
        if !fits {
            return false;
        }
        self.clear();
        true
    }

    /// Nothing marked, no runs, no counts: a new frame.
    pub fn clear(&mut self) {
        for kind in 0..KINDS {
            let (low, high) = (self.low[kind], self.high[kind]);
            if low <= high {
                if let Some(words) = self.bits[kind].get_mut(low..=high) {
                    words.fill(0);
                }
            }
            self.low[kind] = usize::MAX;
            self.high[kind] = 0;
            self.lens[kind] = 0;
            self.entries[kind] = 0;
        }
        self.written = 0;
        self.moved = 0;
        self.carried = 0;
    }

    fn mark(&mut self, kind: usize, first: usize, count: usize) {
        if count == 0 {
            return;
        }
        let bits = &mut self.bits[kind];
        let end = (first + count).min(bits.len() * 32);
        if first >= end {
            return;
        }
        let (first_word, last_word) = (first >> 5, (end - 1) >> 5);
        for (word, bits) in bits[first_word..=last_word].iter_mut().enumerate() {
            let word = first_word + word;
            let start = if word == first_word { first & 31 } else { 0 };
            let stop = if word == last_word {
                ((end - 1) & 31) + 1
            } else {
                32
            };
            let mask = if stop - start == 32 {
                u32::MAX
            } else {
                ((1u32 << (stop - start)) - 1) << start
            };
            *bits |= mask;
        }
        self.low[kind] = self.low[kind].min(first_word);
        self.high[kind] = self.high[kind].max(last_word);
    }

    /// Entries `first..first + count` of the matrices and `inst_row`.
    pub fn matrices_and_rows(&mut self, first: usize, count: usize) {
        self.mark(MATRICES, first, count);
        self.mark(ROW, first, count);
    }

    /// Entries of the matrices alone (a row with new values keeps its entry's row).
    pub fn matrices(&mut self, first: usize, count: usize) {
        self.mark(MATRICES, first, count);
    }

    pub fn fades(&mut self, first: usize, count: usize) {
        self.mark(FADE, first, count);
    }

    pub fn rectangles(&mut self, first: usize, count: usize) {
        self.mark(ST, first, count);
    }

    /// Entries of `inst_from` and `inst_run`.
    pub fn book(&mut self, first: usize, count: usize) {
        self.mark(BOOK, first, count);
    }

    /// Reads every kind's bits back into runs, clearing them, and returns what [`Writes`] counts of the streams.
    pub fn publish(&mut self) -> Writes {
        let mut bytes = 0u64;
        for kind in 0..KINDS {
            let (low, high) = (self.low[kind], self.high[kind]);
            self.low[kind] = usize::MAX;
            self.high[kind] = 0;
            let (mut len, mut entries, mut over) = (0usize, 0u32, false);
            let (mut open, mut first_start): (Option<(u32, u32)>, Option<u32>) = (None, None);
            let mut last_end = 0u32;
            let runs = &mut self.runs[kind];
            let mut close = |run: (u32, u32), len: &mut usize, over: &mut bool| {
                if *len < runs.len() {
                    runs[*len] = Written {
                        first: run.0,
                        count: run.1 - run.0,
                    };
                    *len += 1;
                } else {
                    *over = true;
                }
            };
            if low <= high {
                for word in low..=high.min(self.bits[kind].len().saturating_sub(1)) {
                    let mut bits = self.bits[kind][word];
                    if bits == 0 {
                        continue;
                    }
                    self.bits[kind][word] = 0;
                    entries += bits.count_ones();
                    while bits != 0 {
                        let start_bit = bits.trailing_zeros();
                        let ones = (bits >> start_bit).trailing_ones();
                        let start = (word as u32) * 32 + start_bit;
                        let end = start + ones;
                        bits = if start_bit + ones >= 32 {
                            0
                        } else {
                            bits & !((1u32 << (start_bit + ones)) - 1)
                        };
                        first_start.get_or_insert(start);
                        last_end = end;
                        open = match open {
                            Some((s, e)) if start <= e + GAP => Some((s, end)),
                            Some(run) => {
                                close(run, &mut len, &mut over);
                                Some((start, end))
                            }
                            None => Some((start, end)),
                        };
                    }
                }
            }
            if let Some(run) = open {
                close(run, &mut len, &mut over);
            }
            if over {
                // past the most runs: one, from the first entry written to the last
                let first = first_start.unwrap_or(0);
                runs[0] = Written {
                    first,
                    count: last_end - first,
                };
                len = 1;
            }
            self.lens[kind] = len;
            self.entries[kind] = entries;
            let size: u64 = match kind {
                MATRICES => 128,
                ROW | FADE => 4,
                ST => 16,
                _ => 8,
            };
            bytes += u64::from(entries) * size;
        }
        Writes {
            ranges: 0,
            written: self.written,
            moved: self.moved,
            carried: self.carried,
            bytes,
            asked: 0,
        }
    }

    /// The runs of `stream` the last [`Self::publish`] read.
    pub fn runs(&self, stream: Stream) -> &[Written] {
        let kind = stream.kind();
        &self.runs[kind][..self.lens[kind]]
    }
}
