//! What batching keeps of last frame's inputs by drawable row, so a frame's lists can be made from last frame's
//! whatever changed (task B6b): the columns the list rules read ([`Rules`]), the levels and occlusion bits the core's
//! stages gave ([`Levels`]), the rows of each visibility slot ([`Chains`]), the static block table's rule columns and
//! the rows of each block ([`Blocks`], task D24b), and the rows whose part in the lists may have changed, by view
//! ([`Touched`]).
//!
//! **What a row listed last frame is the rule applied to last frame's inputs.** [`lists::row_of`] reads the row's
//! columns, its batch rows' flags and its view inputs; batching keeps the first and the third, as they were when the
//! lists were made, and makes its lists from last frame's only on a frame whose batch rows were not written (so the
//! second are last frame's too). A row's copy is taken again whenever the frame's log names it, written or freed, so
//! keeping the copies costs a write a change; on a frame read whole, or whose shape changed, every row is copied.
//!
//! **Which rows to ask** is the union, per view, of: the rows the log names (in every view), the rows of the slots
//! whose host inputs changed (`delta::changed_slots`, through [`Chains`]), and the rows whose levels or occlusion bit
//! from the core's stages are not the ones kept ([`Levels::differ`]). The last is a comparison of every row, the one
//! place the stage compares by drawable: 32 rows at a time, in lanes over the columns, one byte a row and a column,
//! then packed into the view's bit set. A row asked for that lists what it did gives no edit.
//!
//! Nothing here allocates after `reserve`; a refused `reserve` leaves the copies short, and then every frame walks
//! every row, as before task B6b.

use alloc::vec::Vec;

use super::grow;
use super::lists::{Columns, RowLevels, DRAWN};

/// Last frame's rule columns, by drawable row. A row at or past the rows the last frame covered is all zero: it
/// lists nothing.
#[derive(Debug, Default)]
pub(super) struct Rules {
    flags: Vec<u16>,
    layer_mask: Vec<u32>,
    vis_slot: Vec<u32>,
    sort_id: Vec<u32>,
    level_batch: Vec<[u32; 8]>,
    caster_batch: Vec<[u32; 8]>,
    /// The row's static block (task D24); the block table's own columns as last frame's lists read them are kept
    /// apart, by block row ([`Blocks`]).
    block: Vec<u32>,
}

impl Rules {
    /// Grows the copy to `rows` drawable rows. Returns whether it holds them.
    pub fn reserve(&mut self, rows: usize) -> bool {
        [
            grow(&mut self.flags, rows),
            grow(&mut self.layer_mask, rows),
            grow(&mut self.vis_slot, rows),
            grow(&mut self.sort_id, rows),
            grow(&mut self.level_batch, rows),
            grow(&mut self.caster_batch, rows),
            grow(&mut self.block, rows),
        ]
        .iter()
        .all(|status| status.is_ok())
            && self.len() >= rows
    }

    /// How many rows the copy holds.
    pub fn len(&self) -> usize {
        self.flags
            .len()
            .min(self.layer_mask.len())
            .min(self.vis_slot.len())
            .min(self.sort_id.len())
            .min(self.level_batch.len())
            .min(self.caster_batch.len())
            .min(self.block.len())
    }

    /// The copy as the rules read it: its first `rows` rows, with the batch table's columns of this frame and the
    /// block table's as last frame's lists read them (`blocks`).
    pub fn columns<'a>(&'a self, rows: usize, now: &Columns<'a>, blocks: &'a Blocks) -> Columns<'a> {
        Columns {
            flags: &self.flags[..rows],
            layer_mask: &self.layer_mask[..rows],
            vis_slot: &self.vis_slot[..rows],
            sort_id: &self.sort_id[..rows],
            level_batch: &self.level_batch[..rows],
            caster_batch: &self.caster_batch[..rows],
            block: &self.block[..rows],
            batch_flags: now.batch_flags,
            fade_batch: now.fade_batch,
            block_flags: &blocks.flags[..blocks.len],
            block_layers: &blocks.layers[..blocks.len],
            block_fade: &blocks.fade[..blocks.len],
        }
    }

    /// Row `row`'s static block as last frame had it.
    pub fn block(&self, row: usize) -> u32 {
        self.block[row]
    }

    /// Every row's static block as last frame had it, the first `rows`.
    pub fn blocks(&self, rows: usize) -> &[u32] {
        &self.block[..rows]
    }

    /// Every row of `now`; rows `now`'s length to `before` (last frame's rows, when there were more) are zeroed.
    pub fn copy_all(&mut self, now: &Columns, before: usize) {
        let rows = now.flags.len();
        self.flags[..rows].copy_from_slice(now.flags);
        self.layer_mask[..rows].copy_from_slice(now.layer_mask);
        self.vis_slot[..rows].copy_from_slice(now.vis_slot);
        self.sort_id[..rows].copy_from_slice(now.sort_id);
        self.level_batch[..rows].copy_from_slice(now.level_batch);
        self.caster_batch[..rows].copy_from_slice(now.caster_batch);
        self.block[..rows].copy_from_slice(now.block);
        let end = before.max(rows).min(self.len());
        if end > rows {
            self.flags[rows..end].fill(0);
            self.layer_mask[rows..end].fill(0);
            self.vis_slot[rows..end].fill(0);
            self.sort_id[rows..end].fill(0);
            self.level_batch[rows..end].fill([0; 8]);
            self.caster_batch[rows..end].fill([0; 8]);
            self.block[rows..end].fill(0);
        }
    }

    /// Row `row` of `now` (a freed row's columns are zero).
    pub fn copy_row(&mut self, now: &Columns, row: usize) {
        if row >= now.flags.len() || row >= self.len() {
            return;
        }
        self.flags[row] = now.flags[row];
        self.layer_mask[row] = now.layer_mask[row];
        self.vis_slot[row] = now.vis_slot[row];
        self.sort_id[row] = now.sort_id[row];
        self.level_batch[row] = now.level_batch[row];
        self.caster_batch[row] = now.caster_batch[row];
        self.block[row] = now.block[row];
    }

    /// Row `row`'s flags and slot as last frame had them.
    pub fn place(&self, row: usize) -> (u16, u32) {
        (self.flags[row], self.vis_slot[row])
    }
}

/// Last frame's static block table as the list rules read it (task D24b): each block row's `flags`, `layer_mask`
/// and `fade` (rule 4), and the drawable rows of each block, as doubly linked chains over the kept rule columns'
/// `block` (as [`Chains`] are over their slots).
///
/// **Why.** A block written (an HLOD proxy's opacity moving, a cell's layer shown or hidden, every block's bounds at a
/// render-origin move) changes nothing of a row the rules read but those three columns, and only for that block's
/// rows. So a frame compares each block row the log names with this copy; a block whose three columns are the same
/// asks nothing, one that differs asks the rules again about its rows alone (in every pass), and the lists are made
/// from last frame's as for any row the log names. The copy is taken again for the blocks that differed.
#[derive(Debug, Default)]
pub(super) struct Blocks {
    flags: Vec<u16>,
    layers: Vec<u32>,
    fade: Vec<f32>,
    /// Block rows the copy holds: the table's rows when it was last copied whole.
    len: usize,
    /// A block's first row, by block row; a row's neighbours of the same block, by drawable row (0: none).
    head: Vec<u32>,
    next: Vec<u32>,
    prev: Vec<u32>,
    /// Whether the chains are the kept rule columns' (`Rules::block`).
    pub indexed: bool,
    /// Whether the copy holds what last frame's lists read of the block table.
    pub kept: bool,
}

impl Blocks {
    /// Grows the copy to `blocks` block rows and the chains to `rows` drawable rows. Returns whether it holds them.
    pub fn reserve(&mut self, blocks: usize, rows: usize) -> bool {
        let grown = [
            grow(&mut self.flags, blocks),
            grow(&mut self.layers, blocks),
            grow(&mut self.fade, blocks),
            grow(&mut self.head, blocks),
            grow(&mut self.next, rows),
            grow(&mut self.prev, rows),
        ];
        let fits = grown.iter().all(|status| status.is_ok());
        if !fits {
            self.kept = false;
            self.indexed = false;
        }
        fits
    }

    /// Whether the copy is last frame's for a table of `blocks` rows and `rows` drawable rows.
    pub fn fits(&self, blocks: usize, rows: usize) -> bool {
        self.kept
            && self.len == blocks
            && self.flags.len().min(self.layers.len()).min(self.fade.len()).min(self.head.len()) >= blocks
            && self.next.len().min(self.prev.len()) >= rows
    }

    /// Takes every block row of `now`.
    pub fn copy_all(&mut self, now: &Columns) {
        let len = now.block_flags.len().min(now.block_layers.len()).min(now.block_fade.len());
        if self.flags.len().min(self.layers.len()).min(self.fade.len()).min(self.head.len()) < len {
            self.kept = false;
            return;
        }
        self.flags[..len].copy_from_slice(&now.block_flags[..len]);
        self.layers[..len].copy_from_slice(&now.block_layers[..len]);
        self.fade[..len].copy_from_slice(&now.block_fade[..len]);
        self.len = len;
        self.kept = true;
    }

    /// Whether block row `block` reads otherwise in `now` than in the copy (the three columns' bits).
    pub fn differs(&self, now: &Columns, block: usize) -> bool {
        if block >= self.len {
            return false;
        }
        let read = |flags: &[u16], layers: &[u32], fade: &[f32]| {
            (
                flags.get(block).copied().unwrap_or(0),
                layers.get(block).copied().unwrap_or(0),
                fade.get(block).map_or(0, |f| f.to_bits()),
            )
        };
        read(&self.flags, &self.layers, &self.fade) != read(now.block_flags, now.block_layers, now.block_fade)
    }

    /// Takes block row `block` of `now`.
    pub fn copy_block(&mut self, now: &Columns, block: usize) {
        if block >= self.len {
            return;
        }
        self.flags[block] = now.block_flags.get(block).copied().unwrap_or(0);
        self.layers[block] = now.block_layers.get(block).copied().unwrap_or(0);
        self.fade[block] = now.block_fade.get(block).copied().unwrap_or(0.0);
    }

    /// The chains of the rows whose block `block` names (the kept rule columns' `block`), over the copy's block rows.
    pub fn index(&mut self, block: &[u32]) {
        let head = &mut self.head[..self.len];
        head.fill(0);
        for row in (1..block.len().min(self.next.len())).rev() {
            if block[row] == 0 {
                continue;
            }
            if let Some(first) = head.get_mut(block[row] as usize) {
                self.next[row] = *first;
                self.prev[row] = 0;
                if *first != 0 {
                    self.prev[*first as usize] = row as u32;
                }
                *first = row as u32;
            }
        }
        self.indexed = true;
    }

    /// Moves row `row` from block `before`'s chain to block `now`'s (0, or a block past the copy: none).
    pub fn relink(&mut self, row: usize, before: u32, now: u32) {
        let chained = |block: u32| block != 0 && (block as usize) < self.len;
        let (was, is) = (chained(before), chained(now));
        if was && is && before == now {
            return;
        }
        if was {
            let (prev, next) = (self.prev[row], self.next[row]);
            if prev != 0 {
                self.next[prev as usize] = next;
            } else {
                self.head[before as usize] = next;
            }
            if next != 0 {
                self.prev[next as usize] = prev;
            }
        }
        if is {
            let first = self.head[now as usize];
            self.next[row] = first;
            self.prev[row] = 0;
            if first != 0 {
                self.prev[first as usize] = row as u32;
            }
            self.head[now as usize] = row as u32;
        }
    }

    /// Sets in `bits` every row of block `block`'s chain; returns how many, stopping once past `most`.
    pub fn mark_rows(&self, block: usize, bits: &mut [u32], most: usize) -> usize {
        let mut at = self.head.get(block).copied().unwrap_or(0) as usize;
        let mut marked = 0;
        while at != 0 && marked <= most {
            set(bits, at);
            marked += 1;
            at = self.next[at] as usize;
        }
        marked
    }
}

/// The drawn rows of each visibility slot, as doubly linked chains: `head` has a slot's first row, `next` and `prev`
/// a row's neighbours of the same slot (0: none). A row without a slot is in no chain: its inputs are always the
/// same. Kept as the rule columns are: a row the log names moves from its old slot's chain to its new one's.
#[derive(Debug, Default)]
pub(super) struct Chains {
    pub head: Vec<u32>,
    pub next: Vec<u32>,
    pub prev: Vec<u32>,
    /// Whether the chains are the rule columns' as they are kept ([`Rules`]).
    pub indexed: bool,
}

impl Chains {
    /// Grows the chains to `slots` slots and `rows` drawable rows. Returns whether they hold them.
    pub fn reserve(&mut self, slots: usize, rows: usize) -> bool {
        grow(&mut self.head, slots).is_ok()
            && grow(&mut self.next, rows).is_ok()
            && grow(&mut self.prev, rows).is_ok()
    }

    /// Whether the chains hold `slots` slots and `rows` rows.
    pub fn fits(&self, slots: usize, rows: usize) -> bool {
        self.head.len() >= slots && self.next.len() >= rows && self.prev.len() >= rows
    }

    /// The chains of `columns`' rows, over `slots` slots.
    pub fn index(&mut self, columns: &Columns, slots: usize) {
        let head = &mut self.head[..slots];
        head.fill(0);
        for row in (1..columns.flags.len()).rev() {
            if columns.flags[row] & DRAWN != DRAWN {
                continue;
            }
            if let Some(first) = head.get_mut(columns.vis_slot[row] as usize) {
                self.next[row] = *first;
                self.prev[row] = 0;
                if *first != 0 {
                    self.prev[*first as usize] = row as u32;
                }
                *first = row as u32;
            }
        }
        self.indexed = true;
    }

    /// Moves row `row` from the chain its kept place `(flags, slot)` put it in to the one `now` puts it in.
    pub fn relink(&mut self, row: usize, before: (u16, u32), now: (u16, u32), slots: usize) {
        let chained = |(flags, slot): (u16, u32)| flags & DRAWN == DRAWN && (slot as usize) < slots;
        let (was, is) = (chained(before), chained(now));
        if was && is && before.1 == now.1 {
            return;
        }
        if was {
            let (prev, next) = (self.prev[row], self.next[row]);
            if prev != 0 {
                self.next[prev as usize] = next;
            } else {
                self.head[before.1 as usize] = next;
            }
            if next != 0 {
                self.prev[next as usize] = prev;
            }
        }
        if is {
            let first = self.head[now.1 as usize];
            self.next[row] = first;
            self.prev[row] = 0;
            if first != 0 {
                self.prev[first as usize] = row as u32;
            }
            self.head[now.1 as usize] = row as u32;
        }
    }
}

/// Last frame's inputs from the core's stages, by view and drawable row: the level-of-detail stage's four columns and
/// its `fading` bits (`LodOut`), and the occlusion stage's bits (`OcclusionOut`). A view's block is `stride` rows
/// (and `words` words) long whatever the frame's rows, so a frame with more rows reads the same places.
#[derive(Debug, Default)]
pub(super) struct Levels {
    levels: Vec<u8>,
    fade_levels: Vec<u8>,
    fade: Vec<f32>,
    caster_levels: Vec<u8>,
    fading: Vec<u32>,
    occluded: Vec<u32>,
    stride: usize,
    words: usize,
    /// Whether the copy holds last frame's inputs (cleared when the stride changes, set by batching once it copied
    /// every row).
    pub kept: bool,
}

impl Levels {
    /// Grows the copy to `views` blocks of `rows` drawable rows. Returns whether it holds them.
    pub fn reserve(&mut self, views: usize, rows: usize) -> bool {
        let words = rows.div_ceil(32);
        let Some(cells) = views.checked_mul(rows) else {
            return false;
        };
        let bits = views * words;
        if rows != self.stride {
            self.kept = false;
            // a new stride: what was kept is not where it would be read, and the next frame copies every row
            self.levels.clear();
            self.fade_levels.clear();
            self.fade.clear();
            self.caster_levels.clear();
            self.fading.clear();
            self.occluded.clear();
            self.stride = 0;
            self.words = 0;
        }
        let grown = [
            grow(&mut self.levels, cells),
            grow(&mut self.fade_levels, cells),
            grow(&mut self.fade, cells),
            grow(&mut self.caster_levels, cells),
            grow(&mut self.fading, bits),
            grow(&mut self.occluded, bits),
        ];
        if !grown.iter().all(|status| status.is_ok()) {
            self.kept = false;
            return false;
        }
        self.stride = rows;
        self.words = words;
        true
    }

    /// Whether the copy holds `views` blocks of `rows` rows.
    pub fn fits(&self, views: usize, rows: usize) -> bool {
        rows <= self.stride
            && views.saturating_mul(self.stride) <= self.levels.len().min(self.fade.len())
            && views.saturating_mul(self.words) <= self.fading.len().min(self.occluded.len())
    }

    /// View `view`'s kept levels, `rows` rows of them.
    pub fn row_levels(&self, view: usize, rows: usize) -> RowLevels<'_> {
        let at = view * self.stride..view * self.stride + rows;
        let words = view * self.words..view * self.words + rows.div_ceil(32);
        RowLevels {
            levels: &self.levels[at.clone()],
            fade_levels: &self.fade_levels[at.clone()],
            fade: &self.fade[at.clone()],
            caster_levels: &self.caster_levels[at],
            fading: &self.fading[words],
        }
    }

    /// View `view`'s kept occlusion bits, `words` words of them.
    pub fn occluded(&self, view: usize, words: usize) -> &[u32] {
        &self.occluded[view * self.words..view * self.words + words]
    }

    /// Takes view `view`'s levels and bits of `now` (either may be absent: what its stage did not give), every row.
    pub fn copy_view(&mut self, view: usize, levels: Option<&RowLevels>, occluded: Option<&[u32]>) {
        let base = view * self.stride;
        let words = view * self.words;
        if let Some(now) = levels {
            let rows = now.levels.len();
            self.levels[base..base + rows].copy_from_slice(now.levels);
            self.fade_levels[base..base + rows].copy_from_slice(now.fade_levels);
            self.fade[base..base + rows].copy_from_slice(now.fade);
            self.caster_levels[base..base + rows].copy_from_slice(now.caster_levels);
            let count = now.fading.len();
            self.fading[words..words + count].copy_from_slice(now.fading);
        }
        if let Some(now) = occluded {
            self.occluded[words..words + now.len()].copy_from_slice(now);
        }
    }

    /// Takes view `view`'s levels and bits of `now` for the rows whose bits `rows` has set (bit `r % 32` of word
    /// `r / 32`).
    pub fn copy_rows(
        &mut self,
        view: usize,
        levels: Option<&RowLevels>,
        occluded: Option<&[u32]>,
        rows: &[u32],
    ) {
        let base = view * self.stride;
        let words = view * self.words;
        for (word, &bits) in rows.iter().enumerate() {
            if bits == 0 {
                continue;
            }
            if let Some(now) = levels {
                if let Some(&value) = now.fading.get(word) {
                    self.fading[words + word] = value;
                }
                let mut rest = bits;
                while rest != 0 {
                    let row = word * 32 + rest.trailing_zeros() as usize;
                    rest &= rest - 1;
                    if row >= now.levels.len() {
                        break;
                    }
                    self.levels[base + row] = now.levels[row];
                    self.fade_levels[base + row] = now.fade_levels[row];
                    self.fade[base + row] = now.fade[row];
                    self.caster_levels[base + row] = now.caster_levels[row];
                }
            }
            if let Some(&value) = occluded.and_then(|now| now.get(word)) {
                self.occluded[words + word] = value;
            }
        }
    }

    /// Sets in `out` (one bit a row, `rows.div_ceil(32)` words) the rows of view `view` whose levels or occlusion bit
    /// in `now` are not the kept ones; `levels` and `occluded` are absent for a stage that gave nothing. Returns how
    /// many bits it set.
    pub fn differ(
        &self,
        view: usize,
        levels: Option<&RowLevels>,
        occluded: Option<&[u32]>,
        rows: usize,
        out: &mut [u32],
    ) -> u32 {
        let base = view * self.stride;
        let words = view * self.words;
        let mut found = 0;
        for (word, bits) in out.iter_mut().enumerate().take(rows.div_ceil(32)) {
            let start = word * 32;
            let count = (rows - start).min(32);
            let mut differ = 0u32;
            if let Some(now) = levels {
                // one byte a row of the 32, every row compared with no way out, so the loop is compiled in lanes;
                // then packed into the word
                let at = base + start..base + start + count;
                let (levels, levels_now) =
                    (&self.levels[at.clone()], &now.levels[start..start + count]);
                let (from, from_now) = (
                    &self.fade_levels[at.clone()],
                    &now.fade_levels[start..start + count],
                );
                let (casts, casts_now) = (
                    &self.caster_levels[at.clone()],
                    &now.caster_levels[start..start + count],
                );
                let (fade, fade_now) = (&self.fade[at], &now.fade[start..start + count]);
                let mut lanes = [0u8; 32];
                for (row, lane) in lanes[..count].iter_mut().enumerate() {
                    *lane = (levels[row] ^ levels_now[row])
                        | (from[row] ^ from_now[row])
                        | (casts[row] ^ casts_now[row])
                        | u8::from(fade[row].to_bits() != fade_now[row].to_bits());
                }
                for (row, &lane) in lanes.iter().enumerate() {
                    differ |= u32::from(lane != 0) << row;
                }
                differ |= self.fading[words + word] ^ now.fading.get(word).copied().unwrap_or(0);
            }
            if let Some(now) = occluded {
                differ |= self.occluded[words + word] ^ now.get(word).copied().unwrap_or(0);
            }
            if count < 32 {
                differ &= (1u32 << count) - 1;
            }
            *bits |= differ;
            found += differ.count_ones();
        }
        found
    }
}

/// The rows to ask, as bit sets of `words` words: one a view (`views` of them), then one of the rows the log named,
/// which every pass asks.
#[derive(Debug, Default)]
pub(super) struct Touched {
    bits: Vec<u32>,
    words: usize,
    views: usize,
}

impl Touched {
    /// Grows the sets to `views` views of `rows` rows. Returns whether they hold them.
    pub fn reserve(&mut self, views: usize, rows: usize) -> bool {
        let words = rows.div_ceil(32);
        let Some(len) = views
            .checked_add(1)
            .and_then(|sets| sets.checked_mul(words))
        else {
            return false;
        };
        if !grow(&mut self.bits, len).is_ok() {
            return false;
        }
        self.words = words;
        self.views = views;
        true
    }

    /// Whether the sets hold `views` views of `rows` rows.
    pub fn fits(&self, views: usize, rows: usize) -> bool {
        views <= self.views && rows.div_ceil(32) <= self.words
    }

    /// Clears the first `words` words of every set.
    pub fn clear(&mut self, words: usize) {
        for set in 0..=self.views {
            let at = set * self.words;
            self.bits[at..at + words].fill(0);
        }
    }

    /// View `view`'s set (`words` words); empty for a view past the sets.
    pub fn view(&self, view: usize, words: usize) -> &[u32] {
        if view >= self.views {
            return &[];
        }
        &self.bits[view * self.words..view * self.words + words]
    }

    pub fn view_mut(&mut self, view: usize, words: usize) -> &mut [u32] {
        &mut self.bits[view * self.words..view * self.words + words]
    }

    /// The set of the rows the log named.
    pub fn named(&self, words: usize) -> &[u32] {
        let at = self.views * self.words;
        &self.bits[at..at + words]
    }

    pub fn named_mut(&mut self, words: usize) -> &mut [u32] {
        let at = self.views * self.words;
        &mut self.bits[at..at + words]
    }
}

/// Sets bit `row` of `bits`; nothing past them.
#[inline]
pub(super) fn set(bits: &mut [u32], row: usize) {
    if let Some(word) = bits.get_mut(row >> 5) {
        *word |= 1 << (row & 31);
    }
}
