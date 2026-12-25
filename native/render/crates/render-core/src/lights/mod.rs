//! Light lists (task B9; `api-and-models.md` section 3.3's light table and section 11's table, `architecture.md`
//! section 3.1): each view's lights, the cluster grid and the lights of each cluster, the fog volumes each view sees,
//! and the probe each drawable samples. Today TypeScript does it (`clusteredLightCulling.ts`, `fog.ts`); B9's test is
//! that the lists equal theirs.
//!
//! **Seam T3: a stub.** [`run`] publishes [`LightsOut::default`]: no view has a list. Nothing reads it yet; the
//! passes that will (the view uniform's `lights[]`, `cluster_grid` and `light_indices`, section 7's table) come with
//! stage (c). Filled by B9.
//!
//! **Where it runs**: after the batch stage and before the caster stage (`architecture.md` section 3.1: "light and
//! caster lists"), so a caster list can be made for each light that casts.
//!
//! It reads the light, probe and fog volume tables (14 to 16), which the scene holds and whose written rows it
//! publishes. The fog volume table's `world_bounds` is the core's to derive from `world` for the rows in the log:
//! B9 does that here, or the cull's bounds pass does it beside the drawables' (B9 decides and says which).
//!
//! **Shape.** Every list is one block of rows with a block of offsets, `views + 1` of them, beside it: view `v`'s
//! entries are `first[v] .. first[v + 1]`. No list holds a heap object or a hash for a light or a drawable.
//! *(Chosen by seam T3; the design names the outputs, not their layout.)*

use render_abi::{Capacities, Status};

use crate::published::Published;
use crate::FrameContext;

pub mod fog;

pub use fog::{fog_values, FogValues};

/// The stage's scratch. Empty until B9, which keeps here the columns [`LightsOut`] names.
#[derive(Debug, Default)]
pub struct LightsState {}

/// What [`run`] publishes for the caster stage and the passes. Valid until the next `frame_begin`.
///
/// A view is a row of the view table (table 7) in this frame's order, `0..views`. A light is a row of table 14, a
/// probe of table 15, a fog volume of table 16, a drawable of table 1; row 0 of each is the null handle's and means
/// "none".
#[derive(Clone, Copy, Debug, Default)]
pub struct LightsOut {
    /// Views with lists, `0..views`; 0 until B9.
    pub views: u32,
    /// The frame's main light (the sun: `light_flags::MAIN`, or the brightest directional light when none is
    /// flagged): a light row, 0 when there is none.
    pub main: u32,
    /// Offsets into [`Self::lights`], `views + 1` of them.
    pub light_first: Published<u32>,
    /// Each view's lights: the light rows that are live and enabled, meet the view's layer mask and reach its frustum
    /// (a directional or ambient light always does), by view, in falling `importance`. A cluster names a light by its
    /// place in its view's list, so the list is the view uniform's `lights[]` in order.
    pub lights: Published<u32>,
    /// The cluster grid's size, x and y in tiles across the view's drawn size and z in depth slices; the same for
    /// every view. `[0; 3]` when there is no grid. The tile size in pixels and the slices' spacing (from the near to
    /// the far plane, in metres of view depth) are B9's, as `clusteredLightCulling.ts` sets them.
    pub grid: [u32; 3],
    /// For each view and cluster, `views × grid[0] × grid[1] × grid[2]` entries, view-major, then z, y, x: the
    /// cluster's entries in [`Self::cluster_lights`] as `[first, count]`.
    pub cluster_ranges: Published<[u32; 2]>,
    /// Each cluster's lights, as places in its view's slice of [`Self::lights`] (so a view lights at most 65,535).
    /// The view uniform's `light_indices`.
    pub cluster_lights: Published<u16>,
    /// Offsets into [`Self::fog_volumes`], `views + 1` of them.
    pub fog_first: Published<u32>,
    /// Each view's fog volumes: the rows that are live and enabled and whose `world_bounds` meet the view's frustum,
    /// by view, nearest first.
    pub fog_volumes: Published<u32>,
    /// For each drawable row (`CullOut::rows` entries): the probe row it samples (the highest `priority` whose box
    /// holds the centre of its world bounds and whose layer mask meets its own; the blend between two is B9's to
    /// settle against `fog.ts`'s and the probes' TypeScript), 0 for none.
    pub probe_of: Published<u32>,
    /// Lights in the views' lists, summed over the views.
    pub listed: u32,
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

/// Grows the stage's scratch to `capacities`. Nothing until B9, which grows the lists from `lights`, `fog_volumes`,
/// `views` and the cluster grid, and `probe_of` from `drawables`.
pub fn reserve(_state: &mut LightsState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's light lists. Filled by B9; until then publishes [`LightsOut::default`]. Allocates nothing.
pub fn run(_state: &mut LightsState, frame: &mut FrameContext) {
    frame.lights = LightsOut::default();
}
