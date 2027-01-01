//! The terrains among the casters (CM4, task D8b3a; ruling R136: which patches a map draws is by the map's texel, never
//! a camera's selection).
//!
//! **A row a patch.** A page is drawn with the patches of the quadtree's level its map's texel asks for
//! (`terrain::select::level_for`): a sun level's the coarsest whose vertices are no further apart than a texel, a local
//! map's the finest. So every level some sun level asks for is a set of rows of its own, each drawn into its range of
//! sun levels (`caster::MIN_LEVEL`, [`levels`]), and the finest into the local maps too. Patches of one level meet
//! without a crack, so they are drawn bare.
//!
//! **What they stand on.** The rows follow the casters stage's, past the most of those ([`super::casters::Table`]); a
//! row's `GEOMETRY` is its patch record in [`FRAME`], a buffer in the format of the terrain kind's own (`terrain::layout`:
//! the chunks read either). A patch's record is in its terrain's space and stands while the terrains' shapes do; a
//! terrain that moves, or a moved render origin, writes its one record and its patches' boxes.
//!
//! **A terrain changed** by the caster feed's rule (`terrain/feed.rs`): it came, went, moved, or its row was written (a
//! sculpt). Its pages are drawn again by its whole box. A moved render origin writes every row: in that frame only what
//! the record or the material says apart from the place counts.
//! Heights written again in that very frame are said again in the next: the host writes the row twice
//! (`frame/terrainRows.ts`), so their shadow is a frame late and no more.
//!
//! **Full.** [`ROWS`] patches in all; past it the largest terrain's finest level is left out until they fit, and that
//! is said.

use alloc::vec::Vec;

use render_abi::tables::caster_key;
use render_abi::tables::mesh_vertex_layout;
use render_abi::{Capacities, Terrain as TerrainRow};

use crate::kernels::vsm::layout::caster_levels;
use crate::passes::kinds::{key, raster, Buffer, Buffers, DrawRecord};
use crate::passes::scene::{fill, room};
use crate::terrain::grid::{Indices, RUN_BARE};
use crate::terrain::layout::*;
use crate::terrain::names::{INDICES, VERTICES};
use crate::terrain::plan::{Plan, Slot, ROWS_MOST};
use crate::terrain::select::{level_for, Node, Shape};
use crate::FrameContext;

/// The patches the casters' rows have room for.
pub const ROWS: usize = 24_576;
/// The terrains' records and their patches', as the chunks read them.
pub const FRAME: &str = "vsm.terrain";

/// The sun levels there may be (`METRE_LEVEL` is a texel of a metre), and the finest's texel.
const SUN_LEVELS: u32 = 25;
const FINEST_TEXEL: f32 = 1.0 / 8192.0;

/// A terrain as the rows were made of it.
#[derive(Clone, Copy, Debug)]
pub struct Held {
    /// Its shape, and the finest level its rows go to; a default one is no caster.
    pub shape: Shape,
    finest: u32,
    /// Its record, its material's row, its box.
    record: [u32; TERRAIN_RECORD_WORDS],
    material: u32,
    pub bounds: [f32; 6],
    /// Its patches: the first, and how many.
    pub first: u32,
    pub count: u32,
    /// The bin and the flags of its rows.
    pub bin: u16,
    pub flags: u16,
}

const NOTHING: Held = Held {
    shape: Shape { size: [0.0; 2], height: 0.0, samples: 0, stretch: [0.0; 2] },
    finest: 0,
    record: [0; TERRAIN_RECORD_WORDS],
    material: 0,
    bounds: [0.0; 6],
    first: 0,
    count: 0,
    bin: u16::MAX,
    flags: 0,
};

/// What a frame changed of a terrain.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Change {
    /// Its pages are drawn again.
    pub looks: bool,
    /// Its rows' boxes are other ones.
    pub boxes: bool,
}

#[derive(Debug, Default)]
pub struct Terrains {
    pub held: Vec<Held>,
    /// The buffer's words, and those the device has not.
    words: Vec<u32>,
    unsent: Option<[usize; 2]>,
    /// The grid's bare run.
    run: (u32, u32),
    /// The patches in all, and the levels left out for want of room.
    pub count: u32,
    pub left_out: u32,
}

/// The sun levels that draw quadtree level `level` of `shape`, whose finest is `finest`: the first, and the first that
/// draws a coarser one (0: none does); none where no sun level asks for it.
pub fn levels(shape: &Shape, level: u32, finest: u32) -> Option<[u32; 2]> {
    let asks = |sun: u32| level_for(shape, FINEST_TEXEL * (1u32 << sun) as f32).min(finest) == level;
    let first = (0..SUN_LEVELS).find(|&sun| asks(sun))?;
    let past = (first..SUN_LEVELS).find(|&sun| !asks(sun)).unwrap_or(0);
    Some([first, past])
}

fn patches(shape: &Shape, finest: u32) -> u32 {
    (0..=finest).filter(|&level| levels(shape, level, finest).is_some()).map(|level| 1 << (2 * level)).sum()
}

impl Terrains {
    /// Room for the rows of a scene that may have a terrain; one that has none keeps nothing.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        if capacities.terrains == 0 {
            return true;
        }
        if self.run.1 == 0 {
            let mut indices = Indices::default();
            if !indices.reserve() {
                return false;
            }
            indices.build();
            self.run = indices.run(RUN_BARE);
        }
        let words = TERRAIN_FRAME_WORDS + ROWS_MOST * TERRAIN_RECORD_WORDS + ROWS * TERRAIN_PATCH_WORDS;
        fill(&mut self.held, ROWS_MOST, NOTHING) && room(&mut self.words, words)
    }

    /// The rows a scene of `capacities` keeps for patches.
    pub fn rows(capacities: &Capacities) -> usize {
        if capacities.terrains == 0 {
            0
        } else {
            ROWS
        }
    }

    pub fn clear(&mut self) {
        self.held.fill(NOTHING);
        self.words.clear();
        (self.count, self.left_out, self.unsent) = (0, 0, None);
    }

    /// The buffer's bytes.
    pub fn bytes(&self) -> u64 {
        self.words.len() as u64 * 4
    }

    /// The words to write, and the first's place; all of them where the buffer is `new`.
    pub fn send(&mut self, new: bool) -> Option<(usize, &[u32])> {
        let all = [0, self.words.len()];
        let [from, to] = if new { Some(all) } else { self.unsent }?;
        self.unsent = None;
        (from != to).then(|| (from, &self.words[from..to]))
    }

    /// What was sent did not arrive.
    pub fn refused(&mut self) {
        self.unsent = Some([0, self.words.len()]);
    }

    /// Lays the terrains' patches out anew where the shapes that cast are others. Whether it did: every row is another.
    pub fn lay_out(&mut self, plan: &Plan) -> bool {
        let casts = |slot: &Slot| slot.drawn && slot.casts;
        let shape = |row: usize| Some(plan.slot(row)).filter(|slot| casts(slot)).map_or(NOTHING.shape, |slot| slot.shape);
        if self.held.iter().enumerate().skip(1).all(|(row, held)| held.shape == shape(row)) {
            return false;
        }
        let mut finest = [0u32; ROWS_MOST];
        let mut total = 0;
        self.left_out = 0;
        for row in 1..ROWS_MOST {
            if casts(plan.slot(row)) {
                finest[row] = shape(row).depth().unwrap_or(0);
                total += patches(&shape(row), finest[row]);
            }
        }
        while total > ROWS as u32 {
            let largest = (1..ROWS_MOST).max_by_key(|&row| finest[row]).unwrap_or(1);
            total -= patches(&shape(largest), finest[largest]);
            finest[largest] = finest[largest].saturating_sub(1);
            total += patches(&shape(largest), finest[largest]);
            self.left_out += 1;
        }
        self.words.clear();
        self.words.push(0);
        for row in 1..ROWS_MOST {
            let held = &mut self.held[row];
            let casts = casts(plan.slot(row));
            (held.shape, held.finest) = (shape(row), finest[row]);
            if casts {
                self.words.extend_from_slice(&held.record);
            }
        }
        self.words[TERRAIN_FRAME_PATCHES_AT] = self.words.len() as u32;
        let (mut record_at, mut first) = (TERRAIN_FRAME_WORDS as u32, 0);
        for held in self.held.iter_mut().skip(1) {
            (held.first, held.count) = (first, 0);
            if held.shape == NOTHING.shape {
                continue;
            }
            let (shape, words) = (held.shape, &mut self.words);
            let mut count = 0;
            each_patch(&shape, held.finest, &mut |node, _| {
                let (at, span) = node.place(&shape);
                let mut patch = [0u32; TERRAIN_PATCH_WORDS];
                patch[TERRAIN_PATCH_ORIGIN] = at[0].to_bits();
                patch[TERRAIN_PATCH_ORIGIN + 1] = at[1].to_bits();
                patch[TERRAIN_PATCH_SPAN] = span[0].to_bits();
                patch[TERRAIN_PATCH_SPAN + 1] = span[1].to_bits();
                patch[TERRAIN_PATCH_TERRAIN] = record_at;
                words.extend_from_slice(&patch);
                count += 1;
            });
            held.count = count;
            first += count;
            record_at += TERRAIN_RECORD_WORDS as u32;
        }
        self.count = first;
        self.unsent = Some([0, self.words.len()]);
        true
    }

    /// Takes terrain `row`'s record of this frame. `wrote`: its row was written, and not for a moved render origin.
    pub fn take(&mut self, plan: &Plan, row: usize, wrote: bool, shift: [f32; 3]) -> Change {
        let slot = plan.slot(row);
        let held = &mut self.held[row];
        let mut record = [0; TERRAIN_RECORD_WORDS];
        record.copy_from_slice(&plan.words()[slot.record_at as usize..][..TERRAIN_RECORD_WORDS]);
        let bounds = slot.placing.bounds(&slot.shape.bounds());
        let stands = (0..6).all(|at| (bounds[at] - held.bounds[at] - shift[at % 3]).abs() <= super::casters::SHIFTED);
        // (its axes come before its place, and what shapes it after)
        const PLACE: usize = TERRAIN_WORLD + 9;
        let shaped = |words: &[u32; TERRAIN_RECORD_WORDS]| {
            let mut shaped = *words;
            shaped[PLACE..PLACE + 3].fill(0);
            shaped
        };
        let change = Change {
            looks: wrote || !stands || slot.material != held.material || shaped(&record) != shaped(&held.record),
            boxes: bounds != held.bounds,
        };
        if record != held.record {
            held.record = record;
            let casting = self.held[1..row].iter().filter(|held| held.count != 0).count();
            let at = TERRAIN_FRAME_WORDS + casting * TERRAIN_RECORD_WORDS;
            let end = at + TERRAIN_RECORD_WORDS;
            self.words[at..end].copy_from_slice(&record);
            self.unsent = Some(self.unsent.map_or([at, end], |[from, to]| [from.min(at), to.max(end)]));
        }
        let held = &mut self.held[row];
        (held.material, held.bounds) = (slot.material, bounds);
        change
    }

    /// The patches of terrain `row` in the order of their records, each with its world box and its `MIN_LEVEL` word.
    pub fn each(&self, plan: &Plan, row: usize, take: &mut dyn FnMut([f32; 6], u32)) {
        let (held, placing) = (&self.held[row], plan.slot(row).placing);
        each_patch(&held.shape, held.finest, &mut |node, [first, past]| {
            let (at, span) = node.place(&held.shape);
            let own = [at[0], 0.0, at[1], at[0] + span[0], held.shape.height.max(0.0), at[1] + span[1]];
            let alone = if node.level == held.finest { 0 } else { caster_levels::SUN_ALONE };
            take(placing.bounds(&own), first | past << caster_levels::PAST_SHIFT | alone);
        });
    }

    /// The draw of the terrain of `slot`: the caster the terrain kind draws in a cascade, over this buffer.
    pub fn record(&self, slot: &Slot, buffers: &mut Buffers) -> DrawRecord {
        let mut graph = |name| buffers.slot(Buffer::Graph(name));
        let mirrored = if slot.placing.mirrors() { raster::MIRRORED } else { 0 };
        DrawRecord::own(key::TERRAIN, graph(VERTICES), graph(INDICES))
            .with_vertices(mesh_vertex_layout::POSITION_NORMAL, 0, false)
            .with_indices(self.run.0, self.run.1)
            .with_data(&[graph(FRAME)])
            .with_surface(0, caster_key::NORMAL as u16, mirrored)
            .with_own(slot.material)
    }
}

/// Hands `take` the patches of every level that some sun level asks for, coarsest first, with its sun levels.
fn each_patch(shape: &Shape, finest: u32, take: &mut dyn FnMut(Node, [u32; 2])) {
    for level in 0..=finest {
        let Some(range) = levels(shape, level, finest) else { continue };
        for iz in 0..1 << level {
            for ix in 0..1 << level {
                take(Node { level, ix, iz }, range);
            }
        }
    }
}

/// The terrain rows written this frame, as bits.
pub fn written(frame: &FrameContext) -> u128 {
    let written = frame.scene.written(TerrainRow::DESC.id);
    if written.whole {
        return u128::MAX;
    }
    // SAFETY: inside the frame whose plan published the scene's written rows.
    let rows = unsafe { written.rows() };
    rows.iter().filter(|&&row| (row as usize) < ROWS_MOST).fold(0, |bits, &row| bits | 1 << row)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 1,024 m, 1,025 samples a side: levels 0 to 5, vertices 32 m to a metre apart.
    const HILLS: Shape = Shape { size: [1024.0, 1024.0], height: 100.0, samples: 1025, stretch: [1.0, 1.0] };

    #[test]
    fn every_sun_level_draws_the_patches_its_texel_asks_for_and_no_others() {
        for finest in [5, 3, 0] {
            for sun in 0..SUN_LEVELS {
                let texel = FINEST_TEXEL * (1u32 << sun) as f32;
                let drawn: Vec<u32> = (0..=finest)
                    .filter(|&level| {
                        levels(&HILLS, level, finest).is_some_and(|[first, past]| sun >= first && (past == 0 || sun < past))
                    })
                    .collect();
                assert_eq!(drawn, [level_for(&HILLS, texel).min(finest)], "sun level {sun} of a finest of {finest}");
            }
        }
    }

    #[test]
    fn the_patches_are_those_of_the_levels_asked_for() {
        // (a texel a level: every quadtree level is asked for)
        assert_eq!(patches(&HILLS, 5), 1 + 4 + 16 + 64 + 256 + 1024);
        let mut count = 0;
        each_patch(&HILLS, 5, &mut |_, _| count += 1);
        assert_eq!(count, patches(&HILLS, 5));
    }
}
