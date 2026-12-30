//! The GPU instance cull in a frame (task F25; `passes/kinds/instance_cull.rs`), on the null device through the
//! engine's own table of kinds: a batch the GPU culls, in a view the GPU culls, is drawn indirect from the records
//! its kernel keeps, each row once; the frame's uploads are what the twin reads; a frame whose kernel did not run
//! draws every instance; no pyramid, no cull (a view's first frame, a resize, a device made again), and a view or
//! a frame the GPU does not cull is drawn as before the task; the compaction keeps a crossfade, a lightmap
//! rectangle, the mirrored split and a multi-material batch's packings; a range with no room is drawn whole and
//! counted. (No test runs the kernel: `instance_cull_twin.rs` is what a GPU must answer.)

mod gbuffer_host;
mod kinds_host;

use gbuffer_host::{common, BATCH, FAR, MATERIAL, PASSES, VIEWS as VIEW_ROWS};
use kinds_host::{cube_at, Scene, COLOUR, CUBE_INDICES, GEOMETRY};
use render_abi::tables::{batch_flags, drawable_flags, frame_flags, material_flags, material_surface, pass_flags};
use render_abi::{Batch, Capacities, Drawable, Instance, Material, Pass as PassRow, View, ViewInputs};
use render_core::clusters::layout::{pyramid_levels, pyramid_start};
use render_core::instance_cull::layout::*;
use render_core::instance_cull::{ARGS, COUNTERS, CULLED, ITEMS, LABEL, RECORDS, REGIONS, VIEWS};
use render_core::passes::kinds::{BuiltIn, InstanceCull, Kinds};
use render_core::Status;
use render_device::{BindingResource, BufferId};
use render_null::{DrawLog, DrawRecord, MadeKind};
use render_shader::geometry::{lit, write_instance, InstanceValues};

const CULLED_BATCH: u16 = batch_flags::LIVE | batch_flags::THIN | batch_flags::GPU_CULLED;
/// Frames until every pipeline of the scene and the kernel's are made, and its counters were read back.
const WARM: usize = 8;

struct World {
    scene: Scene,
    kinds: BuiltIn,
    /// The drawables of the batch the GPU culls, in the order made.
    made: Vec<u32>,
    /// The camera's far plane, metres: written into its view row every frame.
    far: f32,
    /// The batch the GPU culls (its handle).
    batch: u32,
}

/// What a frame did on the device.
struct Frame {
    log: DrawLog,
    writes: Vec<(BufferId, u64, Vec<u8>)>,
}

/// A drawable of `batch` at `world` that the pyramid may hide (`OCCLUDABLE`: a renderer whose occlusion is not
/// "none"), or one that it may not.
fn drawable(scene: &mut Scene, batch: u32, world: [f32; 16], occludable: bool) -> u32 {
    let handle = scene.host.drawable(batch, world);
    let mut flags = drawable_flags::LIVE | drawable_flags::VISIBLE;
    if occludable {
        flags |= drawable_flags::OCCLUDABLE;
    }
    let log_rows = scene.host.capacities.log_rows;
    let (column, group) = (Drawable::flags.index(), common::group("FLAGS"));
    common::write(&mut scene.host.core, 1, column, common::row(handle), flags, group, log_rows);
    handle
}

fn set_batch_flags(scene: &mut Scene, batch: u32, flags: u16) {
    let log_rows = scene.host.capacities.log_rows;
    common::write(&mut scene.host.core, BATCH, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
}

impl World {
    /// The scene and a batch the GPU culls (flags `flags`) of the first cube with a drawable at each of `at`; its
    /// first frame is drawn without the cull. The kinds' room is `capacities`' (the host's when `None`).
    fn with(at: &[[f32; 16]], flags: u16, capacities: Option<Capacities>) -> World {
        let mut scene = Scene::new();
        let batch = scene.host.batch(scene.made.first.1, scene.made.material_handle);
        set_batch_flags(&mut scene, batch, flags);
        let made = at.iter().map(|world| drawable(&mut scene, batch, *world, true)).collect();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&capacities.unwrap_or(scene.host.capacities)));
        scene.end(&mut kinds);
        World { scene, kinds, made, batch, far: FAR }
    }

    /// Five cubes in a row in front of the camera.
    fn new() -> World {
        World::with(&row(5), CULLED_BATCH, None)
    }

    fn kind(&self) -> &InstanceCull {
        // Registry, Skin, ClusterShadowCull, CrowdShadowCull, then the cull
        &self.kinds.1 .1 .1 .1 .0
    }

    /// One frame: the GPU cull asked for or not, the camera's pass with `pass` flags, and `between` run between
    /// the frame's plan and its execution.
    fn frame_with(&mut self, cull: bool, pass: u16, between: impl FnOnce(&mut Scene)) -> Frame {
        self.frame_of(cull, pass, |_| {}, between)
    }

    /// [`Self::frame_with`], with `before` run between the frame's begin and its plan: what the host writes of the
    /// frame's rows.
    fn frame_of(
        &mut self,
        cull: bool,
        pass: u16,
        before: impl FnOnce(&mut Scene),
        between: impl FnOnce(&mut Scene),
    ) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.device.take();
        self.scene.begin();
        if cull {
            self.scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
        }
        // SAFETY: `cell` checks the row; each column is written with its own cell type.
        unsafe {
            common::cell::<u16>(&mut self.scene.host.core, PASSES, PassRow::flags.index(), 0).write(pass);
            common::cell::<f32>(&mut self.scene.host.core, VIEW_ROWS, View::far.index(), 0).write(self.far);
        }
        before(&mut self.scene);
        self.scene.host.plan();
        between(&mut self.scene);
        let status = self.scene.execute(&mut self.kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        Frame {
            log: self.scene.device.inner.take_log(),
            writes: self.scene.device.take_writes(),
        }
    }

    /// A frame of a view the GPU culls.
    fn culled(&mut self) -> Frame {
        self.frame_with(true, 0, |_| {})
    }

    fn buffer(&self, name: &str) -> Option<BufferId> {
        self.scene.host.core.graph.buffer(name).map(|buffer| buffer.id)
    }

    /// The words the frame wrote into graph buffer `name`, each write with its byte offset.
    fn written(&self, frame: &Frame, name: &str) -> Vec<(u64, Vec<u32>)> {
        let id = self.buffer(name).unwrap_or_else(|| panic!("no buffer {name}"));
        frame
            .writes
            .iter()
            .filter(|(buffer, ..)| *buffer == id)
            .map(|(_, offset, bytes)| (*offset, words(bytes)))
            .collect()
    }

    /// The one write of the frame into `name`, from the buffer's start.
    fn upload(&self, frame: &Frame, name: &str) -> Vec<u32> {
        let mut written = self.written(frame, name);
        assert_eq!(written.len(), 1, "{name} is written once");
        let (offset, words) = written.remove(0);
        assert_eq!(offset, 0, "{name}");
        words
    }

    /// The buffer bound at `binding` of group 2 of `draw`: its instances.
    fn instances_of(&self, draw: &DrawRecord) -> Option<BufferId> {
        let entries = self.scene.device.inner.bind_group(draw.bind_groups[2])?;
        entries.iter().find_map(|entry| match entry.resource {
            BindingResource::Buffer { buffer, .. } if entry.binding == 0 => Some(buffer),
            _ => None,
        })
    }

    /// What `draw` binds as its instances (binding 0 of its group 2): the buffer, the byte it is bound from and
    /// the bytes bound (0: to the buffer's end).
    fn bound_of(&self, draw: &DrawRecord) -> Option<(BufferId, u64, u64)> {
        let entries = self.scene.device.inner.bind_group(draw.bind_groups[2])?;
        entries.iter().find_map(|entry| match entry.resource {
            BindingResource::Buffer { buffer, offset, size } if entry.binding == 0 => Some((buffer, offset, size)),
            _ => None,
        })
    }

    fn world_of(&mut self, drawable: u32) -> [f32; 16] {
        common::world(&mut self.scene.host.core, drawable)
    }

    fn bounds_of(&mut self, drawable: u32) -> [f32; 8] {
        common::read(&mut self.scene.host.core, 1, Drawable::world_bounds.index(), common::row(drawable))
    }
}

fn words(bytes: &[u8]) -> Vec<u32> {
    bytes
        .chunks_exact(4)
        .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
        .collect()
}

/// `count` unit cubes in a row across the camera's view, 4 m in front of the scene's origin.
fn row(count: usize) -> Vec<[f32; 16]> {
    (0..count).map(|i| cube_at([i as f32 * 1.5 - 3.0, 0.0, 4.0], 1.0)).collect()
}

/// The frame's device passes in the order they were recorded: each render pass's label, and each compute pass's
/// at its place among them.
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

fn draws_of<'a>(log: &'a DrawLog, label: &'a str) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .collect()
}

/// What the drawables of these scenes are to the light.
const LAYERS: u32 = lit::LAYERS_ALL;
const LIT: u32 = 0;

/// The record `write_instance` makes of a still instance at `world`.
fn record(world: &[f32; 16], flags: u32, fade: f32, lightmap: [f32; 4]) -> Vec<u32> {
    let mut out = [0u32; INSTANCE_WORDS];
    let values = InstanceValues { world, prev_world: world, flags, fade, layers: LAYERS, lit: LIT, lightmap };
    write_instance(&values, &mut out);
    out.to_vec()
}

#[test]
fn a_culled_batch_is_drawn_indirect_from_the_records_the_kernel_keeps_each_row_once() {
    let mut world = World::new();
    for _ in 0..WARM {
        world.culled();
    }
    let kept_all = world.kind().kept_all();
    let frame = world.culled();
    let (culled, args) = (world.buffer(CULLED).expect("culled"), world.buffer(ARGS).expect("args"));

    // the kernel: one compute pass before the geometry pass, a view's two dispatches in it (five items and one
    // draw: a workgroup each), its block at the buffer's start
    let passes = order(&frame.log);
    let kernel = passes.iter().position(|&label| label == LABEL).unwrap_or_else(|| panic!("{passes:?}"));
    assert_eq!(passes.iter().filter(|&&label| label == LABEL).count(), 1, "{passes:?}");
    assert!(kernel < passes.iter().position(|&label| label == GEOMETRY).expect("geometry"), "{passes:?}");
    let compute = frame.log.computes.iter().find(|compute| compute.label == LABEL).expect("the kernel");
    assert!(compute.submitted);
    let groups: Vec<[u32; 3]> = compute.dispatches.iter().map(|dispatch| dispatch.groups).collect();
    assert_eq!(groups, [[1, 1, 1], [1, 1, 1]]);
    for dispatch in &compute.dispatches {
        assert_eq!((dispatch.offset_count, dispatch.offsets[0]), (1, 0));
    }
    assert_ne!(compute.dispatches[0].pipeline, compute.dispatches[1].pipeline, "two entry points");
    // it ran: nothing was written over what it keeps
    assert_eq!(world.kind().kept_all(), kept_all);
    assert_eq!(world.written(&frame, CULLED), []);

    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        // the batch's one draw, indirect: its arguments the kernel's first, its instances the records kept
        let indirect: Vec<&&DrawRecord> = draws.iter().filter(|draw| draw.indirect.is_some()).collect();
        assert_eq!(indirect.len(), 1, "{label}");
        assert_eq!(indirect[0].indirect, Some((args, 0)), "{label}");
        assert_eq!(world.instances_of(indirect[0]), Some(culled), "{label}");
        // the scene's other cubes are drawn as they were, from the packed records (the mover, the floor, and the
        // special batch's two instances, which no flag gives to the GPU), and none of them is the batch's: a row
        // the GPU decides for is drawn once
        let direct: Vec<&&DrawRecord> = draws
            .iter()
            .filter(|draw| draw.indirect.is_none() && draw.count == CUBE_INDICES)
            .collect();
        let mut counts: Vec<u32> = direct.iter().map(|draw| draw.instance_count).collect();
        counts.sort();
        assert_eq!(counts, [1, 1, 2], "{label}");
        for draw in &direct {
            assert_ne!(world.instances_of(draw), Some(culled), "{label}");
        }
        // the same mesh and material as the special batch's: the same pipeline, culled or not
        let special = direct.iter().find(|draw| draw.instance_count == 2).expect("the special batch");
        assert_eq!(indirect[0].pipeline, special.pipeline, "{label}");
        assert_eq!(indirect[0].index_buffer, special.index_buffer, "{label}");
    }

    // what the kernel reads: the batch's five records in a region at record 0, an item each
    let made = world.made.clone();
    let records = world.upload(&frame, RECORDS);
    assert_eq!(records.len(), 5 * INSTANCE_WORDS);
    let items = world.upload(&frame, ITEMS);
    assert_eq!(items.len(), 5 * ITEM_WORDS);
    for (at, &drawable) in made.iter().enumerate() {
        let matrix = world.world_of(drawable);
        assert_eq!(records[at * INSTANCE_WORDS..][..INSTANCE_WORDS], record(&matrix, 0, 0.0, [0.0; 4]), "record {at}");
        let item = &items[at * ITEM_WORDS..][..ITEM_WORDS];
        // its box this frame is the drawable's, which holds the cube
        let bounds = world.bounds_of(drawable);
        let lo = [item[ITEM_LO], item[ITEM_LO + 1], item[ITEM_LO + 2]].map(f32::from_bits);
        let hi = [item[ITEM_HI], item[ITEM_HI + 1], item[ITEM_HI + 2]].map(f32::from_bits);
        assert_eq!((lo, hi), ([bounds[0], bounds[1], bounds[2]], [bounds[4], bounds[5], bounds[6]]), "item {at}");
        assert!(lo[0] < matrix[12] && matrix[12] < hi[0] && lo[2] < 4.0 && 4.0 < hi[2], "item {at}: {lo:?} {hi:?}");
        // region 0, where it was the frame before, its record its place in the region
        assert_eq!(item[ITEM_REGION], ITEM_STILL, "item {at}");
        assert_eq!(item[ITEM_RECORD], at as u32, "item {at}");
    }
    assert_eq!(world.upload(&frame, REGIONS), [0, 5, 0, 0]);
    // the draw: the cube's indices, no instance until the kernel counts them, 12 triangles an instance
    assert_eq!(world.upload(&frame, ARGS), [CUBE_INDICES, 0, 0, 0, 0, 0, CUBE_INDICES / 3, 0]);
    assert_eq!(world.upload(&frame, COUNTERS), vec![0; VIEWS_MOST * COUNTER_WORDS]);

    // the view's block: its items and its draw, and the pyramid of the frame before at the place it was laid out
    let block = world.upload(&frame, VIEWS);
    assert_eq!(block, world.kind().block(0));
    assert_eq!(block[VIEW_FLAGS], VIEW_TESTS);
    assert_eq!(
        [block[VIEW_FIRST_ITEM], block[VIEW_ITEMS], block[VIEW_FIRST_DRAW], block[VIEW_DRAWS], block[VIEW_SLOT]],
        [0, 5, 0, 1, 0]
    );
    assert_eq!([block[VIEW_PYRAMID_WIDTH], block[VIEW_PYRAMID_HEIGHT], block[VIEW_PYRAMID_FIRST]], [640, 360, 0]);
    assert_eq!(block[VIEW_PYRAMID_TOP], pyramid_start(640, 360, pyramid_levels(640, 360) - 1));
    // the clip the frame before drew with (the scene's is the identity), a still eye, a perspective view's metres
    let clip: Vec<f32> = block[VIEW_CLIP..VIEW_CLIP + 16].iter().map(|&word| f32::from_bits(word)).collect();
    assert_eq!(clip, gbuffer_host::at_x(0.0));
    assert_eq!(f32::from_bits(block[VIEW_GROW]), 0.0);
    assert_eq!(f32::from_bits(block[VIEW_NEAR]), 0.1);
    assert_eq!(f32::from_bits(block[VIEW_UNPROJECT_B]), 10.0);

    // the counters are read back, every slot's, and were answered: a count the kernel made is the kind's
    let counters = world.buffer(COUNTERS).expect("counters");
    let asked: Vec<(u64, u64)> = frame
        .log
        .readbacks
        .iter()
        .filter(|readback| readback.desc.source == counters)
        .map(|readback| (readback.desc.offset, readback.desc.size))
        .collect();
    assert_eq!(asked, [(0, COUNTERS_BYTES)]);
    assert!(world.kind().counted().frame.is_some());
}

#[test]
fn a_frame_whose_kernel_did_not_run_draws_every_instance_and_a_views_first_frame_tests_nothing() {
    let mut world = World::new();
    // the scene's own pipelines are made in frames the GPU does not cull
    for _ in 0..WARM {
        world.frame_with(false, 0, |_| {});
    }
    // the first frame the GPU culls: the kernel's pipelines are not made yet
    let frame = world.culled();
    assert!(!frame.log.computes.iter().any(|compute| compute.label == LABEL));
    assert_eq!(world.kind().kept_all(), 1);
    // the records given are written as the records kept, and each draw is given its region's instances
    let made = world.made.clone();
    let kept = world.upload(&frame, CULLED);
    assert_eq!(kept.len(), 5 * INSTANCE_WORDS);
    for (at, &drawable) in made.iter().enumerate() {
        let matrix = world.world_of(drawable);
        assert_eq!(kept[at * INSTANCE_WORDS..][..INSTANCE_WORDS], record(&matrix, 0, 0.0, [0.0; 4]), "record {at}");
    }
    let args = world.written(&frame, ARGS);
    assert_eq!(args.last().expect("written").1, [CUBE_INDICES, 5, 0, 0, 0, 0, CUBE_INDICES / 3, 0]);
    // drawn all the same, indirect
    let (culled, args) = (world.buffer(CULLED).expect("culled"), world.buffer(ARGS).expect("args"));
    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        let indirect: Vec<&&DrawRecord> = draws.iter().filter(|draw| draw.indirect.is_some()).collect();
        assert_eq!(indirect.len(), 1, "{label}");
        assert_eq!(indirect[0].indirect, Some((args, 0)), "{label}");
        assert_eq!(world.instances_of(indirect[0]), Some(culled), "{label}");
    }
    // no pyramid of the frame before: the view's first frame tests nothing
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, 0);
    // the frame after has the pyramid this one kept, where this one laid it out
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS);
    // once the kernel runs nothing is written for it, and the count of such frames stands
    for _ in 0..WARM {
        world.culled();
    }
    let kept_all = world.kind().kept_all();
    let frame = world.culled();
    assert!(frame.log.computes.iter().any(|compute| compute.label == LABEL));
    assert_eq!(world.kind().kept_all(), kept_all);
    assert_eq!(world.written(&frame, CULLED), []);
}

#[test]
fn a_view_whose_place_or_projection_changed_tests_nothing_for_a_frame() {
    let mut world = World::new();
    world.culled();
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS);
    // the view draws in another rectangle (what a resize does to it): the pyramid kept is of the old one
    world.scene.host.views[0].rect = [0.0, 0.0, 0.5, 1.0];
    world.culled();
    let block = *world.kind().block(0);
    assert_eq!(block[VIEW_FLAGS] & VIEW_TESTS, 0, "the frame of the change");
    assert_eq!(block[VIEW_PYRAMID_WIDTH], 0);
    world.culled();
    let block = *world.kind().block(0);
    assert_eq!(block[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS, "the frame after");
    assert_eq!([block[VIEW_PYRAMID_WIDTH], block[VIEW_PYRAMID_HEIGHT]], [320, 360]);
    // another far plane: the frame before's depth is not unprojected with this frame's projection
    world.far = 250.0;
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, 0, "the frame the projection changed");
    world.culled();
    let block = *world.kind().block(0);
    assert_eq!(block[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS);
    assert_eq!(f32::from_bits(block[VIEW_UNPROJECT_A]), 1.0 / 250.0 - 1.0 / 0.1);
    // a frame the GPU does not cull in between: the pyramid kept after it is not the frame before's
    world.frame_with(false, 0, |_| {});
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, 0, "after a frame with no cull");
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS);
}

#[test]
fn a_device_made_again_tests_nothing_in_its_first_frame_and_draws_every_instance() {
    let mut world = World::new();
    for _ in 0..WARM {
        world.culled();
    }
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, VIEW_TESTS);
    let kept_all = world.kind().kept_all();
    world.scene.restore();
    world.scene.commit_meshes();
    let frame = world.culled();
    // the same places as the frame before, on a device whose buffers are new: the block does not ask
    let block = world.written(&frame, VIEWS);
    assert_eq!(block.len(), 1);
    assert_eq!(block[0].1[VIEW_FLAGS] & VIEW_TESTS, 0);
    // and its pipelines are new: the kernel did not run, and every instance is drawn
    assert_eq!(world.kind().kept_all(), kept_all + 1);
    let args = world.written(&frame, ARGS);
    assert_eq!(args.last().expect("written").1[ARGS_INSTANCES], 5);
}

/// The frame draws the batch as before the task: one direct draw of its five instances from the packed records in
/// each scene pass, no kernel, no buffer of the cull's.
fn assert_drawn_whole(world: &World, frame: &Frame) {
    assert!(!frame.log.computes.iter().any(|compute| compute.label == LABEL));
    assert_eq!(world.buffer(CULLED), None);
    assert_eq!(world.buffer(ARGS), None);
    assert_eq!(world.kind().plan().draw_count(), 0);
    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        assert!(draws.iter().all(|draw| draw.indirect.is_none()), "{label}");
        let mut counts: Vec<u32> = draws
            .iter()
            .filter(|draw| draw.count == CUBE_INDICES)
            .map(|draw| draw.instance_count)
            .collect();
        counts.sort();
        assert_eq!(counts, [1, 1, 2, 5], "{label}");
    }
}

#[test]
fn a_view_the_gpu_does_not_cull_draws_every_instance_as_before() {
    let mut world = World::new();
    for _ in 0..WARM {
        world.culled();
    }
    // a `SEEN_ONLY` pass in a frame that culls: a capture tool's view, a camera with `occlusionCulling` off
    let frame = world.frame_with(true, pass_flags::SEEN_ONLY, |_| {});
    assert_drawn_whole(&world, &frame);
    // and back: the frame after tests nothing (no pyramid was kept for the view), the one after does
    world.culled();
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, 0);
}

#[test]
fn a_frame_that_does_not_ask_for_the_cull_draws_every_instance_as_before() {
    let mut world = World::new();
    for _ in 0..WARM {
        world.culled();
    }
    // the tier's occlusion buffer off: the host does not set `GPU_CULLING`, whatever the pass's flags
    let frame = world.frame_with(false, 0, |_| {});
    assert_drawn_whole(&world, &frame);
    let frame = world.frame_with(false, pass_flags::SEEN_ONLY, |_| {});
    assert_drawn_whole(&world, &frame);
}

#[test]
fn the_records_keep_each_instances_crossfade_and_lightmap_rectangle() {
    let flags = CULLED_BATCH | batch_flags::FADE | batch_flags::LIGHTMAP;
    let mut world = World::with(&row(3), flags, None);
    let st = [0.25f32, 0.5, 0.125, 0.75];
    let mut last = None;
    for _ in 0..WARM {
        last = Some(world.frame_with(true, 0, |scene| {
            // as the batch stage writes them for a fading, lightmapped batch's entries
            let table = Instance::DESC.id;
            for entry in 0..render_core::scene::capacity(&scene.host.core.scene, table) as usize {
                // SAFETY: `cell` checks the row; each column is written with its own cell type.
                unsafe {
                    common::cell::<f32>(&mut scene.host.core, table, Instance::inst_fade.index(), entry).write(-5.0);
                    common::cell::<[f32; 4]>(&mut scene.host.core, table, Instance::inst_st.index(), entry).write(st);
                }
            }
        }));
    }
    let frame = last.expect("a frame");
    let records = world.upload(&frame, RECORDS);
    assert_eq!(records.len(), 3 * INSTANCE_WORDS);
    let made = world.made.clone();
    for (at, &drawable) in made.iter().enumerate() {
        let matrix = world.world_of(drawable);
        let expected = record(&matrix, 0, -5.0, st);
        assert_eq!(expected[33], (-5.0f32).to_bits());
        assert_ne!(expected[36..40], [0; 4]);
        assert_eq!(records[at * INSTANCE_WORDS..][..INSTANCE_WORDS], expected, "record {at}");
    }
    assert_eq!(draws_of(&frame.log, GEOMETRY).iter().filter(|draw| draw.indirect.is_some()).count(), 1);
}

#[test]
fn an_instance_that_moved_or_that_may_not_be_hidden_is_kept_untested() {
    let mut world = World::new();
    // a sixth drawable of the batch whose renderer's occlusion is "none"
    let batch = world.batch;
    world.scene.begin();
    let never = drawable(&mut world.scene, batch, cube_at([4.5, 0.0, 4.0], 1.0), false);
    world.scene.end(&mut world.kinds);
    world.made.push(never);
    for _ in 0..WARM {
        world.culled();
    }
    // the second one moves in the frame looked at: it is not where the pyramid drew it
    let mover = world.made[1];
    let frame = world.frame_with(true, 0, |_| {});
    let still = world.upload(&frame, ITEMS);
    let moved = {
        let log_rows = world.scene.host.capacities.log_rows;
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        world.scene.begin();
        world.scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
        let group = common::group("TRANSFORM");
        let to = cube_at([-1.5, 0.5, 4.0], 1.0);
        common::write(&mut world.scene.host.core, 1, Drawable::world.index(), common::row(mover), to, group, log_rows);
        world.scene.host.plan();
        assert_eq!(world.scene.execute(&mut world.kinds), Status::Ok);
        let frame = Frame {
            log: world.scene.device.inner.take_log(),
            writes: world.scene.device.take_writes(),
        };
        world.upload(&frame, ITEMS)
    };
    let tested = |items: &[u32]| -> Vec<bool> {
        items.chunks_exact(ITEM_WORDS).map(|item| item[ITEM_REGION] & ITEM_STILL != 0).collect()
    };
    assert_eq!(tested(&still), [true, true, true, true, true, false], "the one that may not be hidden");
    assert_eq!(tested(&moved), [true, false, true, true, true, false], "and the one that moved");
    // the frame after, it is still again
    let frame = world.culled();
    assert_eq!(tested(&world.upload(&frame, ITEMS)), [true, true, true, true, true, false]);
}

/// Gives each of `drawables` a visibility slot (its place in the list) and writes view 0's `hidden` for it: 2, the
/// value of a row the CPU's occlusion hides, for those `hides` names; 0 for the others.
fn hide(scene: &mut Scene, drawables: &[u32], hides: &[usize]) {
    let log_rows = scene.host.capacities.log_rows;
    let (column, group) = (Drawable::vis_slot.index(), common::group("FLAGS"));
    for (slot, &drawable) in drawables.iter().enumerate() {
        common::write(&mut scene.host.core, 1, column, common::row(drawable), slot as u32, group, log_rows);
        let hidden = if hides.contains(&slot) { 2u8 } else { 0 };
        // SAFETY: `cell` checks the row; the column's cells are bytes.
        unsafe {
            common::cell::<u8>(&mut scene.host.core, ViewInputs::DESC.id, ViewInputs::hidden.index(), slot).write(hidden);
        }
    }
}

#[test]
fn an_instance_the_cpu_hides_is_given_to_no_culled_view_still_or_moving_from_the_views_first_frame() {
    // (ruling R147) five cubes of a batch the GPU culls; the CPU's occlusion hides the second and the fourth
    let mut world = World::new();
    world.scene.host.capacities.vis_slots = 8;
    let made = world.made.clone();
    const HIDDEN: [usize; 2] = [1, 3];
    // the scene's own pipelines are made in frames the GPU does not cull
    for _ in 0..WARM {
        world.frame_with(false, 0, |_| {});
    }
    // The view's first frame of the cull: no pyramid, no kernel, so every record given is drawn. The hidden two
    // are not given.
    let frame = world.frame_of(true, 0, |scene| hide(scene, &made, &HIDDEN), |_| {});
    assert_eq!(world.kind().kept_all(), 1);
    assert_eq!(world.kind().block(0)[VIEW_FLAGS] & VIEW_TESTS, 0);
    let seen = [made[0], made[2], made[4]];
    let kept = world.upload(&frame, CULLED);
    assert_eq!(kept.len(), 3 * INSTANCE_WORDS, "the view's first frame draws no hidden row");
    for (at, &drawable) in seen.iter().enumerate() {
        let matrix = world.world_of(drawable);
        assert_eq!(kept[at * INSTANCE_WORDS..][..INSTANCE_WORDS], record(&matrix, 0, 0.0, [0.0; 4]), "record {at}");
    }
    assert_eq!(world.written(&frame, ARGS).last().expect("written").1, [CUBE_INDICES, 3, 0, 0, 0, 0, CUBE_INDICES / 3, 0]);

    // Once the kernel runs: one of the hidden two moves every frame (the kernel tests no instance that moved: given,
    // it would be drawn), the other stands still. Neither is an item of the view.
    let mover = made[HIDDEN[1]];
    let mut last = None;
    for step in 0..WARM {
        let to = cube_at([1.5, 0.01 * (step + 1) as f32, 4.0], 1.0);
        let made = &made;
        last = Some(world.frame_of(
            true,
            0,
            |scene| {
                hide(scene, made, &HIDDEN);
                let (log_rows, group) = (scene.host.capacities.log_rows, common::group("TRANSFORM"));
                common::write(&mut scene.host.core, 1, Drawable::world.index(), common::row(mover), to, group, log_rows);
            },
            |_| {},
        ));
    }
    let frame = last.expect("a frame");
    assert!(frame.log.computes.iter().any(|compute| compute.label == LABEL), "the kernel ran");
    let items = world.upload(&frame, ITEMS);
    assert_eq!(items.len(), 3 * ITEM_WORDS, "the hidden two are no items, still or moving");
    assert!(items.chunks_exact(ITEM_WORDS).all(|item| item[ITEM_REGION] & ITEM_STILL != 0));
    let given = world.upload(&frame, RECORDS);
    assert_eq!(given.len(), 3 * INSTANCE_WORDS);
    for (at, &drawable) in seen.iter().enumerate() {
        let matrix = world.world_of(drawable);
        assert_eq!(given[at * INSTANCE_WORDS..][..INSTANCE_WORDS], record(&matrix, 0, 0.0, [0.0; 4]), "record {at}");
    }

    // a view the GPU does not cull lists them no more than before: three instances, direct
    let frame = world.frame_of(false, pass_flags::SEEN_ONLY, |scene| hide(scene, &made, &HIDDEN), |_| {});
    let cubes: Vec<u32> = draws_of(&frame.log, GEOMETRY)
        .iter()
        .filter(|draw| draw.indirect.is_none() && draw.count == CUBE_INDICES)
        .map(|draw| draw.instance_count)
        .collect();
    assert!(cubes.contains(&3), "{cubes:?}");
}

#[test]
fn a_range_of_both_handednesses_is_one_region_drawn_twice() {
    let mut mirrored = cube_at([1.5, 0.0, 4.0], 1.0);
    mirrored[0] = -1.0;
    let mut world = World::with(&[cube_at([-1.5, 0.0, 4.0], 1.0), mirrored], CULLED_BATCH, None);
    let mut last = None;
    for _ in 0..WARM {
        last = Some(world.culled());
    }
    let frame = last.expect("a frame");
    // one region of the two records, and a draw a side of it: each draw leaves the other side out in its vertex
    // stage, as the mesh kinds' split does
    assert_eq!(world.upload(&frame, REGIONS), [0, 2, 0, 0]);
    let draw = [CUBE_INDICES, 0, 0, 0, 0, 0, CUBE_INDICES / 3, 0];
    assert_eq!(world.upload(&frame, ARGS), [draw, draw].concat());
    let args = world.buffer(ARGS).expect("args");
    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        let indirect: Vec<&&DrawRecord> = draws.iter().filter(|draw| draw.indirect.is_some()).collect();
        let offsets: Vec<Option<(BufferId, u64)>> = indirect.iter().map(|draw| draw.indirect).collect();
        assert_eq!(offsets, [Some((args, 0)), Some((args, u64::from(ARGS_BYTES)))], "{label}");
        // the mirrored side's pipeline winds the other way
        assert_ne!(indirect[0].pipeline, indirect[1].pipeline, "{label}");
    }
}

/// A world whose culled batch is the cube in two halves with a material each, the second with the geometry flags
/// `second`.
fn two_materials(second: u8) -> World {
    let mut scene = Scene::new();
    let materials = [
        scene.host.material(material_surface::OPAQUE, material_flags::CASTS),
        scene.host.material(material_surface::OPAQUE, material_flags::CASTS),
    ];
    let log_rows = scene.host.capacities.log_rows;
    let column = Material::geometry_flags.index();
    common::write(&mut scene.host.core, MATERIAL, column, common::row(materials[1]), second, 1, log_rows);
    let batch = scene.host.two_slot_batch(scene.made.first.1, materials);
    set_batch_flags(&mut scene, batch, CULLED_BATCH);
    let made = row(3).iter().map(|world| drawable(&mut scene, batch, *world, true)).collect();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    World { scene, kinds, made, batch, far: FAR }
}

#[test]
fn a_multi_material_batch_packs_once_for_each_value_of_the_geometry_flags() {
    // two submeshes whose materials carry one value: one region, a draw a submesh
    let mut world = two_materials(0);
    let mut last = None;
    for _ in 0..WARM {
        last = Some(world.culled());
    }
    let frame = last.expect("a frame");
    assert_eq!(world.upload(&frame, REGIONS), [0, 3, 0, 0]);
    // (the host's first submesh is the whole cube, its second the cube's second half)
    let half = CUBE_INDICES / 2;
    let whole = [CUBE_INDICES, 0, 0, 0, 0, 0, CUBE_INDICES / 3, 0];
    let args = world.upload(&frame, ARGS);
    assert_eq!(args, [whole, [half, 0, half, 0, 0, 0, half / 3, 0]].concat());
    assert_eq!(world.upload(&frame, ITEMS).len(), 3 * ITEM_WORDS);

    // two values: a region each, the second at the next multiple of the alignment, each record with its flags
    let mut world = two_materials(1);
    let mut last = None;
    for _ in 0..WARM {
        last = Some(world.culled());
    }
    let frame = last.expect("a frame");
    assert_eq!(world.upload(&frame, REGIONS), [0, 3, 0, 0, REGION_ALIGN, 3, 0, 0]);
    let args = world.upload(&frame, ARGS);
    assert_eq!(args, [whole, [half, 0, half, 0, 0, 1, half / 3, 0]].concat());
    let records = world.upload(&frame, RECORDS);
    assert_eq!(records.len(), (REGION_ALIGN as usize + 3) * INSTANCE_WORDS);
    let items = world.upload(&frame, ITEMS);
    assert_eq!(items.len(), 6 * ITEM_WORDS);
    for at in 0..3 {
        assert_eq!(records[at * INSTANCE_WORDS + 32], 0, "record {at} of the first region");
        assert_eq!(records[(REGION_ALIGN as usize + at) * INSTANCE_WORDS + 32], 1, "record {at} of the second");
        let item = &items[(3 + at) * ITEM_WORDS..][..ITEM_WORDS];
        assert_eq!(item[ITEM_REGION], 1 | ITEM_STILL);
        assert_eq!(item[ITEM_RECORD], REGION_ALIGN + at as u32);
    }
    // each draw names its region's first record and its room: what the scene passes bind of the records kept
    let slot = world.kind().plan().views()[0];
    assert_eq!((slot.items, slot.draws), (6, 2));
    assert_eq!(world.kind().plan().region_of(1), (REGION_ALIGN, 3));
}

/// The frame's indirect draws of the pass labelled `label`, each with the region its arguments name (its first
/// record and its room, from the frame's uploads) and what it binds as its instances.
fn regions_bound(world: &World, frame: &Frame, label: &str) -> Vec<((u32, u32), Option<(BufferId, u64, u64)>)> {
    let args = world.written(frame, ARGS).last().expect("the arguments").1.clone();
    let regions = world.upload(frame, REGIONS);
    draws_of(&frame.log, label)
        .iter()
        .filter_map(|draw| draw.indirect.map(|(_, offset)| (offset as usize / 4, *draw)))
        .map(|(at, draw)| {
            let region = args[at + ARGS_REGION] as usize * REGION_WORDS;
            ((regions[region + REGION_FIRST], regions[region + REGION_INSTANCES]), world.bound_of(draw))
        })
        .collect()
}

#[test]
fn each_culled_draw_binds_its_own_region_of_the_records_kept() {
    const STRIDE: u64 = INSTANCE_WORDS as u64 * 4;
    // two submeshes whose materials differ in the geometry flags: two regions of three records, a draw each
    let mut world = two_materials(1);
    // the scene's own pipelines are made in frames the GPU does not cull, so the first frame it culls draws
    for _ in 0..WARM {
        world.frame_with(false, 0, |_| {});
    }
    // that frame's kernel did not run: the records kept are written by the CPU, so what each draw reads is known
    let frame = world.culled();
    assert_eq!(world.kind().kept_all(), 1);
    let kept = world.upload(&frame, CULLED);
    let culled = world.buffer(CULLED).expect("culled");
    for label in [GEOMETRY, COLOUR] {
        let bound = regions_bound(&world, &frame, label);
        assert_eq!(
            bound,
            // from the region's first byte to the buffer's end (a length of 0; ruling R148)
            [
                ((0, 3), Some((culled, 0, 0))),
                ((REGION_ALIGN, 3), Some((culled, u64::from(REGION_ALIGN) * STRIDE, 0))),
            ],
            "{label}"
        );
        // an indirect draw's instances count from 0 of what it binds: the second draw's are the second region's
        // records (the flags its material carries), never the first region's
        for (region, ((_, instances), binding)) in bound.iter().enumerate() {
            let (_, offset, _) = binding.expect("bound");
            let read = &kept[(offset / 4) as usize..][..*instances as usize * INSTANCE_WORDS];
            assert_eq!(read.len(), 3 * INSTANCE_WORDS);
            for (at, record) in read.chunks_exact(INSTANCE_WORDS).enumerate() {
                assert_eq!(record[32], region as u32, "{label}: record {at} of draw {region}");
            }
        }
    }
    // every other draw binds what it bound: the packed records, whole
    let packed = world.bound_of(
        draws_of(&frame.log, GEOMETRY).iter().find(|draw| draw.indirect.is_none() && draw.count == CUBE_INDICES).expect("a cube"),
    );
    let (buffer, offset, size) = packed.expect("the packed records");
    assert_ne!(buffer, culled);
    assert_eq!((offset, size), (0, 0));

    // once the kernel runs the draws bind the same regions, and a steady frame makes no group for them
    for _ in 0..WARM {
        world.culled();
    }
    let frame = world.culled();
    assert!(frame.log.computes.iter().any(|compute| compute.label == LABEL));
    for label in [GEOMETRY, COLOUR] {
        let bound: Vec<_> = regions_bound(&world, &frame, label).iter().map(|(_, binding)| binding.expect("bound")).collect();
        assert_eq!(bound, [(culled, 0, 0), (culled, u64::from(REGION_ALIGN) * STRIDE, 0)], "{label}");
    }
    assert_eq!(frame.log.made_of(MadeKind::BindGroup).count(), 0);
}

#[test]
fn the_two_draws_of_a_region_of_both_handednesses_bind_the_one_region() {
    let mut mirrored = cube_at([1.5, 0.0, 4.0], 1.0);
    mirrored[0] = -1.0;
    let mut world = World::with(&[cube_at([-1.5, 0.0, 4.0], 1.0), mirrored], CULLED_BATCH, None);
    let mut last = None;
    for _ in 0..WARM {
        last = Some(world.culled());
    }
    let frame = last.expect("a frame");
    let culled = world.buffer(CULLED).expect("culled");
    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        let indirect: Vec<&&DrawRecord> = draws.iter().filter(|draw| draw.indirect.is_some()).collect();
        assert_eq!(indirect.len(), 2, "{label}");
        assert_eq!(world.bound_of(indirect[0]), Some((culled, 0, 0)), "{label}");
        // the same region: the same group, set once for the two draws
        assert_eq!(indirect[0].bind_groups[2], indirect[1].bind_groups[2], "{label}");
    }
}

/// A world's frames from its second on, the GPU cull asked for in each or in none: the frame the colour pass first
/// draws in, the frame the cull's kernel first runs in (if it did), and for each frame the labels of the render
/// and the compute pipelines the device was asked for in it.
fn first_frames(cull: bool) -> (usize, Option<usize>, Vec<(Vec<String>, Vec<String>)>) {
    let mut world = World::new();
    let (mut colour, mut kernel, mut made) = (None, None, Vec::new());
    for at in 0..40 {
        let frame = world.frame_with(cull, 0, |_| {});
        if colour.is_none() && !draws_of(&frame.log, COLOUR).is_empty() {
            colour = Some(at);
        }
        if kernel.is_none() && frame.log.computes.iter().any(|compute| compute.label == LABEL) {
            kernel = Some(at);
        }
        let labels = |kind| frame.log.made_of(kind).map(|made| made.label.clone()).collect::<Vec<_>>();
        made.push((labels(MadeKind::Pipeline), labels(MadeKind::ComputePipeline)));
    }
    (colour.expect("the colour pass drew"), kernel, made)
}

#[test]
fn the_kernels_are_made_after_the_pictures_pipelines_so_the_colour_pass_draws_when_it_did_without_the_cull() {
    let (plain, none, plain_made) = first_frames(false);
    let (culled, kernel, culled_made) = first_frames(true);
    assert_eq!(none, None);
    // the colour pass draws in the frame it drew in without the cull (ruling R149)
    assert_eq!(culled, plain, "without: {plain_made:?}\nwith: {culled_made:?}");
    // the picture's pipelines are asked of the device in the frames they were without the cull, each of them
    let render = |made: &[(Vec<String>, Vec<String>)]| made.iter().map(|(render, _)| render.clone()).collect::<Vec<_>>();
    assert_eq!(render(&culled_made), render(&plain_made));
    // and no kernel in a frame before the last of them: a kernel is started once no other pipeline waits
    let last_render = culled_made.iter().rposition(|(render, _)| !render.is_empty()).expect("pipelines");
    let first_kernel = culled_made.iter().position(|(_, compute)| !compute.is_empty()).expect("kernels");
    assert!(first_kernel >= last_render, "with: {culled_made:?}");
    // the kernels: the pyramid's twelve and the cull's two; the cull's kernel runs from the frame after its two
    // were made (until then every instance is drawn), which is after the picture began
    let kernels: usize = culled_made.iter().map(|(_, compute)| compute.len()).sum();
    assert_eq!(kernels, 14, "with: {culled_made:?}");
    let own = culled_made
        .iter()
        .rposition(|(_, compute)| compute.iter().any(|label| label.starts_with("instanceCull/")))
        .expect("the cull's kernels");
    let kernel = kernel.expect("the kernel ran");
    assert_eq!(kernel, own + 1, "with: {culled_made:?}");
    assert!(kernel > culled, "the cull begins after the picture");
}

#[test]
fn a_range_with_no_room_is_drawn_whole_and_counted() {
    // the kinds have room for four instances a frame: the batch's five do not fit
    let mut scene_room = Scene::new().host.capacities;
    scene_room.instances = 4;
    let mut world = World::with(&row(5), CULLED_BATCH, Some(scene_room));
    for _ in 0..WARM {
        world.culled();
    }
    let left = world.kind().left_whole();
    let frame = world.culled();
    assert_eq!(world.kind().left_whole(), left + 1);
    assert_eq!(world.kind().plan().left_whole(), 1);
    // drawn whole by the mesh kinds, never a part of it
    assert_drawn_whole(&world, &frame);
}

#[test]
fn the_indirect_draws_state_their_triangles_before_the_cull_until_a_count_is_read_back() {
    let mut world = World::new();
    let mut stated = Vec::new();
    for _ in 0..WARM + 4 {
        let answered = world.kind().counted().frame.is_some();
        world.culled();
        stated.push((answered, world.scene.host.core.frame.summary.triangles));
    }
    // the frames before the first answer state the batch's triangles whole in both scene passes; the frames after
    // state what the kernel counted, which on this device (no kernel runs) is nothing
    let first = stated.iter().position(|(answered, _)| *answered).expect("an answer came");
    assert!(first >= 2, "{stated:?}");
    let before = stated[first - 1].1;
    let after = stated[first].1;
    assert_eq!(before - after, 2 * 5 * CUBE_INDICES / 3, "{stated:?}");
    assert!(stated[first..].iter().all(|(_, triangles)| *triangles == after), "{stated:?}");
}
