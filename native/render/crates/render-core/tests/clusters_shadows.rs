//! The cluster meshes' shadows in the core frame on the null device (task D8b4; rulings R133, R137 and R141),
//! through the engine's own table of kinds: a cascade's draw rows are shadow views of the clusters' kernels, culled
//! before the shadow passes and drawn a shadow bin a view; a layer is kept only once its clusters were culled into
//! it; still and moving casters are apart; and what a kept layer must hear of its rows' counters.
//!
//! The null device runs no kernel: what a kernel answers for a shadow view is `clusters_twin.rs`'s (the vectors at
//! its end), and the counters a GPU reads back are zeros here, so the rule that takes them
//! (`clusters::shadow::Shadows::answer`) is driven with counters of the test's own.

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::{page_bytes, World, WARM};
use clusters_host::{Model, PAGES};
use gbuffer_host::common;
use kinds_host::{CASCADE, GEOMETRY, POINT, SPOT};
use render_abi::tables::{material_flags, material_surface, pass_which};
use render_abi::{drawable_flags, Capacities, Diagnostics, Drawable, WireRecord};
use render_core::clusters::layout::*;
use render_core::clusters::plan;
use render_core::clusters::shadow::{self, Materials, Room, Shadows};
use render_core::clusters::store::{TABLE_CLUSTERS, TABLE_GROUPS, TABLE_NODES};
use render_core::clusters::store_of;
use render_core::clusters::twin;
use render_core::passes::kinds::BuiltIn;
use render_core::{frame, results, Status};
use render_device::{BindingResource, BufferId};
use render_null::{ComputeRecord, DrawLog, DrawRecord};

const SHADOW_WALK: &str = "clustersShadowWalk/kernel/hierarchy";
const SHADOW_CUT: &str = "clustersShadowCut/kernel/clusters";
const SHADOW_BIN: &str = "clustersShadowBin/kernel/draws";
const WALK: &str = "clustersWalk/kernel/hierarchy";

type Writes = Vec<(BufferId, u64, Vec<u8>)>;

fn computes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a ComputeRecord> {
    log.computes.iter().filter(|pass| pass.label == label).collect()
}

/// The draws of the passes labelled `label`: the indirect ones, or the others.
fn draws<'a>(log: &'a DrawLog, label: &str, indirect: bool) -> Vec<&'a DrawRecord> {
    let all = log.passes.iter().filter(|pass| pass.label == label).flat_map(|pass| pass.draws.iter());
    all.filter(|draw| draw.indirect.is_some() == indirect).collect()
}

/// The frame's device passes in the order they were recorded.
fn order(log: &DrawLog) -> Vec<&str> {
    let mut out = Vec::new();
    let mut computes = log.computes.iter().peekable();
    for (at, pass) in log.passes.iter().enumerate() {
        while let Some(compute) = computes.next_if(|compute| compute.passes <= at) {
            out.push(compute.label.as_str());
        }
        out.push(pass.label.as_str());
    }
    out.extend(computes.map(|compute| compute.label.as_str()));
    out
}

fn first(order: &[&str], label: &str) -> usize {
    order.iter().position(|&name| name == label).unwrap_or_else(|| panic!("no pass {label} in {order:?}"))
}

/// The buffer bound at `binding` of a kernel's group.
fn bound(world: &World, pass: &ComputeRecord, binding: u32) -> BufferId {
    let group = pass.dispatches[0].bind_groups[0];
    let entries = world.scene.device.inner.bind_group(group).expect("a bind group");
    let entry = entries.iter().find(|entry| entry.binding == binding).unwrap_or_else(|| panic!("no binding {binding}"));
    match entry.resource {
        BindingResource::Buffer { buffer, .. } => buffer,
        other => panic!("binding {binding} is {other:?}"),
    }
}

/// The words written at byte `at` of `buffer` in `writes`.
fn written(writes: &Writes, buffer: BufferId, at: u64) -> Vec<u32> {
    let (_, _, bytes) = writes
        .iter()
        .find(|(id, offset, _)| *id == buffer && *offset == at)
        .unwrap_or_else(|| panic!("no write of the buffer at {at}"));
    bytes.chunks_exact(4).map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])).collect()
}

fn early(kinds: &BuiltIn) -> &render_core::passes::kinds::ClustersEarly {
    &kinds.1 .1 .1 .1 .1 .0
}

const CASTER: u16 = drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW;

/// The cluster world, its instance a caster, the frame it was made in still begun.
fn casting(kinds: &mut BuiltIn) -> World {
    let mut world = World::new(kinds);
    world.flags(CASTER);
    world
}

/// The frame begun, or one more: what the device recorded in it and what it wrote.
fn run(world: &mut World, kinds: &mut BuiltIn, begun: bool) -> (DrawLog, Writes) {
    world.scene.device.inner.take_log();
    world.scene.device.take_writes();
    if !begun {
        world.begin();
    }
    assert_eq!(world.end(kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
    (world.scene.device.inner.take_log(), world.scene.device.take_writes())
}

/// Moves the cluster instance `step` hundredths of a metre along x in the frame begun.
fn move_instance(world: &mut World, step: u32) {
    let mut at = [0.0f32; 16];
    at[0] = 1.0;
    at[5] = 1.0;
    at[10] = 1.0;
    at[15] = 1.0;
    at[12] = clusters_frame_host::AT[0] + 0.01 * step as f32;
    at[13] = clusters_frame_host::AT[1];
    at[14] = clusters_frame_host::AT[2];
    let log_rows = world.scene.host.capacities.log_rows;
    common::write(
        &mut world.scene.host.core,
        Drawable::DESC.id,
        Drawable::world.index(),
        world.drawable,
        at,
        common::group("TRANSFORM"),
        log_rows,
    );
}

#[test]
fn a_cascades_rows_are_shadow_views_culled_before_the_shadow_passes_and_drawn_a_bin_a_view() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    // the first frame all three shadow kernels ran in (their pipelines are made over the first frames)
    let (log, writes) = (0..WARM + 4)
        .map(|frame| run(&mut world, &mut kinds, frame == 0))
        .find(|(log, _)| !computes(log, SHADOW_BIN).is_empty())
        .expect("the shadow kernels never ran");
    let views = early(&kinds).plan().shadows.views().to_vec();
    assert_eq!(views.len(), 2, "two cascades, each drawn whole: a view a row");
    assert_eq!(early(&kinds).plan().shadows.bins(), [shadow::Bin::default()], "the solid casters' bin");

    // R133's second need: the frame's records and the three kernels come before the cascades' passes (the cameras'
    // kernels, whose pipelines are made after these, are placed in the moving caster's test)
    let order = order(&log);
    let places = [SHADOW_WALK, SHADOW_CUT, SHADOW_BIN, CASCADE, GEOMETRY].map(|label| first(&order, label));
    assert!(places.is_sorted(), "{order:?}");
    let (walk, cut, bin) = (computes(&log, SHADOW_WALK)[0], computes(&log, SHADOW_CUT)[0], computes(&log, SHADOW_BIN)[0]);
    // one dispatch a view inside one pass (R112); the bins' kernel has two steps a view
    assert_eq!((walk.dispatches.len(), cut.dispatches.len(), bin.dispatches.len()), (2, 2, 4));
    // sized as the cameras' are, from the shadow views' own records after the cameras'
    for (n, dispatch) in cut.dispatches.iter().enumerate() {
        let (_, at) = dispatch.indirect.expect("the cut is sized by the walk");
        assert_eq!(at, ((plan::VIEWS_MOST + n) * 16) as u64, "view {n}");
    }

    // the instance casts, as a still caster, and its surface is in the solid shadow bin
    let instances = written(&writes, bound(&world, walk, 1), 0);
    assert_ne!(instances[INSTANCE_FLAGS] & INSTANCE_CASTS, 0);
    assert_eq!(instances[INSTANCE_FLAGS] & INSTANCE_MOVING, 0);
    let bin_map = written(&writes, bound(&world, cut, 3), 0);
    assert_eq!(bin_map, [0, 0]);

    // each view's block: the cascade's, orthographic, one texel, its own places after the camera's
    let blocks = bound(&world, walk, 0);
    let held = store_of(&mut kinds);
    let shape = Model::two_levels(1);
    let (nodes, groups, clusters) = (held.words(TABLE_NODES).to_vec(), held.words(TABLE_GROUPS).to_vec(), held.words(TABLE_CLUSTERS).to_vec());
    let bins_drawn = draws(&log, CASCADE, true);
    assert_eq!(bins_drawn.len(), views.len(), "one indirect draw a bin a view");
    let mut layers = 0u32;
    for (n, slot) in views.iter().enumerate() {
        let block = written(&writes, blocks, n as u64 * VIEW_STRIDE);
        assert_eq!(block.len(), VIEW_WORDS);
        assert_eq!(block[VIEW_FLAGS], VIEW_ORTHOGRAPHIC | VIEW_SIZE_FIXED, "view {n}");
        assert_eq!(block[VIEW_BIN_SET], BIN_SET_SHADOW);
        // the row's own casters: the layer's still ones (it is kept), or every caster for a layer not kept
        let casters = match slot.which {
            pass_which::STILL => CASTERS_STILL,
            pass_which::MOVING => CASTERS_MOVING,
            _ => CASTERS_ALL,
        };
        assert_eq!(block[VIEW_CASTERS], casters, "view {n}");
        assert_ne!(casters, CASTERS_MOVING, "a caster that stands still is drawn by a row of the kept layer");
        assert_eq!(block[VIEW_PLANE_COUNT], 6, "the box's planes: the layer may be kept");
        assert_eq!(f32::from_bits(block[VIEW_PIXEL_ERROR]), 1.0, "an error of one shadow texel");
        let clip: [f32; 16] = core::array::from_fn(|k| f32::from_bits(block[VIEW_CLIP + k]));
        let texels = shadow::texels_a_metre(&clip, 1024);
        assert!(texels > 0.0);
        assert_eq!(f32::from_bits(block[VIEW_PIXEL_SCALE]), texels, "the layer's texels a metre, on its 1,024 map");
        assert_eq!(block[VIEW_INDEX], (plan::VIEWS_MOST + n) as u32, "counted after the cameras' views");
        assert_eq!(block[VIEW_FIRST_QUEUE], (1 + n as u32) * QUEUES_A_VIEW, "queues after the camera's");
        assert_eq!(block[VIEW_FIRST_BIN], 2 + n as u32, "bins after the camera's two phases'");
        assert_eq!(block[VIEW_BINS], 1);
        assert_eq!(block[VIEW_INSTANCES], 1);
        // R133's fourth need: a row never counted has the first rooms, not a camera view's share
        assert_eq!(slot.room, Room { clusters: shadow::ROOM_FIRST_CLUSTERS, visible: shadow::ROOM_FIRST_VISIBLE });
        assert_eq!(block[VIEW_VISIBLE_CAPACITY], shadow::ROOM_FIRST_VISIBLE);
        assert_eq!(block[VIEW_VISIBLE_FIRST], plan::ROOM_VISIBLE + n as u32 * shadow::ROOM_FIRST_VISIBLE);
        layers |= 1 << slot.layer;

        // what the kernels must answer for the block is the twin's: the instance is in the cascade and its
        // clusters are drawn in the shadow bin
        let culled = twin::cull(
            &twin::Scene { nodes: &nodes, groups: &groups, clusters: &clusters, instances: &instances, bin_map: &bin_map, late_ran: true },
            &block,
            &twin::Room { clusters: slot.room.clusters, late_instances: 0, late_nodes: 0, late_clusters: 0 },
            shape.group_count(),
            &[],
        );
        assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 1, "view {n}: the instance is in the cascade");
        assert!(culled.counters[COUNTER_VISIBLE_CLUSTERS] > 0);
        assert_eq!(culled.args.len(), 1);

        // the bin's draw in the cascade's pass: indirect, from the arguments the shadow bins' kernel wrote, at
        // the view's own bin
        let (args, offset) = bins_drawn[n].indirect.expect("indirect");
        assert_eq!(args, bound(&world, bin, 8), "the arguments the bins' kernel writes");
        assert_eq!(offset, u64::from(block[VIEW_FIRST_BIN]) * 16);
    }
    assert_eq!(layers.count_ones(), 2, "a view a layer");
    // R141: the layers the clusters drew into; the instances are the GPU's count, which no kernel made here
    assert_eq!(early(&kinds).shadow_stats(), [0, 2]);
    // cascades only: no bin in a local light's pass
    assert!(draws(&log, SPOT, true).is_empty() && draws(&log, POINT, true).is_empty());
}

#[test]
fn a_layer_is_drawn_again_until_its_clusters_were_culled_into_it_and_is_kept_from_then() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    // by frame: the cascade passes drawn, the shadow views all three kernels were dispatched for (the bins' has two
    // steps a view), the bins drawn in the cascades
    let seen: Vec<[usize; 3]> = (0..WARM + 4)
        .map(|frame| {
            let (log, _) = run(&mut world, &mut kinds, frame == 0);
            let passes = log.passes.iter().filter(|pass| pass.label == CASCADE).count();
            let of = |label: &str| computes(&log, label).iter().map(|pass| pass.dispatches.len()).sum::<usize>();
            let dispatched = of(SHADOW_WALK).min(of(SHADOW_CUT)).min(of(SHADOW_BIN) / 2);
            [passes, dispatched, draws(&log, CASCADE, true).len()]
        })
        .collect();
    // the kernels' pipelines are not made in the first frames: the cascades were drawn without a cluster in them
    let waited = seen.iter().take_while(|frame| frame[1] == 0).count();
    assert!(waited > 0 && waited < seen.len(), "{seen:?}");
    assert!(seen[..waited].iter().all(|frame| frame[0] > 0), "a layer was kept before its clusters were in: {seen:?}");
    // the last frame that drew a cascade culled its clusters into it, and nothing draws it again: it is kept
    let last = seen.iter().rposition(|frame| frame[0] > 0).expect("a cascade");
    assert_eq!(seen[last][1], seen[last][2], "{seen:?}");
    assert!(seen[last][1] > 0, "the last draw of a cascade held no cluster: {seen:?}");
    assert!(last + 2 < seen.len(), "the layers are never kept: {seen:?}");
    // a kept frame has no shadow view and counts nothing
    assert!(early(&kinds).plan().shadows.views().is_empty());
    assert_eq!(early(&kinds).shadow_stats(), [0, 0]);
}

#[test]
fn a_moving_cluster_caster_is_in_the_moving_view_alone_and_a_still_one_in_the_still_view() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    world.warm(&mut kinds);
    // the instance moves every frame from here on: its layers are drawn still (without it) and it over them
    let mut seen = [0u32; 3];
    let mut flags = Vec::new();
    for step in 1..=6 {
        world.begin();
        move_instance(&mut world, step);
        let (log, writes) = run(&mut world, &mut kinds, true);
        let walks = computes(&log, SHADOW_WALK);
        let Some(walk) = walks.first() else { continue };
        // the shadow views' kernels, the cascades' passes, then the cameras' kernels and the geometry pass
        let order = order(&log);
        let places = [SHADOW_WALK, SHADOW_CUT, SHADOW_BIN, CASCADE, WALK, GEOMETRY].map(|label| first(&order, label));
        assert!(places.is_sorted(), "{order:?}");
        let blocks = bound(&world, walk, 0);
        for n in 0..walk.dispatches.len() {
            let block = written(&writes, blocks, n as u64 * VIEW_STRIDE);
            seen[block[VIEW_CASTERS] as usize] += 1;
            // R113: the moving row tests the camera's shadowed sides after the box's planes; a row whose layer may
            // be kept tests the box alone
            if block[VIEW_CASTERS] == CASTERS_MOVING {
                assert!(block[VIEW_PLANE_COUNT] >= 6 && block[VIEW_PLANE_COUNT] <= MAX_PLANES);
            } else {
                assert_eq!(block[VIEW_PLANE_COUNT], 6);
            }
        }
        flags.push(written(&writes, bound(&world, walk, 1), 0)[INSTANCE_FLAGS]);
    }
    assert!(seen[CASTERS_MOVING as usize] > 0, "no moving view: {seen:?}");
    assert!(seen[CASTERS_STILL as usize] > 0, "the layers were not drawn again without the mover: {seen:?}");
    // once it moves the instance is a mover in every frame that has a shadow view
    let last = *flags.last().expect("a frame with shadow views");
    assert_ne!(last & INSTANCE_CASTS, 0);
    assert_ne!(last & INSTANCE_MOVING, 0, "the mover is not told apart: {flags:?}");
}

#[test]
fn a_drawable_that_starts_to_cast_by_its_clusters_has_its_layers_drawn_again() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    // a plain mesh that casts: its cascades are drawn with it and kept
    world.flags(drawable_flags::VISIBLE | drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW);
    world.warm(&mut kinds);
    let (kept, _) = run(&mut world, &mut kinds, false);
    assert_eq!(kept.passes.iter().filter(|pass| pass.label == CASCADE).count(), 0, "the layers are kept");
    // the host flags it `CLUSTERED` (its records are in): nothing moved, yet the plain mesh left the cascades'
    // lists and the clusters must be drawn in its place
    world.begin();
    world.flags(CASTER);
    let (_, _) = run(&mut world, &mut kinds, true);
    let mut bins = 0;
    for _ in 0..4 {
        let (log, _) = run(&mut world, &mut kinds, false);
        bins += draws(&log, CASCADE, true).len();
    }
    assert!(bins > 0, "the layers kept the plain mesh's shadow");
}

#[test]
fn a_hashed_cutouts_bin_is_cast_hashed_at_the_pulled_position_with_its_texture_tested() {
    use render_abi::tables::{surface_flags, texture_format};
    use render_abi::Material;
    // K29. The instance's material: a cutout with a texture to test, hashed or not.
    for (flags, hashed) in [(0, false), (surface_flags::HASHED_ALPHA, true)] {
        let mut kinds = BuiltIn::default();
        let mut world = casting(&mut kinds);
        let material = world.scene.made.material_handle;
        let context = &mut world.scene.host.core.gpu.context;
        let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
        assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), Status::Ok);
        let log_rows = world.scene.host.capacities.log_rows;
        common::write(
            &mut world.scene.host.core,
            Material::DESC.id,
            Material::surface.index(),
            common::row(material),
            material_surface::CUTOUT,
            common::all_groups(),
            log_rows,
        );
        world.scene.host.material_texture(material, 0, map);
        world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | flags);
        let mut texts = Vec::new();
        for frame in 0..WARM + 4 {
            let (log, _) = run(&mut world, &mut kinds, frame == 0);
            for draw in draws(&log, CASCADE, true) {
                texts.push(world.scene.device.module_text(draw.pipeline).to_owned());
            }
        }
        assert!(!texts.is_empty(), "no bin drawn in a cascade");
        // the bin is the material's own, tested: not the solid casters'
        let own = shadow::Bin { material: common::row(material) as u32, two_sided: false, mirrored: false };
        assert_eq!(early(&kinds).plan().shadows.bins(), [own]);
        for text in &texts {
            assert!(text.contains("kind.rest = pulled.position;"));
            assert!(text.contains("(*in).uv = pulled.uv;"), "a cutout's caster tests its texture at the pulled uv");
            assert!(!text.contains("out.hashed_position = in.position;"), "hashed at the corner stream's zeros");
            assert_eq!(text.contains("out.hashed_position = kind.rest;"), hashed, "hashed alpha {flags}");
        }
        assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
    }
}

/// The material columns of a table of `rows` rows, every row opaque and casting.
struct Columns {
    flags: Vec<u8>,
    surface: Vec<u8>,
    texture: Vec<u32>,
    shader: Vec<u32>,
    features: Vec<[u32; 2]>,
}

impl Columns {
    fn new(rows: usize) -> Columns {
        Columns {
            flags: vec![material_flags::CASTS; rows],
            surface: vec![material_surface::OPAQUE; rows],
            texture: vec![0; rows],
            shader: vec![0; rows],
            features: vec![[0; 2]; rows],
        }
    }

    fn of(&self) -> Materials<'_> {
        Materials { flags: &self.flags, surface: &self.surface, texture: &self.texture, shader: &self.shader, features: &self.features }
    }
}

fn shadows() -> Shadows {
    let mut shadows = Shadows::default();
    assert!(shadows.reserve(&Capacities { materials: 16, ..Capacities::default() }));
    shadows.begin();
    shadows
}

#[test]
fn a_surface_has_the_shadow_bin_a_mesh_of_its_material_would_cast_by() {
    let mut c = Columns::new(8);
    // 1, 2: opaque; 3: a cutout with a texture; 4: a cutout with nothing to test; 5: two-sided; 6: casts nothing;
    // 7: transparent
    c.surface[3] = material_surface::CUTOUT;
    c.texture[3] = 9;
    c.surface[4] = material_surface::CUTOUT;
    c.flags[5] |= material_flags::DOUBLE_SIDED;
    c.flags[6] = 0;
    c.surface[7] = material_surface::TRANSPARENT;
    let mut s = shadows();
    let mut bin = |material: u32, mirrored: bool| s.bin_for(&c.of(), material, mirrored, 1);
    // every solid caster of a winding shares a bin: no material, opaque ones, a cutout with nothing to test
    let solid = bin(0, false);
    assert_eq!([bin(1, false), bin(2, false), bin(4, false)], [solid; 3]);
    // a tested cutout has its own, by winding
    let (cutout, turned) = (bin(3, false), bin(3, true));
    assert!(cutout != solid && turned != cutout && turned != solid);
    assert_eq!(bin(3, false), cutout, "found again");
    // a mirrored solid caster is drawn with the other winding; two-sided casters are one bin whatever the winding
    let mirrored = bin(1, true);
    assert!(mirrored != solid);
    let two_sided = bin(5, false);
    assert_eq!(bin(5, true), two_sided);
    // what casts nothing as a mesh has no bin
    assert_eq!([bin(6, false), bin(7, false), bin(99, false)], [NONE; 3]);
    assert_eq!(
        s.bins(),
        [
            shadow::Bin { material: 0, two_sided: false, mirrored: false },
            shadow::Bin { material: 3, two_sided: false, mirrored: false },
            shadow::Bin { material: 3, two_sided: false, mirrored: true },
            shadow::Bin { material: 0, two_sided: false, mirrored: true },
            shadow::Bin { material: 0, two_sided: true, mirrored: false },
        ]
    );

    // a material with code of its own casts by it: its own bin; one whose shadow moves and has no code casts nothing
    let mut c = Columns::new(4);
    c.shader[1] = 0x1234;
    c.features[2] = [1, 0];
    c.flags[3] |= material_flags::SHADOW_MOVES;
    let mut s = shadows();
    let coded = s.bin_for(&c.of(), 1, false, 1);
    let plugin = s.bin_for(&c.of(), 2, false, 1);
    assert!(coded != NONE && plugin != NONE && coded != plugin);
    assert_eq!(s.bin_for(&c.of(), 3, false, 1), NONE);
    assert_eq!(s.bins()[coded as usize].material, 1);
    // a frame's bins are the frame's: the next frame's serial starts again
    s.begin();
    assert_eq!(s.bin_for(&c.of(), 2, false, 2), 0);
}

/// Counters of a row: the clusters its walk reached and those it drew, what its queues dropped, and the clusters
/// drawn for a finer group that was wanted and absent.
fn counters(tested: u32, visible: u32, dropped: [u32; 2], wanted: u32) -> [u32; COUNTERS_WORDS] {
    let mut words = [0u32; COUNTERS_WORDS];
    words[COUNTER_TESTED_CLUSTERS] = tested;
    words[COUNTER_VISIBLE_CLUSTERS] = visible;
    words[COUNTER_DROPPED_CLUSTERS] = dropped[0];
    words[COUNTER_DROPPED_VISIBLE] = dropped[1];
    words[COUNTER_WANTED] = wanted;
    words
}

#[test]
fn a_shadow_views_room_is_what_its_row_needed_when_last_counted_not_a_fixed_share() {
    let mut s = shadows();
    let first = Room { clusters: shadow::ROOM_FIRST_CLUSTERS, visible: shadow::ROOM_FIRST_VISIBLE };
    // layer 3's still row (key 6) and its moving row (key 7) are counted apart
    assert_eq!([s.room_of(6), s.room_of(7)], [first; 2]);
    // a row that needed little has the least; half as much again, in powers of two
    assert_eq!(s.answer(6, first, 0, 0, &counters(10, 4, [0, 0], 0)), 0);
    assert_eq!(s.room_of(6), Room { clusters: shadow::ROOM_LEAST, visible: shadow::ROOM_LEAST });
    assert_eq!(s.answer(6, first, 0, 0, &counters(3000, 1400, [0, 0], 0)), 0);
    assert_eq!(s.room_of(6), Room { clusters: 8192, visible: 4096 });
    assert_eq!(s.room_of(7), first, "the moving row has its own");
    // a row that had no room needs what it dropped too, and its layer is drawn again with it
    let had = s.room_of(6);
    assert_eq!(s.answer(6, had, 0, 0, &counters(8192, 4096, [20_000, 0], 0)), 1 << 3);
    assert_eq!(s.room_of(6).clusters, 65_536);
    // never more than a camera view's room; a row that dropped with the most is not drawn again for it
    let most = Room { clusters: plan::ROOM_CLUSTERS, visible: plan::ROOM_VISIBLE };
    assert_eq!(s.answer(6, most, 0, 0, &counters(plan::ROOM_CLUSTERS, plan::ROOM_VISIBLE, [u32::MAX, 9], 0)), 0);
    assert_eq!(s.room_of(6), most);
    // a moving row learns its need and lets no layer go: it is drawn again every frame it has movers
    assert_eq!(s.answer(7, first, 0, 0, &counters(40_000, 100, [5, 0], 3)), 0);
    assert_eq!(s.room_of(7).clusters, 65_536);
    // a key that is no row's changes nothing
    assert_eq!(s.answer(999, first, 0, 1, &counters(1, 1, [1, 1], 1)), 0);
}

#[test]
fn a_kept_layer_whose_pages_were_arriving_is_drawn_again_until_a_draw_wanted_nothing_absent() {
    // R137. Layer 2's still row (key 4) drew clusters in place of a finer group that was not in the pool.
    let room = Room { clusters: 16_384, visible: 8_192 };
    let (waits, whole) = (counters(100, 50, [0, 0], 3), counters(100, 50, [0, 0], 0));
    let mut s = shadows();
    assert_eq!(s.store_at(7), 0);
    // drawn at the store's version 7, answered while it is still 7: nothing new to draw, the layer waits
    assert_eq!(s.answer(4, room, 7, 7, &waits), 0);
    assert_eq!(s.store_at(7), 0, "a pool that lets nothing in costs no redraw");
    assert_eq!(s.store_at(7), 0);
    // a page comes in: the layer is drawn again, once
    assert_eq!(s.store_at(8), 1 << 2);
    assert_eq!(s.store_at(8), 0);
    // the redraw, at version 8, still wanted a group: it waits again, and goes when the store next changes
    assert_eq!(s.answer(4, room, 8, 8, &waits), 0);
    assert_eq!(s.store_at(9), 1 << 2);
    // a row answered after the store changed under it is drawn again at once (the page it wanted may be in)
    assert_eq!(s.answer(4, room, 9, 10, &waits), 1 << 2);
    assert_eq!(s.store_at(10), 0, "told once");
    // the pages it wanted were all present once: kept, whatever the store does from then
    assert_eq!(s.answer(4, room, 10, 10, &waits), 0);
    assert_eq!(s.answer(4, room, 10, 10, &whole), 0);
    assert_eq!(s.store_at(11), 0, "kept");
    assert_eq!(s.answer(4, room, 11, 12, &whole), 0, "a whole draw is kept though the store has changed since");
    // two layers wait apart
    assert_eq!(s.answer(4, room, 12, 12, &waits), 0);
    assert_eq!(s.answer(10, room, 12, 12, &waits), 0);
    assert_eq!(s.answer(4, room, 12, 12, &whole), 0);
    assert_eq!(s.store_at(13), 1 << 5);
}

#[test]
fn the_diagnostics_record_carries_the_clusters_shadow_counters_in_its_reserved_words() {
    // the engine's own table (the core's), which `results::diagnostics` reads: the world's rows, the records and
    // pages handed to its store as the boundary's calls hand them, and the frames drawn by `execute_frame`
    let mut other = BuiltIn::default();
    let mut world = World::bare(&mut other);
    let block = Model::two_levels(1).block(&PAGES);
    let model = world.model;
    let token = render_core::clusters::with_store(&mut world.scene.host.core, |store| {
        let token = store.records(model, &block).expect("the records");
        for page in 0..PAGES.len() {
            store.page(model, page, &page_bytes(page)).expect("the page");
        }
        token
    });
    world.data(token);
    world.flags(CASTER);
    let surface = world.scene.surface();
    let mut record = vec![0u8; Diagnostics::STRIDE as usize];
    let mut most = [0u32; 4];
    for frame in 0..WARM + 4 {
        if frame != 0 {
            world.begin();
        }
        world.scene.host.plan();
        let status = frame::execute_frame(&mut world.scene.host.core, &mut world.scene.device, surface);
        assert_eq!(status, Status::Ok, "{:?}", world.scene.host.core.graph.error());
        assert_eq!(results::diagnostics(&mut world.scene.host.core, &mut record), Diagnostics::STRIDE);
        let words = Diagnostics::decode(&record).unwrap().reserved_kinds;
        for (most, word) in most.iter_mut().zip(words) {
            *most = (*most).max(word);
        }
    }
    // word 1: the two cascade layers the clusters drew into, in the frame they did; word 0 is the GPU's count of
    // instances (no kernel runs here); words 2 and 3 are no one's
    assert_eq!(most, [0, 2, 0, 0]);
    // and the last frame, whose layers are kept, says none
    assert_eq!(Diagnostics::decode(&record).unwrap().reserved_kinds, [0; 4]);
}
