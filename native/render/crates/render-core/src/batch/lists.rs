//! The list rules (`proof-layouts.md` section 3.2, after `prepareViews` in `meshes.ts` and `MeshBatches.add`): which
//! instances a pass draws, each with its batch row, its place in the batch's order and its fade value.
//!
//! **One rule, two readers.** [`view_row`] and [`casters_row`] say what one row lists in a pass for one set of view
//! inputs: at most two instances, the two copies of a crossfade ([`Shown`]). The walk ([`view_pass`],
//! [`casters_pass`]) asks them for every row of the drawable table's hot columns and puts what they list in a
//! [`Sink`], 16 bytes an instance; the rows themselves are not touched again until the streams are written. The
//! frame that only changes view inputs (`delta.rs`) asks them for the rows whose inputs changed, once with last
//! frame's inputs and once with this frame's, and so lists exactly what the walk would.
//!
//! The rules are written out in the parent module's documentation. Nothing here does arithmetic on a value that is
//! published but the outgoing copy's fade, `max(-f, 0)`, which is one negation and one comparison of 32-bit floats:
//! the scalar and the SIMD build list the same instances with the same bits.

use render_abi::drawable_flags;
use render_abi::tables::{batch_flags, pass_flags, pass_kind, static_block_flags};

/// A view input's `levels` for a row the view's level-of-detail culled, `fade_levels` for no outgoing level, and
/// `caster_levels` for a row that does not cast.
const NONE: u8 = 255;

/// The flags of a row a pass can draw.
pub(super) const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;

/// The flags of a row the casters pass can draw.
const CASTS: u16 = DRAWN | drawable_flags::CAST_SHADOW;

/// Bit 0 of [`Listed::row`] and of `Placed::row`: the instance is the outgoing copy of a crossfade. The drawable
/// row is the rest (`row >> 1`), so the order of two instances of one batch with one `sort_id` is by row, and a
/// row's incoming copy comes before its outgoing one.
pub(super) const OUTGOING: u32 = 1;

/// One listed instance, as the walk found it: 16 bytes. In order by batch row, then as a range has its instances.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
#[repr(C)]
pub(super) struct Listed {
    pub batch: u32,
    pub sort_id: u32,
    /// The drawable row times two, plus [`OUTGOING`].
    pub row: u32,
    /// The instance's fade value, as its bits.
    pub fade: u32,
}

/// The hot columns of the drawable table, each cut to the rows a pass walks, the two columns of the batch table and
/// the three of the static block table the rules read.
pub(super) struct Columns<'a> {
    pub flags: &'a [u16],
    pub layer_mask: &'a [u32],
    pub vis_slot: &'a [u32],
    pub sort_id: &'a [u32],
    pub level_batch: &'a [[u32; 8]],
    pub caster_batch: &'a [[u32; 8]],
    /// The static block each row is a drawable of (`Drawable.block`, task D24): a row of the static block table; 0
    /// none.
    pub block: &'a [u32],
    pub batch_flags: &'a [u16],
    pub fade_batch: &'a [u32],
    /// The static block table's `flags`, `layer_mask` and `fade`, by block row.
    pub block_flags: &'a [u16],
    pub block_layers: &'a [u32],
    pub block_fade: &'a [f32],
}

impl Columns<'_> {
    /// Drawable row `row`'s block as the rules read it (rule 4): `None` when the block hides the row (a row the
    /// static block table has not, or has not live, or whose `layer_mask` does not meet the row's), else the block's
    /// `fade` (0 for a row of no block, and for a block that is whole).
    #[inline(always)]
    fn block_of(&self, row: usize) -> Option<f32> {
        let block = match self.block.get(row) {
            Some(&block) if block != 0 => block as usize,
            _ => return Some(0.0),
        };
        match (
            self.block_flags.get(block),
            self.block_layers.get(block),
            self.block_fade.get(block),
        ) {
            (Some(&flags), Some(&layers), Some(&fade))
                if flags & static_block_flags::LIVE != 0 && layers & self.layer_mask[row] != 0 =>
            {
                Some(fade)
            }
            _ => None,
        }
    }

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

    /// `batch` as a batch that lists: 0 (none) for a row the table does not have.
    #[inline]
    fn listing(&self, batch: u32) -> u32 {
        if (batch as usize) < self.batch_flags.len() {
            batch
        } else {
            0
        }
    }
}

/// One slot of a view's inputs.
#[derive(Clone, Copy, Debug)]
pub(super) struct Inputs {
    pub level: u8,
    pub hidden: u8,
    pub from: u8,
    pub caster: u8,
    pub fade: f32,
}

impl Inputs {
    /// What a row without a slot reads, and every row of a pass whose view has no block.
    const NO_SLOT: Inputs = Inputs {
        level: 0,
        hidden: 0,
        from: NONE,
        caster: 0,
        fade: 0.0,
    };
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

impl<'a> Block<'a> {
    /// View `view`'s block of inputs that hold `vis_slots` slots a view, one view's after another's; empty for a
    /// view they do not hold.
    pub fn view(&self, view: usize, vis_slots: usize) -> Block<'a> {
        let at = view * vis_slots..(view + 1) * vis_slots;
        if at.end > self.levels.len() {
            return Block::default();
        }
        Block {
            levels: &self.levels[at.clone()],
            hidden: &self.hidden[at.clone()],
            fade_levels: &self.fade_levels[at.clone()],
            caster_levels: &self.caster_levels[at.clone()],
            fade: &self.fade[at],
        }
    }

    /// The inputs of the row whose visibility slot is `slot`.
    #[inline]
    pub fn at(&self, slot: usize) -> Inputs {
        if slot < self.levels.len() {
            Inputs {
                level: self.levels[slot],
                hidden: self.hidden[slot],
                from: self.fade_levels[slot],
                caster: self.caster_levels[slot],
                fade: self.fade[slot],
            }
        } else {
            Inputs::NO_SLOT
        }
    }
}

/// Where a pass's walk reads the inputs of a row: by its drawable row, its visibility slot, or both.
pub(super) trait InputsOf {
    /// The inputs of drawable row `row`, whose visibility slot is `slot`.
    fn inputs(&self, row: usize, slot: usize) -> Inputs;
}

/// The host's inputs alone (the proof's frame): by slot.
impl InputsOf for Block<'_> {
    #[inline(always)]
    fn inputs(&self, _row: usize, slot: usize) -> Inputs {
        self.at(slot)
    }
}

/// One view's levels as the core's level-of-detail stage publishes them (`LodOut`): by drawable row, `rows` entries
/// a column and `rows.div_ceil(32)` words of the `fading` bit set. Empty for a view without a block: every row then
/// reads as a row without a slot.
#[derive(Clone, Copy, Default)]
pub(super) struct RowLevels<'a> {
    pub levels: &'a [u8],
    pub fade_levels: &'a [u8],
    pub fade: &'a [f32],
    pub caster_levels: &'a [u8],
    pub fading: &'a [u32],
}

impl RowLevels<'_> {
    /// Drawable row `row`'s levels, with `hidden` 0. The outgoing level and the fade value are read only where the
    /// row's `fading` bit is set (the stage's contract: set when `fade != 0` and the two levels differ); elsewhere the
    /// row is steady, which lists what a fade between equal levels lists. A row past the block reads as a row
    /// without a slot.
    #[inline(always)]
    fn at(&self, row: usize) -> Inputs {
        if row >= self.levels.len()
            || row >= self.fade_levels.len()
            || row >= self.fade.len()
            || row >= self.caster_levels.len()
        {
            return Inputs::NO_SLOT;
        }
        let fading = match self.fading.get(row >> 5) {
            Some(word) => word >> (row & 31) & 1 != 0,
            None => false,
        };
        Inputs {
            level: self.levels[row],
            hidden: 0,
            from: if fading { self.fade_levels[row] } else { NONE },
            caster: self.caster_levels[row],
            fade: if fading { self.fade[row] } else { 0.0 },
        }
    }
}

/// A view's `hidden` for a row the core's occlusion stage hides (`OcclusionOut`), as the host writes it for a row
/// its own occlusion hid.
pub(super) const OCCLUDED: u8 = 2;

/// A view's inputs once a stage of the core gives some of them: the levels from the level-of-detail stage when
/// `levels` is there (by drawable row), the host's otherwise (by slot); `hidden` is the host's, by slot, or
/// [`OCCLUDED`] where the view's bit of the occlusion stage's set is (`occluded`, by drawable row; empty when the
/// stage tested nothing in the view). A row is hidden when either says so.
#[derive(Clone, Copy, Default)]
pub(super) struct CoreInputs<'a> {
    pub host: Block<'a>,
    pub levels: Option<RowLevels<'a>>,
    pub occluded: &'a [u32],
}

impl InputsOf for CoreInputs<'_> {
    #[inline(always)]
    fn inputs(&self, row: usize, slot: usize) -> Inputs {
        let host = self.host.at(slot);
        let mut inputs = match &self.levels {
            Some(levels) => levels.at(row),
            None => host,
        };
        let occluded = match self.occluded.get(row >> 5) {
            Some(word) => (word >> (row & 31) & 1) as u8,
            None => 0,
        };
        // the host's value where it hid the row, the occlusion stage's where only that did
        inputs.hidden = if host.hidden != 0 {
            host.hidden
        } else {
            occluded * OCCLUDED
        };
        inputs
    }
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

/// What one row lists in one pass: its incoming copy (or its only instance) and the outgoing copy of a crossfade,
/// each a batch row (0: none) and a fade value. A batch row the table does not have is none here.
#[derive(Clone, Copy, Debug)]
pub(super) struct Shown {
    pub batch: [u32; 2],
    pub fade: [f32; 2],
}

impl Shown {
    /// The row lists nothing.
    const NOTHING: Shown = Shown {
        batch: [0; 2],
        fade: [0.0; 2],
    };

    /// One instance, without a fade.
    #[inline]
    fn whole(columns: &Columns, batch: u32) -> Shown {
        Shown {
            batch: [columns.listing(batch), 0],
            fade: [0.0; 2],
        }
    }

    /// One instance of a row whose block fades by `fade` (an HLOD proxy, rule 4): in `batch`'s fading twin with
    /// `fade`; whole in `batch` while the block is whole, or when the batch has no twin.
    #[inline]
    fn of_block(columns: &Columns, batch: u32, fade: f32) -> Shown {
        let twin = columns.twin_of(batch);
        if fade != 0.0 && twin != 0 {
            Shown {
                batch: [columns.listing(twin), 0],
                fade: [fade, 0.0],
            }
        } else {
            Shown::whole(columns, batch)
        }
    }

    /// The two copies of a crossfade, each in its batch (either may be none).
    #[inline]
    fn fading(columns: &Columns, into: u32, fade: f32, out: u32, gone: f32) -> Shown {
        Shown {
            batch: [columns.listing(into), columns.listing(out)],
            fade: [fade, gone],
        }
    }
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
    /// Lists one instance of drawable row `row` in batch row `batch`. The null batch lists nothing.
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

    /// Lists what `shown` says of drawable row `row`: the incoming copy, then the outgoing one.
    #[inline]
    fn list(&mut self, shown: &Shown, sort_id: u32, row: usize) {
        self.push(shown.batch[0], sort_id, row, shown.fade[0], 0);
        self.push(shown.batch[1], sort_id, row, shown.fade[1], OUTGOING);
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

/// What drawable row `row` lists in the view pass `pass` (kind 0) with the inputs `inputs`: rule 1. (Always in line:
/// the walk calls it for every row of every pass, and a call there costs half as much again as the rule.)
#[inline(always)]
fn view_row(columns: &Columns, pass: &PassRow, row: usize, inputs: Inputs) -> Shown {
    let flags = columns.flags[row];
    if flags & DRAWN != DRAWN || columns.layer_mask[row] & pass.layers == 0 {
        return Shown::NOTHING;
    }
    // Rule 4: a row of a static block draws while the block shows it, faded as the block is.
    let Some(block_fade) = columns.block_of(row) else {
        return Shown::NOTHING;
    };
    let Inputs {
        level,
        hidden,
        from,
        fade,
        ..
    } = inputs;
    let batches = &columns.level_batch[row];
    let into = batch_at(batches, level);

    // Not seen. A geometry pass (the core's frame) lists it in no case (ruling R147): the core's GPU cull tests what
    // the CPU left, and neither an instance that moved nor anything in a view's first frame, so a hidden row it was
    // given would be drawn. A view pass (the hybrid frame's, drawn by the host) keeps it in its level's batch, whole,
    // when the host's own GPU cull takes the pass: that cull tests every instance, against the planes too.
    if hidden != 0 {
        if pass.kind != pass_kind::GEOMETRY
            && pass.flags & pass_flags::SEEN_ONLY == 0
            && columns.flags_of(into) & batch_flags::GPU_CULLED != 0
        {
            return Shown::of_block(columns, into, block_fade);
        }
        return Shown::NOTHING;
    }
    // The outgoing level only counts while the view fades the row.
    let out = if fade != 0.0 {
        batch_at(batches, from)
    } else {
        0
    };
    // Clusters: a clustered row's clusters draw instead of its mesh levels; its impostor is still an instance.
    if pass.flags & pass_flags::CLUSTERS != 0 && flags & drawable_flags::CLUSTERED != 0 {
        let shown = if level != NONE {
            into
        } else if fade != 0.0 && from != NONE {
            out
        } else {
            return Shown::NOTHING;
        };
        // (a level with no batch is not a mesh level: nothing stands for it, and the rules below list nothing)
        if shown != 0 && columns.flags_of(shown) & batch_flags::IMPOSTOR == 0 {
            return Shown::NOTHING;
        }
    }
    // Steady, or the same batch both ways: one instance, whole (or as its block fades).
    if fade == 0.0 || into == out {
        return Shown::of_block(columns, into, block_fade);
    }
    // Fading between two batches (either may be none: a fade from or to a culled level). Each copy is in its
    // batch's fading twin with its own value; a row that cannot fade shows the level that shows more.
    let gone = outgoing_of(fade);
    let (into_twin, out_twin) = (columns.twin_of(into), columns.twin_of(out));
    let fades = flags & drawable_flags::FADE != 0
        && (into == 0 || into_twin != 0)
        && (out == 0 || out_twin != 0);
    if fades {
        Shown::fading(columns, into_twin, fade, out_twin, gone)
    } else {
        Shown::whole(columns, if gone < 0.5 { out } else { into })
    }
}

/// What drawable row `row` lists in the casters pass (kind 1) with the inputs `inputs`: rule 2.
#[inline(always)]
fn casters_row(columns: &Columns, row: usize, inputs: Inputs) -> Shown {
    let flags = columns.flags[row];
    if flags & CASTS != CASTS {
        return Shown::NOTHING;
    }
    let Inputs {
        level,
        from,
        fade,
        caster,
        ..
    } = inputs;
    if caster == NONE {
        return Shown::NOTHING;
    }
    // Rule 4: a row of a static block casts while the block shows it, dithered as the block fades.
    let Some(block_fade) = columns.block_of(row) else {
        return Shown::NOTHING;
    };
    let batches = &columns.caster_batch[row];
    // While the pass's view fades the row between two levels that cast with different batches, both cast, each
    // with the view's value, so the shadow is dithered as the row is on screen.
    if fade != 0.0 && level != NONE && from != NONE && flags & drawable_flags::FADE != 0 {
        let (into, out) = (batch_at(batches, level), batch_at(batches, from));
        let (into_twin, out_twin) = (columns.twin_of(into), columns.twin_of(out));
        if into != out && into_twin != 0 && out_twin != 0 {
            return Shown::fading(columns, into_twin, fade, out_twin, outgoing_of(fade));
        }
    }
    Shown::of_block(columns, batch_at(batches, caster), block_fade)
}

/// What drawable row `row` lists in `pass`, a view pass or the casters pass, with the inputs `inputs`.
#[inline(never)]
pub(super) fn row_of(
    columns: &Columns,
    pass: &PassRow,
    casters: bool,
    row: usize,
    inputs: Inputs,
) -> Shown {
    if casters {
        casters_row(columns, row, inputs)
    } else {
        view_row(columns, pass, row, inputs)
    }
}

/// A view pass (kind 0): rule 1, for every row, with the inputs `block` gives.
pub(super) fn view_pass<I: InputsOf>(
    columns: &Columns,
    block: &I,
    pass: &PassRow,
    sink: &mut Sink,
) {
    for row in 1..columns.flags.len() {
        if columns.flags[row] & DRAWN != DRAWN {
            continue;
        }
        let inputs = block.inputs(row, columns.vis_slot[row] as usize);
        let shown = view_row(columns, pass, row, inputs);
        sink.list(&shown, columns.sort_id[row], row);
    }
}

/// The casters pass (kind 1): rule 2, for every row, with the inputs `block` gives.
pub(super) fn casters_pass<I: InputsOf>(columns: &Columns, block: &I, sink: &mut Sink) {
    for row in 1..columns.flags.len() {
        if columns.flags[row] & CASTS != CASTS {
            continue;
        }
        let inputs = block.inputs(row, columns.vis_slot[row] as usize);
        let shown = casters_row(columns, row, inputs);
        sink.list(&shown, columns.sort_id[row], row);
    }
}
