//! The list rules (`proof-layouts.md` section 3.2, after `prepareViews` in `meshes.ts` and `MeshBatches.add`): which
//! instances a pass draws, each with its batch row, its place in the batch's order and its fade value. One walk over
//! the drawable table's hot columns a pass; what it lists goes to a [`Sink`], 16 bytes an instance, and the rows
//! themselves are not touched again until the streams are written.
//!
//! The rules are written out in the parent module's documentation. Nothing here does arithmetic on a value that is
//! published but the outgoing copy's fade, `max(-f, 0)`, which is one negation and one comparison of 32-bit floats:
//! the scalar and the SIMD build list the same instances with the same bits.

use render_abi::drawable_flags;
use render_abi::tables::{batch_flags, pass_flags};

/// A view input's `levels` for a row the view's level-of-detail culled, `fade_levels` for no outgoing level, and
/// `caster_levels` for a row that does not cast.
const NONE: u8 = 255;

/// The flags of a row a pass can draw.
const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;

/// The flags of a row the casters pass can draw.
const CASTS: u16 = DRAWN | drawable_flags::CAST_SHADOW;

/// Bit 0 of [`Listed::row`] and of `Placed::row`: the instance is the outgoing copy of a crossfade. The drawable
/// row is the rest (`row >> 1`), so the order of two instances of one batch with one `sort_id` is by row, and a
/// row's incoming copy comes before its outgoing one.
pub(super) const OUTGOING: u32 = 1;

/// One listed instance, as the walk found it: 16 bytes.
#[derive(Clone, Copy, Debug, Default)]
#[repr(C)]
pub(super) struct Listed {
    pub batch: u32,
    pub sort_id: u32,
    /// The drawable row times two, plus [`OUTGOING`].
    pub row: u32,
    /// The instance's fade value, as its bits.
    pub fade: u32,
}

/// The hot columns of the drawable table, each cut to the rows a pass walks, and the two columns of the batch table
/// the rules read.
pub(super) struct Columns<'a> {
    pub flags: &'a [u16],
    pub layer_mask: &'a [u32],
    pub vis_slot: &'a [u32],
    pub sort_id: &'a [u32],
    pub level_batch: &'a [[u32; 8]],
    pub caster_batch: &'a [[u32; 8]],
    pub batch_flags: &'a [u16],
    pub fade_batch: &'a [u32],
}

impl Columns<'_> {
    /// The flags of batch row `batch`; none for a row the table does not have.
    #[inline]
    fn flags_of(&self, batch: u32) -> u16 {
        self.batch_flags.get(batch as usize).copied().unwrap_or(0)
    }

    /// The fading twin of batch row `batch`; 0 (none) for the null batch and for a row the table does not have.
    #[inline]
    fn twin_of(&self, batch: u32) -> u32 {
        if batch == 0 {
            return 0;
        }
        self.fade_batch.get(batch as usize).copied().unwrap_or(0)
    }
}

/// One view's block of the view inputs, by visibility slot. Empty for a pass whose view has no block: every row
/// then reads as a row without a slot.
#[derive(Clone, Copy, Default)]
pub(super) struct Block<'a> {
    pub levels: &'a [u8],
    pub hidden: &'a [u8],
    pub fade_levels: &'a [u8],
    pub caster_levels: &'a [u8],
    pub fade: &'a [f32],
}

/// A pass row as the rules read it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct PassRow {
    pub kind: u8,
    pub which: u8,
    pub flags: u16,
    pub view: u16,
    /// `layer_mask_lo` and `layer_mask_hi` as one mask.
    pub layers: u32,
}

/// Where a pass's walk puts what it lists.
pub(super) struct Sink<'a> {
    /// Room for the pass: what the instance streams still hold.
    pub listed: &'a mut [Listed],
    /// How many of `listed` are filled.
    pub len: usize,
    /// Instances that had no room.
    pub left_out: u32,
    /// By batch row: how many of `listed` name it.
    pub counts: &'a mut [u32],
    /// By batch row: bit 0 is set when a listed row of the batch has values written since the last frame.
    pub marks: &'a mut [u8],
    /// One bit a drawable row: its matrix, its previous matrix or its parameters changed since the last frame.
    pub dirty: &'a [u32],
    /// The lowest and the highest batch row listed. `low > high` while nothing is.
    pub low: u32,
    pub high: u32,
}

impl Sink<'_> {
    /// Lists one instance of drawable row `row` in batch row `batch`. The null batch, and a batch row the table does
    /// not have, list nothing.
    #[inline]
    fn push(&mut self, batch: u32, sort_id: u32, row: usize, fade: f32, outgoing: u32) {
        if batch == 0 {
            return;
        }
        let Some(count) = self.counts.get_mut(batch as usize) else {
            return;
        };
        let Some(slot) = self.listed.get_mut(self.len) else {
            self.left_out += 1;
            return;
        };
        *slot = Listed {
            batch,
            sort_id,
            row: (row as u32) << 1 | outgoing,
            fade: fade.to_bits(),
        };
        self.len += 1;
        *count += 1;
        self.low = self.low.min(batch);
        self.high = self.high.max(batch);
        // a row past the bits is a row the scratch was not grown for: its range is written again, which is right
        let stale = match self.dirty.get(row >> 5) {
            Some(word) => (word >> (row & 31)) as u8 & 1,
            None => 1,
        };
        self.marks[batch as usize] |= stale;
    }
}

/// The outgoing copy's fade value for the incoming one's (`outgoingOf` in `visibility/select.ts`): `max(-f, 0)`.
#[inline]
fn outgoing_of(fade: f32) -> f32 {
    let value = -fade;
    if value > 0.0 {
        value
    } else {
        0.0
    }
}

/// The batch a row draws at view level `level`: none for a culled level; a level past the row's eight is its last.
#[inline]
fn batch_at(batches: &[u32; 8], level: u8) -> u32 {
    if level == NONE {
        0
    } else {
        batches[(level as usize).min(7)]
    }
}

/// A view pass (kind 0): rule 1.
pub(super) fn view_pass(columns: &Columns, block: &Block, pass: &PassRow, sink: &mut Sink) {
    let seen_only = pass.flags & pass_flags::SEEN_ONLY != 0;
    let clusters = pass.flags & pass_flags::CLUSTERS != 0;
    let slots = block.levels.len();
    for row in 1..columns.flags.len() {
        let flags = columns.flags[row];
        if flags & DRAWN != DRAWN || columns.layer_mask[row] & pass.layers == 0 {
            continue;
        }
        let slot = columns.vis_slot[row] as usize;
        let (level, hidden, from, fade) = if slot < slots {
            (
                block.levels[slot],
                block.hidden[slot],
                block.fade_levels[slot],
                block.fade[slot],
            )
        } else {
            (0, 0, NONE, 0.0)
        };
        let batches = &columns.level_batch[row];
        let sort_id = columns.sort_id[row];
        let into = batch_at(batches, level);

        // Not seen: only a pass the GPU culls keeps it, in its level's batch, whole.
        if hidden != 0 {
            if !seen_only && columns.flags_of(into) & batch_flags::GPU_CULLED != 0 {
                sink.push(into, sort_id, row, 0.0, 0);
            }
            continue;
        }
        // The outgoing level only counts while the view fades the row.
        let out = if fade != 0.0 {
            batch_at(batches, from)
        } else {
            0
        };
        // Clusters: a clustered row's clusters draw instead of its mesh levels; its impostor is still an instance.
        if clusters && flags & drawable_flags::CLUSTERED != 0 {
            let shown = if level != NONE {
                into
            } else if fade != 0.0 && from != NONE {
                out
            } else {
                continue;
            };
            // (a level with no batch is not a mesh level: nothing stands for it, and the rules below list nothing)
            if shown != 0 && columns.flags_of(shown) & batch_flags::IMPOSTOR == 0 {
                continue;
            }
        }
        // Steady, or the same batch both ways: one instance, whole.
        if fade == 0.0 || into == out {
            sink.push(into, sort_id, row, 0.0, 0);
            continue;
        }
        // Fading between two batches (either may be none: a fade from or to a culled level). Each copy is in its
        // batch's fading twin with its own value; a row that cannot fade shows the level that shows more.
        let gone = outgoing_of(fade);
        let (into_twin, out_twin) = (columns.twin_of(into), columns.twin_of(out));
        let fades = flags & drawable_flags::FADE != 0
            && (into == 0 || into_twin != 0)
            && (out == 0 || out_twin != 0);
        if fades {
            sink.push(into_twin, sort_id, row, fade, 0);
            sink.push(out_twin, sort_id, row, gone, OUTGOING);
        } else {
            let shown = if gone < 0.5 { out } else { into };
            sink.push(shown, sort_id, row, 0.0, 0);
        }
    }
}

/// The casters pass (kind 1): rule 2.
pub(super) fn casters_pass(columns: &Columns, block: &Block, sink: &mut Sink) {
    let slots = block.levels.len();
    for row in 1..columns.flags.len() {
        let flags = columns.flags[row];
        if flags & CASTS != CASTS {
            continue;
        }
        let slot = columns.vis_slot[row] as usize;
        let (level, from, fade, caster) = if slot < slots {
            (
                block.levels[slot],
                block.fade_levels[slot],
                block.fade[slot],
                block.caster_levels[slot],
            )
        } else {
            (0, NONE, 0.0, 0)
        };
        if caster == NONE {
            continue;
        }
        let batches = &columns.caster_batch[row];
        let sort_id = columns.sort_id[row];
        // While the pass's view fades the row between two levels that cast with different batches, both cast, each
        // with the view's value, so the shadow is dithered as the row is on screen.
        if fade != 0.0 && level != NONE && from != NONE && flags & drawable_flags::FADE != 0 {
            let (into, out) = (batch_at(batches, level), batch_at(batches, from));
            let (into_twin, out_twin) = (columns.twin_of(into), columns.twin_of(out));
            if into != out && into_twin != 0 && out_twin != 0 {
                sink.push(into_twin, sort_id, row, fade, 0);
                sink.push(out_twin, sort_id, row, outgoing_of(fade), OUTGOING);
                continue;
            }
        }
        sink.push(batch_at(batches, caster), sort_id, row, 0.0, 0);
    }
}
