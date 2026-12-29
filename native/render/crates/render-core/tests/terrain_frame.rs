//! The terrain's frame (task D17a; rulings R113, R136, R137), on the null device through the engine's table of
//! kinds, in a scene whose drawables all stand still: what draws a shadow map again is the terrain alone.
//!
//! - **In a view** the patch list is drawn in one instanced draw a stitch mask, over the core's own grid, with the
//!   terrain's five maps bound where the chunks declare them and the frame's records at the kind's data binding.
//! - **In a shadow map** the patches are the map's own choice (R136): every patch of one level the map's planes
//!   meet, whatever the camera's list holds. A kept map stays kept when the camera's list changes (R113).
//! - **A map is drawn again** in the frame a terrain comes, its row is written or it goes, and kept from the next
//!   (R137): a terrain that could not be drawn when a map was drawn is in it from the frame its maps are bound.
//! - What cannot be drawn is counted and said once.
//!
//! Nothing here runs a shader: the null device records what is bound and drawn, not what it looks like.

mod gbuffer_host;
mod kinds_host;
mod terrain_host;

use gbuffer_host::common;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{pass_kind, terrain_flags, texture_format};
use render_abi::{CascadeView, Material, Pass, Terrain as TerrainRow};
use render_core::passes::kinds::BuiltIn;
use render_core::terrain::layout::*;
use render_core::terrain::plan::{ortho_texel, ShadowRun, SHADOW_PATCHES_MOST};
use render_core::terrain::select::{self, Node};
use render_core::terrain::{grid, names};
use render_device::{IndexFormat, TextureViewDimension};
use render_null::DrawLog;
use render_shader::geometry::bind;
use terrain_host::{draws, drawn, patch, terrain, written, Patch, World, LAYERS, SHAPE};

const LIVE: u16 = terrain_flags::LIVE | terrain_flags::CASTS | terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL;
const MAPS: [&str; 3] = [CASCADE, SPOT, POINT];

/// Five patches of the finest level: three unstitched, two stitched along -x and -z.
fn list() -> Vec<Patch> {
    vec![patch(0, 0, 0), patch(1, 0, 5), patch(2, 0, 0), patch(1, 1, 5), patch(3, 3, 0)]
}

fn start(patches: Vec<Patch>) -> (World, BuiltIn) {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, patches);
    world.warm(&mut kinds);
    (world, kinds)
}

fn indices() -> grid::Indices {
    let mut indices = grid::Indices::default();
    assert!(indices.reserve());
    indices.build();
    indices
}

/// The frame's records as the device was given them in the frame `log` is of: the buffer bound at the kind's data
/// binding of a terrain draw, put together from the frame's writes.
fn records(world: &mut World, log: &DrawLog) -> Vec<u32> {
    let writes = world.scene.device.take_writes();
    let draw = MAPS
        .iter()
        .chain(&[GEOMETRY])
        .find_map(|label| draws(world, log, label).first().copied())
        .expect("a terrain draw");
    written(&writes, world.buffer(&draw.bind_groups, 2, 8))
}

fn f32s(words: &[u32]) -> Vec<f32> {
    words.iter().map(|&word| f32::from_bits(word)).collect()
}

/// Patch record `at` of the frame's `words`.
fn patch_record(words: &[u32], at: u32) -> &[u32] {
    let first = words[TERRAIN_FRAME_PATCHES_AT] as usize + at as usize * TERRAIN_PATCH_WORDS;
    &words[first..first + TERRAIN_PATCH_WORDS]
}

#[test]
fn a_view_draws_the_patch_list_in_one_draw_a_stitch_mask_with_the_maps_bound() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, list());
    world.warm(&mut kinds);
    let warm_writes = world.scene.device.take_writes();
    let log = world.next(&mut kinds);
    let runs = indices();
    let mut seen = None;
    for label in [GEOMETRY, COLOUR] {
        let found = draws(&world, &log, label);
        assert_eq!(found.len(), 2, "{label}: one draw a stitch mask in use");
        // mask 0's three patches, then mask 5's two: the list sorted by mask, each run's instances its records
        for (draw, (mask, first, count)) in found.iter().zip([(0usize, 0u32, 3u32), (5, 3, 2)]) {
            assert_eq!((draw.first, draw.count), runs.run(mask), "{label}: mask {mask}'s run of the grid");
            assert_eq!(draw.index_format, Some(IndexFormat::Uint16), "{label}");
            assert_eq!(draw.base_vertex, 0, "{label}");
            assert_eq!((draw.first_instance, draw.instance_count), (first, count), "{label}: mask {mask}");
            assert!(draw.indirect.is_none(), "{label}");
            // the five maps, where the chunks declare them
            let height = world.view(&draw.bind_groups, bind::own_texture(TERRAIN_SLOT_HEIGHT as u32));
            assert_eq!(world.size_of(height), [SHAPE.samples, SHAPE.samples, 1], "{label}: the height map");
            let splat = world.view(&draw.bind_groups, bind::own_texture(TERRAIN_SLOT_SPLAT as u32));
            assert_eq!(world.size_of(splat), [64, 64, 1], "{label}: the first splat map");
            // the second is not named: the white fallback, which the record's flags say is not read
            let none = world.view(&draw.bind_groups, bind::own_texture(TERRAIN_SLOT_SPLAT as u32 + 1));
            assert_eq!(world.size_of(none)[2], 1, "{label}");
            assert_ne!(world.size_of(none), [64, 64, 1], "{label}");
            for slot in bind::DRAW_TEXTURE_SLOTS {
                let view = world.view(&draw.bind_groups, bind::own_texture(slot));
                assert_eq!(world.size_of(view), [4, 4, u32::from(LAYERS)], "{label}: slot {slot}'s layers");
                let shown = world.scene.device.inner.view(view).expect("a live view");
                assert_eq!(shown.dimension, TextureViewDimension::D2Array, "{label}: slot {slot}");
            }
            // the grid's buffers and the frame's records
            let frame = world.buffer(&draw.bind_groups, 2, 8);
            let at = seen.get_or_insert((draw.vertex_buffers[0], draw.index_buffer, frame));
            assert_eq!(*at, (draw.vertex_buffers[0], draw.index_buffer, frame), "{label}: every draw reads the same");
            let stride = world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides[0];
            assert_eq!(stride as usize, grid::VERTEX_FLOATS * 4, "{label}: position and normal");
        }
    }
    let (vertices, index, frame) = seen.expect("draws");
    // the grid was uploaded once, when its buffers were made, and not again
    let mut expected = vec![0f32; grid::VERTEX_COUNT as usize * grid::VERTEX_FLOATS];
    grid::vertices(&mut expected);
    let uploads = |buffer| warm_writes.iter().filter(|(id, _, _)| *id == buffer).count();
    assert_eq!((uploads(vertices), uploads(index)), (1, 1));
    assert_eq!(f32s(&written(&warm_writes, vertices)), expected);
    let words: Vec<u16> = warm_writes
        .iter()
        .filter(|(id, _, _)| *id == index)
        .flat_map(|(_, _, bytes)| bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])))
        .collect();
    assert_eq!(words, runs.words());
    let writes = world.scene.device.take_writes();
    let again = |buffer| writes.iter().filter(|(id, _, _)| *id == buffer).count();
    assert_eq!((again(vertices), again(index), again(frame)), (0, 0, 1), "a steady frame uploads its records alone");

    // the frame's records: the header, the terrain, the patches by mask
    let words = written(&writes, frame);
    let t = TERRAIN_FRAME_WORDS;
    assert_eq!(words[TERRAIN_FRAME_PATCHES_AT] as usize, t + TERRAIN_RECORD_WORDS, "one terrain's record");
    assert_eq!(f32s(&words[t + TERRAIN_ORIGIN..t + TERRAIN_ORIGIN + 3]), SHAPE.origin);
    assert_eq!(words[t + TERRAIN_FLAGS], TERRAIN_HAS_ALBEDO | TERRAIN_HAS_NORMAL | TERRAIN_SPLAT_0);
    assert_eq!(f32s(&words[t + TERRAIN_SIZE..t + TERRAIN_SIZE + 2]), SHAPE.size);
    assert_eq!(f32::from_bits(words[t + TERRAIN_HEIGHT]), SHAPE.height);
    assert_eq!(words[t + TERRAIN_SAMPLES], SHAPE.samples);
    assert_eq!(words[t + TERRAIN_LAYER_COUNT], u32::from(LAYERS));
    assert_eq!(f32::from_bits(words[t + TERRAIN_TRIPLANAR]), 0.7);
    let material = common::row(world.material);
    let geometry_flags: u8 =
        common::read(&mut world.scene.host.core, Material::DESC.id, Material::geometry_flags.index(), material);
    assert_eq!(words[t + TERRAIN_GEOMETRY_FLAGS], u32::from(geometry_flags));
    // the second layer: its tint and its tiling
    let layer = t + TERRAIN_LAYERS + TERRAIN_LAYER_WORDS;
    assert_eq!(f32s(&words[layer..layer + 4]), [0.3, 0.5, 0.3, 5.0]);
    let sorted = [list()[0], list()[2], list()[4], list()[1], list()[3]];
    for (at, p) in sorted.iter().enumerate() {
        let record = patch_record(&words, at as u32);
        let local = [p.origin[0] - SHAPE.origin[0], p.origin[1] - SHAPE.origin[2]];
        assert_eq!(f32s(&record[TERRAIN_PATCH_ORIGIN..TERRAIN_PATCH_ORIGIN + 2]), local, "patch {at}");
        assert_eq!(f32s(&record[TERRAIN_PATCH_SPAN..TERRAIN_PATCH_SPAN + 2]), [32.0, 32.0], "patch {at}");
        assert_eq!(f32::from_bits(record[TERRAIN_PATCH_SKIRT]), 1.5, "patch {at}");
        assert_eq!(record[TERRAIN_PATCH_TERRAIN] as usize, t, "patch {at}");
    }
    assert_eq!(terrain(&kinds).plan().drawn(), (5, 1), "five patches of one terrain");
    assert_eq!(terrain(&kinds).plan().left_out, Default::default());
    // a steady frame makes no buffer of the terrain's anew
    for name in [names::FRAME, names::VERTICES, names::INDICES, names::INSTANCE, names::WORLDS] {
        assert!(!log.made.iter().any(|made| made.label.contains(name)), "{name} was made again");
    }
}

/// The shadow rows of the frame just planned: each pass row that is a shadow map's, with its planes and its texel.
fn shadow_rows(world: &mut World) -> Vec<(u32, Vec<[f32; 4]>, f32)> {
    let core = &mut world.scene.host.core;
    let rows = u32::from(core.frame.settings.pass_count);
    let mut out = Vec::new();
    for row in 0..rows as usize {
        let kind: u8 = common::read(core, Pass::DESC.id, Pass::kind.index(), row);
        if ![pass_kind::CASCADE, pass_kind::LOCAL_SPOT, pass_kind::LOCAL_POINT_FACE].contains(&kind) {
            continue;
        }
        let view = usize::from(common::read::<u16>(core, Pass::DESC.id, Pass::view.index(), row));
        let table = CascadeView::DESC.id;
        let floats: [f32; 64] = common::read(core, table, CascadeView::planes.index(), view);
        let count = usize::from(common::read::<u8>(core, table, CascadeView::plane_count.index(), view));
        let planes = floats.chunks_exact(4).take(count).map(|p| [p[0], p[1], p[2], p[3]]).collect();
        let texel = if kind == pass_kind::CASCADE {
            let matrix: [f32; 16] = common::read(core, table, CascadeView::view_projection.index(), view);
            ortho_texel(&matrix, common::read(core, table, CascadeView::map_size.index(), view))
        } else {
            0.0
        };
        out.push((row as u32, planes, texel));
    }
    out
}

/// The shadow runs of the frame and each run's patch records, as the device was given them.
fn shadow_patches(world: &mut World, kinds: &BuiltIn, log: &DrawLog) -> Vec<(ShadowRun, Vec<Vec<u32>>)> {
    let words = records(world, log);
    let runs = terrain(kinds).plan().shadows().to_vec();
    runs.into_iter()
        .map(|run| {
            let patches = (run.run.first..run.run.first + run.run.count).map(|at| patch_record(&words, at).to_vec());
            (run, patches.collect())
        })
        .collect()
}

#[test]
fn a_shadow_map_draws_the_patches_its_own_planes_meet_at_the_level_of_its_texel() {
    let (mut world, mut kinds) = start(list());
    assert_eq!(MAPS.map(|label| drawn(&world.next(&mut kinds), label)), [0; 3], "a still scene keeps its maps");
    // the terrain's row written again: every map over it is drawn again, the terrain in it
    world.begin();
    world.flags(LIVE);
    let log = world.finish(&mut kinds);
    let rows = shadow_rows(&mut world);
    let found = shadow_patches(&mut world, &kinds, &log);
    assert!(!found.is_empty());
    let bare = indices().run(grid::RUN_BARE);
    let mut cascades = 0;
    for (run, patches) in &found {
        let (_, planes, texel) = rows.iter().find(|(row, _, _)| *row == run.pass).expect("the run's row is a shadow map's");
        // the level is the map's: by its texel, and the same whatever the camera's list holds
        let level = select::choose(&SHAPE, *texel, planes, SHADOW_PATCHES_MOST).expect("a level");
        assert_eq!(run.level, level, "row {}", run.pass);
        cascades += usize::from(*texel > 0.0);
        // a cascade's texel here is centimetres, and a local map takes the finest: the quadtree's deepest level,
        // a metre a vertex, is none too fine
        let finest = SHAPE.depth().expect("a quadtree");
        assert!(*texel < SHAPE.spacing(finest), "row {}: texel {texel}", run.pass);
        assert_eq!((level, finest), (2, 2));
        // every patch of that level the planes meet, in the walk's order, unstitched and with no skirt
        let mut nodes: Vec<Node> = Vec::new();
        select::walk(&SHAPE, level, planes, &mut |node| nodes.push(node));
        assert_eq!(patches.len(), nodes.len(), "row {}", run.pass);
        assert_ne!(nodes.len(), 0);
        for (record, node) in patches.iter().zip(&nodes) {
            let (origin, span) = node.place(&SHAPE);
            assert_eq!(f32s(&record[TERRAIN_PATCH_ORIGIN..TERRAIN_PATCH_ORIGIN + 2]), origin);
            assert_eq!(f32s(&record[TERRAIN_PATCH_SPAN..TERRAIN_PATCH_SPAN + 2]), span);
            assert_eq!(record[TERRAIN_PATCH_SKIRT], 0);
            assert_eq!(record[TERRAIN_PATCH_TERRAIN] as usize, TERRAIN_FRAME_WORDS);
        }
    }
    assert_eq!(cascades, 2, "both cascades reach the terrain");
    // the device's draws are those runs: the bare grid, the run's records as instances, the height map bound
    let mut device: Vec<(u32, u32)> = Vec::new();
    for label in MAPS {
        let casters = draws(&world, &log, label);
        assert!(!casters.is_empty(), "{label}: the terrain casts");
        for draw in casters {
            assert_eq!((draw.first, draw.count), bare, "{label}: the grid without stitches or skirts");
            assert_eq!(draw.index_format, Some(IndexFormat::Uint16), "{label}");
            let height = world.view(&draw.bind_groups, bind::own_texture(TERRAIN_SLOT_HEIGHT as u32));
            assert_eq!(world.size_of(height), [SHAPE.samples, SHAPE.samples, 1], "{label}: the height map");
            device.push((draw.first_instance, draw.instance_count));
        }
    }
    let mut planned: Vec<(u32, u32)> = found.iter().map(|(run, _)| (run.run.first, run.run.count)).collect();
    device.sort_unstable();
    planned.sort_unstable();
    assert_eq!(device, planned);
    // the camera's patches come first in the records, the shadow rows' after
    assert!(planned.iter().all(|&(first, _)| first >= list().len() as u32));
}

#[test]
fn a_kept_map_stays_kept_and_true_when_the_cameras_list_changes() {
    let (mut world, mut kinds) = start(list());
    world.begin();
    world.flags(LIVE);
    let log = world.finish(&mut kinds);
    let before = shadow_patches(&mut world, &kinds, &log);
    // the camera turns: another list (one coarse patch), then none at all
    for patches in [vec![Patch { origin: [-64.0, -64.0], span: 128.0, skirt: 4.0, level: 2, stitch: 0 }], Vec::new()] {
        world.patches = patches;
        for _ in 0..3 {
            let log = world.next(&mut kinds);
            assert_eq!(MAPS.map(|label| drawn(&log, label)), [0; 3], "the camera's list is nothing to a shadow map");
        }
        // and a map drawn again under that list holds the patches it held under the first
        world.begin();
        world.flags(LIVE);
        let log = world.finish(&mut kinds);
        let after = shadow_patches(&mut world, &kinds, &log);
        let patches = |found: &[(ShadowRun, Vec<Vec<u32>>)]| -> Vec<(u32, u32, Vec<Vec<u32>>)> {
            found.iter().map(|(run, records)| (run.pass, run.level, records.clone())).collect()
        };
        assert_eq!(patches(&after), patches(&before));
        assert!(!after.is_empty());
    }
}

#[test]
fn a_map_is_drawn_again_when_a_terrain_comes_is_written_or_goes_and_kept_after() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, list());
    // a terrain whose maps are on their way: its row is there, not live
    world.flags(0);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);
    assert_eq!(MAPS.map(|label| drawn(&log, label)), [0; 3]);
    assert!(draws(&world, &log, GEOMETRY).is_empty());

    let casts = |world: &World, log: &DrawLog| MAPS.map(|label| draws(world, log, label).len());
    let kept = |world: &mut World, kinds: &mut BuiltIn| {
        for _ in 0..3 {
            let log = world.next(kinds);
            assert_eq!(MAPS.map(|label| drawn(&log, label)), [0; 3], "kept once drawn whole");
            assert_eq!(draws(world, &log, GEOMETRY).len(), 2, "and the views go on drawing it");
        }
    };
    // it comes: every map over it is drawn again in that frame, the terrain in it
    world.begin();
    world.flags(LIVE);
    let log = world.finish(&mut kinds);
    assert!(MAPS.iter().all(|label| drawn(&log, label) != 0));
    // A caster's pipeline is made in the frame it is first asked for, so the terrain is skipped in that frame's
    // maps; a map drawn with a caster skipped is drawn again (R137), until the terrain was in it once.
    let mut cast = casts(&world, &log).map(|count| count != 0);
    for _ in 0..4 {
        let log = world.next(&mut kinds);
        for (map, (cast, count)) in cast.iter_mut().zip(casts(&world, &log)).enumerate() {
            // a map that held the terrain once is not drawn again
            assert!(!(*cast && drawn(&log, MAPS[map]) != 0), "{} was drawn again", MAPS[map]);
            *cast |= count != 0;
        }
    }
    assert_eq!(cast, [true; 3], "the terrain was drawn into every map");
    kept(&mut world, &mut kinds);

    // its heights are written again (the host half writes the row): drawn again once, the terrain in it
    world.begin();
    world.flags(LIVE);
    let log = world.finish(&mut kinds);
    assert!(casts(&world, &log).iter().all(|&count| count != 0), "{:?}", casts(&world, &log));
    kept(&mut world, &mut kinds);

    // it stops casting: drawn again once without it
    world.begin();
    world.flags(LIVE & !terrain_flags::CASTS);
    let log = world.finish(&mut kinds);
    assert!(MAPS.iter().all(|label| drawn(&log, label) != 0));
    assert_eq!(casts(&world, &log), [0; 3]);
    kept(&mut world, &mut kinds);

    // it goes: the views stop drawing it, and no map is drawn for a terrain that cast nothing
    world.begin();
    world.flags(0);
    let log = world.finish(&mut kinds);
    assert!(draws(&world, &log, GEOMETRY).is_empty());
    assert_eq!(MAPS.map(|label| drawn(&log, label)), [0; 3]);
}

#[test]
fn a_terrain_whose_maps_no_material_binds_is_left_out_counted_and_comes_when_they_are_bound() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, list());
    // the terrain names a height map its material row does not
    let maps = world.maps;
    let other = terrain_host::texture(&mut world.scene, [SHAPE.samples, SHAPE.samples, 1], texture_format::RGBA8);
    world.put(TerrainRow::height.index(), other);
    world.warm(&mut kinds);
    let errors = |world: &mut World| common::diagnostics(&mut world.scene.host.core).errors_reported;
    let said = errors(&mut world);
    // one error more than the same scene with its maps bound reports
    let (mut whole, _) = start(list());
    assert_eq!(said, errors(&mut whole) + 1, "the terrain left out is said");
    let log = world.next(&mut kinds);
    assert!(draws(&world, &log, GEOMETRY).is_empty());
    assert_eq!(terrain(&kinds).plan().left_out.maps, 1);
    // every patch of the list names a terrain that is not drawn
    assert_eq!(terrain(&kinds).plan().left_out.patches, 0, "no terrain drawn: the list is not read");
    assert_eq!(errors(&mut world), said, "said once, not every frame");
    assert_eq!(MAPS.map(|label| drawn(&log, label)), [0; 3]);

    // the material row is written with the terrain's map, the terrain's row is not: it comes all the same
    world.begin();
    let row = common::row(world.material);
    let mut own = [0u32; 8];
    own[TERRAIN_SLOT_HEIGHT - 4] = other;
    own[TERRAIN_SLOT_SPLAT - 4] = maps.splat[0];
    world.scene.material_own(row, [0; 4], own, 0, [0; 2]);
    let log = world.finish(&mut kinds);
    assert!(MAPS.iter().all(|label| drawn(&log, label) != 0), "the maps over it are drawn again");
    assert_eq!(terrain(&kinds).plan().left_out.maps, 0);
    let mut views = draws(&world, &log, GEOMETRY).len();
    for _ in 0..3 {
        let log = world.next(&mut kinds);
        views = views.max(draws(&world, &log, GEOMETRY).len());
    }
    assert_eq!(views, 2);
}

#[test]
fn patches_that_name_no_drawn_terrain_and_a_shape_with_no_quadtree_are_counted() {
    let mut patches = list();
    patches.push(Patch { stitch: 16, ..patch(2, 2, 0) });
    let (mut world, mut kinds) = start(patches);
    let log = world.next(&mut kinds);
    assert_eq!(draws(&world, &log, GEOMETRY).iter().map(|draw| draw.instance_count).sum::<u32>(), 5);
    assert_eq!(terrain(&kinds).plan().left_out.patches, 1, "a stitch mask past 15");
    // 130 samples a side is no power of two of patches
    world.begin();
    world.put(TerrainRow::size.index(), [SHAPE.size[0], SHAPE.size[1], SHAPE.height, 130.0]);
    let log = world.finish(&mut kinds);
    assert!(draws(&world, &log, GEOMETRY).is_empty());
    assert_eq!(terrain(&kinds).plan().left_out.terrains, 1);
    assert_eq!(MAPS.map(|label| draws(&world, &log, label).len()), [0; 3]);
}
