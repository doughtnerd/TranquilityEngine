//! The clusters' part of the row: the grid the lights stage cut a view into (`crate::lights`), the view's places in
//! the lists it published, and how a depth finds its slice.
//!
//! [`flag::CLUSTERED`](render_shader::lighting::flag::CLUSTERED) stays clear, so the shader reads none of it, until the
//! lights and their lists are on the device (`lights` and `clusters`, `graph::names`' `LIGHT_RECORDS` and `CLUSTERS`;
//! task D9a).

use render_shader::lighting::LightingRow;

use crate::lights::LightsOut;

/// Writes view row `view`'s clusters into `row`; nothing for a view the stage made no lists for (or with it off).
pub(super) fn pack(row: &mut LightingRow, view: u32, lights: &LightsOut) {
    if view >= lights.views {
        return;
    }
    let at = view as usize;
    // SAFETY: inside `execute_frame`, after the `plan` that published them and before the next `frame_begin`.
    let (first, clustered, slices) =
        unsafe { (lights.light_first.get(), lights.clustered.get(), lights.slices.get()) };
    let (Some(first), Some(&clustered), Some(&[scale, bias])) =
        (first.get(at), clustered.get(at), slices.get(at))
    else {
        return;
    };
    let [across, up, deep] = lights.grid;
    row.clusters = [across, up, deep, view * across * up * deep];
    row.cluster_refs = [0, *first, 0, 0];
    row.cluster_scale = [scale, bias, 0.0, 0.0];
    row.counts[2] = clustered;
}
