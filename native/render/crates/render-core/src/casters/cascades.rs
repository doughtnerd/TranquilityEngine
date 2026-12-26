//! The cascade passes (pass rows of kind 2; `proof-layouts.md` sections 2.6, 2.7 and 3.2; ruling R46): for each, the
//! casters pass's instances that reach the cascade and are big enough to see, split by the pass's `which` and its
//! `clusters` flag, appended to the pass ranges (table 10) and the instance streams (table 13) after batching's.
//!
//! **The rule is `vis-cull`'s, run by `vis-cull`** (ADR 0739, `visibility/casterCulling.ts`): the stage writes every
//! casting instance's world box into `vis_cull::Casters`' six columns (min x, y, z, max x, y, z) while it builds the
//! caster rows, and one `cull` call a cascade view tests them all against the view's planes (up to 16, pointing
//! inwards, a box kept while its corner furthest along each plane's normal is within a millimetre of it) and its
//! small-caster rule (`caster_size`: the camera's place and the smallest radius over distance; a threshold that is
//! not above 0 is no rule, as `shadowPasses.ts`'s `sizeFor`). Nothing of the rule is written here. `vis-cull`'s loop
//! is plain 32-bit arithmetic over columns, which the compiler vectorises (simd128 in the module); it has no fused
//! product and uses no `myco-simd` vector, so every build gives the same bits.
//!
//! **Which instances a pass takes** (`meshBatches.ts`'s `wanted`): the ones the cascade keeps (a still pass and a pass
//! of every caster by the view's six box planes alone, a moving pass by the camera's shadowed sides after them too:
//! R113); of those, with `which` still or moving, the ones that are (the caster rows' `moving`: moved within their
//! settle frames, skinned, fading or `shadow_moves`); and with the `clusters` flag, not the drawables flagged `clustered` (unless their batch is an impostor), which the cluster
//! passes draw. A batch flagged `host_casts` (R58: the host's own shadow pass draws its casters this frame) gives a
//! cascade pass none of its instances; the casters pass still lists them.
//!
//! **Order.** Passes in row order (the host writes kinds 0 and 1 before any of kind 2, so the list stays sorted by
//! pass); inside a pass the casters pass's ranges in their order (by batch row), and inside a range the casters
//! pass's instances in their order (ascending `sort_id`): a cascade's entries are the casters pass's entries that
//! pass, copied whole (`inst_fade` where the batch has `fade`, `inst_st` where it has `lightmap`).
//!
//! **Full lists.** A range that finds table 10 full is left out with its instances; instances that find the streams
//! full are left out from the end of their range. Both are counted, and nothing is written past a list's rows. Each
//! pass that lost a range or an instance so is named once to the caller (`build`'s `cut`), so the layer it draws is
//! never kept as whole by the shadow plan's cache (`super::run_with`).

use render_abi::tables::{batch_flags, pass_flags, pass_which, range_flags};

use crate::batch::PassSpan;

/// A casting instance's bits in the split scratch: it moves (the cascades' rule), its batch is drawn through clusters,
/// and it moves by the local maps' rule (task C19: moved within the settle frames, never doubled), which a local light's
/// still and moving passes split by.
pub(super) const MOVING: u8 = 1;
pub(super) const CLUSTERED: u8 = 2;
pub(super) const LOCAL_MOVING: u8 = 4;

/// The planes a cascade view holds.
const MOST_PLANES: usize = 16;
/// The planes of a cascade view's box (the plan's six, before any shadowed side).
const BOX_PLANES: usize = 6;

/// The casters pass's part of table 10, as the row loop and this one both walk it.
#[derive(Clone, Copy)]
pub(super) struct Source<'a> {
    pub batch: &'a [u32],
    pub first: &'a [u32],
    pub count: &'a [u32],
    /// How many entries of the streams are batching's: a source range lies below it.
    pub entries: u32,
    /// How many instances the scratch holds: the ones past it have no box and no split bits.
    pub slots: u32,
}

impl Source<'_> {
    /// Range `at`'s batch row and its instances `first..first + count`, cut to what batching wrote and to the
    /// scratch's room after the `slot` instances before it. Both loops cut alike, so an instance has one slot.
    #[inline]
    pub fn range(&self, at: usize, slot: u32) -> (u32, u32, u32) {
        let first = self.first[at].min(self.entries);
        let count = self.count[at]
            .min(self.entries - first)
            .min(self.slots.saturating_sub(slot));
        (self.batch[at], first, count)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.batch.len().min(self.first.len()).min(self.count.len())
    }
}

/// One column of the streams: batching's entries, read, and the entries after them, written.
pub(super) struct Stream<'a, T> {
    pub from: &'a [T],
    pub to: &'a mut [T],
}

impl<T: Copy> Stream<'_, T> {
    /// Entries `picks` of batching's part to `at..` of the rest.
    #[inline]
    fn copy(&mut self, picks: &[u32], at: usize) {
        for (to, &pick) in self.to[at..at + picks.len()].iter_mut().zip(picks) {
            *to = self.from[pick as usize];
        }
    }
}

/// The tables the loop reads and writes.
pub(super) struct Tables<'a> {
    /// The pass rows written this frame.
    pub kind: &'a [u8],
    pub which: &'a [u8],
    pub flags: &'a [u16],
    pub view: &'a [u16],
    /// The cascade views written this frame.
    pub plane_count: &'a [u8],
    pub planes: &'a [[f32; 64]],
    pub caster_size: &'a [[f32; 4]],
    /// The cascade views' matrices and map sizes, for a cascade's texel (task D24).
    pub view_projection: &'a [[f32; 16]],
    pub map_size: &'a [u16],
    /// The cascade views' layers, and the first layer of a plain map (`render_plan::shadows::cascade_layers`): a row
    /// at or past it is a plain map, drawn every frame and never kept (R113a).
    pub layer: &'a [u8],
    pub plain_first: u32,
    /// The cascade views' splits (near and far metres along the followed view): a kept cascade's small-caster rule
    /// is held at its near split (R113a).
    pub split: &'a [[f32; 2]],
    /// The drawables' static block rows (`Drawable.block`, 0 none) and the static block table's `caster_texel` (task
    /// D24): an HLOD proxy casts only into a cascade whose texel is at least its own.
    pub drawable_block: &'a [u32],
    pub block_texel: &'a [f32],
    /// The batch rows' flags.
    pub batch_flags: &'a [u16],
    /// Table 10 after batching's rows.
    pub range_pass: &'a mut [u16],
    pub range_flags: &'a mut [u16],
    pub range_batch: &'a mut [u32],
    pub range_first: &'a mut [u32],
    pub range_count: &'a mut [u32],
    /// Table 13.
    pub world: Stream<'a, [f32; 16]>,
    pub prev: Stream<'a, [f32; 16]>,
    pub fade: Stream<'a, f32>,
    pub st: Stream<'a, [f32; 4]>,
    pub row: Stream<'a, u32>,
}

/// What the loop wrote and what it left out.
#[derive(Clone, Copy, Default)]
pub(super) struct Built {
    /// Passes of the first kind built (the cascades).
    pub passes: u32,
    /// Passes of the other kinds built (task C7a: the local lights' views, kinds 3 and 4).
    pub local_passes: u32,
    /// Rows of table 10 and entries of the streams written here, after batching's.
    pub ranges: u32,
    pub instances: u32,
    pub ranges_left_out: u32,
    pub instances_left_out: u32,
}

/// The texel of a cascade whose orthographic view-projection is `m` (column-major) on a `map_size` map: the map's
/// width in metres (2 over the length of the matrix's x row, the view's right axis scaled by 2 / width) over its
/// texels. Infinite for a map of no size or a degenerate matrix (every proxy casts).
#[inline]
pub(super) fn cascade_texel(m: &[f32; 16], map_size: u16) -> f32 {
    let scale = libm::sqrtf(m[0] * m[0] + m[4] * m[4] + m[8] * m[8]);
    if map_size == 0 || !(scale > 0.0) {
        return f32::INFINITY;
    }
    2.0 / (scale * f32::from(map_size))
}

/// Whether the casters-pass entry `entry` casts into a map of texel `texel`: any instance but an HLOD proxy's, and a
/// proxy's when the texel is at least its block's `caster_texel` (0: every map; the engine's `hlodCasterTexel` rule,
/// ADR 0786 §2.4 "Shadows": a proxy casts into the coarse levels only).
#[inline]
fn casts_at(tables: &Tables<'_>, entry: u32, texel: f32) -> bool {
    let row = tables.row.from.get(entry as usize).copied().unwrap_or(0) as usize;
    let block = tables.drawable_block.get(row).copied().unwrap_or(0) as usize;
    if block == 0 {
        return true;
    }
    let least = tables.block_texel.get(block).copied().unwrap_or(0.0);
    !(least > 0.0) || texel >= least
}

/// Builds every pass of the kinds `kinds` (the first counted as [`Built::passes`], the rest as
/// [`Built::local_passes`]): its span into `spans`, its ranges and its instances. Batching wrote `base.0` rows of
/// table 10 and `base.1` entries of the streams, which the spans and the ranges' `first` count. `slots` instances have
/// their boxes in `cull` and their bits in `split`.
///
/// *(Task C7a.)* A local light's view (a spot map, kind 3; a point light's face, kind 4) is built by the same rule
/// over its cascade view row: the plan writes the view's six frustum planes (the near plane at `LOCAL_SHADOW_NEAR`,
/// the far plane at the light's range: inside the range and the face's frustum) and no size rule (`caster_size` 0: a
/// local light's `casterThreshold` is 0, `lighting.ts`), so a face draws the casters pass's instances whose box reaches
/// its frustum, split by `which`. A box outside the frustum draws nothing in Babylon's map either (no depth clamp on a
/// local map), so the map is the same as with `localShadows.ts`' reach planes (C18's lists, [`super::local`]).
///
/// `cut` is called once for each pass row whose list lost a range or instances to a full table or stream (the module's
/// notes): its list is not every caster it reaches.
#[allow(clippy::too_many_arguments)]
pub(super) fn build(
    kinds: &[u8],
    tables: &mut Tables<'_>,
    source: Source<'_>,
    base: (u32, u32),
    slots: u32,
    cull: &mut vis_cull::Casters,
    split: &[u8],
    picks: &mut [u32],
    spans: &mut [PassSpan],
    cut: &mut dyn FnMut(usize),
) -> Built {
    let mut built = Built::default();
    let range_room = tables.range_pass.len();
    let entry_room = tables.world.to.len();
    // the cascade view and the planes of it the answer in `cull` is of
    let mut culled = (usize::MAX, 0usize, false);
    for pass in 0..tables.kind.len().min(spans.len()) {
        let kind = tables.kind[pass];
        if !kinds.contains(&kind) {
            continue;
        }
        if kinds.first() == Some(&kind) {
            built.passes += 1;
        } else {
            built.local_passes += 1;
        }
        let mut span = PassSpan {
            first_range: base.0 + built.ranges,
            ranges: 0,
            first_instance: base.1 + built.instances,
            instances: 0,
        };
        let view = tables.view[pass] as usize;
        if view >= tables.plane_count.len() || slots == 0 {
            // a cascade view that was not written, or nothing casts: the pass draws nothing
            spans[pass] = span;
            continue;
        }
        // R113 (one scene, one shadow map): a pass whose layer may be kept (the still casters', every caster's) tests
        // the view's six box planes alone, so what a kept layer holds is a function of its box and its casters, never
        // of the camera that was there when it was drawn. The planes after them, the camera's shadowed sides (task C18:
        // `shadowPasses.ts`' `shadowedSides`), only the moving pass, drawn over a restored copy and used in its frame
        // alone, where they cannot change a texel the camera sees. (Babylon's `cascadeCasterList` adds them unless
        // `which` is "still": its list of every caster gives another map than its still list, R107.)
        let mut planes = (tables.plane_count[view] as usize).min(MOST_PLANES);
        if tables.which[pass] != pass_which::MOVING {
            planes = planes.min(BOX_PLANES);
        }
        // R113a: every pass of a cascade (still, moving, whole; not a plain map, which is drawn every frame and never
        // kept) drops a small caster by the layer alone (`render_plan::shadows::layer_big_enough`: its radius against
        // the threshold at the cascade's near split), not by the camera's eye (`vis-cull`'s rule, a plain map's): a
        // mover is in the layer whether the moving pass drew it over the kept layer or the layer was drawn whole
        let [x, y, z, threshold] = tables.caster_size[view];
        let cascaded = tables.layer.get(view).is_some_and(|&l| u32::from(l) < tables.plain_first);
        let by_layer = kinds.first() == Some(&kind) && cascaded && threshold > 0.0;
        if culled != (view, planes, by_layer) {
            let size = (threshold > 0.0 && !by_layer).then_some(vis_cull::Size {
                eye: [x, y, z],
                threshold,
            });
            cull.cull(0, slots as usize, &tables.planes[view][..planes * 4], size);
            culled = (view, planes, by_layer);
        }
        let inside = cull.inside(0);
        // the boxes' six columns (min x, y, z, max x, y, z), each `column` long
        let column = cull.boxes.len() / 6;
        let near = tables.split.get(view).map_or(0.0, |s| s[0]);
        let resolves = |slot: usize| {
            if !by_layer {
                return true;
            }
            let b = [0, 1, 2, 3, 4, 5].map(|c| cull.boxes[c * column + slot]);
            render_plan::shadows::layer_big_enough(&b, near, threshold)
        };
        // a local light's view splits by the local maps' mover rule, a cascade by its own
        let moves = if kinds.first() == Some(&kind) {
            MOVING
        } else {
            LOCAL_MOVING
        };
        let (mut reject, require) = match tables.which[pass] {
            pass_which::STILL => (moves, 0),
            pass_which::MOVING => (0, moves),
            _ => (0, 0),
        };
        if tables.flags[pass] & pass_flags::CLUSTERS != 0 {
            reject |= CLUSTERED;
        }

        // A cascade's texel (metres a map texel spans), against which an HLOD proxy's `caster_texel` is held; a local
        // light's view takes every proxy (its texel infinite).
        let texel = if kinds.first() == Some(&kind) {
            cascade_texel(&tables.view_projection[view], tables.map_size[view])
        } else {
            f32::INFINITY
        };
        let lost_before = (built.ranges_left_out, built.instances_left_out);
        let mut slot = 0u32;
        for at in 0..source.len() {
            let (batch, first, count) = source.range(at, slot);
            let from = slot as usize;
            slot += count;
            let flags = tables.batch_flags.get(batch as usize).copied().unwrap_or(0);
            if flags & batch_flags::HOST_CASTS != 0 {
                // the host's own shadow pass draws this batch's casters (R58): a cascade lists none of them
                continue;
            }
            // the instances of the range the pass takes, in the range's order
            let mut kept = 0usize;
            for (i, (&inside, &bits)) in inside[from..from + count as usize]
                .iter()
                .zip(&split[from..from + count as usize])
                .enumerate()
            {
                let entry = first + i as u32;
                picks[kept] = entry;
                kept += usize::from(
                    inside != 0
                        && bits & reject == 0
                        && bits & require == require
                        && casts_at(tables, entry, texel)
                        && resolves(from + i),
                );
            }
            if kept == 0 {
                continue;
            }
            let range = built.ranges as usize;
            let entry = built.instances as usize;
            let fits = kept.min(entry_room - entry);
            built.instances_left_out += (kept - fits) as u32;
            if range >= range_room || fits == 0 {
                built.ranges_left_out += 1;
                built.instances_left_out += fits as u32;
                continue;
            }
            let picks = &picks[..fits];
            tables.world.copy(picks, entry);
            tables.prev.copy(picks, entry);
            tables.row.copy(picks, entry);
            if flags & batch_flags::FADE != 0 {
                tables.fade.copy(picks, entry);
            }
            if flags & batch_flags::LIGHTMAP != 0 {
                tables.st.copy(picks, entry);
            }
            tables.range_pass[range] = pass as u16;
            // nothing is kept of last frame's range to compare with: the adapter uploads
            tables.range_flags[range] = range_flags::CHANGED;
            tables.range_batch[range] = batch;
            tables.range_first[range] = base.1 + built.instances;
            tables.range_count[range] = fits as u32;
            built.ranges += 1;
            built.instances += fits as u32;
            span.ranges += 1;
            span.instances += fits as u32;
        }
        spans[pass] = span;
        if (built.ranges_left_out, built.instances_left_out) != lost_before {
            cut(pass);
        }
    }
    built
}
