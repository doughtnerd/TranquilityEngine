//! The volumetric fog's part of the row: where the view's froxels are in [`FROXELS`](crate::graph::names::FROXELS), which
//! the passes that fill them say (`passes/froxels`). The probe volumes' counts are the captures' (`super::captures`).

use render_shader::lighting::{flag, LightingRow};

/// Writes a view's froxels into its `row`; nothing of a view that has none (its froxels end where it begins, at 0).
pub(super) fn pack(row: &mut LightingRow, froxels: Option<&[f32; 4]>) {
    if let Some(froxels) = froxels.filter(|froxels| froxels[2] > 0.0) {
        row.froxels = *froxels;
        row.counts[0] |= flag::FROXELS;
    }
}
