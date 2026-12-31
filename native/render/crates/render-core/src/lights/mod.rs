//! Light lists (task B9; `api-and-models.md` section 3.3's light table and section 11's table, `architecture.md`
//! section 3.1): each view's lights, the cluster grid and the lights of each cluster, the fog volumes each view sees,
//! the frame's fog values, and the probe each drawable samples. TypeScript does it today (`clusteredLightCulling.ts`,
//! `fog.ts` with `fogVolumes.ts`, `probeBoxes.ts`, `sunLight.ts`); the stage equals it on vectors written from that
//! TypeScript (`native/render/testdata/lights/`, `tests/lights_vectors.rs`, `tests/lights_fog_vectors.rs`).
//!
//! # When it runs
//!
//! **Only when the host turns it on** ([`set_lighting`]): layout revision 6 has no frame flag for it. While it is off
//! the stage reserves nothing and [`run`] publishes [`LightsOut::default`], so the frame is exactly the proof's. Turned
//! on, the next `frame_begin` reserves its columns and from that frame [`run`] fills every field.
//!
//! **Where**: after the batch stage and before the caster stage (`architecture.md` section 3.1: "light and caster
//! lists"), so a caster list can be made for each light that casts. It reads the light, probe and fog volume tables
//! (14 to 16), the view rows, the drawables' `flags`, `layer_mask` and `world`, and `FrameSettings`' fog fields. It
//! writes the fog volume table's `world_bounds` for the rows in its log (here, not in the cull's bounds pass: the
//! volumes are this stage's alone).
//!
//! # What a view lists
//!
//! **The clustered lights first** ([`list`]): the rows that are live and enabled, point or spot lights, light every
//! layer (`layer_mask` all ones: Babylon's container lights every mesh, ADR 0696), have no cookie and no IES profile,
//! no contact shadows, and no shadow map (`CASTS_SHADOWS` while `FrameSettings.shadow_quality` is not off): the
//! lights `lighting.ts` puts in its clustered container (`wantsCluster`). The tier's cookie and contact-shadow switches
//! and the many-lights pass's tracing are not in the layout, so a light with a cookie or contact shadows is never
//! clustered here. They are culled and ordered as `clusteredLightCulling.ts` does (by depth); a cluster names a light
//! by its place among them.
//!
//! **Then every other live, enabled light the view reaches** (a directional or ambient light always does; a point,
//! spot or area light by the same sphere and depth test), by falling `importance`, ties by row. Today these are the
//! scene's own Babylon lights, lit everywhere: no TypeScript lists them per view, so this order is the design's.
//!
//! **In a core frame** (`frame_flags::CORE_FRAME`; ruling R161) every live, enabled point, spot and area light that lights
//! anything (a layer, in a colour that is not black) is clustered, with a shadow, a layer mask, a cookie, a profile or
//! contact shadows or without: the core's shader reads each from the light's record. The records are the frame's, not a
//! view's: [`LightsOut::records`] names their rows once for all views, and a cluster names a light by its place there.
//! A light is in every cluster its reach meets, by [`list`]'s rule for a core frame; one without end is in none, being in
//! all: [`LightsOut::endless`] of them are named before the clusters' entries, and an area light whose range is 0 is one
//! (`lighting/area.wgsl` says why it has no reach of its own making).
//!
//! **The main light** is the light the World calls its sun (`worldSun`): of the live, enabled directional lights,
//! the brightest flagged `MAIN` (the `Light.sun` flag as the host writes it), else the brightest; brightness is
//! `max(0, intensity) × (0.2126 r + 0.7152 g + 0.0722 b)` of the row's colour, ties to the lower row. A row's colour is
//! linear: the host decodes the component's as it writes the row (`frame/lightRows.ts`), and ranks by the same number.
//!
//! **Shape.** Every list is one block of rows with a block of offsets, `views + 1` of them, beside it: view `v`'s
//! entries are `first[v] .. first[v + 1]`. No list holds a heap object or a hash for a light or a drawable.
//! *(Chosen by seam T3; the design names the outputs, not their layout.)*
//!
//! # Memory
//!
//! [`reserve`] grows every column from the capacities: lists of `views × lights`, `views × 8` fog volumes, a cluster
//! block of [`list::CLUSTERS`] ranges a view and [`REFS_PER_CLUSTER`] light references per cluster on average
//! (`Capacities` has no count of them: the budget is this stage's, and what passes it is dropped and counted in
//! [`LightsOut::cluster_dropped`]), and `drawables` entries for the probes. [`run`] allocates nothing.

// `!(a < b)` and the like keep the TypeScript's answer for NaN, which `a >= b` would not.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use alloc::vec::Vec;

use render_abi::tables::{
    fog_flags, fog_volume_flags, frame_flags, light_flags, light_kind, probe_flags, probe_kind,
    shadow_quality,
};
use render_abi::{drawable_flags, Capacities, Drawable, FogVolume, Light, Probe, Status, View};
use render_shader::geometry::lit;

use crate::cull::MAX_VIEWS;
use crate::published::Published;
use crate::FrameContext;

mod f2;
pub mod fog;
pub mod list;
mod math;
pub mod probe;
pub mod volumes;

pub use fog::{fog_values, FogValues};

/// How a drawable of `flags` (`drawable_flags`) takes the light, as its instance record says it
/// (`render_shader::geometry::lit`).
pub fn lit_of(flags: u16) -> u32 {
    let mut lit = 0;
    if flags & drawable_flags::RECEIVE_SHADOW != 0 {
        lit |= lit::RECEIVES_SHADOWS;
    }
    if flags & drawable_flags::LIGHTMAP_DEBUG != 0 {
        lit |= lit::LIGHTMAP_ALONE;
    }
    lit
}

/// The view table's id.
const VIEWS: u32 = 7;
/// Light references a cluster may hold on average: the cluster budget is `views × CLUSTERS × REFS_PER_CLUSTER`
/// (2 MiB of `u16` a view). Babylon keeps no lists, only a tile mask, so nothing sets it; past it, entries are dropped
/// (clusters keep their entries in order, view, z, y, x, while it lasts) and counted. In a core frame it is where the
/// budget begins: a frame it was too small for doubles it for the next one, up to [`REFS_MOST`].
pub const REFS_PER_CLUSTER: usize = 16;
/// The most references a core frame's cluster may hold on average (8 MiB a view).
const REFS_MOST: usize = 64;

/// The stage's state: the switch, the capacities reserved, the frame's scratch and what it publishes.
#[derive(Debug, Default)]
pub struct LightsState {
    /// The host turned the stage on.
    on: bool,
    /// A `frame_begin` reserved the columns since it was turned on.
    ready: bool,
    view_cap: u32,
    light_cap: u32,
    fog_cap: u32,
    probe_cap: u32,
    row_cap: u32,

    // Scratch, by candidate.
    cand: Vec<u32>,
    spheres: Vec<[f64; 4]>,
    keyed: Vec<(f32, u32)>,
    rects: Vec<[u8; 4]>,
    placed: Vec<list::Placed>,
    others: Vec<u32>,
    other_spheres: Vec<[f64; 4]>,
    ranked: Vec<(f32, u32)>,
    fog_rows: Vec<u32>,
    fog_spheres: Vec<[f64; 4]>,
    fog_keyed: Vec<(f64, f64, u32)>,
    probes: Vec<probe::Candidate>,
    cursor: Vec<u32>,

    // What a core frame's clusters were made of, to leave them alone while it is the same.
    made: Made,

    // Published.
    light_first: Vec<u32>,
    lights: Vec<u32>,
    clustered: Vec<u32>,
    slices: Vec<[f32; 2]>,
    slice_ranges: Vec<[u32; 2]>,
    slices_held: Vec<[u32; 2]>,
    cluster_ranges: Vec<[u32; 2]>,
    cluster_lights: Vec<u16>,
    fog_first: Vec<u32>,
    fog_volumes: Vec<u32>,
    probe_of: Vec<u32>,
    probe_blend: Vec<u32>,
    probe_weight: Vec<f32>,
}

/// What the clusters of the last core frame that made them were made of, and how they came out: while the lights' reaches
/// and the views stand still, the clusters do.
#[derive(Debug, Default)]
struct Made {
    /// The columns hold them still.
    held: bool,
    /// Counts the times they were made.
    count: u32,
    spheres: Vec<[f64; 4]>,
    lights: usize,
    views: Vec<Seen>,
    viewed: usize,
    /// Their entries, and those the budget left out.
    entries: u32,
    dropped: u32,
    /// How often the budget was doubled, whether the last frame wants it once more, and whether there is no more.
    doubled: u32,
    short: bool,
    full: bool,
}

/// What a view's clusters depend on: its planes, its matrices, its near and far.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Seen {
    planes: [f32; 24],
    view: [f32; 16],
    projection: [f32; 16],
    depth: [f32; 2],
}

const UNSEEN: Seen = Seen {
    planes: [0.0; 24],
    view: [0.0; 16],
    projection: [0.0; 16],
    depth: [0.0; 2],
};

/// What [`run`] publishes for the caster stage and the passes. Valid until the next `frame_begin`.
///
/// A view is a row of the view table (table 7) in this frame's order, `0..views`. A light is a row of table 14, a
/// probe of table 15, a fog volume of table 16, a drawable of table 1; row 0 of each is the null handle's and means
/// "none".
#[derive(Clone, Copy, Debug, Default)]
pub struct LightsOut {
    /// Views with lists, `0..views`; 0 while the stage is off.
    pub views: u32,
    /// The frame's main light (the sun: `light_flags::MAIN`, or the brightest directional light when none is
    /// flagged): a light row, 0 when there is none.
    pub main: u32,
    /// Offsets into [`Self::lights`], `views + 1` of them.
    pub light_first: Published<u32>,
    /// Each view's lights (see the module's head): its clustered lights by depth, `clustered[v]` of them, then the
    /// others by falling `importance`. A cluster names a light by its place in its view's list, so the list is the
    /// view uniform's `lights[]` in order; in a core frame, by its place in [`Self::records`].
    pub lights: Published<u32>,
    /// The cluster grid's size: x and y in tiles across the view's normalised device coordinates ([`list::TILES`]
    /// each, Babylon's container's), z in depth slices ([`list::SLICES`], logarithmic from the near to the far plane:
    /// [`Self::slices`]); the same for every view. `[0; 3]` while the stage is off.
    pub grid: [u32; 3],
    /// For each view and cluster, `views × grid[0] × grid[1] × grid[2]` entries, view-major, then z, y (from the
    /// bottom), x: the cluster's entries in [`Self::cluster_lights`] as `[first, count]`.
    pub cluster_ranges: Published<[u32; 2]>,
    /// Each cluster's lights, as places in its view's slice of [`Self::lights`] (so a view clusters at most 65,535);
    /// in a core frame, as places in [`Self::records`].
    /// The view uniform's `light_indices`.
    pub cluster_lights: Published<u16>,
    /// Offsets into [`Self::fog_volumes`], `views + 1` of them.
    pub fog_first: Published<u32>,
    /// Each view's fog volumes ([`volumes`]): at most eight, nearest first.
    pub fog_volumes: Published<u32>,
    /// For each drawable row (`CullOut::rows` entries): the probe row it reflects ([`probe`]), 0 for none.
    pub probe_of: Published<u32>,
    /// Lights in the views' lists, summed over the views.
    pub listed: u32,
    /// *(Added by B9.)* Each view's clustered lights: the first `clustered[v]` of its list. `views` entries.
    pub clustered: Published<u32>,
    /// *(Added by B9.)* Each view's depth slicing, `[scale, bias]` (`vSliceData`): slice `floor(ln(depth) · scale +
    /// bias)`. `views` entries.
    pub slices: Published<[f32; 2]>,
    /// *(Added by B9.)* Each view's slices' `[first, last]` places in its list (`vSliceRanges`), `views ×
    /// grid[2]` entries.
    pub slice_ranges: Published<[u32; 2]>,
    /// The light rows the clusters of a core frame name, every view's, by rising row; none in another frame.
    pub records: Published<u32>,
    /// Each view's slices that hold a light in a core frame: `[first, how many]`, the ones between them included.
    /// `views` entries, or none in another frame.
    pub slices_held: Published<[u32; 2]>,
    /// The lights without end of a core frame: the first `endless` entries of [`Self::cluster_lights`] name them, and no
    /// cluster does. They light every view. 0 in another frame.
    pub endless: u32,
    /// Another number each time a core frame's clusters are made again; the same while they are the ones of the frame
    /// before, to the entry. 0 in another frame.
    pub clusters_made: u32,
    /// *(Added by B9.)* Cluster entries the budget left out this frame (see the module's head), and in a core frame the
    /// lights past the 65,535 a cluster can name; 0 normally, and in a core frame whose budget the next frame doubles.
    pub cluster_dropped: u32,
    /// *(Added by B9.)* For each drawable row: the probe its primary blends towards near its faces, 0 for none.
    pub probe_blend: Published<u32>,
    /// *(Added by B9.)* For each drawable row: the primary probe's share, 0 to 1 in eighths (1 alone, 0 without one).
    pub probe_weight: Published<f32>,
    /// *(Added by B9.)* The frame's fog values ([`fog`]).
    pub fog: FogValues,
}

impl LightsOut {
    /// View `view`'s lights: light rows, in the order clusters name them; none for a view without a list.
    ///
    /// # Safety
    ///
    /// As [`Published::get`]: between the `plan` that published it and the next `frame_begin`.
    pub unsafe fn view_lights(&self, view: u32) -> &[u32] {
        // SAFETY: the caller's.
        unsafe { view_slice(&self.light_first, &self.lights, view) }
    }

    /// View `view`'s fog volumes: fog volume rows, nearest first.
    ///
    /// # Safety
    ///
    /// As [`Published::get`].
    pub unsafe fn view_fog_volumes(&self, view: u32) -> &[u32] {
        // SAFETY: the caller's.
        unsafe { view_slice(&self.fog_first, &self.fog_volumes, view) }
    }

    /// The lights of cluster `(x, y, z)` of view `view`, as places in its list; none past the grid.
    ///
    /// # Safety
    ///
    /// As [`Published::get`].
    pub unsafe fn cluster(&self, view: u32, x: u32, y: u32, z: u32) -> &[u16] {
        let [gx, gy, gz] = self.grid;
        if view >= self.views || x >= gx || y >= gy || z >= gz {
            return &[];
        }
        let c = (((view * gz + z) * gy + y) * gx + x) as usize;
        // SAFETY: the caller's.
        let (ranges, refs) = unsafe { (self.cluster_ranges.get(), self.cluster_lights.get()) };
        match ranges.get(c) {
            Some(&[first, count]) => refs
                .get(first as usize..(first + count) as usize)
                .unwrap_or(&[]),
            None => &[],
        }
    }
}

/// Entries `first[view] .. first[view + 1]` of `rows`; none when either is missing.
///
/// # Safety
///
/// As [`Published::get`], for both.
unsafe fn view_slice<'a>(first: &Published<u32>, rows: &'a Published<u32>, view: u32) -> &'a [u32] {
    // SAFETY: the caller's.
    let (first, rows) = unsafe { (first.get(), rows.get()) };
    match (first.get(view as usize), first.get(view as usize + 1)) {
        (Some(&start), Some(&end)) => rows.get(start as usize..end as usize).unwrap_or(&[]),
        _ => &[],
    }
}

/// Turns the stage on or off (the switch revision 7 makes a frame flag). Off, [`run`] publishes
/// [`LightsOut::default`] and the stage reserves nothing; on, it fills every field from the next `frame_begin` (which
/// reserves its columns) on.
pub fn set_lighting(state: &mut LightsState, on: bool) {
    state.on = on;
    if !on {
        state.ready = false;
    }
}

/// Grows `values` to `len` entries, the new ones `fill`.
fn grow<T: Copy>(values: &mut Vec<T>, len: usize, fill: T) -> Result<(), Status> {
    if values.len() < len {
        if values.try_reserve_exact(len - values.len()).is_err() {
            return Err(Status::MemoryRefused);
        }
        values.resize(len, fill);
    }
    Ok(())
}

/// Grows the stage's columns to `capacities` (see the module's head). Nothing while the stage is off. On a refusal
/// the stage keeps the capacities it had (a column that grew keeps its room) and does not run until a reserve fits.
pub fn reserve(state: &mut LightsState, capacities: &Capacities) -> Status {
    if !state.on {
        return Status::Ok;
    }
    match try_reserve(state, capacities) {
        Ok(()) => {
            state.ready = true;
            Status::Ok
        }
        Err(status) => {
            state.ready = false;
            status
        }
    }
}

fn try_reserve(state: &mut LightsState, capacities: &Capacities) -> Result<(), Status> {
    let views = capacities.views.min(MAX_VIEWS).max(state.view_cap) as usize;
    let lights = capacities.lights.max(state.light_cap) as usize;
    let fogs = capacities.fog_volumes.max(state.fog_cap) as usize;
    let probes = capacities.probes.max(state.probe_cap) as usize;
    let rows = capacities.drawables.max(state.row_cap) as usize;
    let clusters = views * list::CLUSTERS;
    grow(&mut state.cand, lights, 0)?;
    grow(&mut state.spheres, lights, [0.0; 4])?;
    grow(&mut state.keyed, lights, (0.0, 0))?;
    grow(&mut state.rects, lights, list::NO_TILES)?;
    grow(&mut state.placed, lights * list::SLICES, list::Placed::default())?;
    grow(&mut state.others, lights, 0)?;
    grow(&mut state.other_spheres, lights, [0.0; 4])?;
    grow(&mut state.ranked, lights, (0.0, 0))?;
    grow(&mut state.fog_rows, fogs, 0)?;
    grow(&mut state.fog_spheres, fogs, [0.0; 4])?;
    grow(&mut state.fog_keyed, fogs, (0.0, 0.0, 0))?;
    grow(&mut state.probes, probes, probe::Candidate::default())?;
    grow(&mut state.cursor, list::CLUSTERS, 0)?;
    grow(&mut state.light_first, views + 1, 0)?;
    grow(&mut state.lights, views * lights, 0)?;
    grow(&mut state.clustered, views, 0)?;
    grow(&mut state.slices, views, [0.0; 2])?;
    grow(&mut state.slice_ranges, views * list::SLICES, [0; 2])?;
    grow(&mut state.slices_held, views, [0; 2])?;
    grow(&mut state.made.spheres, lights, [0.0; 4])?;
    grow(&mut state.made.views, views, UNSEEN)?;
    grow(&mut state.cluster_ranges, clusters, [0; 2])?;
    if state.made.short {
        // (refused: the lights stay with the budget they have)
        let refs = REFS_PER_CLUSTER << (state.made.doubled + 1);
        if grow(&mut state.cluster_lights, clusters * refs, 0).is_ok() {
            state.made.doubled += 1;
        } else {
            state.made.full = true;
        }
        state.made.short = false;
        state.made.held = false;
    }
    grow(&mut state.cluster_lights, clusters * (REFS_PER_CLUSTER << state.made.doubled), 0)?;
    grow(&mut state.fog_first, views + 1, 0)?;
    grow(&mut state.fog_volumes, views * volumes::MAX_VOLUMES, 0)?;
    grow(&mut state.probe_of, rows, 0)?;
    grow(&mut state.probe_blend, rows, 0)?;
    grow(&mut state.probe_weight, rows, 0.0)?;
    // (another budget: what it leaves out is another matter)
    state.made.held &= state.view_cap == views as u32;
    state.view_cap = views as u32;
    state.light_cap = lights as u32;
    state.fog_cap = fogs as u32;
    state.probe_cap = probes as u32;
    state.row_cap = rows as u32;
    Ok(())
}

/// A light's sphere, `(x, y, z, r)` in doubles, with a range of 0 (no limit) or past the container's as its
/// `maxRange`.
fn sphere(p: [f32; 4]) -> [f64; 4] {
    let range = if p[3] > 0.0 {
        math::min(f64::from(p[3]), list::MAX_RANGE)
    } else {
        list::MAX_RANGE
    };
    [f64::from(p[0]), f64::from(p[1]), f64::from(p[2]), range]
}

/// Whether a core frame's point or spot light lights anything: its layers, its colour and its intensity say so, and it is
/// somewhere (a place that is no number would make every pixel it reaches none).
fn lights_something(layers: u32, color: [f32; 4], intensity: f32, at: [f32; 4]) -> bool {
    let [r, g, b, _] = color;
    layers != 0
        && intensity > 0.0
        && (r > 0.0 || g > 0.0 || b > 0.0)
        && at[0].is_finite()
        && at[1].is_finite()
        && at[2].is_finite()
        && !at[3].is_nan()
}

/// How bright a light row looks, to pick the sun: its intensity times the luminance of its colour, which is linear.
fn brightness(intensity: f32, color: [f32; 4]) -> f64 {
    let [r, g, b, _] = color.map(f64::from);
    math::max(0.0, f64::from(intensity)) * (0.2126 * r + 0.7152 * g + 0.0722 * b)
}

/// One frame's lists: unless the host turned the stage on (and a `frame_begin` has reserved since),
/// [`LightsOut::default`]. Allocates nothing.
// The loops index several parallel columns by the same light, view or row.
#[allow(clippy::needless_range_loop)]
pub fn run(state: &mut LightsState, frame: &mut FrameContext) {
    if !state.on || !state.ready {
        frame.lights = LightsOut::default();
        return;
    }
    let scene = frame.scene;
    let settings = frame.settings;
    let views = u32::from(settings.view_count)
        .min(MAX_VIEWS)
        .min(scene.rows(VIEWS))
        .min(state.view_cap) as usize;
    let light_rows = scene.rows(Light::DESC.id).min(state.light_cap + 1) as usize;
    let lights = scene.lights();
    let view_table = scene.views();
    // SAFETY (each slice): made between the scene's `run` and the next `frame_begin`; every column is the host's and
    // nothing writes it inside `plan`.
    let (l_flags, l_kind, l_pos, l_layers, l_importance, l_cookie, l_ies, l_color, l_intensity, l_direction, l_angles) = unsafe {
        (
            lights.column(Light::flags),
            lights.column(Light::kind),
            lights.column(Light::position_range),
            lights.column(Light::layer_mask),
            lights.column(Light::importance),
            lights.column(Light::cookie),
            lights.column(Light::ies),
            lights.column(Light::color),
            lights.column(Light::intensity),
            lights.column(Light::direction),
            lights.column(Light::spot_angles),
        )
    };
    let (v_planes, v_view, v_projection, v_near, v_far) = unsafe {
        (
            view_table.column(View::planes),
            view_table.column(View::view_matrix),
            view_table.column(View::projection),
            view_table.column(View::near),
            view_table.column(View::far),
        )
    };

    let core_frame = settings.flags & frame_flags::CORE_FRAME != 0;
    // The lights, once a frame: the main light, the clustered candidates and the others.
    let shadows = settings.shadow_quality != shadow_quality::OFF;
    let (mut main, mut main_bright, mut flagged, mut flagged_bright) = (0u32, 0.0f64, 0u32, 0.0f64);
    let (mut nc, mut no) = (0usize, 0usize);
    let mut unnamed = 0u32;
    let on = light_flags::LIVE | light_flags::ENABLED;
    for row in 1..light_rows {
        let bits = l_flags[row];
        if bits & on != on {
            continue;
        }
        let kind = l_kind[row];
        if kind == light_kind::DIRECTIONAL {
            let b = brightness(l_intensity[row], l_color[row]);
            if main == 0 || b > main_bright {
                main = row as u32;
                main_bright = b;
            }
            if bits & light_flags::MAIN != 0 && (flagged == 0 || b > flagged_bright) {
                flagged = row as u32;
                flagged_bright = b;
            }
        }
        let local = kind == light_kind::POINT || kind == light_kind::SPOT;
        if core_frame && (local || kind == light_kind::AREA) {
            if !lights_something(l_layers[row], l_color[row], l_intensity[row], l_pos[row]) {
                continue;
            }
            if nc == list::MAX_LISTED {
                unnamed += 1;
                continue;
            }
            // a profile shines all around, whatever the cone
            let cone = (kind == light_kind::SPOT && l_ies[row] == 0)
                .then(|| (l_direction[row], l_angles[row][0]));
            state.cand[nc] = row as u32;
            state.spheres[nc] = list::bound(l_pos[row], cone);
            nc += 1;
            continue;
        }
        let clustered = local
            && l_layers[row] == u32::MAX
            && !(shadows && bits & light_flags::CASTS_SHADOWS != 0)
            && bits & light_flags::CONTACT_SHADOWS == 0
            && l_cookie[row] == 0
            && l_ies[row] == 0;
        if clustered {
            state.cand[nc] = row as u32;
            state.spheres[nc] = sphere(l_pos[row]);
            nc += 1;
        } else {
            state.others[no] = row as u32;
            state.other_spheres[no] = sphere(l_pos[row]);
            no += 1;
        }
    }
    if flagged != 0 {
        main = flagged;
    }

    // A core frame whose lights reach where they did, in views that stand where they stood, has the clusters it had.
    let still = core_frame && {
        let made = &mut state.made;
        let seen = |v: usize| Seen {
            planes: v_planes[v],
            view: v_view[v],
            projection: v_projection[v],
            depth: [v_near[v], v_far[v]],
        };
        let still = made.held
            && made.spheres[..made.lights] == state.spheres[..nc]
            && made.viewed == views
            && (0..views).all(|v| made.views[v] == seen(v));
        if !still {
            made.spheres[..nc].copy_from_slice(&state.spheres[..nc]);
            made.lights = nc;
            for (v, held) in made.views[..views].iter_mut().enumerate() {
                *held = seen(v);
            }
            made.viewed = views;
            made.held = true;
            made.count = made.count.wrapping_add(1).max(1);
        }
        still
    };
    state.made.held &= core_frame;

    // Each view's list, its slices and its clusters.
    let light_cap = state.light_cap as usize;
    let (mut listed, mut refs_used, mut dropped) = (0usize, 0u32, unnamed);
    let mut endless = 0;
    // (a World with no camera has no view to name them for, and no room to)
    if core_frame && views != 0 {
        for (name, _) in state.spheres[..nc].iter().enumerate().filter(|(_, s)| s[3] == f64::INFINITY) {
            state.cluster_lights[endless as usize] = name as u16;
            endless += 1;
        }
        refs_used = endless;
    }
    state.light_first[0] = 0;
    for v in 0..views {
        let view = list::ViewIn {
            planes: &v_planes[v],
            view: &v_view[v],
            projection: &v_projection[v],
            near: f64::from(v_near[v]),
            far: f64::from(v_far[v]),
        };
        let count = list::cull(&view, &state.spheres[..nc], &mut state.keyed[..nc]);
        let keyed = &state.keyed[..count];
        let block = &mut state.lights[v * light_cap..(v + 1) * light_cap];
        for (row, &(_, i)) in block.iter_mut().zip(keyed) {
            *row = state.cand[i as usize];
        }
        state.clustered[v] = count as u32;
        let clusters = &mut state.cluster_ranges[v * list::CLUSTERS..(v + 1) * list::CLUSTERS];
        let (written, left) = if still {
            (0, 0)
        } else if core_frame {
            let cut = list::Cut::of(view.near, view.far);
            state.slices[v] = [cut.scale, cut.bias];
            state.slices_held[v] = [0; 2];
            let mut placed = 0;
            if count != 0 {
                let (tiles, slabs) = (list::Tiles::of(view.projection), cut.slabs());
                let (mut first, mut last) = (u8::MAX, 0);
                for &(_, i) in keyed {
                    let s = list::seen(view.view, state.spheres[i as usize]);
                    let whole = if s[3] == f64::INFINITY {
                        list::NO_TILES
                    } else {
                        tiles.met(s, list::ALL_TILES)
                    };
                    if list::empty(whole) {
                        continue;
                    }
                    for slice in cut.slice(s[2] - s[3])..=cut.slice(s[2] + s[3]) {
                        let part = slabs[usize::from(slice)].part(s);
                        let met = tiles.met(part, whole);
                        if list::empty(met) {
                            continue;
                        }
                        (first, last) = (first.min(slice), last.max(slice));
                        state.placed[placed] = list::Placed { name: i as u16, slice, tiles: met };
                        placed += 1;
                    }
                }
                if placed != 0 {
                    state.slices_held[v] = [u32::from(first), u32::from(last - first) + 1];
                }
            }
            list::fill_placed(
                &state.placed[..placed],
                clusters,
                &mut state.cursor,
                &mut state.cluster_lights,
                refs_used,
            )
        } else {
            for (rect, &(_, i)) in state.rects.iter_mut().zip(keyed) {
                *rect = list::tiles(view.view, view.projection, state.spheres[i as usize]);
            }
            let slicing = list::slice_data(view.near, view.far);
            state.slices[v] = [slicing.0 as f32, slicing.1 as f32];
            let mut ranges = [[0u32; 2]; list::SLICES];
            list::slice_ranges(keyed, &state.spheres, view.near, slicing, &mut ranges);
            state.slice_ranges[v * list::SLICES..(v + 1) * list::SLICES].copy_from_slice(&ranges);
            list::fill_clusters(
                count,
                &ranges,
                &state.rects[..count],
                clusters,
                &mut state.cursor,
                &mut state.cluster_lights,
                refs_used,
            )
        };
        refs_used += written;
        dropped += left;

        // The other lights the view reaches, by falling importance.
        let mut nr = 0;
        for k in 0..no {
            let row = state.others[k] as usize;
            let kind = l_kind[row];
            let reaches = kind == light_kind::DIRECTIONAL || kind == light_kind::AMBIENT || {
                let s = state.other_spheres[k];
                list::in_planes(view.planes, s)
                    && list::in_depth(
                        list::depth(view.view, s[0], s[1], s[2]),
                        s[3],
                        view.near,
                        view.far,
                    )
            };
            if reaches {
                state.ranked[nr] = (l_importance[row], row as u32);
                nr += 1;
            }
        }
        let ranked = &mut state.ranked[..nr];
        ranked.sort_unstable_by(|a, b| {
            b.0.partial_cmp(&a.0)
                .unwrap_or(core::cmp::Ordering::Equal)
                .then(a.1.cmp(&b.1))
        });
        let total = (count + nr).min(light_cap);
        for (slot, &(_, row)) in block[count..total].iter_mut().zip(ranked.iter()) {
            *slot = row;
        }
        state.light_first[v + 1] = (v * light_cap + total) as u32;
        listed += total;
    }
    if still {
        refs_used = state.made.entries;
        dropped += state.made.dropped;
    } else if core_frame {
        // an even number of them, so that they are whole words
        if refs_used % 2 == 1 {
            state.cluster_lights[refs_used as usize] = 0;
            refs_used += 1;
        }
        let left = dropped - unnamed;
        state.made.entries = refs_used;
        state.made.short = left != 0
            && !state.made.full
            && REFS_PER_CLUSTER << state.made.doubled < REFS_MOST;
        if state.made.short {
            dropped = unnamed;
        }
        state.made.dropped = dropped - unnamed;
    }
    // The views' blocks are `light_cap` apart: the offsets name each block's start, so pack them into one run.
    pack(&mut state.lights, &mut state.light_first, views, light_cap);

    // Fog volumes: the bounds of the rows in the log, the candidates' spheres, each view's choice.
    let fogs = scene.fog_volumes();
    let fog_rows = scene.rows(FogVolume::DESC.id).min(state.fog_cap + 1) as usize;
    // SAFETY: as above; `world_bounds` is the core's column and only this stage writes it.
    let (f_flags, f_world, f_color) = unsafe {
        (
            fogs.column(FogVolume::flags),
            fogs.column(FogVolume::world),
            fogs.column(FogVolume::color_density),
        )
    };
    let written = scene.written(FogVolume::DESC.id);
    // SAFETY: read in the plan that published it.
    let written_rows = unsafe { written.rows() };
    {
        let bounds = unsafe { fogs.column_mut(FogVolume::world_bounds) };
        if written.whole {
            for row in 1..fog_rows {
                if f_flags[row] & fog_volume_flags::LIVE != 0 {
                    bounds[row] = volumes::bounds(&f_world[row]);
                }
            }
        } else {
            for &row in written_rows {
                if let Some(b) = bounds.get_mut(row as usize) {
                    *b = volumes::bounds(&f_world[row as usize]);
                }
            }
        }
    }
    let volumetric = settings.fog_flags & fog_flags::VOLUMETRIC != 0;
    let mut nf = 0;
    let fog_on = fog_volume_flags::LIVE | fog_volume_flags::ENABLED;
    for row in 1..fog_rows {
        let bits = f_flags[row];
        if bits & fog_on != fog_on || !(f_color[row][3] > 0.0) {
            continue;
        }
        if bits & fog_volume_flags::VOLUMETRIC_ONLY != 0 && !volumetric {
            continue;
        }
        if let Some(s) = volumes::shape(&f_world[row]) {
            state.fog_rows[nf] = row as u32;
            state.fog_spheres[nf] = s;
            nf += 1;
        }
    }
    state.fog_first[0] = 0;
    let mut fog_at = 0usize;
    let most = volumes::limit(settings.particle_quality);
    for v in 0..views {
        let chosen = volumes::select(
            &v_planes[v],
            volumes::eye(&v_view[v]),
            &state.fog_spheres[..nf],
            &state.fog_rows[..nf],
            &mut state.fog_keyed,
            &mut state.fog_volumes[fog_at..fog_at + most],
        );
        fog_at += chosen;
        state.fog_first[v + 1] = fog_at as u32;
    }

    // Probes: the candidates once, then each drawable row, two a step.
    let probes = scene.probes();
    let probe_rows = scene.rows(Probe::DESC.id).min(state.probe_cap + 1) as usize;
    // SAFETY: as above.
    let (p_flags, p_kind, p_pos, p_ext, p_layers, p_priority, p_blend, p_texture) = unsafe {
        (
            probes.column(Probe::flags),
            probes.column(Probe::kind),
            probes.column(Probe::position),
            probes.column(Probe::extent),
            probes.column(Probe::layer_mask),
            probes.column(Probe::priority),
            probes.column(Probe::blend_distance),
            probes.column(Probe::texture),
        )
    };
    let probe_on = probe_flags::LIVE | probe_flags::ENABLED;
    let mut np = 0;
    for row in 1..probe_rows {
        if p_flags[row] & probe_on != probe_on
            || p_kind[row] != probe_kind::REFLECTION
            || p_texture[row] == 0
        {
            continue;
        }
        let e = [p_ext[row][0], p_ext[row][1], p_ext[row][2]].map(|x| f64::from(x).abs());
        state.probes[np] = probe::Candidate {
            row: row as u32,
            centre: [p_pos[row][0], p_pos[row][1], p_pos[row][2]].map(f64::from),
            extent: e,
            volume: (2.0 * e[0]) * (2.0 * e[1]) * (2.0 * e[2]),
            priority: p_priority[row],
            layers: p_layers[row],
            blend: math::max(0.0, f64::from(p_blend[row])),
        };
        np += 1;
    }
    let rows = frame.cull.rows.min(state.row_cap) as usize;
    let drawables = scene.drawables();
    // SAFETY: as above.
    let (d_flags, d_layers, d_world) = unsafe {
        (
            drawables.column(Drawable::flags),
            drawables.column(Drawable::layer_mask),
            drawables.column(Drawable::world),
        )
    };
    let candidates = &state.probes[..np];
    let point = |row: usize| -> Option<([f64; 3], u32)> {
        if row == 0 || row >= d_flags.len() || d_flags[row] & drawable_flags::LIVE == 0 {
            return None;
        }
        let w = &d_world[row];
        Some((
            [f64::from(w[12]), f64::from(w[13]), f64::from(w[14])],
            d_layers[row],
        ))
    };
    let mut row = 0;
    while row < rows {
        let (a, b) = (
            point(row),
            if row + 1 < rows { point(row + 1) } else { None },
        );
        let none = ([0.0; 3], 0u32);
        let (pa, pb) = if np == 0 {
            ((0, 0, 0.0), (0, 0, 0.0))
        } else {
            probe::pick_two(candidates, a.unwrap_or(none), b)
        };
        let (pa, pb) = (
            if a.is_some() { pa } else { (0, 0, 0.0) },
            if b.is_some() { pb } else { (0, 0, 0.0) },
        );
        for (k, p) in [(row, pa), (row + 1, pb)] {
            if k < rows {
                state.probe_of[k] = p.0;
                state.probe_blend[k] = p.1;
                state.probe_weight[k] = p.2;
            }
        }
        row += 2;
    }

    frame.lights = LightsOut {
        views: views as u32,
        main,
        light_first: Published::of(&state.light_first[..views + 1]),
        lights: Published::of(&state.lights[..listed]),
        grid: [list::TILES as u32, list::TILES as u32, list::SLICES as u32],
        cluster_ranges: Published::of(&state.cluster_ranges[..views * list::CLUSTERS]),
        cluster_lights: Published::of(&state.cluster_lights[..refs_used as usize]),
        fog_first: Published::of(&state.fog_first[..views + 1]),
        fog_volumes: Published::of(&state.fog_volumes[..fog_at]),
        probe_of: Published::of(&state.probe_of[..rows]),
        listed: listed as u32,
        clustered: Published::of(&state.clustered[..views]),
        slices: Published::of(&state.slices[..views]),
        slice_ranges: Published::of(
            &state.slice_ranges[..if core_frame { 0 } else { views * list::SLICES }],
        ),
        records: Published::of(&state.cand[..if core_frame { nc } else { 0 }]),
        slices_held: Published::of(&state.slices_held[..if core_frame { views } else { 0 }]),
        endless,
        clusters_made: if core_frame { state.made.count } else { 0 },
        cluster_dropped: dropped,
        probe_blend: Published::of(&state.probe_blend[..rows]),
        probe_weight: Published::of(&state.probe_weight[..rows]),
        fog: fog_values(&settings),
    };
}

/// Packs the views' blocks of `lights` (block `v` at `v × cap`, its end in `first[v + 1]`) into one run from 0, and
/// makes `first` the run's offsets.
fn pack(lights: &mut [u32], first: &mut [u32], views: usize, cap: usize) {
    let mut at = 0usize;
    for v in 0..views {
        let (start, end) = (v * cap, first[v + 1] as usize);
        let n = end - start;
        lights.copy_within(start..end, at);
        first[v] = at as u32;
        at += n;
    }
    first[views] = at as u32;
}
