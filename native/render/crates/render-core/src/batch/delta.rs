//! The lists of a frame made from last frame's: what changed is a few rows' part in them.
//!
//! A camera that moves changes the inputs of a few slots a view (a level, a crossfade's value, seen or not); a game
//! moves, shows, hides, makes and frees a few drawables, or gives them other batches; the core's level-of-detail and
//! occlusion stages give a few rows other levels or bits. Such a frame's lists are last frame's but for those rows,
//! so they are made from last frame's, which batching keeps, instead of from a walk of every row a pass:
//!
//! 1. **The rows to ask** (`copies.rs`): by view, the rows of the slots whose host inputs differ
//!    ([`changed_slots`], the view inputs against the copy of last frame's, then the slots' chains), the rows whose
//!    inputs from the core's stages differ, and the rows the frame's log names (written or freed), in every view.
//! 2. **What they listed and what they list** ([`run`]): [`lists::row_of`], the rule the walk uses, with last
//!    frame's columns and inputs (the copies) and with this frame's. Where the two differ, the instance last frame
//!    listed is taken out (with the `sort_id` it had) and the one this frame lists is put in.
//! 4. **The ranges**: a pass's ranges of last frame and those edits, both in order by batch row and then as a range
//!    has its instances, merged into this frame's. A range without an edit keeps its instances (one block copy) and
//!    is not changed; a range with one is changed; a range left empty is gone, and a batch that had none gets one.
//! 5. **The streams** ([`Piece`]): a range's entries are last frame's, moved as runs, but for the instances put in,
//!    which are written. The ranges lie back to back, so an edit moves every entry after it: under a moving camera
//!    most ranges have an edit, and writing all their entries again from the rows cost about twice the move.
//!
//! A row whose matrix or parameters were written lists what it did; the range it is in has new values, as in the
//! walk.
//!
//! The result is the walk's, bit for bit: the same rule gives the instances, a range's order is a total order of
//! them (a row has one copy of each kind in a pass), and `changed` is by the same comparison (a range with an edit
//! differs from last frame's; a range without one is the same). `tests/batch_delta.rs` holds the two against each
//! other frame after frame.
//!
//! [`run`] gives up (`None`) when a list has no room, or when last frame's lists are not what the edits expect; the
//! walk then builds the frame. It allocates nothing.

use render_abi::tables::range_flags;

use super::copies::Touched;
use super::lists::{self, Block, Columns, CoreInputs, InputsOf, Listed, PassRow};
use super::streams::{Piece, NEW};
use super::{
    PassSpan, Placed, Range, BOOK, IN_PLACE, KIND_CASTERS, KIND_VIEW, PIECES, ROW_VALUES, WRITE,
    WRITE_ROWS,
};

/// How many slots [`changed_slots`] compares at once.
const CHUNK: usize = 64;

/// The slots whose inputs in `now` are not the bits `before` has, in ascending order, into `out`. Returns how many;
/// `None` when there are more than `out` holds.
pub(super) fn changed_slots(before: &Block, now: &Block, out: &mut [u32]) -> Option<usize> {
    let slots = now.levels.len();
    // One byte a slot of the chunk: not 0 when the slot differs. Every slot is compared, with no way out at the
    // first that differs, so the loop is compiled 16 slots at once; the bytes are then read 8 at a time.
    let mut differ = [0u8; CHUNK];
    let mut found = 0;
    let mut start = 0;
    while start < slots {
        let at = start..(start + CHUNK).min(slots);
        let count = at.len();
        let (levels, levels_now) = (&before.levels[at.clone()], &now.levels[at.clone()]);
        let (hidden, hidden_now) = (&before.hidden[at.clone()], &now.hidden[at.clone()]);
        let (from, from_now) = (
            &before.fade_levels[at.clone()],
            &now.fade_levels[at.clone()],
        );
        let (casts, casts_now) = (
            &before.caster_levels[at.clone()],
            &now.caster_levels[at.clone()],
        );
        let (fade, fade_now) = (&before.fade[at.clone()], &now.fade[at]);
        for (slot, differs) in differ[..count].iter_mut().enumerate() {
            *differs = (levels[slot] ^ levels_now[slot])
                | (hidden[slot] ^ hidden_now[slot])
                | (from[slot] ^ from_now[slot])
                | (casts[slot] ^ casts_now[slot])
                | u8::from(fade[slot].to_bits() != fade_now[slot].to_bits());
        }
        differ[count..].fill(0);
        for word in 0..CHUNK / 8 {
            let bytes: [u8; 8] = core::array::from_fn(|byte| differ[word * 8 + byte]);
            let mut bits = u64::from_le_bytes(bytes);
            while bits != 0 {
                let byte = bits.trailing_zeros() as usize / 8;
                bits &= !(0xFF << (byte * 8));
                *out.get_mut(found)? = (start + word * 8 + byte) as u32;
                found += 1;
            }
        }
        start += count;
    }
    Some(found)
}

/// What a frame's lists are made from.
pub(super) struct Frame<'a> {
    /// The rule columns as they are (`columns`) and as last frame's lists were made from (`before`).
    pub columns: &'a Columns<'a>,
    pub before: &'a Columns<'a>,
    pub passes: &'a [PassRow],
    /// Whether the view passes are listed (`super::views_listed`): when not, each lists nothing.
    pub view_lists: bool,
    /// The rows each pass asks for: its view's set and the rows the log named (`copies::Touched`), `words` words
    /// each; a view past `views` has only the second.
    pub touched: &'a Touched,
    pub words: usize,
    /// A view's inputs, last frame's and this frame's, as the rules read them.
    pub inputs: &'a dyn Fn(u16) -> [CoreInputs<'a>; 2],
    /// One bit a drawable row: its matrix, its previous matrix or its parameters changed since the last frame.
    /// `None` when no row's did.
    pub dirty: Option<&'a [u32]>,
    /// Last frame's ranges and their instances.
    pub ranges: &'a [Range],
    pub placed: &'a [Placed],
    /// How many ranges and instances the lists hold.
    pub range_room: usize,
    pub instance_room: usize,
}

/// What [`run`] writes: this frame's lists.
pub(super) struct Lists<'a> {
    /// By pass row: last frame's span going in, this frame's coming out.
    pub spans: &'a mut [PassSpan],
    pub ranges: &'a mut [Range],
    /// By range: where its entries of the streams were (`BatchState::from`).
    pub from: &'a mut [u32],
    pub placed: &'a mut [Placed],
    /// By batch row; bit 0 is set while a pass's ranges are made, for a batch with a listed row that has new values.
    pub marks: &'a mut [u8],
    /// How each range's entries of the streams come from last frame's (see [`Piece`]), in the order of the entries:
    /// a range that keeps its instances somewhere else is one piece; a range with edits is the runs of instances it
    /// keeps and the runs it is given. A range the pieces have no room for is written whole.
    pub pieces: &'a mut [Piece],
}

/// How much [`run`] listed.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Built {
    pub ranges: usize,
    pub instances: usize,
    pub any_changed: bool,
    /// How many of [`Lists::pieces`] are this frame's.
    pub pieces: usize,
    /// Rows the rules were asked about, every pass's.
    pub asked: usize,
}

/// This frame's lists from last frame's. `edits` is scratch for one pass's edits: the instances taken out from its
/// start on, the ones put in from its end back. `None`: the lists are not made, and the walk has to; `lists.marks`
/// may then hold bits of a pass.
pub(super) fn run(frame: &Frame, lists: &mut Lists, edits: &mut [Listed]) -> Option<Built> {
    let (columns, kept) = (frame.columns, frame.before);
    let rows = columns.flags.len();
    let mut built = Built::default();
    for (pass, row) in frame.passes.iter().enumerate() {
        let was = lists.spans[pass];
        lists.spans[pass] = PassSpan {
            first_range: built.ranges as u32,
            ranges: 0,
            first_instance: built.instances as u32,
            instances: 0,
        };
        if row.kind != KIND_VIEW && row.kind != KIND_CASTERS
            || row.kind == KIND_VIEW && !frame.view_lists
        {
            continue;
        }
        let casters = row.kind == KIND_CASTERS;
        let [before, now] = (frame.inputs)(row.view);

        // The edits: what the rows asked for listed with last frame's columns and inputs, and what they list with
        // this frame's.
        let (mut removes, mut inserts) = (0, edits.len());
        let view_set = frame.touched.view(row.view as usize, frame.words);
        let named = frame.touched.named(frame.words);
        for (word_at, &named_bits) in named.iter().enumerate() {
            let mut bits = named_bits | view_set.get(word_at).copied().unwrap_or(0);
            while bits != 0 {
                let at = word_at * 32 + bits.trailing_zeros() as usize;
                bits &= bits - 1;
                if at == 0 || at >= rows {
                    continue;
                }
                built.asked += 1;
                let old = before.inputs(at, kept.vis_slot[at] as usize);
                let new = now.inputs(at, columns.vis_slot[at] as usize);
                let listed = lists::row_of(kept, row, casters, at, old);
                let lists_now = lists::row_of(columns, row, casters, at, new);
                let (sort_was, sort_id) = (kept.sort_id[at], columns.sort_id[at]);
                for copy in 0..2 {
                    let (a, b) = (listed.batch[copy], lists_now.batch[copy]);
                    let (fade_a, fade_b) =
                        (listed.fade[copy].to_bits(), lists_now.fade[copy].to_bits());
                    if a == b && (a == 0 || fade_a == fade_b && sort_was == sort_id) {
                        continue;
                    }
                    let key = (at as u32) << 1 | copy as u32;
                    if a != 0 {
                        if removes == inserts {
                            return None;
                        }
                        edits[removes] = Listed {
                            batch: a,
                            sort_id: sort_was,
                            row: key,
                            fade: fade_a,
                        };
                        removes += 1;
                    }
                    if b != 0 {
                        if removes == inserts {
                            return None;
                        }
                        inserts -= 1;
                        edits[inserts] = Listed {
                            batch: b,
                            sort_id,
                            row: key,
                            fade: fade_b,
                        };
                    }
                }
            }
        }
        // The batches of the rows with new values, where the pass lists them.
        for (word_at, &word) in frame.dirty.unwrap_or(&[]).iter().enumerate() {
            let mut bits = word;
            while bits != 0 {
                let at = word_at * 32 + bits.trailing_zeros() as usize;
                bits &= bits - 1;
                if at == 0 || at >= rows {
                    continue;
                }
                let inputs = now.inputs(at, columns.vis_slot[at] as usize);
                for batch in lists::row_of(columns, row, casters, at, inputs).batch {
                    if batch != 0 {
                        lists.marks[batch as usize] |= ROW_VALUES;
                    }
                }
            }
        }
        let (taken, put) = edits.split_at_mut(inserts);
        let taken = &mut taken[..removes];
        taken.sort_unstable();
        put.sort_unstable();

        let ranges = frame
            .ranges
            .get(was.first_range as usize..(was.first_range + was.ranges) as usize)?;
        merge(frame, pass as u16, ranges, taken, put, lists, &mut built)?;
        let span = &mut lists.spans[pass];
        span.ranges = built.ranges as u32 - span.first_range;
        span.instances = built.instances as u32 - span.first_instance;
    }
    Some(built)
}

/// One pass's ranges: last frame's (`ranges`, by batch row) with the instances `taken` out and `put` in (each by
/// batch row, then in a range's order). `None` when an edit does not fit last frame's lists or a list has no room.
fn merge(
    frame: &Frame,
    pass: u16,
    ranges: &[Range],
    taken: &[Listed],
    put: &[Listed],
    lists: &mut Lists,
    built: &mut Built,
) -> Option<()> {
    let (mut range, mut take, mut add) = (0, 0, 0);
    loop {
        // the next batch row with a range of last frame or an instance put in (one taken out has a range)
        let batch = match (ranges.get(range), put.get(add)) {
            (Some(range), Some(put)) => range.batch.min(put.batch),
            (Some(range), None) => range.batch,
            (None, Some(put)) => put.batch,
            (None, None) => break,
        };
        if taken.get(take).is_some_and(|taken| taken.batch < batch) {
            return None;
        }
        let (was, kept): (Option<&Range>, &[Placed]) = match ranges.get(range) {
            Some(was) if was.batch == batch => {
                range += 1;
                let (first, count) = (was.first as usize, was.count as usize);
                (Some(was), frame.placed.get(first..first + count)?)
            }
            _ => (None, &[]),
        };
        let run_of = |edits: &[Listed], from: usize| {
            from + edits[from..]
                .iter()
                .take_while(|edit| edit.batch == batch)
                .count()
        };
        let (take_end, add_end) = (run_of(taken, take), run_of(put, add));
        let (out, new) = (&taken[take..take_end], &put[add..add_end]);
        (take, add) = (take_end, add_end);
        let mark = lists.marks.get_mut(batch as usize)?;
        let marked = *mark & ROW_VALUES != 0;
        *mark &= !ROW_VALUES;

        let first = built.instances;
        if first + kept.len() + new.len() > frame.instance_room {
            return None;
        }
        let (count, mut flags, from);
        let pieces_before = built.pieces;
        let mut pieces = Pieces {
            list: &mut *lists.pieces,
            len: &mut built.pieces,
            from: pieces_before,
            fits: true,
        };
        if let (Some(was), true) = (was, out.is_empty() && new.is_empty()) {
            // last frame's instances, here or somewhere else: the same range to the adapter
            lists.placed[first..first + kept.len()].copy_from_slice(kept);
            count = kept.len();
            flags = if marked {
                WRITE_ROWS | range_flags::CHANGED
            } else {
                0
            };
            from = was.first;
            if was.first as usize == first {
                // where it was: its bookkeeping may stay in the form it was written in
                flags |= IN_PLACE | (was.flags & BOOK);
            }
            pieces.push(first, was.first as usize, count, batch);
        } else {
            // All three in the range's order, in which an instance has one place: its `sort_id`, its row and its
            // copy. The edits are few beside the instances that stay, so those are copied a run at a time: up to
            // the next edit's place, which a search of the sorted instances finds.
            // The streams the same way: a run that stays holds last frame's entries (`was.first + old` on), and an
            // instance put in is written.
            let was_first = was.map_or(0, |was| was.first as usize);
            let place = |edit: &Listed| (edit.sort_id, edit.row);
            let (mut old, mut gone, mut come, mut at) = (0, 0, 0, first);
            loop {
                let next = match (out.get(gone), new.get(come)) {
                    (Some(taken), Some(put)) => place(taken).min(place(put)),
                    (Some(taken), None) => place(taken),
                    (None, Some(put)) => place(put),
                    (None, None) => break,
                };
                let stay = kept[old..].partition_point(|kept| (kept.sort_id, kept.row) < next);
                lists.placed[at..at + stay].copy_from_slice(&kept[old..old + stay]);
                pieces.push(at, was_first + old, stay, batch);
                (old, at) = (old + stay, at + stay);
                if out.get(gone).is_some_and(|taken| place(taken) == next) {
                    // the instance taken out is the one here
                    let here = kept.get(old)?;
                    if (here.sort_id, here.row, here.fade) != (next.0, next.1, out[gone].fade) {
                        return None;
                    }
                    (old, gone) = (old + 1, gone + 1);
                }
                if let Some(put) = new.get(come).filter(|put| place(put) == next) {
                    // and no instance is where one is put in
                    if kept
                        .get(old)
                        .is_some_and(|here| (here.sort_id, here.row) == next)
                    {
                        return None;
                    }
                    lists.placed[at] = Placed {
                        sort_id: put.sort_id,
                        row: put.row,
                        fade: put.fade,
                    };
                    pieces.push(at, NEW as usize, 1, batch);
                    (come, at) = (come + 1, at + 1);
                }
            }
            let stay = kept.len() - old;
            lists.placed[at..at + stay].copy_from_slice(&kept[old..]);
            pieces.push(at, was_first + old, stay, batch);
            at += stay;
            count = at - first;
            // its entries are its pieces', and those of its rows with new values are written again
            flags = PIECES | range_flags::CHANGED | if marked { WRITE_ROWS } else { 0 };
            from = first as u32;
        }
        if !pieces.fits {
            // no room for the range's pieces: it is written whole
            *pieces.len = pieces_before;
            flags = WRITE | (flags & range_flags::CHANGED);
        }
        if count == 0 {
            built.pieces = pieces_before;
            continue;
        }
        if built.ranges == frame.range_room {
            return None;
        }
        lists.ranges[built.ranges] = Range {
            pass,
            flags,
            batch,
            first: first as u32,
            count: count as u32,
        };
        lists.from[built.ranges] = from;
        built.ranges += 1;
        built.instances += count;
        built.any_changed |= flags & range_flags::CHANGED != 0;
    }
    (take == taken.len()).then_some(())
}

/// The pieces of one range as [`merge`] (or the walk, [`diff`]) finds them.
pub(super) struct Pieces<'a> {
    list: &'a mut [Piece],
    len: &'a mut usize,
    /// The range's first piece.
    from: usize,
    /// Whether every piece had room.
    pub fits: bool,
}

/// The pieces of the range that starts at entry `first` with the instances `now`, from last frame's range of the
/// same pass row and batch row, which was at entry `was_first` with the instances `kept` (both in a range's order):
/// an instance both have, with the same fade value, holds last frame's entry, moved; any other is written. Used by
/// the walk for a range whose membership changed, so it writes what a range made from last frame's lists does.
pub(super) fn diff(
    kept: &[Placed],
    now: &[Placed],
    was_first: usize,
    first: usize,
    batch: u32,
    pieces: &mut Pieces,
) {
    let mut old = 0;
    for (at, instance) in now.iter().enumerate() {
        let key = (instance.sort_id, instance.row);
        while old < kept.len() && (kept[old].sort_id, kept[old].row) < key {
            old += 1;
        }
        if kept.get(old) == Some(instance) {
            pieces.push(first + at, was_first + old, 1, batch);
            old += 1;
        } else {
            pieces.push(first + at, NEW as usize, 1, batch);
        }
    }
}

impl<'a> Pieces<'a> {
    /// The pieces of a range, from entry `*len` of `list` on.
    pub fn new(list: &'a mut [Piece], len: &'a mut usize) -> Pieces<'a> {
        let from = *len;
        Pieces {
            list,
            len,
            from,
            fits: true,
        }
    }
    /// Entries `to..to + count` hold last frame's `from..from + count`, or are to be written (`from` [`NEW`]). A
    /// run already where it was needs nothing; one that follows the range's last piece as it moves is that piece.
    pub fn push(&mut self, to: usize, from: usize, count: usize, batch: u32) {
        if count == 0 || from == to {
            return;
        }
        let (to, from, count) = (to as u32, from as u32, count as u32);
        if *self.len > self.from {
            let last = &mut self.list[*self.len - 1];
            let follows = last.to + last.count == to
                && (if from == NEW {
                    last.from == NEW
                } else {
                    last.from != NEW && last.from + last.count == from
                });
            if follows {
                last.count += count;
                return;
            }
        }
        match self.list.get_mut(*self.len) {
            Some(piece) => {
                *piece = Piece {
                    to,
                    from,
                    count,
                    batch,
                };
                *self.len += 1;
            }
            None => self.fits = false,
        }
    }
}
