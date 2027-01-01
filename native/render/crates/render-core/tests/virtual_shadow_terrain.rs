//! The terrains among the virtual shadow maps' casters (CM4, task D8b3a; ruling R136; `passes/virtual_shadows/terrain.rs`),
//! on the null device through the engine's own table: a patch a row, each level of the quadtree for the sun levels whose
//! texel asks for it; what a still frame, a sculpt, a move, a moved render origin and a terrain that goes send; and the
//! draw.

mod gbuffer_host;
mod kinds_host;
mod terrain_host;

use std::collections::HashMap;

use render_abi::tables::{frame_flags, terrain_flags, tier_flags};
use render_abi::{Terrain as TerrainRow, VirtualShadows as Record, WireRecord};
use render_core::kernels::vsm::layout::{bin, caster, caster_flags, caster_levels, dirty, dirty_kind};
use render_core::passes::kinds::{BuiltIn, VirtualShadows};
use render_core::terrain::grid::{Indices, RUN_BARE};
use render_core::terrain::layout::*;
use render_core::Status;
use render_device::BufferId;
use render_null::{DrawLog, MadeKind};
use terrain_host::{fill, patch, upright, World, CORNER, LAYERS, SHAPE};

const ROW: usize = caster::WORDS as usize;
const BIN: usize = bin::WORDS as usize;
const BOX: usize = dirty::WORDS as usize;
const STILL: &str = "virtualShadows/raster/still";
const LIVE: u16 = terrain_flags::LIVE | terrain_flags::CASTS;
const FRAMES: usize = 60;
const FED: [&str; 4] = ["casters", "bins", "dirty", "terrain"];

struct Stand {
    /// (on the heap: a test's thread has a small stack)
    world: Box<World>,
    kinds: Box<BuiltIn>,
    buffers: HashMap<&'static str, BufferId>,
    held: HashMap<&'static str, Vec<u32>>,
}

/// What a frame drew, and what it sent: the buffer, the first word, the words.
struct Frame {
    log: DrawLog,
    sent: Vec<(&'static str, usize, Vec<u32>)>,
}

impl Frame {
    fn words(&self, name: &str) -> usize {
        self.sent.iter().filter(|(sent, _, _)| *sent == name).map(|(_, _, words)| words.len()).sum()
    }

    /// The boxes the pages are drawn again by.
    fn boxes(&self) -> Vec<[f32; 6]> {
        let sent = self.sent.iter().filter(|(name, _, _)| *name == "dirty");
        let boxes = sent.flat_map(|(_, _, words)| words.chunks_exact(BOX));
        boxes
            .filter(|words| words[dirty::KIND as usize] == dirty_kind::STILL)
            .map(|words| [0, 1, 2, 4, 5, 6].map(|at| f32::from_bits(words[at])))
            .collect()
    }
}

impl Stand {
    fn new() -> Stand {
        let mut kinds = Box::new(BuiltIn::default());
        let world = Box::new(World::new(&mut kinds, vec![patch(0, 0, 0)]));
        let mut stand = Stand { world, kinds, buffers: HashMap::new(), held: HashMap::new() };
        let host = &mut stand.world.scene.host;
        host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        let record = Record {
            static_pages: 1024,
            static_pool_width: 4096,
            static_pool_height: 4096,
            composite_pages: 512,
            composite_pool_width: 2048,
            composite_pool_height: 4096,
            pages_per_frame: 256,
            mark_stride: 2,
            slots: 16,
            first_level: 2,
            last_level: 15,
            pairs: 262144,
            ..Record::default()
        };
        host.records = record.encode().to_vec();
        for _ in 0..FRAMES {
            stand.frame();
        }
        stand
    }

    /// The frame begun, planned and drawn, then another begun.
    fn frame(&mut self) -> Frame {
        self.world.scene.device.inner.take_log();
        self.world.scene.device.take_writes();
        self.world.scene.host.plan();
        let status = self.world.scene.execute(&mut VirtualShadows::paged(&mut *self.kinds));
        assert_eq!(status, Status::Ok, "{:?}", self.world.scene.host.core.graph.error());
        assert_eq!(self.world.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = self.world.scene.device.inner.take_log();
        for made in log.made_of(MadeKind::Buffer) {
            for name in FED {
                if made.label.ends_with(&format!("/vsm.{name}")) {
                    self.buffers.insert(name, BufferId(made.id));
                    self.held.insert(name, Vec::new());
                }
            }
        }
        let mut sent = Vec::new();
        for (id, at, bytes) in self.world.scene.device.take_writes() {
            let Some(name) = FED.into_iter().find(|name| self.buffers.get(name) == Some(&id)) else { continue };
            let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
            let (first, held) = (at as usize / 4, self.held.get_mut(name).unwrap());
            held.resize(held.len().max(first + words.len()), 0);
            held[first..first + words.len()].copy_from_slice(&words);
            sent.push((name, first, words));
        }
        self.world.begin();
        Frame { log, sent }
    }

    /// The patches' rows: those past the casters stage's.
    fn rows(&self) -> Vec<&[u32]> {
        let own = self.world.scene.host.capacities.casters as usize;
        let rows = self.held["casters"].chunks_exact(ROW).skip(own);
        rows.filter(|row| row[caster::FLAGS as usize] != 0).collect()
    }

    fn patch(&self, row: &[u32]) -> &[u32] {
        let words = &self.held["terrain"];
        let first = words[TERRAIN_FRAME_PATCHES_AT] as usize + row[caster::GEOMETRY as usize] as usize * TERRAIN_PATCH_WORDS;
        &words[first..first + TERRAIN_PATCH_WORDS]
    }
}

fn floats(words: &[u32]) -> Vec<f32> {
    words.iter().map(|&word| f32::from_bits(word)).collect()
}

fn whole(corner: [f32; 3]) -> [f32; 6] {
    [corner[0], corner[1], corner[2], corner[0] + SHAPE.size[0], corner[1] + SHAPE.height, corner[2] + SHAPE.size[1]]
}

#[test]
fn a_patch_is_a_row_of_the_sun_levels_whose_texel_asks_for_it() {
    let stand = Stand::new();
    let rows = stand.rows();
    // vertices 1, 2 and 4 m apart: the sun levels of texels up to 1 m, of 2 m, and of 4 m and more
    let levels = [
        (16, 32.0, 14 << caster_levels::PAST_SHIFT),
        (4, 64.0, 14 | 15 << caster_levels::PAST_SHIFT | caster_levels::SUN_ALONE),
        (1, 128.0, 15 | caster_levels::SUN_ALONE),
    ];
    assert_eq!(rows.len(), 21);
    for (count, span, level) in levels {
        let own: Vec<_> = rows.iter().filter(|row| row[caster::MIN_LEVEL as usize] == level).collect();
        assert_eq!(own.len(), count, "of a span of {span}");
        let mut area = 0.0;
        for row in own {
            assert_eq!(row[caster::FLAGS as usize], caster_flags::LIVE | caster_flags::CASTS, "still, and nothing else");
            let words = floats(stand.patch(row));
            assert_eq!(words[TERRAIN_PATCH_SPAN..TERRAIN_PATCH_SPAN + 2], [span, span]);
            // its box is where its record puts it, over the terrain's heights
            let at = [CORNER[0] + words[TERRAIN_PATCH_ORIGIN], CORNER[2] + words[TERRAIN_PATCH_ORIGIN + 1]];
            let least = floats(&row[caster::BOX_MIN as usize..][..3]);
            let most = floats(&row[caster::BOX_MAX as usize..][..3]);
            assert_eq!(least, [at[0], CORNER[1], at[1]]);
            assert_eq!(most, [at[0] + span, CORNER[1] + SHAPE.height, at[1] + span]);
            area += span * span;
        }
        assert_eq!(area, SHAPE.size[0] * SHAPE.size[1], "the level covers the terrain once");
    }
}

#[test]
fn a_terrain_is_one_draw_of_the_bare_grid_over_its_own_records() {
    let mut stand = Stand::new();
    let bin = stand.rows()[0][caster::BIN as usize] as usize;
    assert!(stand.rows().iter().all(|row| row[caster::BIN as usize] as usize == bin), "one bin");
    let mut indices = Indices::default();
    assert!(indices.reserve());
    indices.build();
    let (start, count) = indices.run(RUN_BARE);
    let own = &stand.held["bins"][bin * BIN..];
    assert_eq!([bin::INDEX_COUNT, bin::FIRST_INDEX].map(|word| own[word as usize]), [count, start]);
    let log = stand.frame().log;
    let still = log.passes.iter().find(|pass| pass.label == STILL).expect("the still pages are drawn");
    let args = bin as u64 * 20;
    let draws: Vec<_> = still.draws[1..].iter().filter(|draw| draw.indirect.is_some_and(|(_, at)| at == args)).collect();
    assert_eq!(draws.len(), 1);
    let buffers = &stand.buffers;
    let bound = (0..draws[0].bind_groups.len()).any(|group| {
        let entries = stand.world.scene.device.inner.bind_group(draws[0].bind_groups[group]);
        entries.is_some_and(|entries| {
            entries.iter().any(|entry| matches!(entry.resource,
                render_device::BindingResource::Buffer { buffer, .. } if buffer == buffers["terrain"]))
        })
    });
    assert!(bound, "it reads the maps' own patches");
}

#[test]
fn a_still_terrain_sends_nothing() {
    let mut stand = Stand::new();
    for _ in 0..3 {
        let frame = stand.frame();
        assert!(frame.sent.is_empty(), "{:?}", frame.sent);
    }
}

#[test]
fn a_sculpt_draws_the_pages_again_and_writes_no_row() {
    let mut stand = Stand::new();
    // (the host writes the row when the heights were written again)
    let height = stand.world.maps.height;
    stand.world.put(TerrainRow::height.index(), height);
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [whole(CORNER)], "its whole box");
    assert_eq!((frame.words("casters"), frame.words("terrain")), (0, 0));
    assert!(stand.frame().sent.is_empty(), "once");
}

#[test]
fn a_terrain_that_moves_draws_its_pages_again_where_it_was_and_is() {
    let mut stand = Stand::new();
    let to = [CORNER[0] + 40.0, CORNER[1] + 1.0, CORNER[2]];
    stand.world.place(upright(to));
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [whole(CORNER), whole(to)]);
    assert_eq!(frame.words("casters"), 21 * ROW, "its patches' boxes");
    assert_eq!(frame.words("terrain"), TERRAIN_RECORD_WORDS, "its one record, and no patch");
    let first = stand.rows()[0];
    assert_eq!(f32::from_bits(first[caster::BOX_MIN as usize + 1]), to[1]);
}

#[test]
fn a_moved_render_origin_moves_the_rows_and_draws_nothing_again() {
    let mut stand = Stand::new();
    let moved = [512.0f64, 0.0, -256.0];
    stand.world.scene.host.settings.render_origin = moved;
    // (the frame begun holds the settings of before)
    assert!(stand.frame().sent.is_empty());
    let to = [CORNER[0] - moved[0] as f32, CORNER[1], CORNER[2] - moved[2] as f32];
    stand.world.place(upright(to));
    let frame = stand.frame();
    // (the scene's cubes were not moved with the origin)
    let of_terrain: Vec<_> = frame.boxes().into_iter().filter(|b| (b[3] - b[0] - SHAPE.size[0]).abs() < 0.1).collect();
    assert_eq!(of_terrain, [[0.0f32; 6]; 0], "no page is drawn again for it");
    assert_eq!(frame.words("terrain"), TERRAIN_RECORD_WORDS);
    let least: Vec<f32> = stand.rows().iter().map(|row| f32::from_bits(row[caster::BOX_MIN as usize])).collect();
    assert_eq!(least.iter().copied().fold(f32::INFINITY, f32::min), to[0]);
}

#[test]
fn a_terrain_that_stops_casting_goes_and_one_that_casts_again_comes_back() {
    let mut stand = Stand::new();
    let args = stand.rows()[0][caster::BIN as usize] as u64 * 20;
    let drawn = |frame: &Frame| {
        let still = frame.log.passes.iter().find(|pass| pass.label == STILL).expect("the still pages");
        still.draws[1..].iter().any(|draw| draw.indirect.is_some_and(|(_, at)| at == args))
    };
    assert!(drawn(&stand.frame()));
    stand.world.flags(terrain_flags::LIVE);
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [whole(CORNER)], "where it was");
    assert!(!drawn(&frame));
    assert!(stand.frame().sent.is_empty());
    stand.world.flags(LIVE);
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [whole(CORNER)], "where it is");
    assert!(drawn(&frame));
    assert_eq!(stand.rows().len(), 21);
}

/// A terrain of more patches than there are rows has no row of its finest level: the next one stands for it.
#[test]
fn a_terrain_past_the_rows_is_drawn_by_a_coarser_level() {
    let mut stand = Stand::new();
    // levels 0 to 8: 87,381 patches; without the finest 21,845
    stand.world.put(TerrainRow::size.index(), [8192.0f32, 8192.0, SHAPE.height, 8193.0]);
    stand.frame();
    let rows = stand.rows();
    assert_eq!(rows.len(), 21_845);
    let span = 8192.0 / 128.0;
    let finest = rows.iter().filter(|row| row[caster::MIN_LEVEL as usize] & caster_levels::SUN_ALONE == 0);
    let finest: Vec<_> = finest.map(|row| (row[caster::MIN_LEVEL as usize], stand.patch(row)[TERRAIN_PATCH_SPAN])).collect();
    assert_eq!(finest.len(), 128 * 128);
    // (its vertices are 2 m apart: it is drawn down to the finest sun level, and up to that of a texel of 2 m)
    assert!(finest.iter().all(|&row| row == (15 << caster_levels::PAST_SHIFT, f32::to_bits(span))));
    stand.frame();
    let results = &mut stand.world.scene.host.core.frame.results;
    let said: Vec<String> =
        gbuffer_host::errors(results).iter().filter_map(|error| results.refused(error.text_id).map(str::to_owned)).collect();
    assert_eq!(said.iter().filter(|said| said.starts_with("1 finest levels of terrains")).count(), 1, "said once: {said:?}");
}

#[test]
fn a_lost_devices_terrain_is_sent_again_whole() {
    let mut stand = Stand::new();
    let (rows, words) = (stand.rows().iter().map(|row| row.to_vec()).collect::<Vec<_>>(), stand.held["terrain"].clone());
    stand.world.scene.restore();
    stand.world.begin();
    stand.world.scene.commit_meshes();
    let maps = stand.world.maps;
    let layers = [4, 4, u32::from(LAYERS)];
    let square = [SHAPE.samples, SHAPE.samples, 1];
    for (map, size) in [(maps.height, square), (maps.splat[0], [64, 64, 1]), (maps.albedo, layers), (maps.normal, layers)] {
        fill(&mut stand.world.scene, map, size, 128);
    }
    stand.held.clear();
    stand.buffers.clear();
    for _ in 0..FRAMES {
        stand.frame();
    }
    assert_eq!(stand.held["terrain"], words);
    assert_eq!(stand.rows(), rows);
}
