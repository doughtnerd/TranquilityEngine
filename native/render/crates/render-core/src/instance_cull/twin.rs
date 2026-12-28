//! The instance cull's kernel as pure functions over its words (task F25): `shaders/kinds/instance_cull.wgsl` is
//! written from these line for line, and the null device runs no kernel, so what a GPU must answer for a scene is
//! what these answer. The test is the clusters' (`clusters::twin::occluded`) with the box grown by the camera's
//! motion and carried to the space the pyramid was drawn in.

use super::layout::*;
use crate::clusters::layout::{pyramid_extent, pyramid_levels, pyramid_start};

fn f(words: &[u32], at: usize) -> f32 {
    f32::from_bits(words[at])
}

/// A pyramid texel's depth in metres from the view's eye plane (`metres`).
pub fn metres(view: &[u32], depth: f32) -> f32 {
    let linear = depth * f(view, VIEW_UNPROJECT_A) + f(view, VIEW_UNPROJECT_B);
    if view[VIEW_FLAGS] & VIEW_ORTHOGRAPHIC != 0 {
        linear
    } else {
        1.0 / linear
    }
}

/// Whether the view tests its instances against the pyramid (`tests_pyramid`): its block says so, and the pyramid
/// was written (its coarsest texel is not 0: a buffer made again is zeroed, and depth 0 would hide everything).
pub fn tests(view: &[u32], pyramid: &[f32]) -> bool {
    if view[VIEW_FLAGS] & VIEW_TESTS == 0 || view[VIEW_PYRAMID_WIDTH] == 0 || view[VIEW_PYRAMID_HEIGHT] == 0 {
        return false;
    }
    pyramid
        .get(view[VIEW_PYRAMID_TOP] as usize)
        .is_some_and(|&depth| depth != 0.0)
}

/// Whether the box `lo..hi` (this frame's, origin-relative) is behind the pyramid everywhere it covers (`hidden`):
/// grown by the eye's motion on every axis, carried to the pyramid's frame, then the clusters' test. A box that
/// crosses the camera's plane or the old picture's edge is never hidden.
pub fn hidden(view: &[u32], lo: [f32; 3], hi: [f32; 3], pyramid: &[f32]) -> bool {
    let grow = f(view, VIEW_GROW);
    let near = f(view, VIEW_NEAR);
    let orthographic = view[VIEW_FLAGS] & VIEW_ORTHOGRAPHIC != 0;
    let mut least = [2.0f32; 2];
    let mut most = [-2.0f32; 2];
    let mut nearest = 1e30f32;
    for c in 0..8u32 {
        let mut corner = [0.0f32; 3];
        for axis in 0..3 {
            let edge = if c & (1 << axis) != 0 {
                hi[axis] + grow
            } else {
                lo[axis] - grow
            };
            corner[axis] = edge + f(view, VIEW_SHIFT + axis);
        }
        let mut p = [0.0f32; 4];
        for (row, out) in p.iter_mut().enumerate() {
            *out = f(view, VIEW_CLIP + row) * corner[0]
                + f(view, VIEW_CLIP + 4 + row) * corner[1]
                + f(view, VIEW_CLIP + 8 + row) * corner[2]
                + f(view, VIEW_CLIP + 12 + row);
        }
        let distance = if orthographic { metres(view, p[2]) } else { p[3] };
        if distance <= near {
            return false;
        }
        let at = [p[0] / p[3], p[1] / p[3]];
        for i in 0..2 {
            least[i] = least[i].min(at[i]);
            most[i] = most[i].max(at[i]);
        }
        nearest = nearest.min(distance);
    }
    if least[0] < -1.0 || least[1] < -1.0 || most[0] > 1.0 || most[1] > 1.0 {
        return false;
    }
    let width = view[VIEW_PYRAMID_WIDTH];
    let height = view[VIEW_PYRAMID_HEIGHT];
    // in half pixels, row 0 the top of the picture (`clusters::twin::occluded` says why half the picture's size)
    let size = [width as f32 * 0.5, height as f32 * 0.5];
    let start = [(least[0] * 0.5 + 0.5) * size[0], (0.5 - most[1] * 0.5) * size[1]];
    let end = [(most[0] * 0.5 + 0.5) * size[0], (0.5 - least[1] * 0.5) * size[1]];
    let across = (end[0] - start[0]).max(end[1] - start[1]);
    let levels = pyramid_levels(width, height);
    let level = (libm::ceilf(libm::log2f(across.max(1.0))) as u32).min(levels - 1);
    let last = [pyramid_extent(width, level) - 1, pyramid_extent(height, level) - 1];
    let p0 = [(start[0] as u32 >> level).min(last[0]), (start[1] as u32 >> level).min(last[1])];
    let p1 = [(end[0] as u32 >> level).min(last[0]), (end[1] as u32 >> level).min(last[1])];
    let row = last[0] + 1;
    let first = view[VIEW_PYRAMID_FIRST] + pyramid_start(width, height, level);
    let mut far = 0.0f32;
    for y in p0[1]..=p1[1] {
        for x in p0[0]..=p1[0] {
            far = far.max(pyramid[(first + y * row + x) as usize]);
        }
    }
    nearest > metres(view, far) * 1.002 + 0.05
}

/// The step `cull` for one view: each of its items tested, and the record of each one kept copied to its region's
/// next slot of `culled` (a GPU's threads take the slots in any order; here in the items' order). `regions` and
/// `counters` are counted into.
pub fn cull(
    view: &[u32],
    items: &[u32],
    records: &[u32],
    regions: &mut [u32],
    culled: &mut [u32],
    counters: &mut [u32],
    pyramid: &[f32],
) {
    let tested = tests(view, pyramid);
    let slot = view[VIEW_SLOT] as usize * COUNTER_WORDS;
    for i in 0..view[VIEW_ITEMS] {
        let item = &items[(view[VIEW_FIRST_ITEM] + i) as usize * ITEM_WORDS..][..ITEM_WORDS];
        let region = (item[ITEM_REGION] & ITEM_REGION_MASK) as usize * REGION_WORDS;
        if tested && item[ITEM_REGION] & ITEM_STILL != 0 {
            counters[slot + COUNTER_TESTED] += 1;
            let lo = [f(item, ITEM_LO), f(item, ITEM_LO + 1), f(item, ITEM_LO + 2)];
            let hi = [f(item, ITEM_HI), f(item, ITEM_HI + 1), f(item, ITEM_HI + 2)];
            if hidden(view, lo, hi, pyramid) {
                counters[slot + COUNTER_CULLED] += 1;
                continue;
            }
        }
        let at = regions[region + REGION_COUNT];
        regions[region + REGION_COUNT] = at + 1;
        counters[slot + COUNTER_KEPT] += 1;
        let from = item[ITEM_RECORD] as usize * INSTANCE_WORDS;
        let to = (regions[region + REGION_FIRST] + at) as usize * INSTANCE_WORDS;
        culled[to..to + INSTANCE_WORDS].copy_from_slice(&records[from..from + INSTANCE_WORDS]);
    }
}

/// The step `spread` for one view: each of its draws takes its region's count for its instances, and the view counts
/// its triangles.
pub fn spread(view: &[u32], args: &mut [u32], regions: &[u32], counters: &mut [u32]) {
    let slot = view[VIEW_SLOT] as usize * COUNTER_WORDS;
    for i in 0..view[VIEW_DRAWS] {
        let draw = &mut args[(view[VIEW_FIRST_DRAW] + i) as usize * ARGS_WORDS..][..ARGS_WORDS];
        let count = regions[draw[ARGS_REGION] as usize * REGION_WORDS + REGION_COUNT];
        draw[ARGS_INSTANCES] = count;
        counters[slot + COUNTER_TRIANGLES] =
            counters[slot + COUNTER_TRIANGLES].wrapping_add(count.wrapping_mul(draw[ARGS_TRIANGLES]));
    }
}

/// What a frame draws when its kernel did not run (`spread` with every instance kept): each draw its region's
/// instances, all of them. The compacted records are then the records given, region for region.
pub fn keep_all(args: &mut [u32], regions: &[u32]) {
    for draw in args.chunks_exact_mut(ARGS_WORDS) {
        draw[ARGS_INSTANCES] = regions[draw[ARGS_REGION] as usize * REGION_WORDS + REGION_INSTANCES];
    }
}
