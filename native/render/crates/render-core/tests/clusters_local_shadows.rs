//! The cluster meshes' shadows in the maps of spot and point lights (task K49), in the core frame on the null device:
//! each spot map's and each face's drawing row is a shadow view of the clusters' kernels, culled before the local
//! maps' passes and drawn a shadow bin a view, with the plain mesh out of its list; a kept map is drawn again when what
//! the clusters drew into it changed, and not for a camera that moves; and a map past the views a frame has keeps the
//! plain mesh. What the kernels answer for such a view is `clusters_local_cut.rs`'s.

mod clusters_frame_host;
mod clusters_host;
mod clusters_shadow_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::{World, WARM};
use clusters_shadow_host::*;
use gbuffer_host::common;
use kinds_host::{POINT, SPOT};
use render_abi::tables::{pass_flags, pass_kind};
use render_abi::{CascadeView, View};
use render_core::clusters::layout::*;
use render_core::clusters::plan;
use render_core::clusters::shadow::{self, flag_local_rows, Again, Map, Materials, Room, Row, Shadows, Slot};
use render_core::clusters::store_of;
use render_core::clusters::twin;
use render_core::passes::kinds::BuiltIn;

/// The point light's faces with a caster in them: all but the one that looks up, over everything the scene has.
const FACES: [u16; 5] = [0, 1, 3, 4, 5];
const POINT_FACES: usize = FACES.len();

/// The frame's shadow views that are a local light's.
fn local_views(kinds: &BuiltIn) -> Vec<Slot> {
    early(kinds).plan().shadows.views().iter().filter(|slot| slot.local()).copied().collect()
}

/// The frame begun, or the next: its shadow views, those of them a local light's, and the bins drawn in local maps.
fn seen(world: &mut World, kinds: &mut BuiltIn, begun: bool) -> [usize; 3] {
    let (log, _) = run(world, kinds, begun);
    let bins = draws(&log, SPOT, true).len() + draws(&log, POINT, true).len();
    [early(kinds).plan().shadows.views().len(), local_views(kinds).len(), bins]
}

/// Frames until no shadow view is left: every map holds its clusters and is kept.
fn at_rest(world: &mut World, kinds: &mut BuiltIn) {
    for _ in 0..WARM + 12 {
        seen(world, kinds, false);
    }
    assert_eq!(seen(world, kinds, false), [0; 3], "the maps are never kept");
}

#[test]
fn each_spot_map_and_each_face_is_a_view_of_its_own_and_draws_the_clusters_bins_in_place_of_the_plain_mesh() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    let (log, writes) = (0..WARM + 4)
        .map(|frame| run(&mut world, &mut kinds, frame == 0))
        .find(|(log, _)| !computes(log, SHADOW_BIN).is_empty())
        .expect("the shadow kernels never ran");
    let views = early(&kinds).plan().shadows.views().to_vec();
    let local: Vec<(usize, Slot)> = views.iter().copied().enumerate().filter(|(_, slot)| slot.local()).collect();
    let spots = local.iter().filter(|(_, slot)| matches!(slot.map, Map::Spot(_))).count();
    let mut faces: Vec<u16> =
        local.iter().filter_map(|(_, slot)| if let Map::Point(layer) = slot.map { Some(layer) } else { None }).collect();
    faces.sort_unstable();
    assert_eq!((spots, faces.as_slice()), (1, FACES.as_slice()), "a view a map and a face");
    assert_eq!((draws(&log, SPOT, true).len(), draws(&log, POINT, true).len()), (1, POINT_FACES), "a bin a view");

    let walk = computes(&log, SHADOW_WALK)[0];
    assert_eq!(walk.dispatches.len(), views.len(), "one pass, a dispatch a view (R112)");
    let blocks = bound(&world, walk, 0);
    let (spot, point) = ([0.0f32, 10.0, 0.0], [0.0f32, 3.0, 0.0]);
    let bias = world.scene.host.settings.lod_bias as f32;
    let mut clips = Vec::new();
    for &(n, slot) in &local {
        let block = written(&writes, blocks, n as u64 * VIEW_STRIDE);
        let float = |at: usize| f32::from_bits(block[at]);
        assert_eq!(block[VIEW_FLAGS], VIEW_LOCAL, "a perspective, with no rule for small casters");
        assert_eq!((block[VIEW_BIN_SET], block[VIEW_PLANE_COUNT]), (BIN_SET_SHADOW, 6));
        assert_eq!((block[VIEW_MIN_SIZE], block[VIEW_TEXEL]), (0, 0), "every size, every proxy");
        let light = if matches!(slot.map, Map::Spot(_)) { spot } else { point };
        assert_eq!([float(VIEW_EYE), float(VIEW_EYE + 1), float(VIEW_EYE + 2)], light);
        assert!(float(VIEW_NEAR) > 0.0);
        assert_eq!(float(VIEW_PIXEL_ERROR), shadow::texel_error(bias));
        let clip: [f32; 16] = core::array::from_fn(|k| float(VIEW_CLIP + k));
        // the map's axis is the matrix's w row, a unit vector: a depth in metres
        let axis = [clip[3], clip[7], clip[11]];
        assert!((axis.iter().map(|v| v * v).sum::<f32>() - 1.0).abs() < 1e-5, "{axis:?}");
        if matches!(slot.map, Map::Point(_)) {
            // a right angle a face, whatever its map's size: the corner's angle is a cube's
            assert!((float(VIEW_CORNER) - 1.0 / 3.0f32.sqrt()).abs() < 1e-3, "{}", float(VIEW_CORNER));
        } else {
            assert!(float(VIEW_CORNER) < 1.0 && float(VIEW_CORNER) > 0.5);
        }
        assert_eq!(block[VIEW_INDEX], (plan::VIEWS_MOST + n) as u32);
        clips.push(block[VIEW_CLIP..VIEW_CLIP + 16].to_vec());
    }
    clips.sort();
    clips.dedup();
    assert_eq!(clips.len(), local.len(), "each face is cut by its own matrix");
}

/// Moves every camera of the scene a metre along x in the frame begun.
fn move_camera(world: &mut World, step: u32) {
    let column = View::view_matrix.index();
    // SAFETY: `cell` checked the row; the column's rows are matrices.
    unsafe {
        let cell = common::cell::<[f32; 16]>(&mut world.scene.host.core, View::DESC.id, column, 0);
        let mut view = cell.read();
        view[12] -= step as f32;
        cell.write(view);
    }
}

#[test]
fn a_kept_map_is_drawn_again_for_a_caster_that_moves_near_it_and_not_for_a_camera() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    run(&mut world, &mut kinds, true);
    at_rest(&mut world, &mut kinds);
    for step in 1..=8 {
        world.begin();
        move_camera(&mut world, step);
        let [_, local, bins] = seen(&mut world, &mut kinds, true);
        assert_eq!([local, bins], [0, 0], "a camera's step {step} draws a local map again");
    }
    // the instance moves: its maps are drawn again, with its clusters
    let mut drew = [0; 2];
    for step in 1..=4 {
        world.begin();
        move_instance(&mut world, step);
        let [_, local, bins] = seen(&mut world, &mut kinds, true);
        drew = [drew[0] + local, drew[1] + bins];
    }
    assert!(drew[0] > 0 && drew[1] > 0, "{drew:?}");
}

#[test]
fn a_change_of_the_tiers_bias_draws_every_map_the_clusters_are_in_again() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    run(&mut world, &mut kinds, true);
    at_rest(&mut world, &mut kinds);
    world.scene.host.settings.lod_bias = 0.6;
    let mut views = [0; 3];
    let mut errors = Vec::new();
    for _ in 0..4 {
        let (log, writes) = run(&mut world, &mut kinds, false);
        let shadows = early(&kinds).plan().shadows.views();
        for (n, slot) in shadows.iter().enumerate() {
            match slot.map {
                Map::Cascade(_) => views[0] += 1,
                Map::Spot(_) => views[1] += 1,
                Map::Point(_) => views[2] += 1,
            }
            let blocks = bound(&world, computes(&log, SHADOW_WALK)[0], 0);
            errors.push(f32::from_bits(written(&writes, blocks, n as u64 * VIEW_STRIDE)[VIEW_PIXEL_ERROR]));
        }
    }
    // each once: the two cascades, the spot light's map, the faces
    assert_eq!(views, [2, 1, POINT_FACES]);
    // 1.67 texels where the bias is 0.6
    assert!(errors.iter().all(|&error| error == 1.0 / 0.6f32), "{errors:?}");
}

#[test]
fn the_errors_texels_by_tier() {
    // `TIER_BUDGETS.lodBias` (graphics.ts), Low to Ultra; and what no host writes
    let texels = [0.6f32, 0.8, 1.0, 1.5, 0.0, f32::NAN].map(shadow::texel_error);
    assert_eq!(texels, [1.0 / 0.6, 1.25, 1.0, 1.0 / 1.5, 1.0, 1.0]);
}

#[test]
fn the_local_rows_flagged_are_the_first_views_there_are_with_a_layer_of_their_array() {
    // cascades, a spot map, a point light's faces, a slab's clear: only a local map's drawing row is flagged
    let kinds = [pass_kind::CASCADE, pass_kind::LOCAL_SPOT, pass_kind::LOCAL_POINT_FACE, pass_kind::GEOMETRY];
    let mut flags = [pass_flags::CLUSTERS, 0, 0, 0];
    flag_local_rows(&kinds, &[0, 1, 2, 0], &[0, 0, 5, 0], 3, &mut flags);
    assert_eq!(flags, [pass_flags::CLUSTERS, pass_flags::CLUSTERS, pass_flags::CLUSTERS, 0]);
    // a row whose view was not written, and one past its array's layers: the plain mesh stays
    let mut flags = [0; 3];
    let kinds = [pass_kind::LOCAL_POINT_FACE; 3];
    flag_local_rows(&kinds, &[0, 9, 1], &[shadow::LOCAL_LAYERS_MOST as u16, 0, 0], 3, &mut flags);
    assert_eq!(flags, [0, 0, pass_flags::CLUSTERS]);
    // more maps than a frame has views for
    let rows = LOCAL_VIEWS_MOST + 5;
    let (kinds, views) = (vec![pass_kind::LOCAL_SPOT; rows], (0..rows as u16).collect::<Vec<_>>());
    let mut flags = vec![0; rows];
    flag_local_rows(&kinds, &views, &views, rows as u32, &mut flags);
    assert!(flags[..LOCAL_VIEWS_MOST].iter().all(|&flags| flags == pass_flags::CLUSTERS));
    assert_eq!(flags[LOCAL_VIEWS_MOST..], [0; 5]);
}

/// The counters of a row that drew clusters in place of `wanted` groups the pool had not.
fn counters(wanted: u32) -> [u32; COUNTERS_WORDS] {
    let mut counters = [0; COUNTERS_WORDS];
    (counters[COUNTER_VISIBLE_CLUSTERS], counters[COUNTER_WANTED]) = (2, wanted);
    counters
}

#[test]
fn a_face_that_waits_for_a_page_is_drawn_again_when_it_comes_and_the_other_faces_are_not() {
    let kinds = &mut BuiltIn::default();
    let world = &mut casting(kinds);
    run(world, kinds, true);
    at_rest(world, kinds);
    // every map waits for a page, by counters played (`clusters_shadows.rs`' K64 has the cascades')
    let counted = world.scene.host.core.graph.buffer("clusters.counted").expect("the counters' buffer").id;
    let mut words = vec![0u32; COUNTED_VIEWS * COUNTERS_WORDS];
    for view in plan::VIEWS_MOST..COUNTED_VIEWS {
        words[view * COUNTERS_WORDS..][..COUNTERS_WORDS].copy_from_slice(&counters(1));
    }
    world.scene.device.kernels_wrote = Some((counted, words.iter().flat_map(|word| word.to_le_bytes()).collect()));
    world.begin();
    move_instance(world, 1);
    seen(world, kinds, true);
    for _ in 0..12 {
        seen(world, kinds, false);
    }
    assert_eq!(seen(world, kinds, false), [0; 3], "a map waits for a page and is not drawn meanwhile");
    store_of(kinds).page(world.model, 1, &clusters_frame_host::page_bytes(1)).expect("the page");
    let drawn: Vec<[usize; 3]> = (0..3).map(|_| seen(world, kinds, false)).collect();
    let locals: usize = drawn.iter().map(|frame| frame[1]).sum();
    // (at rest again beside the maps it stands in: a map waits only when its last draw wanted a page)
    assert!(locals > 0 && locals <= 1 + POINT_FACES, "{drawn:?}");
}

/// What `shadows` says is to be drawn again since it was last asked.
fn told(shadows: &mut Shadows) -> Vec<Again> {
    let mut told = Vec::new();
    shadows.take_again(|again| told.push(again));
    told
}

#[test]
fn a_kept_face_is_told_by_its_light_and_a_place_another_light_takes_forgets_the_one_before() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    (0..WARM + 4)
        .find(|&frame| {
            run(&mut world, &mut kinds, frame == 0);
            local_views(&kinds).len() == 1 + POINT_FACES
        })
        .expect("no frame drew every local map");
    // the frame's rows, found again by shadow views of the test's own
    let mut shadows = Shadows::default();
    assert!(shadows.reserve(&world.scene.host.capacities));
    let none = Materials { flags: &[], surface: &[], texture: &[], shader: &[], features: &[] };
    shadows.begin();
    assert_eq!(shadows.bin_for(&none, 0, false, 1), 0, "a solid caster's bin");
    shadows.find(&world.scene.host.core.frame, 1, 0);
    let slots: Vec<Slot> = shadows.views().iter().filter(|slot| slot.local()).copied().collect();
    let face = *slots.iter().find(|slot| slot.map == Map::Point(4)).expect("the fifth face");
    let spot = *slots.iter().find(|slot| matches!(slot.map, Map::Spot(_))).expect("the spot light's");
    assert_ne!(face.light, spot.light);
    // a map or a face starts with half a cascade's rooms
    let first = Room { clusters: shadow::ROOM_FIRST_CLUSTERS / 2, visible: shadow::ROOM_FIRST_VISIBLE / 2 };
    assert_eq!([face.room, spot.room], [first; 2]);

    // drawn while a page was on its way, which came since: that face of that light, once, and nothing else
    told(&mut shadows);
    shadows.answer(face.row(), first, 1, 2, &counters(1));
    assert_eq!(told(&mut shadows), [Again::Face { light: face.light, face: 4 }]);
    shadows.answer(spot.row(), first, 1, 2, &counters(1));
    assert_eq!(told(&mut shadows), [Again::Face { light: spot.light, face: 0 }]);
    assert_eq!(told(&mut shadows), [], "told once");
    // a device that says nothing of it: drawn again too
    shadows.unheard(face.row(), 1, 1);
    assert_eq!(told(&mut shadows), [Again::Face { light: face.light, face: 4 }]);
    // an answer about a light that has the place no more says nothing
    let gone = Row { light: face.light + 7, ..face.row() };
    shadows.answer(gone, first, 1, 2, &counters(1));
    shadows.unheard(gone, 1, 2);
    assert_eq!(told(&mut shadows), []);

    // the place learns what its map needs, and starts anew when another light's map takes it
    let mut many = counters(1);
    many[COUNTER_TESTED_CLUSTERS] = 40_000;
    shadows.answer(face.row(), first, 2, 2, &many);
    assert_eq!(shadows.room_of(face.row()).clusters, 65_536);
    let column = CascadeView::light.index();
    // SAFETY: `cell` checked the row; the column's rows are `u32`.
    unsafe {
        common::cell::<u32>(&mut world.scene.host.core, CascadeView::DESC.id, column, face.view as usize).write(gone.light)
    };
    shadows.find(&world.scene.host.core.frame, 1, 0);
    assert_eq!(shadows.room_of(gone), first);
    shadows.store_at(3);
    assert_eq!(told(&mut shadows), [], "the light that went waits for no page");
}

#[test]
fn a_proxy_casts_by_its_clusters_into_the_cascades_whose_texel_reaches_its_own_and_every_local_map() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    let (log, writes) = (0..WARM + 4)
        .map(|frame| run(&mut world, &mut kinds, frame == 0))
        .find(|(log, _)| computes(log, SHADOW_WALK).iter().any(|walk| walk.dispatches.len() == 2 + 1 + POINT_FACES))
        .expect("no frame drew every map");
    let walk = computes(&log, SHADOW_WALK)[0];
    let blocks = bound(&world, walk, 0);
    let mut instance: [u32; INSTANCE_WORDS] =
        written(&writes, bound(&world, walk, 1), 0)[..INSTANCE_WORDS].try_into().expect("an instance");
    let views: Vec<(Slot, Vec<u32>)> = early(&kinds).plan().shadows.views().iter().enumerate()
        .map(|(n, slot)| (*slot, written(&writes, blocks, n as u64 * VIEW_STRIDE)))
        .collect();
    let mut texels: Vec<f32> = views.iter().filter(|(slot, _)| !slot.local())
        .map(|(_, block)| f32::from_bits(block[VIEW_TEXEL])).collect();
    texels.sort_by(f32::total_cmp);
    assert!(texels[0] > 0.0 && texels[0] < texels[1], "the near cascade's texel is the smaller: {texels:?}");
    // a texel between the cascades': the plain proxies' rule (`casters_proxy_texel.rs`)
    instance[INSTANCE_CASTER_TEXEL] = ((texels[0] + texels[1]) * 0.5).to_bits();
    for (slot, block) in &views {
        let takes = twin::takes(block, instance[INSTANCE_FLAGS], f32::from_bits(instance[INSTANCE_CASTER_TEXEL]));
        assert_eq!(takes, slot.local() || f32::from_bits(block[VIEW_TEXEL]) == texels[1], "{slot:?}");
    }
}
