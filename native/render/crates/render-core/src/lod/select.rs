//! One view's levels for every group: [`select`] (`selectLevels` in `visibility/select.ts`) and [`follow`]
//! (`followLevels`). Each is the TypeScript's arithmetic in the same operations and the same order, in doubles where
//! it computes in doubles and rounded to 32 bits where it stores into a `Float32Array`, so the results are the same
//! bits (`tests/lod_vectors.rs`).
//!
//! **SIMD.** The distance, the screen height and the 24 threshold tests of a group (8 heights at the plain, the lower
//! and the upper threshold) run two groups to a vector ([`F2`]): the tests become three bit masks a group, and the
//! level is the first set bit below the group's level count, which is what the TypeScript's walk finds. What follows
//! (the hysteresis clamp, the forced level, the crossfade's step, the caster rule) is a few integer operations a group
//! on those masks.

use super::f2::F2;
use super::{LodTier, LodView, MAX_LEVELS};

/// A level byte: culled by LOD (`LOD_CULLED`).
pub(super) const CULLED: u8 = 255;
/// In the hysteresis and fade state: no level chosen yet; in a fade's outgoing level: not fading (`NONE` in
/// `select.ts`, the same value, so a forced level of 254 behaves as it does there).
pub(super) const NONE: u8 = 254;
/// A level change needs the height to cross the threshold by this share (`HYSTERESIS`).
const HYSTERESIS: f64 = 0.04;
/// The magnitude of an incoming fade value at progress 0 (`FADE_EPSILON`).
const FADE_EPSILON: f64 = 1e-6;
/// The smallest distance and orthographic half height the height divides by.
const TINY: f64 = 1e-9;

/// The groups' inputs, by group row (row 0 is "no group" and is not read).
pub(super) struct Groups<'a> {
    pub sphere: &'a [[f32; 4]],
    pub size: &'a [f32],
    pub heights: &'a [[f32; MAX_LEVELS]],
    pub count: &'a [u8],
    pub force: &'a [i16],
    pub duration: &'a [f32],
    /// Group rows `1..rows` are read.
    pub rows: usize,
}

/// One persistent view's state across frames, by group row (`SelectionState`'s levels and `FadeState`).
pub(super) struct Memory<'a> {
    /// The hysteresis level: the last index chosen, `CULLED`, or `NONE`.
    pub prev: &'a mut [u8],
    /// The level last drawn (the incoming one during a fade), or `NONE`.
    pub shown: &'a mut [u8],
    /// The outgoing level during a fade, else `NONE`.
    pub from: &'a mut [u8],
    /// The fade's progress, 0 to 1.
    pub t: &'a mut [f32],
    /// Seconds since the view's selection before.
    pub dt: f64,
}

/// One view's result, by group row.
pub(super) struct Out<'a> {
    pub level: &'a mut [u8],
    /// The outgoing level, `CULLED` while steady or fading in from culled.
    pub from: &'a mut [u8],
    pub fade: &'a mut [f32],
    pub caster: &'a mut [u8],
}

/// The parent's result, as [`follow`] reads it.
pub(super) struct Source<'a> {
    pub level: &'a [u8],
    pub from: &'a [u8],
    pub fade: &'a [f32],
    pub caster: &'a [u8],
}

/// The height scale `k`: `h = size · k / d` in perspective, `size · k` in orthographic (`selectLevels`'s `k`).
pub(super) fn height_scale(view: &LodView, tier: &LodTier) -> f64 {
    if view.orthographic {
        let half = if view.ortho_half_height < TINY {
            TINY
        } else {
            view.ortho_half_height
        };
        tier.lod_bias / (2.0 * half)
    } else {
        tier.lod_bias / (2.0 * libm::tan(view.fov_y / 2.0))
    }
}

/// The first set bit of `mask` below `n`, or `n`: the first level whose threshold the height reaches.
#[inline(always)]
fn first(mask: u32, n: u32) -> u32 {
    (mask & ((1 << n) - 1)).trailing_zeros().min(n)
}

/// An incoming level's fade value at progress `t` (`fadeIn`), as the `Float32Array` stores it.
#[inline(always)]
fn fade_in(t: f64) -> f32 {
    let magnitude = if t < FADE_EPSILON { FADE_EPSILON } else { t };
    (-magnitude) as f32
}

/// `selectLevels` for one view: every group's level, outgoing level, fade and caster level into `out`. `memory` is the
/// view's state when it is persistent (hysteresis and crossfades), `None` for a view that chooses from the height
/// alone and snaps. `preview` is the scene view's previewed group row (0: none) and its level (-1: culled).
pub(super) fn select(
    view: &LodView,
    tier: &LodTier,
    groups: &Groups,
    mut memory: Option<Memory>,
    preview: (u32, i16),
    out: &mut Out,
) {
    let k = F2::splat(height_scale(view, tier));
    let [px, py, pz] = view.position;
    let (px, py, pz) = (F2::splat(px), F2::splat(py), F2::splat(pz));
    let tiny = F2::splat(TINY);
    let down = F2::splat(1.0 - HYSTERESIS);
    let up = F2::splat(1.0 + HYSTERESIS);
    let perspective = !view.orthographic;
    let offset = u32::from(view.level_offset);
    let first_level = u32::from(tier.first_level);
    let shadow = tier.shadow_distance;
    let crossfade = tier.crossfade;

    let rows = groups.rows;
    let mut g = 1;
    while g < rows {
        // Two groups a vector; a lone last group fills both lanes and keeps lane 0.
        let b = if g + 1 < rows { g + 1 } else { g };
        let (sa, sb) = (groups.sphere[g], groups.sphere[b]);
        let x = F2::new(f64::from(sa[0]), f64::from(sb[0]));
        let y = F2::new(f64::from(sa[1]), f64::from(sb[1]));
        let z = F2::new(f64::from(sa[2]), f64::from(sb[2]));
        let size = F2::new(f64::from(groups.size[g]), f64::from(groups.size[b]));
        let (dx, dy, dz) = (x.sub(px), y.sub(py), z.sub(pz));
        let d = dx.mul(dx).add(dy.mul(dy)).add(dz.mul(dz)).sqrt();
        let h = if perspective {
            size.mul(k).div(d.max_eps(tiny))
        } else {
            size.mul(k)
        };
        let (ha, hb) = (&groups.heights[g], &groups.heights[b]);
        let (mut reach, mut lower, mut upper) = ([0u32; 2], [0u32; 2], [0u32; 2]);
        for i in 0..MAX_LEVELS {
            let t = F2::new(f64::from(ha[i]), f64::from(hb[i]));
            let (r, l, u) = (h.ge_mask(t), h.ge_mask(t.mul(down)), h.ge_mask(t.mul(up)));
            for lane in 0..2 {
                reach[lane] |= (r >> lane & 1) << i;
                lower[lane] |= (l >> lane & 1) << i;
                upper[lane] |= (u >> lane & 1) << i;
            }
        }
        let d = d.to_array();
        for lane in 0..(b - g + 1) {
            let row = g + lane;
            let n = u32::from(groups.count[row]).clamp(1, MAX_LEVELS as u32);
            let index = match memory.as_mut() {
                Some(m) => {
                    let was = m.prev[row];
                    let index = if was == NONE {
                        first(reach[lane], n)
                    } else {
                        let p = if was == CULLED { n } else { u32::from(was) }.min(n);
                        let coarser = first(lower[lane], n);
                        let finer = first(upper[lane], n);
                        if p < coarser {
                            coarser
                        } else if p > finer {
                            finer
                        } else {
                            p
                        }
                    };
                    m.prev[row] = if index >= n { CULLED } else { index as u8 };
                    index
                }
                None => first(reach[lane], n),
            };
            let previewed = preview.0 as usize == row;
            let forced = if previewed {
                i32::from(preview.1)
            } else {
                i32::from(groups.force[row])
            };
            let level = if previewed && forced < 0 {
                CULLED
            } else if forced >= 0 {
                forced.min(i32::from(CULLED) - 1) as u8
            } else if index >= n {
                CULLED
            } else {
                (index + offset).max(first_level.min(n - 1)).min(n - 1) as u8
            };
            out.level[row] = level;
            out.fade[row] = 0.0;
            // Casters draw the level shown more: the outgoing one until a fade's midpoint.
            let mut cast = level;
            let mut from = NONE;
            if let Some(m) = memory.as_mut() {
                let duration = groups.duration[row];
                if crossfade && duration > 0.0 {
                    from = step_fade(m, row, level, f64::from(duration));
                    if from != NONE {
                        let t = f64::from(m.t[row]);
                        out.fade[row] = fade_in(t);
                        if t < 0.5 {
                            cast = from;
                        }
                    }
                } else {
                    m.shown[row] = level;
                    m.from[row] = NONE;
                    m.t[row] = 0.0;
                }
            }
            out.from[row] = if from == NONE { CULLED } else { from };
            out.caster[row] = if cast != CULLED {
                cast
            } else if d[lane] - f64::from(groups.sphere[row][3]) <= shadow {
                (n - 1) as u8
            } else {
                CULLED
            };
        }
        g += 2;
    }
}

/// `stepFade`: advances group `row`'s fade by `dt / duration` towards `level`. Returns the outgoing level while it
/// fades, else `NONE`.
fn step_fade(m: &mut Memory, row: usize, level: u8, duration: f64) -> u8 {
    let step = m.dt / duration;
    let shown = m.shown[row];
    m.shown[row] = level;
    if shown == NONE {
        m.from[row] = NONE;
        m.t[row] = 0.0;
        return NONE;
    }
    let mut from = m.from[row];
    let mut t = f64::from(m.t[row]);
    if from != NONE {
        t += step;
    }
    if level != shown {
        if from == NONE {
            from = shown;
            t = 0.0;
        } else if level == from && t < 1.0 {
            // Reversed: run back from where it is.
            from = shown;
            t = 1.0 - t;
        } else {
            // A third level: fade to it from the one that showed more.
            from = if t < 0.5 { from } else { shown };
            t = 0.0;
        }
    }
    if from != NONE && t >= 1.0 {
        from = NONE;
        t = 0.0;
    }
    m.from[row] = from;
    m.t[row] = t as f32;
    from
}

/// `followLevels`: the view takes `source`'s levels, fades and casters (its parent's this frame), its levels and
/// outgoing levels `level_offset` coarser (clamped to the group's last; a forced or culled level kept).
pub(super) fn follow(view: &LodView, groups: &Groups, source: &Source, out: &mut Out) {
    let offset = view.level_offset;
    for row in 1..groups.rows {
        let last = groups.count[row].clamp(1, MAX_LEVELS as u8) - 1;
        let shift = offset != 0 && groups.force[row] < 0;
        let level = source.level[row];
        out.level[row] = if shift && level != CULLED {
            level.saturating_add(offset).min(last)
        } else {
            level
        };
        out.fade[row] = source.fade[row];
        let was = source.from[row];
        out.from[row] = if shift && was != CULLED {
            was.saturating_add(offset).min(last)
        } else {
            was
        };
        out.caster[row] = source.caster[row];
    }
}
