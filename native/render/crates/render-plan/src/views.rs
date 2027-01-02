//! View planning (task B16; `api-and-models.md` sections 3.2, 3.5 and 5.1): the frame's view requests become its view
//! rows (table 7) in draw order, **with the rules of the engine's `planFrame()`** (`src/engine/render/framePlan.ts`)
//! and the matrices and planes of its `cameraView()` (`render/visibility/views.ts`), and no culling result, so the
//! page-side module of the worker build can run it alone (section 3.7). Pure CPU: no GPU type, no allocation. The
//! vectors in `native/render/testdata/views/`, written by the real `planFrame()` and `cameraView()`, are its test.
//!
//! # The rules, as `planFrame()` has them
//!
//! A request is a camera (`FrameCamera`), or, with `kind` `VIEW_KIND_PREVIEW`, the camera-preview inset (`planFrame()`'s
//! `preview`), which names its camera by `owner`.
//!
//! - **Order:** the canvas cameras (`target` 0 and not `EDIT_MODE`), by ascending `depth`, ties in request order; then
//!   the render-texture cameras (`target` not 0, edit mode or not), likewise; then the preview inset, once, when a view
//!   was planned before it, a camera request has its `owner`, and no view planned has that `owner`. A second preview
//!   request is not read.
//! - **Clear** (`View.clear`, w 1 to clear): the first canvas view and every view whose camera has `BACKGROUND` clear;
//!   a texture view and the preview always do. The colour is the camera's background, else `FrameSettings.clear_color`,
//!   blended towards `fog_color` by `fog_distance[3]` when `fog_flags::AFFECTS_SKYBOX` is set.
//! - **Backdrop** (w 1 for one): in a `frame_flags::SCENE_VIEW` frame, the first canvas view when its camera has
//!   neither `BACKGROUND` nor `POST`: that same colour.
//! - **Post** (`View.post`): the camera's `post` with `POST`, else 0; but in a `SCENE_VIEW` frame the first canvas view
//!   of a camera without `POST` takes the `post` of the first camera request (in request order, the preview's left out)
//!   that has `POST`: `planFrame()`'s scene post. The host resolves the id; it applies the scene view's change (depth of
//!   field and motion blur off, ADR 0685) where the row's request (found by `key_hash`) has no `POST` and the row's
//!   `post` is not 0. Layout revision 6 has no flag for it (revision 7 could add `view_flags::SCENE_POST`).
//! - **Flags** (`view_flags`): `MAIN` on the first canvas view (the renderer's main view, `canvasCameras()[0]`);
//!   `UI_SCREEN` on the first canvas view with `frame_flags::OVERLAY`, else on the last; `OVERLAY` on the first canvas
//!   view with `frame_flags::OVERLAY`; `EDITOR_CONTENT` on every canvas view of a `SCENE_VIEW` frame; `UI_PREVIEW` on
//!   the preview with `view_request_flags::PREVIEW_UI`; `ORTHOGRAPHIC` where the camera is. `CASTERS` is never set
//!   here: it is the casters' feed's.
//! - **Rectangle** (`View.rect`): a canvas view's is its camera's; a texture view's the whole texture, 0, 0, 1, 1; the
//!   preview's the preview request's.
//!
//! # What the core adds (no `planFrame()` output holds it)
//!
//! - **Size** (`width`, `height`, at most 65,535): a canvas view's is that of the pixels it is shown in, its
//!   rectangle with each edge rounded ([`crate::rect`]: up to a pixel from `Camera._devicePixelSize()`, which rounds
//!   the width and the height, so split screen's halves of an odd width differ); a texture view's is its texture's; the
//!   preview's height is its rectangle's height on the canvas, and its width the rectangle's width, or for an
//!   orthographic camera with an `aspect`, the height times that (planFrame's "an orthographic camera takes `aspect`
//!   instead of the canvas's"). The matrices use this size's width over height as `cameraView()` does.
//! - **Matrices and planes** (`view_projection`, `planes`, `view_matrix`, `projection`): `cameraView()`'s arithmetic on
//!   the camera's `world`, `fov_y` or `ortho_size`, `near` and `far` ([`camera`]). The preview's are its camera
//!   request's.
//! - **`near`, `far`, `fov_y`** the camera's; **`dr_scale`**, the share of its size each way a view is drawn at
//!   ([`crate::rect::drawn_size`]): on the canvas `FrameSettings.dr_scale_max`, when the anti-aliasing puts every camera
//!   of it together over the frames and so makes it its size again (Unreal's primary screen percentage, which is its
//!   view family's and not a view's); 1 for every other view. (The dynamic-resolution controller,
//!   `view_request_flags::DYNAMIC_RESOLUTION` and [`ViewPlanIn::frame_times`], is not built yet.)
//!   **`cascade_count`** 0 (the cascades' feed's).
//! - **`jitter`**: for a perspective canvas view with `view_request_flags::JITTER` (one the anti-aliasing resolves over
//!   frames), the part of a pixel its picture is moved by this frame, in the clip space's units ([`jitter_of`]), which
//!   `view_projection` and `projection` have in them and `planes` do not; 0 for every other. It is 0 in both parts for
//!   no frame of a view that has one.
//! - **`kind`** the camera request's (the preview's row: `VIEW_KIND_PREVIEW`). The writer says a render-texture
//!   camera is `VIEW_KIND_TEXTURE`; the planner orders by `target` and `EDIT_MODE`, never by `kind`.
//! - **`view_id`**: the core's `ViewId` for the request's `key_hash` (see [`ViewPlanner`]).
//! - **Revision 8's columns**, what the core frame's passes read: **`prev_view_projection`** and **`prev_jitter`**
//!   the row's `view_projection` and `jitter` of the planner's previous call for the same `view_id` (its entry's), or
//!   this call's own for an id new this call, so a still camera has no motion; **`viewport`** the part of the targets
//!   the view draws in, 0, 0, 1, 1 (they are made at the size it is drawn at); **`origin_shift`** this call's
//!   `FrameSettings.render_origin` less the previous call's (0 on the planner's first call), w 0; and
//!   **`geometry_targets`** and **`present_surface`** the row's own request's (the preview row: the preview
//!   request's), which the host fills from its pass plan and the surface the view is shown on.
//! - **Revision 9's columns**, **`tone_curve`** and **`exposure`**, 0 in every row it writes (no request field holds
//!   them): the host writes the camera's into the planned rows after the call (`frame/viewRows.ts`), and the tone map
//!   reads a row the host left as no curve and exposure 1.
//!
//! # Ids and units at this boundary
//!
//! A request's **index** is its place in the requests (0 first), which only breaks ties of `depth`. A view's **row**
//! is its place in the view table, 0 to `views - 1`, which is its draw order. Its **id** (`view_id`) is the planner's
//! handle, which outlives the row: index in the low 22 bits (1 up; 0 is none), generation above. `key_hash` and
//! `owner` are the host's numbers, carried through; `target` and `post` the host's ids. Matrices are origin-relative
//! metres, angles radians, colours sRGB 0 to 1, rectangles fractions of the target from the bottom left (ADR 0056).
//!
//! # The count, and where it is reported
//!
//! The export `plan_views(requests_ptr, n)` returns only a status (section 5.1), so [`plan_block`] writes what it
//! did, [`ViewPlanOut`] as three little-endian `u32` (`views`, `left_out`, `refused`: [`OUTCOME_BYTES`]), **right after
//! the `n` records**, at `requests_ptr + n × ViewRequest::STRIDE`: in the host's argument block, where the requests
//! came, which holds 25 records and the outcome (25 × 160 + 12 = 4,012 of its 4,096 bytes; revision 8 made a record
//! 160 bytes, from 152). The page reads the count
//! there (`ViewRequests.plan()`), with no new export and no layout field. On a status other than `Ok` the outcome is
//! zeros.
//!
//! # Limits
//!
//! At most [`MAX_VIEW_REQUESTS`] requests a call (more is `BadArgument`); at most as many rows as the view table holds
//! (`View::capacity`, from `Capacities.views`) and [`MAX_VIEWS`] (a drawable's `vis_mask` has a bit a view): the
//! views past that, in draw order, are not written and are counted in [`ViewPlanOut::left_out`]. A record that is not
//! a `ViewRequest` of this family and version is skipped and counted in [`ViewPlanOut::refused`].
//!
//! The host counts the rows it lets the planner write in `Capacities.views` and `FrameSettings.view_count` before
//! `frame_begin` (`frame_begin` refuses a count past the capacity), and calls `plan_views` after it, before `plan`.

use render_abi::tables::{fog_flags, view_flags, view_projection, view_request_flags};
use render_abi::{
    frame_flags, Capacities, FrameDone, FrameSettings, Status, View, ViewRequest, WireRecord,
};

mod camera;
pub(crate) mod math;

use camera::{camera_view, CameraIn};

/// `VIEW_KIND_PREVIEW` of the layout's constants (`CONSTS`; `render-abi` declares the view kinds there only).
const VIEW_KIND_PREVIEW: u8 = 3;

/// The most requests one call reads.
pub const MAX_VIEW_REQUESTS: u32 = 32;

/// The most rows one call writes: a drawable's `vis_mask` has a bit a view (the culling stage's limit).
pub const MAX_VIEWS: u32 = 32;

/// The bytes of [`ViewPlanOut`] that [`plan_block`] writes after the requests.
pub const OUTCOME_BYTES: usize = 12;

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
    /// This frame's settings: the frame-wide inputs of the view rows (`clear_color`, fog's `AFFECTS_SKYBOX` with
    /// `fog_color` and `fog_distance[3]`, `frame_flags::SCENE_VIEW` and `OVERLAY`).
    pub settings: &'a FrameSettings,
    /// The `FrameDone` records drained from the result ring since the last call, oldest first: the GPU times the
    /// dynamic-resolution controller will read. **Not read yet** (the controller is not built: `dr_scale` is 1).
    pub frame_times: &'a [FrameDone],
}

/// What [`plan_views`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ViewPlanOut {
    /// View rows written, `0..views` of table 7, in draw order.
    pub views: u32,
    /// Views planned and not written because the view table (or [`MAX_VIEWS`]) had no row for them: the last ones in
    /// draw order.
    pub left_out: u32,
    /// Requests that were not `ViewRequest` records of this family and version.
    pub refused: u32,
}

/// What the planner keeps from frame to frame: each view's `ViewId` by its request's `key_hash` (section 3.2). A
/// fixed table of [`MAX_VIEWS`] entries, searched once a view a frame (a view is not a drawable, so the data-layout
/// rule's ban on a search per drawable does not reach it), so it never allocates.
///
/// A `ViewId` is `(generation << 22) | (entry + 1)`. A key keeps its id while some request names it each call; in a
/// call where no written row has that key the id is freed and its entry's generation moves on (10 bits, wrapping), so
/// a consumer that keeps state by id (a history) sees a new id for a key that comes back. Two rows with one key in a
/// call get two ids.
///
/// Each entry also keeps its row's `view_projection` and `jitter` of the last call that named it (revision 8's
/// `prev_view_projection` and `prev_jitter`), and the planner keeps that call's render origin (`origin_shift`).
#[derive(Debug, Default)]
pub struct ViewPlanner {
    keys: [u32; MAX_VIEWS as usize],
    generations: [u16; MAX_VIEWS as usize],
    /// Bit `e`: entry `e` holds a key.
    live: u32,
    /// Bit `e`: entry `e`'s `previous` holds its key's values of an earlier call.
    history: u32,
    /// Each entry's row's `view_projection` and `jitter` of the last call that named it.
    previous: [([f32; 16], [f32; 2]); MAX_VIEWS as usize],
    /// The render origin of the last call, once there was one.
    origin: Option<[f64; 3]>,
}

impl ViewPlanner {
    /// The id of `key`'s view this call: its entry if a row of an earlier call had it and no row of this call took it
    /// yet (`named`), else a free entry. `None` when every entry is taken this call (more rows than [`MAX_VIEWS`],
    /// which [`plan_views`] never writes).
    fn id_for(&mut self, key: u32, named: &mut u32) -> Option<u32> {
        let mut free = None;
        for e in 0..MAX_VIEWS as usize {
            let bit = 1u32 << e;
            if *named & bit != 0 {
                continue;
            }
            if self.live & bit != 0 {
                if self.keys[e] == key {
                    *named |= bit;
                    return Some(self.id(e));
                }
            } else if free.is_none() {
                free = Some(e);
            }
        }
        let e = free?;
        self.keys[e] = key;
        self.live |= 1 << e;
        *named |= 1 << e;
        Some(self.id(e))
    }

    fn id(&self, entry: usize) -> u32 {
        ((self.generations[entry] as u32 & 0x3ff) << 22) | (entry as u32 + 1)
    }

    /// The previous call's `view_projection` and `jitter` of the view `id` names, or `current` when it has none
    /// (an id new this call, or 0); then keeps `current` as its values for the next call.
    fn swap_previous(&mut self, id: u32, current: ([f32; 16], [f32; 2])) -> ([f32; 16], [f32; 2]) {
        let index = (id & 0x3f_ffff) as usize;
        if index == 0 || index > MAX_VIEWS as usize {
            return current;
        }
        let e = index - 1;
        let before = if self.history & (1 << e) != 0 {
            self.previous[e]
        } else {
            current
        };
        self.previous[e] = current;
        self.history |= 1 << e;
        before
    }

    /// How far the render origin moved since the last call (0 on the first), keeping `origin` for the next.
    fn origin_shift(&mut self, origin: [f64; 3]) -> [f32; 4] {
        let before = self.origin.replace(origin).unwrap_or(origin);
        [
            (origin[0] - before[0]) as f32,
            (origin[1] - before[1]) as f32,
            (origin[2] - before[2]) as f32,
            0.0,
        ]
    }

    /// Frees every entry no row of this call named.
    fn release_unnamed(&mut self, named: u32) {
        let gone = self.live & !named;
        for e in 0..MAX_VIEWS as usize {
            if gone & (1 << e) != 0 {
                self.generations[e] = self.generations[e].wrapping_add(1) & 0x3ff;
            }
        }
        self.live &= named;
        self.history &= named;
    }
}

/// Grows what `planner` keeps to `capacities.views` views. The planner's table is fixed at [`MAX_VIEWS`] entries, so
/// there is nothing to grow: `Ok`.
pub fn reserve(_planner: &mut ViewPlanner, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// A view in the plan: the request it is of, and where it draws.
#[derive(Clone, Copy, Debug)]
enum Output {
    /// The canvas: the canvas view's place among the canvas views.
    Canvas(u32),
    Texture,
    /// The preview inset: the index of its camera's request.
    Preview(u32),
}

/// `plan_views` (class A0): writes one row of `views` (the view table's accessor over the scene's columns) for each
/// view that draws this frame, from [`ViewPlanIn`], by the rules of the module's documentation, and returns what it
/// wrote. Allocates nothing. Fills the rows' `@ Ts` columns: `view_id`, `key_hash`, `kind`, `cascade_count`, `flags`,
/// `width`, `height`, `dr_scale`, `near`, `far`, `fov_y`, `jitter`, `view_projection`, `planes`, revision 6's
/// `view_matrix`, `projection`, `rect`, `clear`, `backdrop`, `post`, and revision 8's `prev_view_projection`,
/// `viewport`, `prev_jitter`, `origin_shift`, `geometry_targets` and `present_surface`, and revision 9's `tone_curve`
/// and `exposure` (0, for the host to write after it); never the `@ Core` ones (`draws_per_queue`, `lod_counts`), the
/// hidden `dirty` and `gen`, or a row past the last it writes.
///
/// [`Status::BadArgument`] for more than [`MAX_VIEW_REQUESTS`] requests (nothing written, the ids kept).
pub fn plan_views(
    planner: &mut ViewPlanner,
    input: &ViewPlanIn<'_>,
    views: &View,
) -> Result<ViewPlanOut, Status> {
    let requests = &input.requests;
    let n = requests.len();
    if n > MAX_VIEW_REQUESTS {
        return Err(Status::BadArgument);
    }
    let settings = input.settings;
    let scene_view = settings.flags & frame_flags::SCENE_VIEW != 0;
    let overlay = settings.flags & frame_flags::OVERLAY != 0;

    // Every request decoded once (a fixed array: no allocation), and which are records at all.
    let mut decoded = [ViewRequest::default(); MAX_VIEW_REQUESTS as usize];
    let mut valid = 0u32;
    let mut refused = 0;
    for i in 0..n {
        match requests.get(i) {
            Some(r) => {
                decoded[i as usize] = r;
                valid |= 1 << i;
            }
            None => refused += 1,
        }
    }
    let req = |i: u32| &decoded[i as usize];
    let is_camera = |i: u32| valid & (1 << i) != 0 && req(i).kind != VIEW_KIND_PREVIEW;
    let has = |r: &ViewRequest, flag: u16| r.flags & flag != 0;

    // planFrame's order: canvas cameras by depth, then texture cameras by depth (each sort stable), then the preview.
    let mut order = [(0u32, Output::Texture); MAX_VIEW_REQUESTS as usize];
    let mut planned = 0usize;
    let canvas_first = planned;
    for i in 0..n {
        if is_camera(i) && req(i).target == 0 && !has(req(i), view_request_flags::EDIT_MODE) {
            order[planned] = (i, Output::Canvas(0));
            planned += 1;
        }
    }
    sort_by_depth(&mut order[canvas_first..planned], &decoded);
    let canvas_count = (planned - canvas_first) as u32;
    for (k, entry) in order[canvas_first..planned].iter_mut().enumerate() {
        entry.1 = Output::Canvas(k as u32);
    }
    let textures_first = planned;
    for i in 0..n {
        if is_camera(i) && req(i).target != 0 {
            order[planned] = (i, Output::Texture);
            planned += 1;
        }
    }
    sort_by_depth(&mut order[textures_first..planned], &decoded);
    if planned > 0 {
        let preview = (0..n).find(|&i| valid & (1 << i) != 0 && req(i).kind == VIEW_KIND_PREVIEW);
        if let Some(p) = preview {
            let owner = req(p).owner;
            let camera = (0..n).find(|&i| is_camera(i) && req(i).owner == owner);
            let drawn = order[..planned].iter().any(|&(i, _)| req(i).owner == owner);
            if let (Some(camera), false) = (camera, drawn) {
                order[planned] = (p, Output::Preview(camera));
                planned += 1;
            }
        }
    }

    // The scene view's post: the first camera request with post settings.
    let scene_post = (0..n)
        .find(|&i| is_camera(i) && has(req(i), view_request_flags::POST))
        .map_or(0, |i| req(i).post);

    let rows = views.capacity().min(MAX_VIEWS) as usize;
    let written = planned.min(rows);
    // SAFETY: the columns are the view table's, each slice is the only one of its column while this runs, and the
    // host does not write inside a call into the core.
    let (view_id, key_hash, kind, cascade_count, flags, width, height, dr_scale) = unsafe {
        (
            views.column_mut(View::view_id),
            views.column_mut(View::key_hash),
            views.column_mut(View::kind),
            views.column_mut(View::cascade_count),
            views.column_mut(View::flags),
            views.column_mut(View::width),
            views.column_mut(View::height),
            views.column_mut(View::dr_scale),
        )
    };
    let (near, far, fov_y, jitter, view_projection_col, planes, view_matrix, projection) = unsafe {
        (
            views.column_mut(View::near),
            views.column_mut(View::far),
            views.column_mut(View::fov_y),
            views.column_mut(View::jitter),
            views.column_mut(View::view_projection),
            views.column_mut(View::planes),
            views.column_mut(View::view_matrix),
            views.column_mut(View::projection),
        )
    };
    let (rect, clear, backdrop, post) = unsafe {
        (
            views.column_mut(View::rect),
            views.column_mut(View::clear),
            views.column_mut(View::backdrop),
            views.column_mut(View::post),
        )
    };
    let (
        prev_view_projection,
        viewport,
        prev_jitter,
        origin_shift,
        geometry_targets,
        present_surface,
    ) = unsafe {
        (
            views.column_mut(View::prev_view_projection),
            views.column_mut(View::viewport),
            views.column_mut(View::prev_jitter),
            views.column_mut(View::origin_shift),
            views.column_mut(View::geometry_targets),
            views.column_mut(View::present_surface),
        )
    };
    let (tone_curve, exposure) = unsafe {
        (
            views.column_mut(View::tone_curve),
            views.column_mut(View::exposure),
        )
    };
    let shift = planner.origin_shift(settings.render_origin);
    // (a camera the anti-aliasing does not make larger again would be stretched)
    let moves = |r: &ViewRequest| {
        r.projection != view_projection::ORTHOGRAPHIC && has(r, view_request_flags::JITTER)
    };
    let scaled = settings.dr_scale_max > 0.0
        && settings.dr_scale_max < 1.0
        && canvas_count > 0
        && order[canvas_first..canvas_first + canvas_count as usize].iter().all(|&(i, _)| moves(req(i)));
    let scale = if scaled { settings.dr_scale_max } else { 1.0 };

    let mut named = 0u32;
    for row in 0..written {
        let (index, output) = order[row];
        let request = req(index);
        // The camera whose settings the view takes: the preview's camera request, else the request itself.
        let cam = match output {
            Output::Preview(camera) => req(camera),
            _ => request,
        };
        let orthographic = cam.projection == view_projection::ORTHOGRAPHIC;
        let background = background_of(cam, settings);

        let (w, h) = match output {
            Output::Canvas(_) => shown_size(cam.rect, cam.target_width, cam.target_height),
            Output::Texture => (cam.target_width as f64, cam.target_height as f64),
            Output::Preview(_) => {
                let (w, h) =
                    shown_size(request.rect, request.target_width, request.target_height);
                if orthographic && request.aspect > 0.0 {
                    (round(h * request.aspect as f64), h)
                } else {
                    (w, h)
                }
            }
        };
        let (w, h) = (w.min(65535.0), h.min(65535.0));

        let mut bits = if orthographic {
            view_flags::ORTHOGRAPHIC
        } else {
            0
        };
        let (row_clear, row_backdrop, row_post, row_rect);
        match output {
            Output::Canvas(k) => {
                let first = k == 0;
                if first {
                    bits |= view_flags::MAIN;
                }
                let ui = if overlay {
                    first
                } else {
                    k + 1 == canvas_count
                };
                if ui {
                    bits |= view_flags::UI_SCREEN;
                }
                if overlay && first {
                    bits |= view_flags::OVERLAY;
                }
                if scene_view {
                    bits |= view_flags::EDITOR_CONTENT;
                }
                let own_background = has(cam, view_request_flags::BACKGROUND);
                let own_post = has(cam, view_request_flags::POST);
                row_clear = if first || own_background {
                    Some(background)
                } else {
                    None
                };
                row_backdrop = if scene_view && first && !own_background && !own_post {
                    Some(background)
                } else {
                    None
                };
                row_post = if own_post {
                    cam.post
                } else if scene_view && first {
                    scene_post
                } else {
                    0
                };
                row_rect = cam.rect;
            }
            Output::Texture => {
                row_clear = Some(background);
                row_backdrop = None;
                row_post = if has(cam, view_request_flags::POST) {
                    cam.post
                } else {
                    0
                };
                row_rect = [0.0, 0.0, 1.0, 1.0];
            }
            Output::Preview(_) => {
                if has(request, view_request_flags::PREVIEW_UI) {
                    bits |= view_flags::UI_PREVIEW;
                }
                row_clear = Some(background);
                row_backdrop = None;
                row_post = if has(cam, view_request_flags::POST) {
                    cam.post
                } else {
                    0
                };
                row_rect = request.rect;
            }
        }

        let matrices = camera_view(&CameraIn {
            world: &cam.world,
            orthographic,
            fov_y: cam.fov_y as f64,
            half_height: if orthographic {
                cam.ortho_size as f64
            } else {
                0.0
            },
            near: cam.near as f64,
            far: cam.far as f64,
            width: w,
            height: h,
        });

        let id = planner.id_for(request.key_hash, &mut named).unwrap_or(0);
        view_id[row] = id;
        key_hash[row] = request.key_hash;
        kind[row] = match output {
            Output::Preview(_) => VIEW_KIND_PREVIEW,
            _ => cam.kind,
        };
        cascade_count[row] = 0;
        flags[row] = bits;
        width[row] = w as u16;
        height[row] = h as u16;
        let row_dr_scale = if matches!(output, Output::Texture) { 1.0 } else { scale };
        dr_scale[row] = row_dr_scale;
        near[row] = cam.near;
        far[row] = cam.far;
        fov_y[row] = cam.fov_y;
        let moves = matches!(output, Output::Canvas(_)) && moves(cam);
        let row_jitter = if moves {
            let target = [cam.target_width, cam.target_height].map(u32::from);
            let drawn = crate::rect::drawn_size(target, row_dr_scale);
            let size = crate::rect::view_pixels(cam.rect, drawn).map_or([w, h], |[_, _, w, h]| [w, h].map(f64::from));
            jitter_of(settings.frame, size, places(target[0], drawn[0]))
        } else {
            [0.0; 2]
        };
        jitter[row] = row_jitter;
        let row_view_projection = jittered(&matrices.view_projection, row_jitter);
        view_projection_col[row] = row_view_projection;
        let (prev_vp, prev_jit) = planner.swap_previous(id, (row_view_projection, row_jitter));
        prev_view_projection[row] = prev_vp;
        prev_jitter[row] = prev_jit;
        // (the targets are made at the drawn size)
        viewport[row] = [0.0, 0.0, 1.0, 1.0];
        origin_shift[row] = shift;
        geometry_targets[row] = request.geometry_targets;
        present_surface[row] = request.present_surface;
        // revision 9's: no request field holds them (its 160 bytes fill the args block); the host writes the
        // camera's into the row after this call, and a row it leaves reads no curve and exposure 1
        tone_curve[row] = 0;
        exposure[row] = 0.0;
        planes[row] = matrices.planes;
        view_matrix[row] = matrices.view_matrix;
        projection[row] = jittered(&matrices.projection, row_jitter);
        rect[row] = row_rect;
        clear[row] = with_w(row_clear);
        backdrop[row] = with_w(row_backdrop);
        post[row] = row_post;
    }
    planner.release_unnamed(named);

    Ok(ViewPlanOut {
        views: written as u32,
        left_out: (planned - written) as u32,
        refused,
    })
}

/// The places of a pixel the frames in turn look at, from its middle, in 1/2 and 1/3 steps (Halton's sequence of 2 and
/// 3, from its first): eight, as Unreal's temporal anti-aliasing takes (Karis 2014, "High Quality Temporal
/// Supersampling").
const PLACES: u32 = 8;

/// The places where `drawn` pixels across are shown as `shown`: as many more as there are pixels shown for one drawn, so
/// that each of those has its eight (FSR 2's count, and Godot's: `jitterPhaseCount` of `render/upscaling.ts`).
fn places(shown: u32, drawn: u32) -> u32 {
    let ratio = f64::from(shown) / f64::from(drawn.max(1));
    (f64::from(PLACES) * ratio * ratio + 1e-9) as u32
}

/// What frame `frame` moves the picture of a view of `size` pixels by, in the clip space's units (x right, y up), at one of
/// `places` places.
pub fn jitter_of(frame: u32, size: [f64; 2], places: u32) -> [f32; 2] {
    let place = frame % places.max(1) + 1;
    [2, 3].map(|base| {
        let (mut left, mut step, mut sum) = (place, 1.0, -0.5);
        while left > 0 {
            step /= f64::from(base);
            sum += step * f64::from(left % base);
            left /= base;
        }
        (2.0 * sum / size[usize::from(base == 3)].max(1.0)) as f32
    })
}

/// `clip`, a matrix to clip space, with what it gives moved by `by` of the clip space's units.
fn jittered(clip: &[f32; 16], by: [f32; 2]) -> [f32; 16] {
    let mut out = *clip;
    if by == [0.0; 2] {
        return out; // (to the bit: a sum would make a negative zero a positive one)
    }
    for column in out.chunks_exact_mut(4) {
        column[0] += by[0] * column[3];
        column[1] += by[1] * column[3];
    }
    out
}

/// The bytes `plan_views(requests_ptr, n)` reads and writes at `requests_ptr`: `n` records, then [`OUTCOME_BYTES`].
/// `None` when that overflows.
pub fn block_bytes(n: u32) -> Option<usize> {
    (n as usize)
        .checked_mul(ViewRequest::STRIDE as usize)?
        .checked_add(OUTCOME_BYTES)
}

/// The export's body: [`plan_views`] over the `count` records at the start of `block` (`block_bytes(count)` bytes at
/// `requests_ptr`), then [`ViewPlanOut`] written right after them (see the module's documentation, "The count"); zeros
/// there on a status other than `Ok`. [`Status::BadArgument`] when `block` is shorter than that (nothing written).
pub fn plan_block(
    planner: &mut ViewPlanner,
    block: &mut [u8],
    count: u32,
    settings: &FrameSettings,
    frame_times: &[FrameDone],
    views: &View,
) -> Status {
    let Some(needed) = block_bytes(count) else {
        return Status::BadArgument;
    };
    if block.len() < needed {
        return Status::BadArgument;
    }
    let (records, rest) = block.split_at_mut(needed - OUTCOME_BYTES);
    let outcome = &mut rest[..OUTCOME_BYTES];
    let result = ViewRequests::new(records, count).and_then(|requests| {
        plan_views(
            planner,
            &ViewPlanIn {
                requests,
                settings,
                frame_times,
            },
            views,
        )
    });
    let (status, out) = match result {
        Ok(out) => (Status::Ok, out),
        Err(status) => (status, ViewPlanOut::default()),
    };
    outcome[0..4].copy_from_slice(&out.views.to_le_bytes());
    outcome[4..8].copy_from_slice(&out.left_out.to_le_bytes());
    outcome[8..12].copy_from_slice(&out.refused.to_le_bytes());
    status
}

/// Sorts `entries` by their requests' ascending `depth`, ties in request order (they arrive in it): an insertion sort,
/// stable, over at most [`MAX_VIEW_REQUESTS`] entries. `planFrame()` compares `a.depth - b.depth || a.i - b.i`, a
/// total order for finite depths, so any stable sort gives its order.
fn sort_by_depth(entries: &mut [(u32, Output)], requests: &[ViewRequest]) {
    for k in 1..entries.len() {
        let mut j = k;
        while j > 0
            && requests[entries[j - 1].0 as usize].depth > requests[entries[j].0 as usize].depth
        {
            entries.swap(j - 1, j);
            j -= 1;
        }
    }
}

/// `planFrame()`'s `backgroundOf`: the camera's background, else the frame's clear colour, blended towards the fog's
/// colour by its sky amount when fog affects the sky; in `f64`, as the TypeScript computes it.
fn background_of(cam: &ViewRequest, settings: &FrameSettings) -> [f64; 3] {
    let bg = if cam.flags & view_request_flags::BACKGROUND != 0 {
        cam.background
    } else {
        settings.clear_color
    };
    let mut out = [bg[0] as f64, bg[1] as f64, bg[2] as f64];
    if settings.fog_flags & fog_flags::AFFECTS_SKYBOX != 0 {
        let a = settings.fog_distance[3] as f64;
        for (c, o) in out.iter_mut().enumerate() {
            *o += (settings.fog_color[c] as f64 - *o) * a;
        }
    }
    out
}

/// rgb and w 1, or zeros for none.
fn with_w(colour: Option<[f64; 3]>) -> [f32; 4] {
    match colour {
        Some(c) => [c[0] as f32, c[1] as f32, c[2] as f32, 1.0],
        None => [0.0; 4],
    }
}

/// The width and height of the pixels a view of rectangle `rect` draws on a target of this size
/// ([`crate::rect::view_pixels`]); 0 and 0 for one that covers none.
fn shown_size(rect: [f32; 4], width: u16, height: u16) -> (f64, f64) {
    match crate::rect::view_pixels(rect, [width.into(), height.into()]) {
        Some([_, _, w, h]) => (w as f64, h as f64),
        None => (0.0, 0.0),
    }
}

/// `Math.round` for the sizes here: half up; 0 for a negative or NaN size.
fn round(x: f64) -> f64 {
    let y = x + 0.5;
    if (1.0..4_294_967_296.0).contains(&y) {
        (y as u64) as f64
    } else if y >= 4_294_967_296.0 {
        4_294_967_296.0
    } else {
        0.0
    }
}
