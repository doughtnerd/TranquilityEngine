//! The clusters of a frame's views: what a view's row says of them, and the buffer that holds them
//! (`graph::names::CLUSTERS`), from the lists the lights stage made (`crate::lights`; ruling R161: the grid is cut on the
//! processor).
//!
//! **The buffer** is words. First where each cluster's references begin, view after view: of a view the slices from its
//! first to its last that hold a light (`LightsOut::slices_held`), each across, then up, and one word more, where the
//! last cluster's references end. So a cluster's references are from its word to the next one: 32 bits a cluster,
//! whatever their number. Then the references of all views, 16 bits each, two a word: places in the records
//! (`super::lights`). A view with no light in it has no word there. The first references are no cluster's: the lights
//! without end (`LightsOut::endless`), which every pixel of every view takes.
//!
//! **What it costs:** 16 KiB a slice held and a view, and 2 bytes a reference. It is written when the lights stage made
//! the clusters again (`LightsOut::clusters_made`), and a frame with no local light in sight has no buffer at all.
//! [`flag::CLUSTERED`] is a view's that has clusters: without it the shader reads none.

use alloc::vec::Vec;

use render_device::{Device, DeviceResult};
use render_shader::lighting::{flag, LightingRow};

use crate::gpu::PooledBuffer;
use crate::lights::{list, LightsOut};
use crate::passes::scene::bytes_of;

/// Clusters of a slice.
const LAYER: usize = list::TILES * list::TILES;

/// What the device has of the clusters.
#[derive(Debug, Default)]
pub(super) struct Clusters {
    /// A view's words, while they are written.
    words: Vec<u32>,
    /// The `clusters_made` of the ones in the buffer.
    sent: u32,
}

/// The words of a view that holds `slices` slices.
const fn words_of(slices: u32) -> usize {
    if slices == 0 {
        0
    } else {
        slices as usize * LAYER + 1
    }
}

/// The views' slices, `[first, how many]`; none of a frame that is not the core's.
fn held(lights: &LightsOut) -> &[[u32; 2]] {
    // SAFETY: inside `execute_frame`, after the `plan` that published them and before the next `frame_begin`.
    unsafe { lights.slices_held.get() }
}

/// The words before the references: every view's.
fn ranges(lights: &LightsOut) -> usize {
    held(lights).iter().map(|&[_, slices]| words_of(slices)).sum()
}

/// The bytes of the buffer this frame, 0 for none.
pub(super) fn bytes(lights: &LightsOut) -> usize {
    match ranges(lights) {
        0 if lights.endless == 0 => 0,
        words => words * 4 + lights.cluster_lights.len() as usize * 2,
    }
}

/// Writes view row `view`'s clusters into `row`; nothing for a view that has none.
pub(super) fn pack(row: &mut LightingRow, view: u32, lights: &LightsOut) {
    let at = view as usize;
    let held = held(lights);
    // SAFETY: as `held`.
    let (clustered, slices) = unsafe { (lights.clustered.get(), lights.slices.get()) };
    let (Some(&[first, count]), Some(&clustered), Some(&[scale, bias])) =
        (held.get(at), clustered.get(at), slices.get(at))
    else {
        return;
    };
    if count == 0 && lights.endless == 0 {
        return;
    }
    let before: usize = held[..at].iter().map(|&[_, slices]| words_of(slices)).sum();
    row.clusters = [lights.grid[0], lights.grid[1], lights.grid[2], before as u32];
    row.cluster_refs = [ranges(lights) as u32 * 2, first, count, lights.endless];
    row.cluster_scale = [scale, bias, 0.0, 0.0];
    row.counts[0] |= flag::CLUSTERED;
    row.counts[2] = clustered;
}

impl Clusters {
    /// Room for a view's words. False when memory was refused.
    pub(super) fn reserve(&mut self) -> bool {
        let words = words_of(list::SLICES as u32);
        self.words.try_reserve_exact(words.saturating_sub(self.words.len())).is_ok()
    }

    /// Writes the frame's clusters into `buffer`, unless it holds them already (`kept`: it holds the last ones).
    pub(super) fn write<D: Device>(
        &mut self,
        device: &mut D,
        buffer: PooledBuffer,
        kept: bool,
        lights: &LightsOut,
    ) -> DeviceResult<()> {
        if kept && self.sent == lights.clusters_made {
            return Ok(());
        }
        // SAFETY: as `held`.
        let (clusters, references) =
            unsafe { (lights.cluster_ranges.get(), lights.cluster_lights.get()) };
        let mut at = 0u64;
        for (view, &[first, slices]) in held(lights).iter().enumerate() {
            if slices == 0 {
                continue;
            }
            let from = view * list::CLUSTERS + first as usize * LAYER;
            let clusters = &clusters[from..from + slices as usize * LAYER];
            self.words.clear();
            self.words.extend(clusters.iter().map(|&[begin, _]| begin));
            self.words.extend(clusters.last().map(|&[begin, count]| begin + count));
            device.buffer_write(buffer.id, at, bytes_of(&self.words))?;
            at += self.words.len() as u64 * 4;
        }
        device.buffer_write(buffer.id, at, bytes_of(references))?;
        self.sent = lights.clusters_made;
        Ok(())
    }
}
