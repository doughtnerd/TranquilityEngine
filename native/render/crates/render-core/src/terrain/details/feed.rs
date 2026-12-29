//! The details as a source of the caster feed (task D17a part 2; `casters::sources`, CM3 seam S0i; rulings R113,
//! R136 and R137): a detail casts without a drawable row, so this tells the shadow plan where the casting details
//! are.
//!
//! **A detail is always a mover**, as a crowd's agent is. Its vertices sway with the wind, and what is drawn of it
//! follows the main camera (the distance fade, the thinning, and which chunks the plugin has placed at all), so no
//! layer that holds a detail could be kept true. So none holds one: the kind draws its casters only in the passes
//! that draw movers (`details::plan`'s `shadow_planes`), which are drawn and read in the same frame, and this tells
//! the casting details' boxes as movers every frame. **A kept layer** (the still casters') is then a function of the
//! map and the still casters alone, whatever the camera, the wind or the plugin's chunks do: R136 holds for it
//! because the details are not in it, and R137 because a frame's details are in that frame's movers' pass, drawn
//! with that frame's camera, so a shadow is of the grass that is seen.
//!
//! **A box a terrain**: the union of its casting rows' boxes (`TerrainDetail.bounds`: the world's, which the host
//! half makes through the terrain's matrix) that are within their kind's distance of the main camera's eye (past it
//! nothing of a row is drawn, in a view or in a shadow map). Each frame the boxes are told as
//! movers and touched, and the boxes of the frame before as touched, by which a map that keeps no still casters
//! apart is drawn again once the details have left it. Terrain rows past the 64 the terrain plan draws share one
//! box.
//!
//! **After a gap** (a frame the stage did not follow) nothing of the frame before is told, as `casters/motion.rs`
//! keeps its own rows. The boxes kept are moved with the render origin.

use render_abi::tables::{frame_flags, terrain_detail_flags, terrain_flags, FrameSettings};
use render_abi::{Capacities, Terrain, TerrainDetail};
use render_plan::shadows::CasterFeed;

use super::plan::{main_eye, reach};
use crate::casters::sources::CasterSource;
use crate::scene::handles::index_of;
use crate::scene::SceneOut;
use crate::terrain::placing::Placing;

/// The boxes kept: one a terrain row the terrain plan draws, and box 0 for the rows past them.
const BOXES: usize = crate::terrain::plan::ROWS_MOST;

/// See the module's notes.
#[derive(Clone, Copy, Debug)]
pub struct DetailFeed {
    boxes: [[f32; 6]; BOXES],
    /// Bit `box`: the box is held (a terrain with a casting detail in reach).
    held: u128,
    /// The stage's frame count when the boxes were told.
    followed: u32,
    origin: [f64; 3],
}

impl Default for DetailFeed {
    fn default() -> Self {
        DetailFeed { boxes: [[0.0; 6]; BOXES], held: 0, followed: 0, origin: [0.0; 3] }
    }
}

impl CasterSource for DetailFeed {
    /// Two boxes a terrain on a list at most: where its details are and where they were (`touched`).
    fn reserve(&self, capacities: &Capacities) -> usize {
        if capacities.terrain_details == 0 {
            0
        } else {
            2 * (capacities.terrains as usize + 1).min(BOXES)
        }
    }

    /// The boxes as the last [`DetailFeed::feed`] found them. Allocates nothing.
    fn boxes(&self) -> impl Iterator<Item = &[f32; 6]> {
        self.boxes.iter().enumerate().filter(|(at, _)| self.held >> at & 1 != 0).map(|(_, b)| b)
    }

    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed) {
        let core = settings.flags & frame_flags::CORE_FRAME != 0;
        let rows = if core { scene.rows(TerrainDetail::DESC.id) as usize } else { 0 };
        if self.held == 0 && rows <= 1 {
            return;
        }
        if self.followed == tick.wrapping_sub(1) {
            let shift = [0, 1, 2].map(|k| (self.origin[k] - settings.render_origin[k]) as f32);
            for (at, mut b) in self.boxes.into_iter().enumerate() {
                if self.held >> at & 1 != 0 {
                    for k in 0..6 {
                        b[k] += shift[k % 3];
                    }
                    feed.touched(b);
                }
            }
        }
        (self.held, self.followed, self.origin) = (0, tick, settings.render_origin);
        let Some(eye) = main_eye(&scene, settings).filter(|_| rows > 1) else {
            return;
        };
        let (details, terrains) = (scene.terrain_details(), scene.terrains());
        // SAFETY: inside the plan that published the scene's rows; nothing writes the columns meanwhile.
        let (flags, terrain, bounds, distance, count) = unsafe {
            (
                details.column(TerrainDetail::flags),
                details.column(TerrainDetail::terrain),
                details.column(TerrainDetail::bounds),
                details.column(TerrainDetail::distance),
                details.column(TerrainDetail::instance_count),
            )
        };
        // SAFETY: as above.
        let (terrain_bits, terrain_world): (&[u16], &[[f32; 16]]) =
            unsafe { (terrains.column(Terrain::flags), terrains.column(Terrain::world)) };
        let casting = terrain_detail_flags::LIVE | terrain_detail_flags::CASTS;
        for row in 1..flags.len() {
            if flags[row] & casting != casting || count[row] == 0 {
                continue;
            }
            // its terrain is live and has a matrix, or the row draws nothing (`details::plan`)
            let of = index_of(terrain[row]) as usize;
            if of == 0
                || terrain_bits.get(of).is_none_or(|&bits| bits & terrain_flags::LIVE == 0)
                || Placing::of(&terrain_world[of]).is_none()
            {
                continue;
            }
            let b = bounds[row];
            if reach(&b, &eye) >= distance[row] {
                continue;
            }
            let at = if of < BOXES { of } else { 0 };
            let held = &mut self.boxes[at];
            if self.held >> at & 1 == 0 {
                self.held |= 1 << at;
                *held = b;
            } else {
                for k in 0..3 {
                    held[k] = held[k].min(b[k]);
                    held[k + 3] = held[k + 3].max(b[k + 3]);
                }
            }
        }
        for (at, b) in self.boxes.iter().enumerate() {
            if self.held >> at & 1 != 0 {
                feed.mover(*b);
                feed.local_mover(*b);
                feed.touched(*b);
            }
        }
    }
}
