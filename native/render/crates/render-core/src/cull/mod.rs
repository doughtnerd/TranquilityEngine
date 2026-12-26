//! Stage 2, bounds and the frustum cull (ADR 0827; `api-and-models.md` section 3.3's `cull` and `bounds` loops,
//! `architecture.md` section 1.2, `proof-layouts.md` sections 2.1 and 2.5): the world bounds of the rows the log
//! names (timed as [`crate::Stage::Bounds`]), then each view's planes against every live row's bounds, which sets the
//! row's bit of `vis_mask` (timed as [`crate::Stage::Cull`]). Both loops run over the columns in place, written once
//! for the shared 4-wide vector (`myco-simd`'s `F4`), whose scalar backend gives the same bits.
//!
//! # What it does
//!
//! 1. **Bounds** ([`bounds`]). For each drawable row the scene read from the log with `TRANSFORM` or `MESH` in its
//!    mask (every live row, in a frame read whole): `world_bounds` = the local box of the row's mesh (the mesh
//!    table's `local_bounds`) through `world`. A row whose `mesh` names no mesh (null, stale, or past the table) is a
//!    point at its matrix's translation, as a renderer whose model has not loaded is in `visibility/bounds.ts`. When
//!    a mesh row was written this frame, the live drawables that draw it get their bounds again too: their own rows
//!    are not in the log, and their boxes would otherwise keep the mesh's old shape.
//! 2. **Cull** ([`frustum`]). For each view row `v` below `FrameSettings.view_count` (32 at most: `vis_mask` has 32
//!    bits), every row up to the highest ever written: bit `v` of `vis_mask` is set when the row is `live` and its
//!    box is not outside any of the view's six planes. A row that is not live gets 0. Not on a hybrid frame drawn
//!    from the core's lists (`frame_flags::EXTRACTION`) or whose cascades the core draws (`frame_flags::CASCADES`),
//!    which nothing reads `vis_mask` on; always on the core's own frame (`frame_flags::CORE_FRAME`), whatever those
//!    switches say.
//!
//! **`visible` and `layer_mask` are not applied here.** `vis_mask` says where a live row's box is, and nothing else.
//! `visible` is a rule of the lists (`proof-layouts.md` section 3.2: "a view pass takes a live, visible row"), and
//! the layers are a pass's (`Pass.layer_mask_lo`, `_hi`), which the cull does not read: a view row has no layer
//! mask, and two passes of one view may draw different layers. Both belong to the batch stage, which reads `flags`
//! for its own rules anyway. Nor does the cull read the view inputs (`hidden`, `levels`): those are TypeScript's
//! answer, and the list rule says how a pass uses them.
//!
//! # The equality rule with TypeScript
//!
//! TypeScript computes in doubles and stores 32-bit results; the core computes in 32-bit floats. The oracle is
//! `transformAabb` (`visibility/bounds.ts`) for the bounds and `ScriptCasterCore.cull` (`visibility/casterCulling.ts`:
//! the furthest corner against each plane, with its slack of 1e-3) for the test, on the same 32-bit inputs. Write
//! `u` for 2⁻²⁴, and for a row `S` (one number an axis) for the size of the terms its bounds sum:
//! `|m0|·(|cx| + ex) + |m1|·(|cy| + ey) + |m2|·(|cz| + ez) + |t|`.
//!
//! - **Bounds: the core's box contains TypeScript's, and is larger by at most 2⁻¹⁹·S a face.** The roundings of the
//!   core's 32-bit sums come to at most `7u·S`, TypeScript's rounding of its result to at most `u·S`, and the core
//!   moves each face out by `16u·S` ([`bounds::INFLATE`]). So each face is outside TypeScript's by at least
//!   `7.9u·S` and at most `24.1u·S`: `ts_min − 2⁻¹⁹·S ≤ core_min ≤ ts_min` and
//!   `ts_max ≤ core_max ≤ ts_max + 2⁻¹⁹·S`, on every axis.
//! - **The cull never loses a row TypeScript keeps.** The test is `((a·x + b·y) + c·z) + d ≥ −SLACK` in 32 bits
//!   ([`frustum::SLACK`], the nearest `f32` to TypeScript's 1e-3, which is above it). The three products and two sums
//!   before `d` are within `3.01u·A` of the exact value, `A = |a|·Sx + |b|·Sy + |c|·Sz`; the last sum rounds to the
//!   nearest, which cannot carry a number at or above `−SLACK` below it. The core's furthest corner is further
//!   along the normal than TypeScript's by at least `7.9u·A` (the bounds, above), which is more than the `3.01u·A`.
//!   **Identical:** every row TypeScript keeps is kept, and every row TypeScript puts further outside a plane than
//!   the band below is culled.
//! - **Allowed to differ, one way only:** the core may keep a row TypeScript culls when, for every plane, TypeScript's
//!   value `s + 1e-3` is above `−δ`, with `δ = 2⁻¹⁹·N·(Sx + Sy + Sz) + 10⁻⁹` (`N` the largest `|a|`, `|b|` or `|c|`
//!   of the view's planes): about 2 millionths of the scene's size (2 mm a kilometre). That is conservative: such a
//!   row is drawn or tested again later, never dropped.
//! - **Excluded:** a NaN or an infinity in a matrix, a local box or a plane, and numbers so large or so small that a
//!   32-bit product or sum overflows or underflows. For those nothing is promised beyond what the loops' notes say
//!   (a NaN is outside, in both).
//!
//! # Scalar and SIMD
//!
//! Neither loop uses `min` or `max`, the only operations of `myco-simd` whose backends differ (for zeros of opposite
//! sign and for a NaN), and no backend fuses a product and a sum; so the scalar and the SIMD build write the same
//! bits into `world_bounds` and `vis_mask` for every input without a NaN (with one, the NaN's payload may differ
//! between backends in `world_bounds`; `vis_mask` is still the same, as a comparison with a NaN is false in all).
//!
//! # Memory
//!
//! [`reserve`] grows the scratch (the views' planes, and one bit a mesh row); [`run`] allocates nothing.

use alloc::vec::Vec;

use render_abi::{drawable_flags, frame_flags, Drawable, FrameSettings, Mesh, Status, View};

use crate::scene::handles::{generation_of, index_of};
use crate::{Capacities, FrameContext, Stage};

pub mod bounds;
pub mod frustum;

use frustum::ViewPlanes;

/// The views a frame can cull: `vis_mask` has a bit for each.
pub const MAX_VIEWS: u32 = 32;

/// The drawable table's id, and the mesh table's.
const DRAWABLES: u32 = 1;
const MESHES: u32 = 3;
/// The view table's id.
const VIEWS: u32 = 7;

/// The mask bit of the dirty group a write of the drawable's column `column` sets.
const fn group_of(column: usize) -> u8 {
    let groups = Drawable::DESC.groups;
    let Some(group) = Drawable::DESC.columns[column].group else {
        panic!("the column has no dirty group")
    };
    let mut bit = 0;
    while bit < groups.len() {
        let (a, b) = (groups[bit].as_bytes(), group.as_bytes());
        let mut same = a.len() == b.len();
        let mut i = 0;
        while same && i < a.len() {
            same = a[i] == b[i];
            i += 1;
        }
        if same {
            return 1 << bit;
        }
        bit += 1;
    }
    panic!("the column's dirty group is not declared")
}

/// The groups whose write moves a row's bounds: its matrix, and which mesh it draws.
const MOVES_BOUNDS: u8 = group_of(Drawable::world.index()) | group_of(Drawable::mesh.index());

/// The local box of a row that names no mesh: a point, so the world box is the matrix's translation.
static NO_BOX: [f32; 6] = [0.0; 6];

/// The cull's own state: its scratch, and how far the drawable table has been written.
#[derive(Debug, Default)]
pub struct CullState {
    /// One past the highest drawable row a plan ever read as written. A live row was written at least once, so no
    /// row at or past this is live, and the cull stops here instead of at the table's reserved rows.
    rows: u32,
    /// Each view's planes as the loop reads them; as long as the views a frame may cull.
    views: Vec<ViewPlanes>,
    /// One bit a mesh row, set while [`run`] looks for the drawables of the meshes written this frame.
    mesh_written: Vec<u32>,
}

/// What [`run`] publishes for the later stages. Valid until the next `frame_begin`.
///
/// The batch stage and the caster stage loop over drawable rows `1..rows` and read `vis_mask` and `world_bounds`
/// from the scene's columns; this says how far to go and what the bits mean.
#[derive(Clone, Copy, Debug, Default)]
pub struct CullOut {
    /// Drawable rows `0..rows` were culled this frame: each one's `vis_mask` is this frame's, and no row at or past
    /// `rows` holds a drawable. At most the table's reserved rows; row 0 is the null handle's.
    pub rows: u32,
    /// How many views were culled: bit `v` of `vis_mask` is meaningful for `v < views`, and is 0 above. Fewer than
    /// `FrameSettings.view_count` only past [`MAX_VIEWS`] or the view table's rows; a view past it has no bit, so a
    /// list of such a view cannot use `vis_mask`. 0 on a frame that does not cull (`culls`): `vis_mask` is then
    /// another frame's.
    pub views: u32,
    /// How many of the rows are live; 0 on a frame that does not cull.
    pub live: u32,
    /// How many world boxes this plan computed: one for each row of the log whose matrix or mesh was written, and
    /// one for each live row of a mesh written this frame (a row that is both is computed twice).
    pub bounds_written: u32,
    /// Rows outside the drawable log may have new `world_bounds`: a mesh row was written this frame, so the
    /// drawables that draw it were given their bounds again. A stage that keeps something derived from a row's
    /// bounds (a caster's box and version) then treats every live row as changed, not only the log's.
    pub bounds_beyond_log: bool,
}

/// Grows the cull's scratch to `capacities`. The only place the cull allocates in a frame.
pub fn reserve(state: &mut CullState, capacities: &Capacities) -> Status {
    let views = capacities.views.min(MAX_VIEWS) as usize;
    if views > state.views.len() {
        if state
            .views
            .try_reserve_exact(views - state.views.len())
            .is_err()
        {
            return Status::MemoryRefused;
        }
        state.views.resize(views, ViewPlanes::empty());
    }
    let words = (capacities.meshes as usize).div_ceil(32);
    if words > state.mesh_written.len() {
        if state
            .mesh_written
            .try_reserve_exact(words - state.mesh_written.len())
            .is_err()
        {
            return Status::MemoryRefused;
        }
        state.mesh_written.resize(words, 0);
    }
    Status::Ok
}

/// Whether a frame with `settings` culls (sets `vis_mask`). No stage reads `vis_mask`: the lists follow the view
/// inputs (R47's note), and the casters stage culls the cascades and the caster rows with `world_bounds`; nor does
/// the adapter. A frame drawn from the core's lists (`extraction`, with or without the caster feed and cascades)
/// has no reader for it, nor has one whose cascades the core draws (`cascades`: the host's own lists cull with its
/// own visibility, and the cascades with `world_bounds`), and neither culls; every other hybrid frame does, for the
/// hosts and tools that read it. The core's own frame (`CORE_FRAME`) culls every view whatever the hybrid switches
/// say: it has no host renderer whose own visibility stands in, and its visibility answer is `vis_mask`.
fn culls(settings: &FrameSettings) -> bool {
    settings.flags & frame_flags::CORE_FRAME != 0
        || settings.flags & (frame_flags::EXTRACTION | frame_flags::CASCADES) == 0
}

/// Bounds of written rows, then the cull of each view (on a frame that [`culls`]). Allocates nothing.
pub fn run(state: &mut CullState, frame: &mut FrameContext) {
    let started = frame.now_micros();
    let scene = frame.scene;
    let drawables = scene.drawables();
    let meshes = scene.meshes();
    let written = scene.written(DRAWABLES);
    let meshes_written = scene.written(MESHES);
    // SAFETY (every slice below): made between the scene's `run` and the next `frame_begin`, each column's row type
    // is the layout's, `world_bounds` and `vis_mask` are the core's to write and each has this one slice, and the
    // host does not write inside a call into the core.
    let (rows, masks, mesh_rows) =
        unsafe { (written.rows(), written.masks(), meshes_written.rows()) };
    let (world, mesh, flags) = unsafe {
        (
            drawables.column(Drawable::world),
            drawables.column(Drawable::mesh),
            drawables.column(Drawable::flags),
        )
    };
    let boxes = unsafe { drawables.column_mut(Drawable::world_bounds) };
    let vis = unsafe { drawables.column_mut(Drawable::vis_mask) };
    let (local, generations) =
        unsafe { (meshes.column(Mesh::local_bounds), meshes.column(Mesh::gen)) };

    // The local box a drawable's `mesh` names: the handle's row, while its generation is the row's.
    let local_of = |handle: u32| -> &[f32; 6] {
        let at = index_of(handle) as usize;
        match (local.get(at), generations.get(at)) {
            (Some(local), Some(&generation)) if at != 0 && generation == generation_of(handle) => {
                local
            }
            _ => &NO_BOX,
        }
    };
    let mut bound = |row: usize| {
        if let (Some(world), Some(&mesh), Some(out)) =
            (world.get(row), mesh.get(row), boxes.get_mut(row))
        {
            // SAFETY: a row of `world` is 16 `f32` and a row of `world_bounds` is 8.
            unsafe { bounds::world_box(local_of(mesh), world.as_ptr(), out.as_mut_ptr()) };
        }
    };

    // 1. Bounds: the rows of the log whose matrix or mesh was written.
    let mut high = state.rows;
    let mut bounds_written = 0u32;
    for (&row, &mask) in rows.iter().zip(masks) {
        high = high.max(row.saturating_add(1));
        if mask & MOVES_BOUNDS != 0 {
            bound(row as usize);
            bounds_written += 1;
        }
    }
    let high = high.min(drawables.capacity());
    state.rows = high;

    // The drawables of a mesh written this frame (its local box may be new), unless every live row was just done.
    let bounds_beyond_log = !mesh_rows.is_empty() && !written.whole;
    if bounds_beyond_log {
        // a mesh row the scratch has no bit for: every live row's bounds, which is right and only slower
        let mut marked = true;
        for &at in mesh_rows {
            match state.mesh_written.get_mut((at >> 5) as usize) {
                Some(word) => *word |= 1 << (at & 31),
                None => marked = false,
            }
        }
        for row in 1..high as usize {
            if flags[row] & drawable_flags::LIVE == 0 {
                continue;
            }
            let at = index_of(mesh[row]);
            let named = match state.mesh_written.get((at >> 5) as usize) {
                Some(word) => word & (1 << (at & 31)) != 0,
                None => false,
            };
            if named || !marked {
                bound(row);
                bounds_written += 1;
            }
        }
        for &at in mesh_rows {
            if let Some(word) = state.mesh_written.get_mut((at >> 5) as usize) {
                *word = 0;
            }
        }
    }
    frame.stage_end(Stage::Bounds, started);

    // 2. The cull: every view's planes against every row up to the highest written. Not on a frame whose `vis_mask`
    //    nothing reads (`culls`); the loop keeps nothing from frame to frame, so the next frame that culls is right.
    let started = frame.now_micros();
    if !culls(&frame.settings) {
        frame.stage_end(Stage::Cull, started);
        frame.cull = CullOut {
            rows: high,
            views: 0,
            live: 0,
            bounds_written,
            bounds_beyond_log,
        };
        return;
    }
    let views = scene.views();
    let view_count = u32::from(frame.settings.view_count)
        .min(MAX_VIEWS)
        .min(scene.rows(VIEWS))
        .min(state.views.len() as u32);
    // SAFETY: as above; the view rows are TypeScript's, read here.
    let planes = unsafe { views.column(View::planes) };
    for (view, (out, planes)) in state.views.iter_mut().zip(planes).enumerate() {
        if view as u32 >= view_count {
            break;
        }
        *out = ViewPlanes::new(planes, view as u32);
    }
    let live = frustum::run(
        &state.views[..view_count as usize],
        boxes,
        flags,
        drawable_flags::LIVE,
        vis,
        high as usize,
    );
    frame.stage_end(Stage::Cull, started);

    frame.cull = CullOut {
        rows: high,
        views: view_count,
        live,
        bounds_written,
        bounds_beyond_log,
    };
}
