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
use kinds_host::{CASCADE, GEOMETRY};
use render_abi::tables::{material_flags, material_surface, pass_which, texture_format};
use render_abi::{drawable_flags, Capacities, Diagnostics, Drawable, WireRecord};
use render_core::clusters::drops;
use render_core::clusters::layout::*;
use render_core::clusters::plan;
use render_core::clusters::shadow::{self, Again, Map, Materials, Room, Row, Shadows};
use render_core::clusters::store::{TABLE_CLUSTERS, TABLE_GROUPS, TABLE_NODES};
use render_core::clusters::store_of;
use render_core::clusters::twin;
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::{frame, results, Status};
use render_device::readback::READBACK_KEEP_FRAMES;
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
    // the cascades' rows come first; the local lights' views after them are `clusters_local_shadows.rs`'
    let all = early(&kinds).plan().shadows.views().to_vec();
    let views: Vec<_> = all.iter().filter(|slot| !slot.local()).copied().collect();
    assert_eq!(views.len(), 2, "two cascades, each drawn whole: a view a row");
    assert_eq!(all[..2], views[..]);
    assert_eq!(early(&kinds).plan().shadows.bins(), [shadow::Bin::default()], "the solid casters' bin");

    // R133's second need: the frame's records and the three kernels come before the cascades' passes (the cameras'
    // kernels, whose pipelines are made after these, are placed in the moving caster's test)
    let order = order(&log);
    let places = [SHADOW_WALK, SHADOW_CUT, SHADOW_BIN, CASCADE, GEOMETRY].map(|label| first(&order, label));
    assert!(places.is_sorted(), "{order:?}");
    let (walk, cut, bin) = (computes(&log, SHADOW_WALK)[0], computes(&log, SHADOW_CUT)[0], computes(&log, SHADOW_BIN)[0]);
    // one dispatch a view inside one pass (R112); the bins' kernel has two steps a view
    let count = all.len();
    assert_eq!((walk.dispatches.len(), cut.dispatches.len(), bin.dispatches.len()), (count, count, 2 * count));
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
        layers |= 1 << slot.layer().expect("a cascade's");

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
            // (the local lights' views beside the cascades': `clusters_local_shadows.rs`)
            let local = early(&kinds).plan().shadows.views().iter().filter(|slot| slot.local()).count();
            [passes, dispatched.saturating_sub(local), draws(&log, CASCADE, true).len()]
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
    // FX35: in that very frame, its shadow bin's pipeline having been made while its plain mesh was drawn
    let (log, _) = run(&mut world, &mut kinds, true);
    assert!(!draws(&log, CASCADE, true).is_empty(), "the layers kept the plain mesh's shadow");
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

/// The row of cascade layer `key / 2`: its moving row for an odd key, else its still or whole one.
fn cascade(key: u16) -> Row {
    Row { map: Map::Cascade(key / 2), light: 0, moving: key % 2 == 1 }
}

/// The cascade layers the plan is told to draw again, a bit each.
fn layers_again(s: &mut Shadows) -> u32 {
    let mut layers = 0;
    s.take_again(|kept| match kept {
        Again::Layer(layer) => layers |= 1 << layer,
        Again::Face { .. } => panic!("no local map drew"),
    });
    layers
}

/// [`Shadows::answer`], [`Shadows::unheard`] and [`Shadows::store_at`] with the layers each lets go.
fn answer(s: &mut Shadows, key: u16, had: Room, drawn_at: u32, now: u32, counters: &[u32; COUNTERS_WORDS]) -> u32 {
    s.answer(cascade(key), had, drawn_at, now, counters);
    layers_again(s)
}
fn unheard(s: &mut Shadows, key: u16, drawn_at: u32, now: u32) -> u32 {
    s.unheard(cascade(key), drawn_at, now);
    layers_again(s)
}
fn store_at(s: &mut Shadows, version: u32) -> u32 {
    s.store_at(version);
    layers_again(s)
}

#[test]
fn a_shadow_views_room_is_what_its_row_needed_when_last_counted_not_a_fixed_share() {
    let mut s = shadows();
    let first = Room { clusters: shadow::ROOM_FIRST_CLUSTERS, visible: shadow::ROOM_FIRST_VISIBLE };
    // layer 3's still row (key 6) and its moving row (key 7) are counted apart
    assert_eq!([s.room_of(cascade(6)), s.room_of(cascade(7))], [first; 2]);
    // a row that needed little has the least; half as much again, in powers of two
    assert_eq!(answer(&mut s, 6, first, 0, 0, &counters(10, 4, [0, 0], 0)), 0);
    assert_eq!(s.room_of(cascade(6)), Room { clusters: shadow::ROOM_LEAST, visible: shadow::ROOM_LEAST });
    assert_eq!(answer(&mut s, 6, first, 0, 0, &counters(3000, 1400, [0, 0], 0)), 0);
    assert_eq!(s.room_of(cascade(6)), Room { clusters: 8192, visible: 4096 });
    assert_eq!(s.room_of(cascade(7)), first, "the moving row has its own");
    // a row that had no room needs what it dropped too, and its layer is drawn again with it
    let had = s.room_of(cascade(6));
    assert_eq!(answer(&mut s, 6, had, 0, 0, &counters(8192, 4096, [20_000, 0], 0)), 1 << 3);
    assert_eq!(s.room_of(cascade(6)).clusters, 65_536);
    // never more than a camera view's room; a row that dropped with the most is not drawn again for it
    let most = Room { clusters: plan::ROOM_CLUSTERS, visible: plan::ROOM_VISIBLE };
    assert_eq!(answer(&mut s, 6, most, 0, 0, &counters(plan::ROOM_CLUSTERS, plan::ROOM_VISIBLE, [u32::MAX, 9], 0)), 0);
    assert_eq!(s.room_of(cascade(6)), most);
    // a moving row learns its need and lets no layer go: it is drawn again every frame it has movers
    assert_eq!(answer(&mut s, 7, first, 0, 0, &counters(40_000, 100, [5, 0], 3)), 0);
    assert_eq!(s.room_of(cascade(7)).clusters, 65_536);
    // a key that is no row's changes nothing
    assert_eq!(answer(&mut s, 999, first, 0, 1, &counters(1, 1, [1, 1], 1)), 0);
}

#[test]
fn a_kept_layer_whose_pages_were_arriving_is_drawn_again_until_a_draw_wanted_nothing_absent() {
    // R137. Layer 2's still row (key 4) drew clusters in place of a finer group that was not in the pool.
    let room = Room { clusters: 16_384, visible: 8_192 };
    let (waits, whole) = (counters(100, 50, [0, 0], 3), counters(100, 50, [0, 0], 0));
    let mut s = shadows();
    assert_eq!(store_at(&mut s, 7), 0);
    // drawn at the store's version 7, answered while it is still 7: nothing new to draw, the layer waits
    assert_eq!(answer(&mut s, 4, room, 7, 7, &waits), 0);
    assert_eq!(store_at(&mut s, 7), 0, "a pool that lets nothing in costs no redraw");
    assert_eq!(store_at(&mut s, 7), 0);
    // a page comes in: the layer is drawn again, once
    assert_eq!(store_at(&mut s, 8), 1 << 2);
    assert_eq!(store_at(&mut s, 8), 0);
    // the redraw, at version 8, still wanted a group: it waits again, and goes when the store next changes
    assert_eq!(answer(&mut s, 4, room, 8, 8, &waits), 0);
    assert_eq!(store_at(&mut s, 9), 1 << 2);
    // a row answered after the store changed under it is drawn again at once (the page it wanted may be in)
    assert_eq!(answer(&mut s, 4, room, 9, 10, &waits), 1 << 2);
    assert_eq!(store_at(&mut s, 10), 0, "told once");
    // the pages it wanted were all present once: kept, whatever the store does from then
    assert_eq!(answer(&mut s, 4, room, 10, 10, &waits), 0);
    assert_eq!(answer(&mut s, 4, room, 10, 10, &whole), 0);
    assert_eq!(store_at(&mut s, 11), 0, "kept");
    assert_eq!(answer(&mut s, 4, room, 11, 12, &whole), 0, "a whole draw is kept though the store has changed since");
    // two layers wait apart
    assert_eq!(answer(&mut s, 4, room, 12, 12, &waits), 0);
    assert_eq!(answer(&mut s, 10, room, 12, 12, &waits), 0);
    assert_eq!(answer(&mut s, 4, room, 12, 12, &whole), 0);
    assert_eq!(store_at(&mut s, 13), 1 << 5);
}

#[test]
fn a_draw_nothing_is_heard_of_is_drawn_again_and_a_device_that_never_answers_ends_the_chain() {
    // K64. Layer 2's still row (key 4): its counters were not asked, or the answer was dropped or did not fit.
    let room = Room { clusters: 16_384, visible: 8_192 };
    let (waits, whole) = (counters(100, 50, [0, 0], 3), counters(100, 50, [0, 0], 0));
    let mut s = shadows();
    assert_eq!(store_at(&mut s, 7), 0);
    // drawn again each time, so that a draw of it may be heard: as many times as a device keeps a readback
    for draw in 0..shadow::UNHEARD_MOST {
        assert_eq!(unheard(&mut s, 4, 7, 7), 1 << 2, "draw {draw}");
    }
    // the device does not answer: no more for its silence. The draw is held to have wanted a page: it waits for
    // the store, as R137's does, however many more are not heard
    assert_eq!(unheard(&mut s, 4, 7, 7), 0);
    assert_eq!(unheard(&mut s, 4, 7, 7), 0);
    assert_eq!(store_at(&mut s, 7), 0);
    assert_eq!(store_at(&mut s, 8), 1 << 2, "once for the store's change");
    assert_eq!(store_at(&mut s, 8), 0);
    // not heard after the store changed under it: at once, the page may be in
    assert_eq!(unheard(&mut s, 4, 8, 9), 1 << 2);
    assert_eq!(store_at(&mut s, 9), 0);
    // an answer of the layer: the device answers after all, and the count starts again
    assert_eq!(answer(&mut s, 4, room, 9, 9, &whole), 0);
    assert_eq!(unheard(&mut s, 4, 9, 9), 1 << 2);
    assert_eq!(store_at(&mut s, 10), 0, "drawn again for the silence, not waiting");
    // a heard draw that waits, then draws nobody heard: each counted from the last answer
    assert_eq!(answer(&mut s, 4, room, 10, 10, &waits), 0);
    for _ in 0..shadow::UNHEARD_MOST {
        assert_eq!(unheard(&mut s, 4, 10, 10), 1 << 2);
    }
    assert_eq!(store_at(&mut s, 11), 1 << 2, "the heard draw's wait");
    // the wait of a draw nobody heard is not ended by the answer of an older draw that wanted nothing
    assert_eq!(unheard(&mut s, 4, 11, 11), 0);
    assert_eq!(answer(&mut s, 4, room, 11, 11, &whole), 0);
    assert_eq!(store_at(&mut s, 12), 1 << 2);
    // and from the store's change the layer's waits are a heard draw's to end again
    assert_eq!(answer(&mut s, 4, room, 12, 12, &waits), 0);
    assert_eq!(answer(&mut s, 4, room, 12, 12, &whole), 0);
    assert_eq!(store_at(&mut s, 13), 0, "kept");
    // a moving row lets no layer go, and a key that is no row's changes nothing
    assert_eq!(unheard(&mut s, 5, 13, 14), 0);
    assert_eq!(unheard(&mut s, 999, 13, 14), 0);
    // two layers are counted apart
    assert_eq!(unheard(&mut s, 10, 13, 13), 1 << 5);
    assert_eq!(store_at(&mut s, 14), 0);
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
    // the clusters' two counters (layout revision 15's names)
    let counters = |record: &[u8]| {
        let d = Diagnostics::decode(record).unwrap();
        [d.cluster_shadow_instances, d.cluster_shadow_layers]
    };
    let mut most = [0u32; 2];
    for frame in 0..WARM + 4 {
        if frame != 0 {
            world.begin();
        }
        world.scene.host.plan();
        let status = frame::execute_frame(&mut world.scene.host.core, &mut world.scene.device, surface);
        assert_eq!(status, Status::Ok, "{:?}", world.scene.host.core.graph.error());
        assert_eq!(results::diagnostics(&mut world.scene.host.core, &mut record), Diagnostics::STRIDE);
        for (most, word) in most.iter_mut().zip(counters(&record)) {
            *most = (*most).max(word);
        }
    }
    // the two cascade layers the clusters drew into, in the frame they did; the instances are the GPU's count (no
    // kernel runs here)
    assert_eq!(most, [0, 2]);
    // and the last frame, whose layers are kept, says none
    assert_eq!(counters(&record), [0; 2]);
}

/// The frame's errors that say what the shadow plan left out of the clusters' shadows: each one's id and count.
fn left_out_said(world: &mut World) -> Vec<(u32, u32)> {
    let errors = gbuffer_host::errors(&mut world.scene.host.core.frame.results);
    let ours = errors.iter().filter(|error| error.text_id >= drops::TEXT + COUNTERS_WORDS as u32);
    ours.filter(|error| error.text_id >> 16 == drops::TEXT >> 16)
        .map(|error| {
            assert_eq!((error.severity, error.code), (1, Status::MemoryRefused as u16));
            (error.text_id, error.arg)
        })
        .collect()
}

#[test]
fn surfaces_past_the_shadow_bins_a_view_has_cast_nothing_and_the_frame_says_how_many_once() {
    use render_abi::{Batch, ClusterModel};
    // K66. The instance's model has six surfaces more than a shadow view has bins, each of a material whose caster
    // is its own (a cutout with a texture to test).
    let surfaces = SHADOW_BINS_A_VIEW as usize + 6;
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    run(&mut world, &mut kinds, true);
    let capacities = &mut world.scene.host.capacities;
    capacities.materials += surfaces as u32 + 8;
    capacities.drawables = capacities.drawables.max(surfaces as u32 / 8 + 8);
    capacities.log_rows += 16 * surfaces as u32;
    assert!(kinds.reserve(&world.scene.host.capacities));
    world.begin();
    let context = &mut world.scene.host.core.gpu.context;
    let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
    assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), Status::Ok);
    let mut first = 0;
    for surface in 0..surfaces {
        let material = world.scene.host.material(material_surface::CUTOUT, material_flags::CASTS);
        world.scene.host.material_texture(material, 0, map);
        if surface == 0 {
            first = material;
        } else {
            assert_eq!(common::row(material), common::row(first) + surface, "a multi-material's rows follow");
        }
    }
    let (all, log_rows) = (common::all_groups(), world.scene.host.capacities.log_rows);
    let core = &mut world.scene.host.core;
    let batch: [u32; 8] = common::read(core, Drawable::DESC.id, Drawable::level_batch.index(), world.drawable);
    let batch = batch[0] as usize;
    common::write(core, Batch::DESC.id, Batch::material.index(), batch, first, all, log_rows);
    common::write(core, Batch::DESC.id, Batch::material_count.index(), batch, surfaces as u16, all, log_rows);
    let table = ClusterModel::DESC.id;
    common::write(core, table, ClusterModel::surfaces.index(), world.model, surfaces as u16, all, log_rows);
    assert_eq!(world.end(&mut kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
    for _ in 0..6 {
        world.frame(&mut kinds);
        let shadows = &early(&kinds).plan().shadows;
        assert_eq!(shadows.bins().len(), SHADOW_BINS_A_VIEW as usize, "a view's bins, all taken");
        assert_eq!(shadows.surfaces_without_bin, 6);
        assert_eq!(shadows.views_left_out, 0);
    }
    // said once, by an id of its own, with the count: not once a frame
    assert_eq!(left_out_said(&mut world), [(drops::TEXT_SHADOW_SURFACES, 6)]);
    // the host's next World is told of its own
    world.scene.host.core.frame.results.forget_said();
    world.frame(&mut kinds);
    world.frame(&mut kinds);
    assert_eq!(left_out_said(&mut world), [(drops::TEXT_SHADOW_SURFACES, 6); 2]);
}

// What a kept layer must hear, in the core frame, at the latencies a device answers a readback with (the review's
// K64 and K67). The null device runs no kernel, so the shadow cuts' counters are the test's own, put in the buffer
// the cuts count in before the frame's readback copies it (`Watched::kernels_wrote`): every shadow view drew
// clusters in place of a finer group the pool had not.

/// The buffer the frame's cuts count in, and where the shadow views' counters start in it.
fn counted(world: &World) -> BufferId {
    world.scene.host.core.graph.buffer("clusters.counted").expect("the counters' buffer").id
}
const SHADOW_COUNTERS_AT: u64 = (plan::VIEWS_MOST * COUNTERS_WORDS * 4) as u64;

/// The shadow cuts' kernel, played: every shadow view counts `wanted` clusters drawn for a finer group that was
/// wanted and absent, from the next submit on.
fn kernel_counts(world: &mut World, wanted: u32) {
    let mut words = vec![0u32; COUNTED_VIEWS * COUNTERS_WORDS];
    for view in plan::VIEWS_MOST..COUNTED_VIEWS {
        words[view * COUNTERS_WORDS + COUNTER_VISIBLE_INSTANCES] = 1;
        words[view * COUNTERS_WORDS + COUNTER_VISIBLE_CLUSTERS] = 2;
        words[view * COUNTERS_WORDS + COUNTER_WANTED] = wanted;
    }
    let bytes = words.iter().flat_map(|word| word.to_le_bytes()).collect();
    world.scene.device.kernels_wrote = Some((counted(world), bytes));
}

/// A frame of the kept layers' tests: the cascades' still and whole rows the clusters drew into (a layer's kept part: 0 for
/// a frame that kept every layer), and whether the shadow views' counters were asked of the device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Kept {
    still: usize,
    asked: bool,
}

/// One more frame, in which the instance stands `moved` hundredths of a metre along x when it is given.
fn kept_frame(world: &mut World, kinds: &mut BuiltIn, moved: Option<u32>) -> Kept {
    world.begin();
    if let Some(step) = moved {
        move_instance(world, step);
    }
    let (log, _) = run(world, kinds, true);
    let counted = counted(world);
    Kept {
        still: early(kinds).plan().shadows.views().iter().filter(|slot| !slot.moving() && !slot.local()).count(),
        asked: log.readbacks.iter().any(|asked| asked.desc.source == counted && asked.desc.offset == SHADOW_COUNTERS_AT),
    }
}

/// A page of the model comes in again: the store is another from the next frame's first run.
fn page_in(world: &World, kinds: &mut BuiltIn) {
    store_of(kinds).page(world.model, 1, &page_bytes(1)).expect("the page");
}

/// A cluster world whose cascade layers are kept and wait for nothing: every shadow view's counters, answered,
/// wanted nothing the pool had not.
fn kept_world(kinds: &mut BuiltIn) -> World {
    let mut world = casting(kinds);
    run(&mut world, kinds, true);
    kernel_counts(&mut world, 0);
    for _ in 0..WARM + 20 {
        kept_frame(&mut world, kinds, None);
    }
    assert_eq!(kept_frame(&mut world, kinds, None), Kept { still: 0, asked: false }, "kept, and nothing on its way");
    world
}

/// The instance moves for `frames` frames and comes to rest: the frame the still rows drew it in again.
fn come_to_rest(world: &mut World, kinds: &mut BuiltIn, frames: u32) -> Kept {
    for step in 0..frames {
        kept_frame(world, kinds, Some(1 + step % 2));
    }
    (0..16)
        .map(|_| kept_frame(world, kinds, None))
        .find(|frame| frame.still != 0)
        .expect("the still rows draw the instance at rest")
}

/// The two frames after a page came in: the first hears of the store, the second draws what waited for it.
fn after_a_page(world: &mut World, kinds: &mut BuiltIn) -> Kept {
    page_in(world, kinds);
    kept_frame(world, kinds, None);
    kept_frame(world, kinds, None)
}

#[test]
fn a_layer_that_drew_before_its_pages_is_drawn_again_when_the_store_changes_and_not_before() {
    // (the review's K67: the frame's own use of `Shadows::store_at`'s answer, which a kernel-less test never saw)
    let mut kinds = BuiltIn::default();
    let mut world = kept_world(&mut kinds);
    // the still rows draw once more, and this time a finer group was wanted and absent
    kernel_counts(&mut world, 3);
    let rest = come_to_rest(&mut world, &mut kinds, 4);
    assert!(rest.asked, "the test's ground: its counters are asked");
    // answered with the store as it was when it drew: it waits, and a pool that lets nothing in costs no redraw
    for frame in 0..24 {
        assert_eq!(kept_frame(&mut world, &mut kinds, None).still, 0, "frame {frame}");
    }
    assert_ne!(after_a_page(&mut world, &mut kinds).still, 0, "the page it waited for came in");
    // that draw wanted a group too: it waits again
    for frame in 0..24 {
        assert_eq!(kept_frame(&mut world, &mut kinds, None).still, 0, "frame {frame}");
    }
    assert_ne!(after_a_page(&mut world, &mut kinds).still, 0);
    for frame in 0..8 {
        assert_eq!(kept_frame(&mut world, &mut kinds, None).still, 0, "frame {frame}");
    }
    // a draw that wanted nothing absent ends it
    kernel_counts(&mut world, 0);
    assert_ne!(after_a_page(&mut world, &mut kinds).still, 0, "the one before waited");
    for frame in 0..8 {
        assert_eq!(kept_frame(&mut world, &mut kinds, None).still, 0, "frame {frame}");
    }
    assert_eq!(after_a_page(&mut world, &mut kinds).still, 0, "kept: nothing waits");
}

#[test]
fn a_still_row_drawn_in_a_frame_that_asked_no_counters_is_drawn_again_until_a_draw_of_it_is_asked() {
    // K64: two answers are on their way at most, so a device that answers `latency` frames late is asked in two
    // frames of `latency`. A still row drawn in one of the others is drawn again: nothing would say what it wanted.
    for (latency, moves) in [(3, 14), (6, 12)] {
        let mut kinds = BuiltIn::default();
        let mut world = kept_world(&mut kinds);
        world.scene.device.inner.set_readback_latency(Some(latency));
        kernel_counts(&mut world, 3);
        let rest = come_to_rest(&mut world, &mut kinds, moves);
        assert!(!rest.asked, "the test's ground at {latency}: two readbacks on their way when the still rows draw");
        let mut again = 0;
        loop {
            let frame = kept_frame(&mut world, &mut kinds, None);
            assert_ne!(frame.still, 0, "at {latency}: drawn again, {again} draws after the one nobody asked of");
            again += 1;
            if frame.asked {
                break;
            }
            assert!(again < latency, "at {latency}: asked within the device's latency");
        }
        // heard: it wanted a group the pool had not, the store as it was. Kept, and it waits for the store
        for frame in 0..2 * latency + 8 {
            assert_eq!(kept_frame(&mut world, &mut kinds, None).still, 0, "at {latency}, frame {frame}");
        }
        assert_ne!(after_a_page(&mut world, &mut kinds).still, 0, "at {latency}: the page it waited for");
        // and an answer as late as the device keeps one is heard
        assert_eq!(early(&kinds).readbacks_dropped, 0, "at {latency}");
    }
}

#[test]
fn a_still_row_whose_counters_never_come_is_drawn_again_a_bounded_number_of_times_then_once_a_change_of_the_store() {
    // K64, and what ends the chain: a device whose answers are all dropped (later than it keeps a readback), and
    // one that never answers, whose ring fills and refuses
    for latency in [Some(READBACK_KEEP_FRAMES + 4), None] {
        let mut kinds = BuiltIn::default();
        let mut world = kept_world(&mut kinds);
        world.scene.device.inner.set_readback_latency(latency);
        kernel_counts(&mut world, 3);
        come_to_rest(&mut world, &mut kinds, 12);
        // (a hundred frames: fewer than a kept cascade's own refresh comes after, `REFRESH_FRAMES` staggered)
        let frames: Vec<Kept> = (0..100).map(|_| kept_frame(&mut world, &mut kinds, None)).collect();
        let redraws = frames.iter().filter(|frame| frame.still != 0).count();
        assert!(
            (1..=usize::from(shadow::UNHEARD_MOST)).contains(&redraws),
            "at {latency:?}: {redraws} redraws for the silence"
        );
        assert!(frames[80..].iter().all(|frame| frame.still == 0), "at {latency:?}: the chain ended");
        // from then the layer is as one that waits for its pages: drawn again once for each change of the store
        for change in 0..3 {
            page_in(&world, &mut kinds);
            let after: Vec<Kept> = (0..24).map(|_| kept_frame(&mut world, &mut kinds, None)).collect();
            assert_ne!(after[1].still, 0, "at {latency:?}, change {change}");
            assert_eq!(after.iter().filter(|frame| frame.still != 0).count(), 1, "at {latency:?}, change {change}");
        }
    }
}
