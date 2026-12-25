//! Occlusion (task B5; `api-and-models.md` section 11's table, `architecture.md` section 3.1): for each view, the
//! occluders rasterised into a small depth buffer (`vis-raster`, already a dependency of this crate) and the
//! drawables whose bounds that buffer hides. Today the host decides it (`native/visibility`) and writes `hidden = 2`
//! into the view inputs (table 6); B5's test is that the bits equal `native/visibility`'s output.
//!
//! **Seam T3: a stub.** [`run`] publishes [`OcclusionOut::default`]: no view has a bit set, so the core occludes
//! nothing and the batch stage reads the host's `hidden` from the view inputs exactly as before. Filled by B5. The
//! batch stage reads the bits from task B6a on (the per-view draw lists); B5 and B6a decide how they combine with the
//! host's `hidden` while both exist.
//!
//! **Where it runs**: after the cull (only a drawable in a view's `vis_mask` is tested there), before LOD selection.
//!
//! **Why bit sets indexed by drawable row.** One bit a drawable a view is the smallest answer the batch stage can read
//! in its loop over rows with no indirection and no heap object or list search per drawable; 32 drawables a word let
//! it skip a word of unoccluded rows with one test, and `views × words` words for 32 views of 100,000 drawables is
//! 400 KB. The occluders, few by construction (the meshes flagged as occluders, or the nearest large ones), are a list
//! of rows a view. *(Shape chosen by seam T3; the design says "per-view occluder and occludee lists" and the stage
//! plan "visible lists", and neither fixes a layout. A view's visible drawables are its `vis_mask` bit and not its
//! occluded bit, so a list of them would repeat what the two columns already say, at four bytes a drawable.)*

use render_abi::{Capacities, Status};

use crate::published::{bit, Published};
use crate::FrameContext;

/// The stage's scratch. Empty until B5, which keeps here the depth buffer of each view, the bit sets and the occluder
/// lists [`OcclusionOut`] names.
#[derive(Debug, Default)]
pub struct OcclusionState {}

/// What [`run`] publishes for LOD selection and the batch stage. Valid until the next `frame_begin`.
///
/// A view is a row of the view table (table 7) in this frame's order; a drawable is a row of table 1. **A drawable
/// is occluded in a view** when its bit there is set: it is in the view's `vis_mask` (the frustum cull kept it) and
/// the view's depth buffer hides its world bounds. A drawable that was not tested (outside the frustum, a view
/// without occlusion, a row past `rows`) reads as not occluded.
#[derive(Clone, Copy, Debug, Default)]
pub struct OcclusionOut {
    /// Views with a bit set, `0..views`; 0 until B5, and on a frame that tests nothing: no drawable is occluded.
    pub views: u32,
    /// Drawable rows each bit set covers: the rows the cull covered (`CullOut::rows`).
    pub rows: u32,
    /// `u32` words a view takes: `rows.div_ceil(32)`.
    pub words: u32,
    /// `views × words` words, view-major: bit `row % 32` of word `view * words + row / 32` is set when drawable row
    /// `row` is occluded in view `view`.
    pub occluded: Published<u32>,
    /// Offsets into [`Self::occluders`], `views + 1` of them: view `v`'s occluders are entries
    /// `occluder_first[v] .. occluder_first[v + 1]`. Empty when `views` is 0.
    pub occluder_first: Published<u32>,
    /// The drawable rows each view rasterised as occluders this frame, by view, in the order they were drawn.
    pub occluders: Published<u32>,
    /// Drawables tested, summed over the views.
    pub tested: u32,
    /// Drawables found occluded, summed over the views (`lodVisibilityCounts`' occluded count reads it).
    pub occluded_count: u32,
}

impl OcclusionOut {
    /// Whether drawable row `row` is occluded in view `view`: false for a view or a row the bit sets do not cover.
    ///
    /// # Safety
    ///
    /// As [`Published::get`]: between the `plan` that published it and the next `frame_begin`.
    pub unsafe fn is_occluded(&self, view: u32, row: u32) -> bool {
        if view >= self.views || row >= self.rows {
            return false;
        }
        let start = view as usize * self.words as usize;
        // SAFETY: the caller's.
        let words = unsafe { self.occluded.get() };
        words
            .get(start..start + self.words as usize)
            .is_some_and(|view_words| bit(view_words, row))
    }

    /// View `view`'s occluders: drawable rows; none for a view without them.
    ///
    /// # Safety
    ///
    /// As [`Published::get`].
    pub unsafe fn view_occluders(&self, view: u32) -> &[u32] {
        // SAFETY: the caller's.
        let (first, rows) = unsafe { (self.occluder_first.get(), self.occluders.get()) };
        match (first.get(view as usize), first.get(view as usize + 1)) {
            (Some(&start), Some(&end)) => rows.get(start as usize..end as usize).unwrap_or(&[]),
            _ => &[],
        }
    }
}

/// Grows the stage's scratch to `capacities`. Nothing until B5, which grows each view's depth buffer, a bit set of
/// `drawables.div_ceil(32)` words a view and the occluder lists.
pub fn reserve(_state: &mut OcclusionState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's occlusion test. Filled by B5; until then publishes [`OcclusionOut::default`] (nothing occluded by the
/// core; the host's `hidden`, as today). Allocates nothing.
pub fn run(_state: &mut OcclusionState, frame: &mut FrameContext) {
    frame.occlusion = OcclusionOut::default();
}
