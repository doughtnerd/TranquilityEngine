//! View planning (task B16; `api-and-models.md` sections 3.5 and 5.1, `architecture.md` section 3.1's view plan
//! table): the frame's view requests become its view rows (table 7) in draw order, with the drawn size, the
//! dynamic-resolution scale, the jitter, the matrices, the frustum planes and the rectangle, and **no culling result**,
//! so the page-side module of the worker build runs it alone (section 3.7). The rules are `planFrame()`'s
//! (`render/framePlan.ts`) and the drawn size `drawnSize.ts`'s with the dynamic-resolution controller (ADR 0824: 10 %
//! headroom over the `FrameDone` GPU times, which are 2 to 4 frames old on the page and one more in the worker build).
//! B16's test is that the rows equal `planFrame()`'s on seeded cases.
//!
//! **Seam T3: the signature and its types**, with a stub body that writes nothing and answers
//! [`Status::NotImplemented`]. The proof's view rows are written by TypeScript, which keeps doing so until B16.
//!
//! No GPU type and no allocation in [`plan_views`]: [`reserve`] grows what the planner keeps, as a stage's `reserve`
//! does in the core.

use render_abi::{Capacities, FrameDone, FrameSettings, Status, View, ViewRequest, WireRecord};

/// The view requests `plan_views(requests_ptr, n)` reads: `n` `ViewRequest` wire records (header and payload) back
/// to back, `ViewRequest::STRIDE` bytes apart, in the host's order (which breaks a tie of `depth`).
#[derive(Clone, Copy, Debug)]
pub struct ViewRequests<'a> {
    bytes: &'a [u8],
    count: u32,
}

impl<'a> ViewRequests<'a> {
    /// `count` requests in `bytes`; [`Status::BadArgument`] when `bytes` is shorter than `count` records.
    pub fn new(bytes: &'a [u8], count: u32) -> Result<Self, Status> {
        let needed = (count as usize).checked_mul(ViewRequest::STRIDE as usize);
        match needed {
            Some(needed) if needed <= bytes.len() => Ok(ViewRequests { bytes, count }),
            _ => Err(Status::BadArgument),
        }
    }

    /// How many requests there are.
    pub fn len(&self) -> u32 {
        self.count
    }

    /// There are none.
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// Request `index`, decoded; `None` past the last, or for a record that is not a `ViewRequest` of this
    /// family and version (which the planner skips and counts in [`ViewPlanOut::refused`]).
    pub fn get(&self, index: u32) -> Option<ViewRequest> {
        if index >= self.count {
            return None;
        }
        let at = index as usize * ViewRequest::STRIDE as usize;
        let record = self.bytes.get(at..at + ViewRequest::STRIDE as usize)?;
        ViewRequest::decode(record).ok()
    }
}

/// What [`plan_views`] reads.
#[derive(Clone, Copy, Debug)]
pub struct ViewPlanIn<'a> {
    /// This frame's requests.
    pub requests: ViewRequests<'a>,
    /// This frame's settings: the frame-wide inputs of the view rows (`clear_color`, fog's `AFFECTS_SKYBOX`,
    /// `frame_flags::SCENE_VIEW` and `OVERLAY`), the tier's dynamic-resolution limits, and the jitter's frame number.
    pub settings: &'a FrameSettings,
    /// The `FrameDone` records drained from the result ring since the last call, oldest first: the GPU times the
    /// dynamic-resolution controller reads. Empty when none arrived (the controller then keeps its scale).
    pub frame_times: &'a [FrameDone],
}

/// What [`plan_views`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ViewPlanOut {
    /// View rows written, `0..views` of table 7, in draw order: by target, then ascending `depth`, then the
    /// requests' order. The host sets `FrameSettings.view_count` to it.
    pub views: u32,
    /// Requests left out because the view table had no row for them (more requests than `Capacities.views`).
    pub left_out: u32,
    /// Requests that were not `ViewRequest` records of this family and version.
    pub refused: u32,
}

/// What the planner keeps from frame to frame. Empty until B16, which keeps here each view's `ViewId` by its
/// request's `key_hash` (freed in a frame no request names it; `api-and-models.md` section 3.2), each view's
/// matrices of the frame before (the view row's previous-frame values), and the dynamic-resolution controller's
/// state. A view is found by `key_hash` with a search over at most `Capacities.views` entries, once a view a frame:
/// a view is not a drawable, so the data-layout rule's ban on a search per drawable does not reach it.
#[derive(Debug, Default)]
pub struct ViewPlanner {}

/// Grows what `planner` keeps to `capacities.views` views. The only place the planner allocates. Nothing until B16.
pub fn reserve(_planner: &mut ViewPlanner, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// `plan_views` (class A0): writes one row of `views` (the view table's accessor, `View::from_bases` over the
/// scene's block) for each request that draws this frame, from [`ViewPlanIn`], and returns what it wrote. Allocates
/// nothing. The rows' `@ Ts` columns of layout revision 6 (`view_matrix`, `projection`, `rect`, `clear`, `backdrop`,
/// `post`) and the proof's (sizes, matrices, planes, near, far, fov, jitter, cascades) are the ones it fills; the
/// `@ Core` ones (`draws_per_queue`, `lod_counts`) are the core's `plan`'s.
///
/// **Stub (seam T3).** Writes nothing and returns [`Status::NotImplemented`]. Filled by B16.
pub fn plan_views(
    _planner: &mut ViewPlanner,
    _input: &ViewPlanIn<'_>,
    _views: &View,
) -> Result<ViewPlanOut, Status> {
    Err(Status::NotImplemented)
}
