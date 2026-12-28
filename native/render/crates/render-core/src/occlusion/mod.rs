//! Occlusion (task B5; `api-and-models.md` section 11's table, `architecture.md` section 3.1): for each view that asks
//! for it, the occluders rasterised into a small depth buffer by `vis-raster` (linked, in the core's memory) and the
//! drawables whose bounds that buffer hides. The TypeScript decides it today (`visibility/occlusion/pass.ts`, driving
//! `native/visibility`'s module) and writes `hidden = 2` into the view inputs (table 6); this stage makes the same
//! choices and calls the same rasteriser, and its test is that the occluded sets equal that output
//! (`native/render/testdata/occlusion/`, `tests/occlusion_vectors.rs`).
//!
//! # When it occludes
//!
//! **Only when the host turns it on** ([`set_occluding`]). Layout revision 6 has no frame flag, no per-drawable
//! occlusion columns and no view fields for it, so until revision 7 declares them the host's inputs come through the
//! functions below (the bodies of the exports the coordinator adds), as task B4's LOD inputs do. While it is off the
//! stage reserves nothing and [`run`] publishes [`OcclusionOut::default`]: nothing occluded by the core, the frame
//! exactly the proof's. Turned on, the next `frame_begin` reserves and from that frame [`run`] fills [`OcclusionOut`].
//!
//! # Inputs (what revision 7 is to declare)
//!
//! - **The tier** ([`set_tier`]): the buffer (`occlusionBuffer`: off, 256 × 128, 320 × 180), the triangle budget
//!   (`occluderBudget`) and the views a frame (`occlusionViews`). Read by `frame_begin` (the buffer and the budget's
//!   room) and by `plan`.
//! - **Views** ([`set_view`]), by view row: whether the view asks for occlusion (`VisibilityView.occlusion` and a
//!   perspective projection), its position, near and far planes and the projection's x and y scale, as doubles
//!   (`VisibilityView.position`, `near`, `far`, `sx`, `sy`). The view-projection matrix, the key and the kind are the
//!   view table's (`view_projection`, `key_hash`, `kind`).
//! - **Drawables** ([`set_row`], by handle): the renderer's `occlusion` role ([`role`]), whether its bounds are known
//!   (`RendererBounds.hasLocal`: its model has loaded) and the occluder it occludes with (0: none, as for a member that
//!   is not a mesh renderer). A row the host never set, or whose generation changed since, is an `auto` row with
//!   bounds and no occluder: an occludee only.
//! - **Occluders and geometries** ([`set_occluder`], [`set_geometry`]): what a renderer occludes with
//!   (`occluders.ts`), by ids the host chooses. See [`occluders`].
//!
//! # What it does, view by view (`OcclusionPass.occlude`, the frame's own run: no worker, no latency)
//!
//! 1. **Which views.** In view-row order, a view runs when it asks, the tier has a buffer and a budget, fewer than the
//!    tier's views ran this frame (one fewer for a view that is not the scene view while the scene view keeps one for
//!    itself: from the last scene view row reached that asks, in this frame or an earlier one, until a scene view row
//!    that does not ask or [`VIEW_EXPIRY_FRAMES`] frames without one, as the TypeScript's `reserveForSceneView`), and
//!    the view's back-off (by `key_hash`, kept while the view is in the frame) is not pausing it. A view
//!    that ran culled under 10 % of what it tested for [`BACKOFF_FRAMES`] frames in a row pauses for as many, then
//!    retries for one.
//! 2. **Occluders.** Every live drawable with a visibility slot that is drawn in the view (below), and not dissolving
//!    in from a culled level (its holes show what is behind it: a crossfade with an outgoing level of 255), whose role is
//!    `auto` or `occluder`, with bounds, an occluder with geometry and an opaque material; an `auto` one only while its
//!    narrowest world side covers at least [`MIN_OCCLUDER_PIXELS`] buffer pixels. Biggest on screen first (its world
//!    sphere's radius over its distance; ties by row), each taken while its triangles fit in what is left of the
//!    budget. Then each HLOD proxy (`proxy`, whatever its width) whose static block shows it whole, the same way,
//!    within what the renderers left. Their triangles go to the rasteriser in world space, errors doubled and scaled,
//!    neighbours rebased.
//! 3. **Occludees**, only with at least one occluder triangle: each group drawn in the view once, with the union of
//!    its drawables' `world_bounds`, unless one of them is `none` or none of them has bounds. A group is the
//!    drawables of one `LODGroup` (the drawable table's `lod_group`, not 0) or else of one renderer (its `vis_slot`).
//! 4. **The rasteriser** (`vis_raster::Occlusion::occlude`, the conservativeness rules of ADR 0543) runs the view;
//!    each drawable of a group it proves hidden gets its bit in the view.
//!
//! **Drawn in the view** is the selection's answer, as the TypeScript reads it: the view inputs at the row's slot say
//! it is not off screen (`hidden` is not 1) and not culled by LOD (`levels` is not 255). When the core selects the
//! levels (`LodOut::source` is `LevelSource::Core`, the frame's `LOD_SELECT`; the LOD stage runs first), the level is
//! the core's, read by drawable row from `LodOut::levels` ([`crate::lod::NO_LEVEL`]: culled), and only `hidden` is
//! the host's. A host `hidden` of 2 (its own
//! occlusion) does not keep a row out: the stage tests it again. **On a core frame** (`frame_flags::CORE_FRAME`, task
//! O1), which has no selection (no visibility service: every row has no slot, `vis_slot`'s "always drawn at level 0"),
//! a live, visible row of no static block is a lone member: drawn in a view where the batch stage would list it (the
//! cull keeps it, it is on one of the view's layers, `ViewParams.layer_mask`, and the core's LOD level, when the LOD
//! stage selected, is not culled); its group is its `LODGroup`, else the row alone (a renderer of several model meshes
//! is tested a mesh at a time, each on its own box, where the TypeScript tests their union: each still hidden only
//! when the rasteriser proves it). A proxy and a streamed static block's row are not lone members (they have a
//! block). That chooses the occluders and the occludees. **A
//! bit** is set only for a row the cull also keeps in the view, on a frame the cull ran for it (`CullOut::views`): its
//! `vis_mask` bit; so an occluded drawable is always one the cull kept.
//!
//! # Ids and units
//!
//! - `OcclusionOut::occluded` and `OcclusionOut::occluders` hold **drawable rows** (table 1; the handle's index, not
//!   the handle), as `CullOut` and `LodOut` do. The rasteriser's own indices (a triangle in the view's list, a box in
//!   the view's occludee list) never leave this file. [`set_row`] takes a **handle** (index and generation).
//! - Positions and matrices are the view table's and the drawable table's: metres, relative to the render origin.
//! - `OcclusionOut::tested` and `occluded_count` count drawable rows (each row of a tested group, in the view), as
//!   declared; the TypeScript's statistics count groups.
//!
//! # Where it differs from the TypeScript
//!
//! - **The occludee box is the core's `world_bounds`** (union over the group), which contains the TypeScript's box
//!   and is at most 2⁻¹⁹ of the summed terms larger a face (`cull/mod.rs`, the equality rule): an occludee is hidden
//!   only when the larger box is, which is conservative and differs only at that margin.
//! - **The cull's `vis_mask`** (a box test per drawable) leaves out drawables the selection keeps (a sphere test per
//!   group). They still occlude and are still tested, as in the TypeScript, but get no bit: the TypeScript's `hidden`
//!   2 for them is a drawable the core's lists leave out anyway.
//! - **Ties** in the size order go by drawable row, the TypeScript's by membership order.
//! - **HLOD proxies** (role [`role::PROXY`], task D24b) are drawable rows the cull keeps, taken after the renderers
//!   biggest first; the TypeScript takes them in proxy order, with no frustum test.
//! - **Not here:** the coarse tier of the view the GPU depth
//!   tests (`setDepthTested`), the worker's one-frame latency (ADR 0795) and the lazy load (the module is loaded).
//!
//! # Memory
//!
//! [`reserve`] grows every column and the buffer; [`run`] allocates nothing. `vis-raster`'s `Occlusion` sizes its
//! own scratch of one byte a triangle on the first call with more triangles than before (`frame.rs`, `classify`), so
//! [`reserve`] makes that call once for the whole budget, with degenerate triangles, whenever the budget grows.

use alloc::vec::Vec;
use core::fmt;

use myco_simd::F4;
use render_abi::tables::{hidden, static_block_flags};
use render_abi::{
    drawable_flags, frame_flags, Capacities, Drawable, LodGroup as GroupTable, StaticBlock,
    Status, View, ViewInputs, ViewParams,
};
use vis_raster::{Config, Occluders, Occlusion, View as RasterView};

use crate::lod::{main_view, LevelSource, NO_LEVEL};
use crate::published::{words_for, Published};
use crate::FrameContext;

pub use crate::cull::MAX_VIEWS;

pub mod occluders;

use occluders::{renderer_bounds, Store};

/// The values of a drawable's role (`OcclusionRole`).
pub mod role {
    /// Occludes when it can (geometry, opaque, wide enough on screen), and is tested.
    pub const AUTO: u8 = 0;
    /// Occludes when it can, whatever its width, and is tested.
    pub const OCCLUDER: u8 = 1;
    /// Tested only.
    pub const OCCLUDEE: u8 = 2;
    /// Neither: its group is never hidden.
    pub const NONE: u8 = 3;
    /// An HLOD proxy (task D24): occludes with its occluder geometry, whatever its width, after the other occluders
    /// and within the budget they left (task D24b), only while its static block shows it whole (live, on a shown
    /// layer, fade 0: never mid-crossfade, when it is half dissolved and the cell's own objects fade in), whether or
    /// not it is a member of the selection; tested as [`AUTO`] when it is one.
    pub const PROXY: u8 = 4;
}

/// Fewest buffer pixels an `auto` occluder's narrowest side covers (`MIN_OCCLUDER_PIXELS`).
pub const MIN_OCCLUDER_PIXELS: f64 = 2.0;

/// Frames of low culling before a view pauses, and frames it pauses for (`BACKOFF_FRAMES`).
pub const BACKOFF_FRAMES: u32 = 60;

/// Frames a view key may go unseen before its back-off is forgotten (`VIEW_EXPIRY_GATHERS`).
pub const VIEW_EXPIRY_FRAMES: u32 = 120;

/// The most triangles a budget holds (the tier's `occluderBudget` is at most this).
pub const MAX_BUDGET: u32 = 200_000;

/// A row without a visibility slot (`vis_slot`).
const NO_SLOT: u32 = u32::MAX;
/// The view inputs' `hidden` for a group off screen, and `levels` for one culled by LOD.
const OFF_SCREEN: u8 = 1;
const LOD_CULLED: u8 = 255;
// the core's LOD stage marks a culled row as the host does
const _: () = assert!(NO_LEVEL == LOD_CULLED);
/// The view table's `kind` of the editor's scene view.
const KIND_SCENE: u8 = 2;
/// The view table's id and the view inputs'.
const VIEWS: u32 = 7;
const VIEW_INPUTS: u32 = 6;
/// Back-off slots: two a view a frame can have.
const BACKOFF_SLOTS: usize = 2 * MAX_VIEWS as usize;

/// The tier's occlusion buffer (`occlusionBuffer`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Buffer {
    /// No occlusion.
    #[default]
    Off,
    /// 256 × 128 (`"low"`).
    Low,
    /// 320 × 180 (`"high"`).
    High,
}

impl Buffer {
    /// The buffer's width and height in pixels; none when off.
    pub fn size(self) -> Option<(usize, usize)> {
        match self {
            Buffer::Off => None,
            Buffer::Low => Some((256, 128)),
            Buffer::High => Some((320, 180)),
        }
    }
}

/// The quality tier's occlusion fields.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OcclusionTier {
    pub buffer: Buffer,
    /// Occluder triangles a view, at most [`MAX_BUDGET`].
    pub budget: u32,
    /// Views occlusion runs for a frame.
    pub views: u32,
}

/// One view's occlusion input (the fields of `VisibilityView` the occlusion pass reads besides the view table's).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct OcclusionView {
    /// The view asks for occlusion: `VisibilityView.occlusion`, and its projection is perspective.
    pub occlude: bool,
    /// Camera position, origin-relative.
    pub eye: [f64; 3],
    pub near: f64,
    pub far: f64,
    /// The projection's x and y scale (`cot(fovY / 2) / aspect`, `cot(fovY / 2)`).
    pub sx: f64,
    pub sy: f64,
}

/// One drawable's occlusion input.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OcclusionRow {
    /// One of [`role`].
    pub role: u8,
    /// Its bounds are known (`RendererBounds.hasLocal`).
    pub bounds: bool,
    /// The occluder it occludes with ([`set_occluder`]); 0: none.
    pub occluder: u32,
}

impl Default for OcclusionRow {
    /// An occludee with bounds: what a row the host never set reads as.
    fn default() -> Self {
        OcclusionRow {
            role: role::AUTO,
            bounds: true,
            occluder: 0,
        }
    }
}

/// A view key's back-off across frames (`OcclusionBackoff`).
#[derive(Clone, Copy, Debug, Default)]
struct Backoff {
    key: u32,
    used: bool,
    /// The frame it was last asked for.
    frame: u32,
    low: u32,
    paused: u32,
}

/// Bits of a group's `g_state`.
const SEEN: u8 = 1;
const HAS_BOUNDS: u8 = 2;
const HAS_NONE: u8 = 4;

/// A world box as the union keeps it: min xyz and a pad, max xyz and a pad (`world_bounds`' layout).
type Box8 = [f32; 8];
const EMPTY_BOX: Box8 = [
    f32::INFINITY,
    f32::INFINITY,
    f32::INFINITY,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
];

/// The stage's state: the host's inputs, the back-off across frames, the frame's scratch, the buffer and what it
/// publishes.
#[derive(Default)]
pub struct OcclusionState {
    /// The host turned occlusion on.
    on: bool,
    /// A `frame_begin` reserved since it was turned on: [`run`] may occlude.
    ready: bool,
    tier: OcclusionTier,
    views_in: [OcclusionView; MAX_VIEWS as usize],
    store: Store,

    /// Drawable rows, slots, views and budget reserved for.
    row_cap: u32,
    slot_cap: u32,
    view_cap: u32,
    budget_cap: u32,

    // The drawables' inputs, by row.
    row_role: Vec<u8>,
    row_bounds: Vec<u8>,
    row_occluder: Vec<u32>,
    row_gen: Vec<u16>,

    /// [`BACKOFF_SLOTS`] of them once reserved.
    backoff: Vec<Backoff>,
    /// A scene view keeps one of the tier's views (set when a scene view row is reached, to whether it asks), and the
    /// frame one was last reached.
    scene_reserved: bool,
    scene_seen: u32,

    // Groups, by key (`lod_group`, or `row_cap + vis_slot`): this frame's union box, state, first row, and the views
    // that tested or hid it (a bit a view).
    g_box: Vec<Box8>,
    g_state: Vec<u8>,
    g_row: Vec<u32>,
    g_tested: Vec<u32>,
    g_hidden: Vec<u32>,
    /// The keys seen this frame, `seen` of them.
    keys: Vec<u32>,
    seen: usize,

    // A view's scratch.
    candidates: Vec<(f64, u32)>,
    triangles: Vec<f32>,
    errors: Vec<f32>,
    neighbors: Vec<u32>,
    boxes: Vec<f32>,
    box_keys: Vec<u32>,
    hidden: Vec<u8>,

    /// The rasteriser and its buffer, for the tier's size; and the triangles its scratch has room for.
    raster: Option<Occlusion>,
    raster_size: (usize, usize),
    warmed: u32,

    // Published.
    occluded: Vec<u32>,
    occluder_first: Vec<u32>,
    occluders: Vec<u32>,
}

impl fmt::Debug for OcclusionState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OcclusionState")
            .field("on", &self.on)
            .field("ready", &self.ready)
            .field("tier", &self.tier)
            .field("row_cap", &self.row_cap)
            .field("view_cap", &self.view_cap)
            .field("budget_cap", &self.budget_cap)
            .field("raster_size", &self.raster_size)
            .finish_non_exhaustive()
    }
}

/// What [`run`] publishes for LOD selection and the batch stage. Valid until the next `frame_begin`.
///
/// A view is a row of the view table (table 7) in this frame's order; a drawable is a row of table 1. **A drawable
/// is occluded in a view** when its bit there is set: it is drawn in the view (the view inputs and, where the cull ran,
/// its `vis_mask` bit) and the view's depth buffer hides its group's world bounds. A drawable that was not tested
/// (not drawn in the view, a view without occlusion, a row past `rows`) reads as not occluded.
#[derive(Clone, Copy, Debug, Default)]
pub struct OcclusionOut {
    /// Views with a bit set, `0..views`: the frame's views once any of them ran occlusion; 0 on a frame that tests
    /// nothing, and while the stage is off: no drawable is occluded.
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
    /// Drawables tested, summed over the views: the drawn rows of each group a view tested.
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
            .is_some_and(|view_words| crate::published::bit(view_words, row))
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

// --- The host's inputs (the bodies of the exports revision 7 needs) -----------------------------------------------

/// Turns the core's occlusion on or off (the switch revision 7 makes a frame flag). Off, [`run`] publishes
/// [`OcclusionOut::default`] and the stage reserves nothing; on, it occludes from the next `frame_begin` (which
/// reserves) on. The host's inputs and the back-off are kept either way.
pub fn set_occluding(state: &mut OcclusionState, on: bool) {
    state.on = on;
    if !on {
        state.ready = false;
    }
}

/// The quality tier's occlusion fields. The buffer's size and the budget's room take effect at the next
/// `frame_begin`; until then a larger budget is cut to the room reserved.
pub fn set_tier(state: &mut OcclusionState, tier: OcclusionTier) {
    state.tier = OcclusionTier {
        budget: tier.budget.min(MAX_BUDGET),
        ..tier
    };
}

/// View row `view`'s occlusion input, from the next plan. [`Status::BadArgument`] past [`MAX_VIEWS`].
pub fn set_view(state: &mut OcclusionState, view: u32, input: OcclusionView) -> Status {
    match state.views_in.get_mut(view as usize) {
        Some(at) => {
            *at = input;
            Status::Ok
        }
        None => Status::BadArgument,
    }
}

/// The occlusion input of the drawable `handle` names, from the next plan. [`Status::BadArgument`] for the null
/// handle, a role that is not one of [`role`], and a row past what was reserved (the stage reserves while it is on).
pub fn set_row(state: &mut OcclusionState, handle: u32, input: OcclusionRow) -> Status {
    let at = crate::scene::handles::index_of(handle) as usize;
    if at == 0 || at >= state.row_role.len() || input.role > role::PROXY {
        return Status::BadArgument;
    }
    state.row_role[at] = input.role;
    state.row_bounds[at] = u8::from(input.bounds);
    state.row_occluder[at] = input.occluder;
    state.row_gen[at] = crate::scene::handles::generation_of(handle);
    Status::Ok
}

/// Geometry `id` (1 and up): one mesh's occluder geometry in model space ([`occluders`]). Allocates (between
/// frames, as an asset declaration): [`Status::MemoryRefused`] when that is refused, [`Status::BadArgument`] for id
/// 0, lengths that disagree or an index past the positions.
pub fn set_geometry(
    state: &mut OcclusionState,
    id: u32,
    positions: &[f32],
    indices: &[u32],
    errors: &[f32],
    neighbors: &[u32],
    diagonal: f64,
) -> Status {
    state
        .store
        .set_geometry(id, positions, indices, errors, neighbors, diagonal)
}

/// Occluder `id` (1 and up): the geometries of a renderer's meshes, the model-space box of every mesh it draws and
/// whether its material is opaque ([`occluders`]). Allocates, as [`set_geometry`] does.
pub fn set_occluder(
    state: &mut OcclusionState,
    id: u32,
    geometries: &[u32],
    local: [f32; 6],
    opaque: bool,
) -> Status {
    state.store.set_occluder(id, geometries, local, opaque)
}

// --- Memory -------------------------------------------------------------------------------------------------------

/// Grows `values` to `len` entries, the new ones `fill`; what it held stays where it was.
fn grow<T: Copy>(values: &mut Vec<T>, len: usize, fill: T) -> Result<(), Status> {
    if values.len() < len {
        if values.try_reserve_exact(len - values.len()).is_err() {
            return Err(Status::MemoryRefused);
        }
        values.resize(len, fill);
    }
    Ok(())
}

/// Grows the stage's columns to `capacities` and the tier: the drawables' inputs and the groups' scratch for
/// `drawables` rows (and `vis_slots` lone renderers), a view's scratch for the tier's budget, a block a view of
/// `drawables.div_ceil(32)` words and of occluder rows, and the buffer at the tier's size. Keeps every input. The only
/// place the stage allocates in a frame. Nothing while occlusion is off.
pub fn reserve(state: &mut OcclusionState, capacities: &Capacities) -> Status {
    if !state.on {
        return Status::Ok;
    }
    match try_reserve(state, capacities) {
        Ok(()) => {
            state.ready = true;
            Status::Ok
        }
        Err(status) => status,
    }
}

fn try_reserve(state: &mut OcclusionState, capacities: &Capacities) -> Result<(), Status> {
    let rows = capacities.drawables.max(state.row_cap);
    let slots = capacities.vis_slots.max(state.slot_cap);
    let views = capacities.views.min(MAX_VIEWS).max(state.view_cap);
    let budget = state.tier.budget.max(state.budget_cap);
    let (r, v, b) = (rows as usize, views as usize, budget as usize);
    // group keys: `LODGroup` rows, lone renderers by slot, and a core frame's lone rows (`group_key`)
    let keys = 2 * r + slots as usize;
    let words = words_for(rows) as usize;

    grow(&mut state.backoff, BACKOFF_SLOTS, Backoff::default())?;
    grow(&mut state.row_role, r, role::AUTO)?;
    grow(&mut state.row_bounds, r, 1)?;
    grow(&mut state.row_occluder, r, 0)?;
    grow(&mut state.row_gen, r, 0)?;
    grow(&mut state.g_box, keys, EMPTY_BOX)?;
    grow(&mut state.g_state, keys, 0)?;
    grow(&mut state.g_row, keys, 0)?;
    grow(&mut state.g_tested, keys, 0)?;
    grow(&mut state.g_hidden, keys, 0)?;
    grow(&mut state.keys, r, 0)?;
    grow(&mut state.candidates, r, (0.0, 0))?;
    grow(&mut state.triangles, b * 9, 0.0)?;
    grow(&mut state.errors, b, 0.0)?;
    grow(&mut state.neighbors, b * 3, 0)?;
    grow(&mut state.boxes, r * 6, 0.0)?;
    grow(&mut state.box_keys, r, 0)?;
    grow(&mut state.hidden, r, 0)?;
    grow(&mut state.occluded, v * words, 0)?;
    grow(&mut state.occluder_first, v + 1, 0)?;
    // a view's occluders are drawable rows, each with at least one of the budget's triangles
    grow(&mut state.occluders, v * r.min(b), 0)?;

    // A group key moved when the rows grew (a lone renderer's is `row_cap + vis_slot`, a core frame's lone row's
    // `row_cap + slot_cap + row`): last frame's keys are stale.
    if rows != state.row_cap || slots != state.slot_cap {
        state.g_state.fill(0);
        state.g_tested.fill(0);
        state.g_hidden.fill(0);
        state.seen = 0;
    }
    state.row_cap = rows;
    state.slot_cap = slots;
    state.view_cap = views;
    state.budget_cap = budget;

    if let Some(size) = state.tier.buffer.size() {
        if state.raster.is_none() || state.raster_size != size {
            state.raster = Some(Occlusion::new(size.0, size.1, Config::default()));
            state.raster_size = size;
            state.warmed = 0;
        }
        if state.warmed < budget {
            warm(state, budget as usize);
        }
    }
    Ok(())
}

/// Has the rasteriser size its per-triangle scratch for `n` triangles now, so no later view grows it: one view of `n`
/// degenerate triangles (each faces away, so nothing is drawn) and no box.
fn warm(state: &mut OcclusionState, n: usize) {
    let Some(raster) = state.raster.as_mut() else {
        return;
    };
    state.triangles[..n * 9].fill(0.0);
    state.errors[..n].fill(0.0);
    state.neighbors[..n * 3].fill(occluders::NO_NEIGHBOR);
    // clip x = x, y = y, z = z, w = z: any perspective view will do
    let matrix = [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0,
    ];
    if let Ok(view) = RasterView::perspective(&matrix, [0.0; 3], 0.1, 100.0, 1.0, 1.0) {
        let occ = Occluders {
            triangles: &state.triangles[..n * 9],
            errors: &state.errors[..n],
            neighbors: &state.neighbors[..n * 3],
        };
        let _ = raster.occlude(&view, &occ, &[], &mut []);
        state.warmed = n as u32;
    }
}

// --- The frame ----------------------------------------------------------------------------------------------------

/// The back-off slot of `key` this frame: its own unless it expired, else a free one, else the least recently asked.
fn backoff_slot(slots: &mut [Backoff], key: u32, frame: u32) -> usize {
    let own = slots.iter().position(|s| s.used && s.key == key);
    let s = match own {
        Some(s) if frame.wrapping_sub(slots[s].frame) <= VIEW_EXPIRY_FRAMES => s,
        found => {
            let s = found
                .or_else(|| slots.iter().position(|s| !s.used))
                .unwrap_or_else(|| {
                    (0..slots.len())
                        .max_by_key(|&s| frame.wrapping_sub(slots[s].frame))
                        .unwrap_or(0)
                });
            slots[s] = Backoff {
                key,
                used: true,
                frame,
                low: 0,
                paused: 0,
            };
            s
        }
    };
    slots[s].frame = frame;
    s
}

/// Forgets what is kept by view key: each view's back-off, and the view the scene view reserved. The keys name other
/// cameras from this frame on (a page made again, `SceneOut::new_page`), so the next [`run`] starts each view as one
/// never seen. The drawables' inputs are the host's, written again for every live row of such a frame.
pub fn forget(state: &mut OcclusionState) {
    state.backoff.fill(Backoff::default());
    state.scene_reserved = false;
}

/// `backOff`: under 10 % of `total` culled for [`BACKOFF_FRAMES`] frames in a row pauses a view for as many, then it
/// retries for one.
fn back_off(b: &mut Backoff, culled: u32, total: u32) {
    if f64::from(culled) < 0.1 * f64::from(total.max(1)) {
        b.low += 1;
        if b.low >= BACKOFF_FRAMES {
            b.paused = BACKOFF_FRAMES;
            b.low = BACKOFF_FRAMES - 1;
        }
    } else {
        b.low = 0;
    }
}

/// The frame's columns the stage reads, made once (each slice is the scene's or the host's, read-only in `plan`).
struct Columns<'a> {
    flags: &'a [u16],
    vis_slot: &'a [u32],
    lod_group: &'a [u32],
    vis_mask: &'a [u32],
    gens: &'a [u16],
    world: &'a [[f32; 16]],
    world_bounds: &'a [[f32; 8]],
    levels: &'a [u8],
    hidden: &'a [u8],
    /// The core's levels (`LodOut::levels`, by drawable row, `core_rows` a view), when the core selected them this
    /// frame; `levels` is then not read.
    core_levels: Option<&'a [u8]>,
    /// Entries a view takes in `core_levels`.
    core_rows: usize,
    /// The levels a crossfade leaves, and its value: the view inputs' by slot, as `levels`.
    fade_levels: &'a [u8],
    fade: &'a [f32],
    /// The core's of both (`LodOut::fade_levels`, `LodOut::fade`), by row as `core_levels`: read in their place with it.
    core_fade_levels: &'a [u8],
    core_fade: &'a [f32],
    /// View inputs a view: the `vis_slots` the frame was given.
    slots: usize,
    /// The views the cull ran for: bit `v` of `vis_mask` is this frame's for `v` below it.
    culled_views: u32,
    /// The drawables' layers and static block rows (`Drawable.block`, 0 none), and the static block table's live
    /// flags, layers and fade (task D24).
    layer_mask: &'a [u32],
    block: &'a [u32],
    block_flags: &'a [u16],
    block_layers: &'a [u32],
    block_fade: &'a [f32],
    /// The views' layers (`ViewParams.layer_mask`, the camera's culling mask): what a lone row is drawn on.
    view_layers: &'a [u32],
    /// The frame is a core frame (`frame_flags::CORE_FRAME`): a row with no slot is a lone member ([`Member::Lone`]).
    lone: bool,
}

/// How a drawable row is a member of what the stage tests (see [`Columns::member`]).
#[derive(Clone, Copy)]
enum Member {
    /// A member of the host's selection, by its visibility slot.
    Slot(usize),
    /// Task O1: on a core frame, which has no selection (no visibility service: every row has no slot and draws at
    /// level 0, `Drawable.vis_slot`'s "always drawn at level 0", or at the core's level when the LOD stage selects),
    /// a live, visible row of no static block: drawn in a view where the cull keeps it, it is on one of the view's
    /// layers and the core's LOD level (when the stage selected) does not cull it, which is what the batch stage lists.
    /// Its group is its `LODGroup` (`lod_group`), else the row alone.
    Lone,
}

impl Columns<'_> {
    /// Drawable row `row` as a live member: of the selection by its slot, or (a core frame) a lone row; none otherwise.
    /// An HLOD proxy or a streamed static block's row is neither (it has a block): a proxy occludes on its own terms.
    #[inline]
    fn member(&self, row: usize) -> Option<Member> {
        let slot = self.vis_slot[row];
        let flags = self.flags[row];
        if flags & drawable_flags::LIVE == 0 {
            return None;
        }
        if slot != NO_SLOT && (slot as usize) < self.slots {
            return Some(Member::Slot(slot as usize));
        }
        if self.lone
            && slot == NO_SLOT
            && flags & drawable_flags::VISIBLE != 0
            && self.block.get(row).copied().unwrap_or(0) == 0
        {
            return Some(Member::Lone);
        }
        None
    }

    /// Whether drawable row `row`, a member as `member` says, is drawn in view `view`: of the selection, as
    /// [`Columns::selected_slot`]; lone, as [`Member::Lone`] says.
    #[inline]
    fn selected(&self, view: usize, row: usize, member: Member) -> bool {
        match member {
            Member::Slot(slot) => self.selected_slot(view, row, slot),
            Member::Lone => {
                let layers = self.view_layers.get(view).copied().unwrap_or(0);
                let level = match self.core_levels {
                    Some(levels) => row < self.core_rows
                        && levels
                            .get(view * self.core_rows + row)
                            .is_some_and(|&l| l != LOD_CULLED),
                    None => true,
                };
                level
                    && self.layer_mask.get(row).copied().unwrap_or(0) & layers != 0
                    && self.kept(view as u32, row)
            }
        }
    }

    /// Whether the selection draws drawable row `row`, of slot `slot`, in view `view`: not off screen (the host's
    /// `hidden`, by slot), not culled by LOD (the core's level by row when it selected them, else the host's by slot).
    #[inline]
    fn selected_slot(&self, view: usize, row: usize, slot: usize) -> bool {
        let at = view * self.slots + slot;
        let level = match self.core_levels {
            Some(levels) => levels
                .get(view * self.core_rows + row)
                .filter(|_| row < self.core_rows),
            None => self.levels.get(at),
        };
        match (self.hidden.get(at), level) {
            (Some(&hidden), Some(&level)) => hidden != OFF_SCREEN && level != LOD_CULLED,
            _ => false,
        }
    }

    /// Whether drawable row `row`, a member as `member` says and drawn in view `view`, is dissolving in from a culled
    /// level: it has holes with nothing of its own behind them, so it does not occlude. Between two drawn levels every
    /// pixel is one's or the other's, and it does.
    #[inline]
    fn dissolving_in(&self, view: usize, row: usize, member: Member) -> bool {
        let (levels, fades, at) = match (self.core_levels, member) {
            (Some(_), _) if row >= self.core_rows => return false,
            (Some(_), _) => (self.core_fade_levels, self.core_fade, view * self.core_rows + row),
            (None, Member::Slot(slot)) => (self.fade_levels, self.fade, view * self.slots + slot),
            // no selection at all: drawn at level 0, never fading
            (None, Member::Lone) => return false,
        };
        fades.get(at).is_some_and(|&f| f != 0.0) && levels.get(at) == Some(&LOD_CULLED)
    }

    /// Whether the cull keeps row `row` in view `view` (always, on a frame it did not cull the view).
    #[inline]
    fn kept(&self, view: u32, row: usize) -> bool {
        view >= self.culled_views || self.vis_mask[row] & (1 << view) != 0
    }

    /// Whether row `row`'s static block shows it whole (task D24; the batch's rule 4 and fade 0): always for a row of
    /// no block; never for one whose block row is past the table, not live, on no layer the row is on, or fading. A
    /// row its block hides or dissolves does not occlude.
    #[inline]
    fn block_whole(&self, row: usize) -> bool {
        let block = self.block.get(row).copied().unwrap_or(0) as usize;
        if block == 0 {
            return true;
        }
        let (Some(&flags), Some(&layers), Some(&fade)) = (
            self.block_flags.get(block),
            self.block_layers.get(block),
            self.block_fade.get(block),
        ) else {
            return false;
        };
        flags & static_block_flags::LIVE != 0
            && layers & self.layer_mask.get(row).copied().unwrap_or(0) != 0
            && fade == 0.0
    }
}

/// One frame's occlusion: unless the host turned it on (and a `frame_begin` has reserved since),
/// [`OcclusionOut::default`] (nothing occluded by the core, the host's `hidden` as in the proof); on, every view that
/// runs it. Allocates nothing.
pub fn run(state: &mut OcclusionState, frame: &mut FrameContext) {
    if !state.on || !state.ready {
        frame.occlusion = OcclusionOut::default();
        return;
    }
    let scene = frame.scene;
    let settings = frame.settings;
    let rows = frame.cull.rows.min(state.row_cap) as usize;
    let words = words_for(rows as u32) as usize;
    let views = u32::from(settings.view_count)
        .min(MAX_VIEWS)
        .min(scene.rows(VIEWS))
        .min(state.view_cap);
    let drawables = scene.drawables();
    let view_table = scene.views();
    let inputs = scene.view_inputs();
    let blocks = scene.static_blocks();
    let params = scene.view_params();
    let slots = (frame.capacities.vis_slots as usize).min(state.slot_cap as usize);
    // SAFETY (each slice): made between the scene's `run` and the next `frame_begin`; the columns are the host's or
    // the scene's and the cull's (`world_bounds`, `vis_mask`, `gen`), and nothing writes them inside this stage.
    let c = unsafe {
        Columns {
            flags: drawables.column(Drawable::flags),
            vis_slot: drawables.column(Drawable::vis_slot),
            lod_group: drawables.column(Drawable::lod_group),
            vis_mask: drawables.column(Drawable::vis_mask),
            gens: drawables.column(Drawable::gen),
            world: drawables.column(Drawable::world),
            world_bounds: drawables.column(Drawable::world_bounds),
            levels: inputs.column(ViewInputs::levels),
            hidden: inputs.column(ViewInputs::hidden),
            // the LOD stage ran before this one: its levels are this frame's
            core_levels: if frame.lod.source == LevelSource::Core {
                Some(frame.lod.levels.get())
            } else {
                None
            },
            core_rows: frame.lod.rows as usize,
            fade_levels: inputs.column(ViewInputs::fade_levels),
            fade: inputs.column(ViewInputs::fade),
            // (empty unless the core selected the levels)
            core_fade_levels: frame.lod.fade_levels.get(),
            core_fade: frame.lod.fade.get(),
            slots: if scene.rows(VIEW_INPUTS) as usize >= views as usize * slots {
                slots
            } else {
                0
            },
            culled_views: frame.cull.views,
            layer_mask: drawables.column(Drawable::layer_mask),
            block: drawables.column(Drawable::block),
            block_flags: blocks.column(StaticBlock::flags),
            block_layers: blocks.column(StaticBlock::layer_mask),
            block_fade: blocks.column(StaticBlock::fade),
            view_layers: params.column(ViewParams::layer_mask),
            lone: settings.flags & frame_flags::CORE_FRAME != 0,
        }
    };
    let (keys, kinds, matrices) = unsafe {
        (
            view_table.column(View::key_hash),
            view_table.column(View::kind),
            view_table.column(View::view_projection),
        )
    };
    let rows = rows.min(c.flags.len());

    gather_groups(state, &c, rows);

    let tier = state.tier;
    let budget = tier.budget.min(state.budget_cap);
    // The scene view's reservation lasts from frame to frame, as the TypeScript's: until its view expires.
    if state.scene_reserved && settings.frame.wrapping_sub(state.scene_seen) > VIEW_EXPIRY_FRAMES {
        state.scene_reserved = false;
    }
    let mut out = OcclusionOut {
        rows: rows as u32,
        words: words as u32,
        ..OcclusionOut::default()
    };
    state.occluded[..views as usize * words].fill(0);
    state.occluder_first[0] = 0;
    let mut placed = 0usize;
    let mut ran = 0u32;
    for v in 0..views {
        let vu = v as usize;
        let input = state.views_in[vu];
        if kinds[vu] == KIND_SCENE {
            // set as the view is reached, as `VisibilityService.run` sets it when the scene view is selected
            state.scene_reserved = input.occlude;
            state.scene_seen = settings.frame;
        }
        // every view keeps its back-off while it is drawn, whether it runs or not
        let s = backoff_slot(&mut state.backoff, keys[vu], settings.frame);
        let asks =
            input.occlude && budget > 0 && state.raster.is_some() && tier.buffer.size().is_some();
        let limit = if kinds[vu] != KIND_SCENE && state.scene_reserved {
            tier.views.saturating_sub(1)
        } else {
            tier.views
        };
        if asks && ran < limit {
            if state.backoff[s].paused > 0 {
                state.backoff[s].paused -= 1;
            } else {
                ran += 1;
                let (culled, total) = occlude_view(
                    state,
                    &c,
                    &matrices[vu],
                    v,
                    rows,
                    budget,
                    &mut placed,
                    &mut out,
                );
                back_off(&mut state.backoff[s], culled, total);
            }
        }
        state.occluder_first[vu + 1] = placed as u32;
    }
    if ran == 0 {
        frame.occlusion = OcclusionOut::default();
        return;
    }
    out.views = views;
    out.occluded = Published::of(&state.occluded[..views as usize * words]);
    out.occluder_first = Published::of(&state.occluder_first[..views as usize + 1]);
    out.occluders = Published::of(&state.occluders[..placed]);
    if frame.lod.source == LevelSource::Core {
        // SAFETY: as the columns above; the view flags are the host's.
        let view_bits = unsafe { view_table.column(View::flags) };
        let main = main_view(&view_bits[..(views as usize).min(view_bits.len())]);
        mark_occluded_groups(state, &scene, &c, main, rows, words);
    }
    frame.occlusion = out;
}

/// The LOD stage's answer a group, the occluded half (layout revision 9's `LodGroup.hidden`): a group with a member
/// found occluded in the frame's `main` view reads [`hidden::OCCLUDED`] where the LOD stage left it seen (a group is
/// tested and found occluded as a whole). Only on a frame the LOD stage answered (its source the core's), which wrote
/// every group row first. Allocates nothing.
fn mark_occluded_groups(
    state: &OcclusionState,
    scene: &crate::scene::SceneOut,
    c: &Columns,
    main: Option<usize>,
    rows: usize,
    words: usize,
) {
    let Some(v) = main else {
        return;
    };
    let table = scene.lod_groups();
    // SAFETY: inside `plan`, after the LOD stage wrote the column; `hidden` is the core's, written here through this
    // one slice, and nothing else writes it inside `plan`.
    let hiddens = unsafe { table.column_mut(GroupTable::hidden) };
    let Some(bits) = state.occluded.get(v * words..(v + 1) * words) else {
        return;
    };
    for (w, &word) in bits.iter().enumerate() {
        let mut word = word;
        while word != 0 {
            let row = w * 32 + word.trailing_zeros() as usize;
            word &= word - 1;
            if row >= rows {
                break;
            }
            let group = c.lod_group[row] as usize;
            if group != 0 && hiddens.get(group) == Some(&hidden::SEEN) {
                hiddens[group] = hidden::OCCLUDED;
            }
        }
    }
}

/// Each group's key, union box and state this frame (`refreshTestable`, and the occludee boxes of `gatherOccludees`),
/// over the live members up to `rows`; last frame's groups cleared first.
fn gather_groups(state: &mut OcclusionState, c: &Columns, rows: usize) {
    for &key in &state.keys[..state.seen] {
        let k = key as usize;
        state.g_state[k] = 0;
        state.g_tested[k] = 0;
        state.g_hidden[k] = 0;
    }
    state.seen = 0;
    let (row_cap, slot_cap) = (state.row_cap as usize, state.slot_cap as usize);
    for row in 1..rows {
        let Some(member) = c.member(row) else {
            continue;
        };
        let k = group_key(c, row, member, row_cap, slot_cap);
        let Some(&st) = state.g_state.get(k) else {
            continue;
        };
        let (role, bounds) = row_input(state, c, row);
        let mut st = st;
        if st & SEEN == 0 {
            st = SEEN;
            state.g_box[k] = EMPTY_BOX;
            state.g_row[k] = row as u32;
            state.keys[state.seen] = k as u32;
            state.seen += 1;
        }
        if role == role::NONE {
            st |= HAS_NONE;
        }
        if bounds {
            st |= HAS_BOUNDS;
            let b = &c.world_bounds[row];
            let g = &mut state.g_box[k];
            // SAFETY: each is 8 `f32`: lanes 0 to 3 the minimum, 4 to 7 the maximum.
            unsafe {
                F4::load(g.as_ptr())
                    .min(F4::load(b.as_ptr()))
                    .store(g.as_mut_ptr());
                F4::load(g.as_ptr().add(4))
                    .max(F4::load(b.as_ptr().add(4)))
                    .store(g.as_mut_ptr().add(4));
            }
        }
        state.g_state[k] = st;
    }
}

/// Row `row`'s group key: its `LODGroup` (`lod_group`, when it is a row the groups have room for), else its renderer
/// (`row_cap + vis_slot`), or for a lone row (a core frame's, which names no slot) the row alone
/// (`row_cap + slot_cap + row`).
#[inline]
fn group_key(c: &Columns, row: usize, member: Member, row_cap: usize, slot_cap: usize) -> usize {
    let group = c.lod_group[row] as usize;
    if group != 0 && group < row_cap {
        return group;
    }
    match member {
        Member::Slot(slot) => row_cap + slot,
        Member::Lone => row_cap + slot_cap + row,
    }
}

/// Row `row`'s role and whether its bounds are known: the host's input while the row's generation is the one it was
/// set for, else the default (an occludee with bounds).
#[inline]
fn row_input(state: &OcclusionState, c: &Columns, row: usize) -> (u8, bool) {
    if state.row_gen[row] == c.gens[row] {
        (state.row_role[row], state.row_bounds[row] != 0)
    } else {
        (role::AUTO, true)
    }
}

/// One view's run (`OcclusionPass.occlude` from its step 1): occluders, occludees, the rasteriser, the bits. Returns
/// the groups it hid and the groups it tested, for the back-off.
#[allow(clippy::too_many_arguments)]
fn occlude_view(
    state: &mut OcclusionState,
    c: &Columns,
    matrix: &[f32; 16],
    view: u32,
    rows: usize,
    budget: u32,
    placed: &mut usize,
    out: &mut OcclusionOut,
) -> (u32, u32) {
    let v = view as usize;
    let input = state.views_in[v];
    let (_, height) = state.raster_size;
    let (ex, ey, ez) = (input.eye[0], input.eye[1], input.eye[2]);

    // 1–2. Candidates: their size on screen, biggest first.
    let mut nc = 0usize;
    for row in 1..rows {
        let member = c.member(row);
        if member.is_none() && c.flags[row] & drawable_flags::LIVE == 0 {
            continue;
        }
        if state.row_gen[row] != c.gens[row] || state.row_bounds[row] == 0 {
            continue;
        }
        let role = state.row_role[row];
        if role != role::AUTO && role != role::OCCLUDER && role != role::PROXY {
            continue;
        }
        // A member as its selection draws it (a lone row as the batch stage lists it); an HLOD proxy outside the
        // selection as the cull keeps it.
        let drawn = match member {
            Some(m) => c.selected(v, row, m) && !c.dissolving_in(v, row, m),
            None => role == role::PROXY && c.kept(view, row),
        };
        if !drawn || !c.block_whole(row) {
            continue;
        }
        let Some(occ) = state.store.occluder(state.row_occluder[row]) else {
            continue;
        };
        if !state.store.has_geometry(occ) || !occ.opaque {
            continue;
        }
        let (w, s) = renderer_bounds(&occ.local, &c.world[row]);
        let (dx, dy, dz) = (
            f64::from(s[0]) - ex,
            f64::from(s[1]) - ey,
            f64::from(s[2]) - ez,
        );
        let d = (libm::sqrt(dx * dx + dy * dy + dz * dz) - f64::from(s[3])).max(input.near);
        if role == role::AUTO {
            // `occluderWidthPx` (an `occluder` and an HLOD proxy occlude whatever their width: `layouts.md` §12,
            // `occlusion_role` 4; `OcclusionPass.gatherProxyOccluders` tests no width)
            let narrowest = (f64::from(w[3]) - f64::from(w[0]))
                .min(f64::from(w[4]) - f64::from(w[1]))
                .min(f64::from(w[5]) - f64::from(w[2]));
            let width = (narrowest / d) * input.sy * (height as f64 / 2.0);
            // `!(widthPx >= 2)`: a width that is not a number (a degenerate matrix) is narrow too
            if width
                .partial_cmp(&MIN_OCCLUDER_PIXELS)
                .is_none_or(|o| o.is_lt())
            {
                continue;
            }
        }
        state.candidates[nc] = (f64::from(s[3]) / d, row as u32);
        nc += 1;
    }
    // The renderers first, then the HLOD proxies within what they left of the budget (as `gatherProxyOccluders`
    // appends them after the renderers); each biggest first, ties by row.
    let roles = &state.row_role;
    let proxy = |row: u32| roles[row as usize] == role::PROXY;
    state.candidates[..nc].sort_unstable_by(|a, b| {
        proxy(a.1)
            .cmp(&proxy(b.1))
            .then(b.0.total_cmp(&a.0))
            .then(a.1.cmp(&b.1))
    });

    // The budget, biggest first; each occluder's triangles into the view's list.
    let mut left = budget;
    let mut n = 0usize;
    for i in 0..nc {
        let row = state.candidates[i].1 as usize;
        let Some(occ) = state.store.occluder(state.row_occluder[row]) else {
            continue;
        };
        let count = state.store.triangles(occ);
        if count > left {
            continue;
        }
        left -= count;
        n += state.store.write_world(
            occ,
            &c.world[row],
            n,
            &mut state.triangles,
            &mut state.errors,
            &mut state.neighbors,
        );
        if *placed < state.occluders.len() {
            state.occluders[*placed] = row as u32;
            *placed += 1;
        }
    }

    // 3. Occludees: each group drawn in the view, once (none without an occluder: nothing could be hidden).
    let mut m = 0usize;
    if n > 0 {
        for i in 0..state.seen {
            let k = state.keys[i] as usize;
            let st = state.g_state[k];
            if st & HAS_NONE != 0 || st & HAS_BOUNDS == 0 {
                continue;
            }
            let row = state.g_row[k] as usize;
            let Some(slot) = c.member(row) else {
                continue;
            };
            if !c.selected(v, row, slot) {
                continue;
            }
            let b = &state.g_box[k];
            state.boxes[m * 6..m * 6 + 6].copy_from_slice(&[b[0], b[1], b[2], b[4], b[5], b[6]]);
            state.box_keys[m] = k as u32;
            state.g_tested[k] |= 1 << view;
            m += 1;
        }
    }

    // 4. The rasteriser: a refused view (a matrix it cannot use) hides nothing.
    let mut culled = 0u32;
    if n > 0 && m > 0 {
        state.hidden[..m].fill(0);
        let eye = [ex as f32, ey as f32, ez as f32];
        let raster_view = RasterView::perspective(
            matrix,
            eye,
            input.near as f32,
            input.far as f32,
            input.sx as f32,
            input.sy as f32,
        );
        if let (Ok(raster_view), Some(raster)) = (raster_view, state.raster.as_mut()) {
            let occ = Occluders {
                triangles: &state.triangles[..n * 9],
                errors: &state.errors[..n],
                neighbors: &state.neighbors[..n * 3],
            };
            if raster
                .occlude(
                    &raster_view,
                    &occ,
                    &state.boxes[..m * 6],
                    &mut state.hidden[..m],
                )
                .is_ok()
            {
                for i in 0..m {
                    if state.hidden[i] != 0 {
                        state.g_hidden[state.box_keys[i] as usize] |= 1 << view;
                        culled += 1;
                    }
                }
            }
        }
    }

    // The bits: each drawn row of a tested group, and of a hidden one.
    if m > 0 {
        let words = out.words as usize;
        let bits = &mut state.occluded[v * words..(v + 1) * words];
        let (row_cap, slot_cap) = (state.row_cap as usize, state.slot_cap as usize);
        for row in 1..rows {
            let Some(member) = c.member(row) else {
                continue;
            };
            let k = group_key(c, row, member, row_cap, slot_cap);
            let Some(&tested) = state.g_tested.get(k) else {
                continue;
            };
            if tested & (1 << view) == 0 || !c.kept(view, row) {
                continue;
            }
            out.tested += 1;
            if state.g_hidden[k] & (1 << view) != 0 {
                bits[row >> 5] |= 1 << (row & 31);
                out.occluded_count += 1;
            }
        }
    }
    (culled, m as u32)
}
