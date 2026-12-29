//! The terrains as a source of the caster feed (task D17a; `casters::sources`, CM3 seam S0i; rulings R113, R136 and
//! R137): a terrain casts without a drawable row, so this tells the shadow plan where the casting terrains are and
//! when one changed.
//!
//! **A terrain is a still caster.** Its box is the world box of its whole shape (its size by its height range, as
//! its matrix places it: the eight corners', `super::placing`). It is told as *changed* (the cascades' and the
//! local maps' still rule) and *touched* (a map that keeps no still casters apart)
//!
//! - in the frame it **comes**: the first frame it is live, casts and can be drawn (a height map and a live
//!   material row, as the plan asks: `super::plan`);
//! - in a frame its row is **written** (the host half writes it when the terrain moves, turns or changes shape,
//!   when its heights are written again by a sculpt or a tile that arrived, and when a device's maps are given
//!   again);
//! - where it **was**, in the frame it went, stopped casting, moved, turned or changed shape.
//!
//! A frame in which none of that happens tells nothing, so a kept layer over a terrain stays kept.
//!
//! **Why that is the whole rule** (R136, R137). What a shadow map draws of a terrain is a function of the map and
//! of the terrain's row and maps ([`super::select`]: never of the camera), so a kept layer is true until one of
//! those changes, and each such change is one of the three above. A layer drawn while one of the terrain's maps was
//! not whole yet is the pass's to draw again (a caster skipped for a texture leaves its layer to be drawn again
//! until every caster of it was drawn once: `passes/shadows.rs`), and one drawn before a terrain could be drawn at
//! all is drawn again in the frame the terrain comes.
//!
//! **After a gap** (a frame the stage did not follow: the shadows or the core frame off) nothing of the frame
//! before is told, as `casters/motion.rs` keeps its own rows, and every casting terrain comes anew. The boxes kept
//! are moved with the render origin.

use render_abi::tables::{frame_flags, FrameSettings};
use render_abi::{Capacities, Terrain};
use render_plan::shadows::CasterFeed;

use super::plan::{casting, terrain_rows, ROWS_MOST};
use crate::casters::sources::CasterSource;
use crate::scene::SceneOut;

/// See the module's notes.
#[derive(Clone, Copy, Debug)]
pub struct TerrainFeed {
    boxes: [[f32; 6]; ROWS_MOST],
    /// Bit `row`: the row has a box (a casting terrain).
    held: u128,
    /// The stage's frame count when the boxes were told.
    followed: u32,
    origin: [f64; 3],
}

impl Default for TerrainFeed {
    fn default() -> Self {
        TerrainFeed { boxes: [[0.0; 6]; ROWS_MOST], held: 0, followed: 0, origin: [0.0; 3] }
    }
}

/// Tells `feed` of a still caster whose box `b` changed, for every kind of map.
fn tell(feed: &mut CasterFeed, b: [f32; 6]) {
    feed.changed(b);
    feed.local_changed(b);
    feed.touched(b);
}

impl CasterSource for TerrainFeed {
    /// Two boxes a terrain on a list at most: where it is and where it was.
    fn reserve(&self, capacities: &Capacities) -> usize {
        2 * (capacities.terrains as usize).min(ROWS_MOST)
    }

    /// The casting terrains' boxes as the last [`TerrainFeed::feed`] found them. Allocates nothing.
    fn boxes(&self) -> impl Iterator<Item = &[f32; 6]> {
        self.boxes.iter().enumerate().filter(|(row, _)| self.held >> row & 1 != 0).map(|(_, b)| b)
    }

    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed) {
        let core = settings.flags & frame_flags::CORE_FRAME != 0;
        let rows = if core { terrain_rows(&scene).min(ROWS_MOST) } else { 0 };
        if self.held == 0 && rows <= 1 {
            self.followed = tick;
            return;
        }
        let followed = self.followed == tick.wrapping_sub(1);
        let shift = [0, 1, 2].map(|k| (self.origin[k] - settings.render_origin[k]) as f32);
        let was = if followed { self.held } else { 0 };
        (self.followed, self.origin) = (tick, settings.render_origin);

        // the rows written this frame (a table written whole: every row)
        let written = scene.written(Terrain::DESC.id);
        let mut wrote: u128 = if written.whole { u128::MAX } else { 0 };
        // SAFETY: inside the plan that published the scene's written rows.
        for &row in unsafe { written.rows() } {
            if (row as usize) < ROWS_MOST {
                wrote |= 1 << row;
            }
        }

        let before = self.boxes;
        let mut held = 0u128;
        if rows > 1 {
            let boxes = &mut self.boxes;
            casting(&scene, &mut |row, b| {
                held |= 1 << row;
                boxes[row] = b;
            });
        }
        for row in 1..ROWS_MOST {
            let before = (was >> row & 1 != 0).then(|| {
                let mut b = before[row];
                for k in 0..6 {
                    b[k] += shift[k % 3];
                }
                b
            });
            let now = (held >> row & 1 != 0).then(|| self.boxes[row]);
            match (before, now) {
                // it went, or it came
                (Some(b), None) | (None, Some(b)) => tell(feed, b),
                (Some(a), Some(b)) => {
                    // moved or reshaped: where it was too (a move with the render origin is no move)
                    let moved = a.iter().zip(&b).any(|(a, b)| (a - b).abs() > 1e-3);
                    if moved {
                        tell(feed, a);
                    }
                    if moved || wrote >> row & 1 != 0 {
                        tell(feed, b);
                    }
                }
                (None, None) => {}
            }
        }
        self.held = held;
    }
}
