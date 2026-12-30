//! The volumes' part of the row: how far the froxels of volumetric fog reach. Their slicing and their flag
//! ([`flag::FROXELS`](render_shader::lighting::flag::FROXELS)) come with the pass that fills them
//! (`graph::names::FROXELS`; task D12a); the probe volumes' counts are the captures' (`super::captures`).

use render_shader::lighting::LightingRow;

use crate::lights::FogValues;

/// Writes the froxels' reach into `row`; nothing of a World without volumetric fog.
pub(super) fn pack(row: &mut LightingRow, fog: &FogValues) {
    if fog.volumetric_on {
        row.froxels[0] = fog.volumetric[0];
    }
}
