//! The pass-spec runner (task D8a; `render_core::graph::spec`): passes declared as data and run on the compute seam,
//! on the null device, through kinds registered the way the engine's are (`pass_spec_host` holds the kinds and their
//! specs; `kinds_host` the scene). One spec of each shape the runner serves:
//!
//! - a compute pass with storage buffers (two entry points, a count's dispatch, a block uploaded each frame);
//! - an indirect dispatch whose sizes another spec's kernel wrote, with a history buffer read beside its write;
//! - a full-screen pass after the geometry pass, which reads what the kernels wrote and the depth;
//! - a readback, answered a later frame with the frame it was asked in;
//! - the depth pyramid's shape (the depth sampled in a compute pass, a part of one buffer a view);
//!
//! and what binds them: a spec's passes do not grow with its repetitions (R112), nothing of a spec runs until every
//! pipeline of it is ready, a spec that is not valid declares nothing, and a new device makes everything again.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::{Scene, COLOUR, GEOMETRY};
use pass_spec_host::{
    Kernels, Others, Single, FILL, FILL_LABEL, FILL_TIMING, GIVEN_LABEL, ITEM_BYTES, OUT_BYTES,
    OWN_VIEW, PARAMS_BYTES, PARAMS_STRIDE, PER_VIEW_LABEL, PICTURE_SIZE, SHOW_LABEL, SINGLE_RANGE,
    SPREAD_LABEL,
};
use render_core::graph::spec::{
    Bind, Binding, Create, Dispatch, Made, PassSpec, Source, Step, Target,
};
use render_core::graph::{names, BufferDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::{self, Pass};
use render_core::{frame, Status};
use render_device::{
    BindGroupEntry, BindGroupId, BindingResource, BufferId, ColorLoad, Device, TextureFormat,
    TextureSampleType, TextureViewDimension, DISPATCH_GROUPS_MOST,
};
use render_null::{ComputeRecord, DrawLog, PassRecord};

/// Frames before the one asserted on: the specs' layouts are made, their pipelines are ready, every buffer is made.
const WARM: usize = 8;

type WithKernels = render_core::kinds![Kernels; BuiltIn];
type WithOthers = render_core::kinds![Others; BuiltIn];
type WithSingle = render_core::kinds![Single; BuiltIn];

fn kernels(views: usize) -> WithKernels {
    And(
        Kernels {
            views,
            ..Kernels::default()
        },
        BuiltIn::default(),
    )
}

/// The scene's first frame and [`WARM`] more, with `kinds`.
fn warm<K: Kinds>(scene: &mut Scene, kinds: &mut K) {
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(kinds);
    for _ in 0..WARM {
        scene.frame(kinds);
    }
}

/// One more frame, and what the device recorded in it.
fn next<K: Kinds>(scene: &mut Scene, kinds: &mut K) -> DrawLog {
    scene.device.inner.take_log();
    scene.frame(kinds);
    scene.device.inner.take_log()
}

fn computes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a ComputeRecord> {
    log.computes
        .iter()
        .filter(|pass| pass.label == label)
        .collect()
}

fn passes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a PassRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .collect()
}

/// The frame's device passes in the order they were recorded (as `kinds_pilot`'s).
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

fn first_at(order: &[&str], label: &str) -> usize {
    order
        .iter()
        .position(|&name| name == label)
        .unwrap_or_else(|| panic!("no pass {label} in {order:?}"))
}

fn entries(scene: &Scene, group: BindGroupId) -> Vec<BindGroupEntry> {
    scene
        .device
        .inner
        .bind_group(group)
        .expect("a bind group")
        .to_vec()
}

/// The buffer bound at `binding` of `group`, and the bytes of it bound (0: to its end).
fn bound_buffer(scene: &Scene, group: BindGroupId, binding: u32) -> (BufferId, u64) {
    let entries = entries(scene, group);
    let entry = entries
        .iter()
        .find(|entry| entry.binding == binding)
        .unwrap_or_else(|| panic!("no binding {binding}"));
    match entry.resource {
        BindingResource::Buffer { buffer, size, .. } => (buffer, size),
        other => panic!("binding {binding} is {other:?}"),
    }
}

fn buffer_size(scene: &Scene, buffer: BufferId) -> u64 {
    scene.device.inner.buffer(buffer).expect("a buffer").size
}

// --- A compute pass with storage buffers --------------------------------------------------------------------------

#[test]
fn a_compute_spec_runs_its_entry_points_in_one_pass_over_the_buffers_it_declared() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);

    let fills = computes(&log, FILL_LABEL);
    assert_eq!(fills.len(), 1, "one device pass");
    let fill = fills[0];
    // the fixed step, then the step sized by the repetition's count: 100 items, 64 a workgroup
    let groups: Vec<[u32; 3]> = fill.dispatches.iter().map(|d| d.groups).collect();
    assert_eq!(groups, [[1, 1, 1], [2, 1, 1]]);
    assert!(fill.dispatches.iter().all(|d| d.indirect.is_none()));

    // two pipelines of one module, each its step's entry point, both of the spec's one layout
    let device = &scene.device.inner;
    let clear = device
        .compute_pipeline(fill.dispatches[0].pipeline)
        .expect("a kernel");
    let filled = device
        .compute_pipeline(fill.dispatches[1].pipeline)
        .expect("a kernel");
    assert_eq!(clear.entry, "clear");
    assert_eq!(filled.entry, "fill");
    assert_eq!(clear.shader, filled.shader, "one module");
    assert_eq!(clear.layouts.len(), 1);
    assert_eq!(clear.layouts, filled.layouts);
    assert_eq!(clear.label, "specFill/kernel/clear");

    // one bind group for both steps: the block (a repetition's part of it), the items, the sizes
    let group = fill.dispatches[0].bind_groups[0];
    assert_eq!(fill.dispatches[1].bind_groups[0], group);
    let bindings: Vec<u32> = entries(&scene, group).iter().map(|e| e.binding).collect();
    assert_eq!(bindings, [0, 1, 2]);
    let (params, params_bound) = bound_buffer(&scene, group, 0);
    let (items, items_bound) = bound_buffer(&scene, group, 1);
    let (sizes, _) = bound_buffer(&scene, group, 2);
    assert_eq!(params_bound, PARAMS_BYTES);
    assert_eq!(items_bound, 0, "the whole buffer");
    // sized by the frame's rows: one repetition, 100 items and one more a repetition
    assert_eq!(buffer_size(&scene, params), PARAMS_STRIDE);
    assert_eq!(buffer_size(&scene, items), ITEM_BYTES * 101);
    assert_eq!(buffer_size(&scene, sizes), 12);
    // the one dynamic offset, the first repetition's
    assert_eq!(fill.dispatches[0].offset_count, 1);
    assert_eq!(fill.dispatches[0].offsets[0], 0);
    // its timing tag names the spec's pass name
    let tag = fill.timestamp.expect("a timing tag");
    assert_eq!(
        tag,
        render_core::passes::timing_tag(scene.host.core.frame.settings.frame, FILL_TIMING)
    );
}

#[test]
fn a_spec_uploads_its_block_before_its_work_reads_it() {
    let mut scene = Scene::new();
    let mut kinds = kernels(2);
    warm(&mut scene, &mut kinds);
    scene.device.take_writes();
    let log = next(&mut scene, &mut kinds);
    let fill = computes(&log, FILL_LABEL)[0];
    let (params, _) = bound_buffer(&scene, fill.dispatches[0].bind_groups[0], 0);
    let frame = scene.host.core.frame.settings.frame;
    let written: Vec<(u64, Vec<u8>)> = scene
        .device
        .take_writes()
        .into_iter()
        .filter(|(buffer, ..)| *buffer == params)
        .map(|(_, offset, bytes)| (offset, bytes))
        .collect();
    assert_eq!(
        written,
        [
            (0, Kernels::params(frame, 0, 100).to_vec()),
            (PARAMS_STRIDE, Kernels::params(frame, 1, 101).to_vec()),
        ]
    );
}

#[test]
fn the_kernels_run_before_the_geometry_pass_and_the_full_screen_pass_after_it() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    let order = order(&log);
    let at = |label| first_at(&order, label);
    assert!(at(FILL_LABEL) < at(SPREAD_LABEL), "{order:?}");
    assert!(at(SPREAD_LABEL) < at(GEOMETRY), "{order:?}");
    assert!(at(GEOMETRY) < at(SHOW_LABEL), "{order:?}");
    assert!(at(SHOW_LABEL) < at(COLOUR), "{order:?}");
}

// --- An indirect dispatch whose sizes another pass wrote ------------------------------------------------------------

#[test]
fn an_indirect_dispatch_reads_its_sizes_from_the_buffer_another_spec_wrote_a_record_a_repetition() {
    let mut scene = Scene::new();
    let mut kinds = kernels(3);
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    let fill = computes(&log, FILL_LABEL)[0];
    let (sizes, _) = bound_buffer(&scene, fill.dispatches[0].bind_groups[0], 2);
    assert_eq!(buffer_size(&scene, sizes), 3 * 12);

    let spreads = computes(&log, SPREAD_LABEL);
    assert_eq!(spreads.len(), 1);
    let indirect: Vec<Option<(BufferId, u64)>> =
        spreads[0].dispatches.iter().map(|d| d.indirect).collect();
    assert_eq!(
        indirect,
        [Some((sizes, 0)), Some((sizes, 12)), Some((sizes, 24))]
    );
    // it reads the items the first spec's kernel wrote
    let (items_written, _) = bound_buffer(&scene, fill.dispatches[0].bind_groups[0], 1);
    let (items_read, _) = bound_buffer(&scene, spreads[0].dispatches[0].bind_groups[0], 0);
    assert_eq!(items_read, items_written);
}

#[test]
fn a_history_buffer_bound_to_read_is_the_one_the_frame_before_wrote() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    let mut before = None;
    for _ in 0..3 {
        let log = next(&mut scene, &mut kinds);
        let group = computes(&log, SPREAD_LABEL)[0].dispatches[0].bind_groups[0];
        let (written, _) = bound_buffer(&scene, group, 1);
        let (read, _) = bound_buffer(&scene, group, 2);
        assert_ne!(written, read, "two buffers, swapped each frame");
        assert_eq!(buffer_size(&scene, written), OUT_BYTES);
        if let Some(before) = before {
            assert_eq!(read, before, "what the frame before wrote");
        }
        before = Some(written);
    }
}

// --- A full-screen pass ---------------------------------------------------------------------------------------------

#[test]
fn a_full_screen_spec_draws_one_triangle_a_repetition_into_its_target_with_what_the_kernels_wrote() {
    let mut scene = Scene::new();
    let mut kinds = kernels(3);
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    let shows = passes(&log, SHOW_LABEL);
    assert_eq!(shows.len(), 1, "one device pass");
    let show = shows[0];
    assert_eq!(show.color.len(), 1);
    assert_eq!(show.color_load, [ColorLoad::Clear([0.0, 0.0, 0.0, 1.0])]);
    assert_eq!(show.color_store, [true]);
    assert_eq!(show.depth, None);

    // one triangle a repetition, in the repetition's rectangle of the target
    assert_eq!(show.draws.len(), 3);
    for (at, draw) in show.draws.iter().enumerate() {
        assert_eq!((draw.first, draw.count, draw.instance_count), (0, 3, 1));
        assert!(draw.vertex_buffers.iter().all(|buffer| buffer.is_null()));
        let x = 16 * at as u32;
        assert_eq!(draw.scissor, Some([x, 0, 16, PICTURE_SIZE[1]]));
        assert_eq!(
            draw.viewport,
            Some([x as f32, 0.0, 16.0, PICTURE_SIZE[1] as f32, 0.0, 1.0])
        );
    }

    // the runner's vertex stage and the step's fragment entry, into the target's format, with no vertex buffer
    let pipeline = scene
        .device
        .inner
        .pipeline(show.draws[0].pipeline)
        .expect("a pipeline");
    assert_eq!(pipeline.vertex_entry, "vs_fullscreen");
    assert_eq!(pipeline.fragment_entry.as_deref(), Some("fs_show"));
    assert_eq!(pipeline.color_formats, [TextureFormat::Rgba8Unorm]);
    assert!(pipeline.vertex_strides.is_empty());
    assert_eq!(pipeline.depth, None);
    assert_eq!(pipeline.label, "specShow/draw/fs_show");
    let text = scene.device.module_text(show.draws[0].pipeline);
    assert!(text.contains("fn vs_fullscreen("), "the runner's vertex stage");
    assert!(text.contains("fn fs_show("), "the spec's text");

    // what it reads: the buffer the kernel wrote this frame, the depth, a sampler of the run's
    let group = show.draws[0].bind_groups[0];
    let spread = computes(&log, SPREAD_LABEL)[0];
    let (out_written, _) = bound_buffer(&scene, spread.dispatches[0].bind_groups[0], 1);
    let (out_read, _) = bound_buffer(&scene, group, 0);
    assert_eq!(out_read, out_written);
    let entries = entries(&scene, group);
    assert!(matches!(
        entries[1].resource,
        BindingResource::TextureView(view) if !view.is_null()
    ));
    assert!(matches!(
        entries[2].resource,
        BindingResource::Sampler(sampler) if !sampler.is_null()
    ));
}

// --- A readback a frame late ----------------------------------------------------------------------------------------

#[test]
fn a_readback_is_answered_a_later_frame_with_the_frame_it_was_asked_in_and_that_frame_s_bytes() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    for _ in 0..6 {
        scene.frame(&mut kinds);
    }
    let kernels = &kinds.0;
    assert!(kernels.answered >= 6, "{} answers", kernels.answered);
    let answers = &kernels.answers[..kernels.answered.min(32)];
    let mut blocks = 0;
    let mut sizes = 0;
    for answer in answers {
        assert!(
            answer.asked < answer.taken,
            "never in the frame that asked: {answer:?}"
        );
        match answer.index {
            0 => {
                // the block as that frame uploaded it: its frame number is the one the answer carries
                assert_eq!(answer.len, 16);
                assert_eq!(answer.bytes, Kernels::params(answer.asked, 0, 100)[..16]);
                blocks += 1;
            }
            1 => {
                assert_eq!(answer.len, 12);
                sizes += 1;
            }
            other => panic!("readback {other}"),
        }
    }
    assert!(blocks > 0 && sizes > 0);
    let stats = kernels.fill.stats();
    assert_eq!(stats.readbacks_refused, 0);
    assert_eq!(stats.answers_dropped, 0);
    assert_eq!(stats.answers as usize, kernels.answered);
}

#[test]
fn a_readback_is_not_asked_for_while_as_many_as_the_spec_allows_are_on_their_way() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    let block = FILL.channel(0);
    let sizes = FILL.channel(1);
    let mut asked = [0usize; 2];
    let frames = 12;
    for _ in 0..frames {
        let log = next(&mut scene, &mut kinds);
        for readback in &log.readbacks {
            // after the kernel, in the frame's number
            assert_eq!(readback.desc.frame, scene.host.core.frame.settings.frame);
            if readback.desc.channel == block {
                assert_eq!((readback.desc.offset, readback.desc.size), (0, 16));
                asked[0] += 1;
            } else if readback.desc.channel == sizes {
                assert_eq!((readback.desc.offset, readback.desc.size), (0, 12));
                asked[1] += 1;
            } else {
                panic!("a readback of channel {:#x}", readback.desc.channel);
            }
        }
    }
    // two of the block may be on their way, so it is asked for every frame; one of the sizes, so it waits for its
    // answer (the null device answers two polls later)
    assert_eq!(asked[0], frames);
    assert!(asked[1] < frames, "{asked:?}");
    assert!(asked[1] >= frames / 4, "{asked:?}");
}

// --- R112: a spec's passes do not grow with its repetitions ---------------------------------------------------------

#[test]
fn a_spec_s_passes_do_not_grow_with_its_repetitions() {
    let mut counts = Vec::new();
    for views in [1usize, 3] {
        let mut scene = Scene::new();
        let mut kinds = kernels(views);
        warm(&mut scene, &mut kinds);
        let log = next(&mut scene, &mut kinds);
        let graph_passes = scene.host.core.graph.order().count();
        let fills = computes(&log, FILL_LABEL);
        let spreads = computes(&log, SPREAD_LABEL);
        let shows = passes(&log, SHOW_LABEL);
        assert_eq!((fills.len(), spreads.len(), shows.len()), (1, 1, 1));
        // every repetition's steps are in the one pass, each bound at its part of the block
        assert_eq!(fills[0].dispatches.len(), 2 * views);
        for (at, dispatch) in fills[0].dispatches.iter().enumerate() {
            let view = (at / 2) as u32;
            assert_eq!(dispatch.offsets[0], view * PARAMS_STRIDE as u32);
            if at % 2 == 1 {
                assert_eq!(dispatch.groups, [(100 + view).div_ceil(64), 1, 1]);
            }
            // one bind group, whatever the repetition: the offset is what differs
            assert_eq!(dispatch.bind_groups[0], fills[0].dispatches[0].bind_groups[0]);
        }
        assert_eq!(spreads[0].dispatches.len(), views);
        assert_eq!(shows[0].draws.len(), views);
        counts.push((graph_passes, log.computes.len(), log.passes.len()));
    }
    assert_eq!(counts[0], counts[1], "graph passes, compute passes, render passes");
}

// --- The repetition's view's instance, and a buffer the graph does not hold -----------------------------------------

#[test]
fn a_binding_of_the_repetition_s_view_uses_that_view_s_instance_and_the_frame_s_where_it_has_none() {
    let mut scene = Scene::new();
    let mut kinds: WithOthers = And(
        Others {
            views: [0, OWN_VIEW, 2],
            ..Others::default()
        },
        BuiltIn::default(),
    );
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    let touched = computes(&log, PER_VIEW_LABEL);
    assert_eq!(touched.len(), 1, "one pass for the three views");
    let dispatches = &touched[0].dispatches;
    assert_eq!(dispatches.len(), 3);
    // 64 by 16 texels, 8 by 8 a workgroup
    assert!(dispatches.iter().all(|d| d.groups == [8, 2, 1]));
    let buffers: Vec<BufferId> = dispatches
        .iter()
        .map(|d| bound_buffer(&scene, d.bind_groups[0], 0).0)
        .collect();
    assert_ne!(buffers[1], buffers[0], "view 1 has its own");
    assert_eq!(buffers[2], buffers[0], "view 2 has none: the frame's");
    let graph = &scene.host.core.graph;
    assert_eq!(
        graph.buffer(pass_spec_host::PER_VIEW_BUFFER).map(|b| b.id),
        Some(buffers[0])
    );
    assert_eq!(
        graph
            .buffer_in(pass_spec_host::PER_VIEW_BUFFER, OWN_VIEW)
            .map(|b| b.id),
        Some(buffers[1])
    );
}

#[test]
fn a_binding_of_a_buffer_the_kind_gives_binds_it_and_waits_until_there_is_one() {
    let mut scene = Scene::new();
    let mut kinds: WithOthers = And(Others::default(), BuiltIn::default());
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    let given = computes(&log, GIVEN_LABEL);
    assert_eq!(given.len(), 1);
    assert_eq!(given[0].dispatches[0].groups, [2, 1, 1]);
    let (buffer, _) = bound_buffer(&scene, given[0].dispatches[0].bind_groups[0], 0);
    assert_eq!(buffer, kinds.0.own);
    assert!(!buffer.is_null());

    // a kind with nothing to give: the spec waits, and records nothing
    static NOTHING_GIVEN: PassSpec<'static> = PassSpec {
        bindings: &[Binding::new(0, Source::Given(3), Bind::StorageReadWrite)],
        steps: &[Step {
            entry: "touch",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        }],
        module: "@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(1) fn touch() { data[0] = 1u; }
",
        ..PassSpec::compute("specNothing", "specNothing/kernel/none", SINGLE_RANGE)
    };
    let mut scene = Scene::new();
    let mut kinds: WithSingle = And(Single::new(&NOTHING_GIVEN, Pass::Gbuffer), BuiltIn::default());
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    assert!(computes(&log, "specNothing/kernel/none").is_empty());
    assert_eq!(kinds.0.status, Status::Ok);
    assert!(!kinds.0.run.ran());
    assert_eq!(kinds.0.run.stats().ran, 0);
    assert!(kinds.0.run.stats().waited > 0);
}

// --- The depth pyramid's shape --------------------------------------------------------------------------------------

/// A view's pyramid: a multiple of 256 bytes, the least offset between two parts of a buffer bound with one.
const PYRAMID_BYTES: u64 = 700_416;
const PYRAMID: &str = "spec.pyramid";
const PYRAMID_LABEL: &str = "specPyramid/kernel/levels";

/// The shape of F25's depth pyramid: the depth the geometry pass drew, sampled in a compute pass that writes a view's
/// part of one buffer a later frame's cull reads, a dispatch a level, a repetition a view.
static PYRAMID_SPEC: PassSpec<'static> = PassSpec {
    first_key: 4,
    creates: &[Create {
        name: PYRAMID,
        made: Made::Rows {
            each: BufferDecl::new(PYRAMID_BYTES).history(),
            rows: 0,
        },
    }],
    bindings: &[
        Binding::new(
            0,
            Source::GraphOfView(names::DEPTH),
            Bind::Texture {
                sample: TextureSampleType::Depth,
                dimension: TextureViewDimension::D2,
            },
        ),
        Binding::new(1, Source::Graph(PYRAMID), Bind::StorageWrite).each(PYRAMID_BYTES, PYRAMID_BYTES),
    ],
    steps: &[
        Step {
            entry: "level0",
            dispatch: Dispatch::Fixed([64, 32, 1]),
        },
        Step {
            entry: "level1",
            dispatch: Dispatch::Size { divisor: [16, 16] },
        },
        Step {
            entry: "level2",
            dispatch: Dispatch::Size { divisor: [32, 32] },
        },
    ],
    module: "@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var<storage, read_write> pyramid: array<f32>;
@compute @workgroup_size(8, 8) fn level0(@builtin(global_invocation_id) id: vec3u) {
    pyramid[id.y * 512u + id.x] = textureLoad(depth, vec2u(id.xy), 0);
}
@compute @workgroup_size(8, 8) fn level1(@builtin(global_invocation_id) id: vec3u) {
    pyramid[131072u + id.y * 256u + id.x] = pyramid[(id.y * 2u) * 512u + id.x * 2u];
}
@compute @workgroup_size(8, 8) fn level2(@builtin(global_invocation_id) id: vec3u) {
    pyramid[163840u + id.y * 128u + id.x] = pyramid[131072u + (id.y * 2u) * 256u + id.x * 2u];
}
",
    ..PassSpec::compute("specPyramid", PYRAMID_LABEL, SINGLE_RANGE)
};

#[test]
fn the_depth_pyramid_s_shape_is_one_spec_one_pass_and_a_dispatch_a_level_a_view() {
    let mut scene = Scene::new();
    let mut single = Single::new(&PYRAMID_SPEC, Pass::Colour);
    single.count = 2;
    single.rows = [2, 0, 0, 0];
    for repeat in &mut single.repeats {
        repeat.size = [256, 128];
    }
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    assert_eq!(kinds.0.status, Status::Ok);

    let order = order(&log);
    let at = first_at(&order, PYRAMID_LABEL);
    assert!(first_at(&order, GEOMETRY) < at && at < first_at(&order, COLOUR), "{order:?}");

    let built = computes(&log, PYRAMID_LABEL);
    assert_eq!(built.len(), 1);
    let dispatches = &built[0].dispatches;
    let groups: Vec<[u32; 3]> = dispatches.iter().map(|d| d.groups).collect();
    let view = [[64, 32, 1], [16, 8, 1], [8, 4, 1]];
    assert_eq!(groups, [view, view].concat());
    // a pipeline a level, the same three for each view, their keys the spec's in the kind's range
    let pipelines: Vec<_> = dispatches.iter().map(|d| d.pipeline).collect();
    assert_eq!(pipelines[..3], pipelines[3..]);
    assert_ne!(pipelines[0], pipelines[1]);
    assert_ne!(pipelines[1], pipelines[2]);
    for (step, entry) in ["level0", "level1", "level2"].into_iter().enumerate() {
        let record = scene.device.inner.compute_pipeline(pipelines[step]).unwrap();
        assert_eq!(record.entry, entry);
        let key = PYRAMID_SPEC.key(step).unwrap();
        assert_eq!(keys::range_of(key), SINGLE_RANGE);
        assert_eq!(keys::local(key), 4 + step as u32);
        assert_eq!(PYRAMID_SPEC.step_of(key), Some(step));
    }
    // each view's part of the one buffer, the depth beside it
    let group = dispatches[0].bind_groups[0];
    assert!(matches!(
        entries(&scene, group)[0].resource,
        BindingResource::TextureView(view) if !view.is_null()
    ));
    let (pyramid, bound) = bound_buffer(&scene, group, 1);
    assert_eq!(bound, PYRAMID_BYTES);
    assert_eq!(buffer_size(&scene, pyramid), 2 * PYRAMID_BYTES);
    assert_eq!(dispatches[0].offsets[0], 0);
    assert_eq!(u64::from(dispatches[3].offsets[0]), PYRAMID_BYTES);
}

// --- Nothing half run -----------------------------------------------------------------------------------------------

#[test]
fn nothing_of_a_spec_runs_until_every_pipeline_of_it_is_ready_and_nothing_is_read_back_before() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let mut ran_at = None;
    let mut log = scene.device.inner.take_log();
    for frame in 0..WARM {
        let fills = computes(&log, FILL_LABEL);
        let dispatches: usize = fills.iter().map(|pass| pass.dispatches.len()).sum();
        assert!(
            dispatches == 0 || dispatches == 2,
            "frame {frame}: {dispatches} of the spec's two steps"
        );
        if dispatches == 0 {
            assert!(ran_at.is_none(), "it ran, then did not");
            assert!(
                log.readbacks.is_empty(),
                "frame {frame}: a readback of what no kernel wrote"
            );
            assert!(passes(&log, SHOW_LABEL).is_empty());
        } else if ran_at.is_none() {
            ran_at = Some(frame);
        }
        log = next(&mut scene, &mut kinds);
    }
    let ran_at = ran_at.expect("the spec ran");
    assert!(ran_at >= 1, "its layout is made in the first frame on a device");
    let stats = kinds.0.fill.stats();
    assert!(stats.waited as usize >= ran_at);
    assert!(kinds.0.fill.ran());
}

#[test]
fn a_step_past_the_device_s_dispatch_limit_is_left_out_and_counted_and_an_empty_one_is_left_out() {
    static COUNTED: PassSpec<'static> = PassSpec {
        steps: &[
            Step {
                entry: "one",
                dispatch: Dispatch::Count {
                    counter: 0,
                    per_group: 1,
                },
            },
            Step {
                entry: "two",
                dispatch: Dispatch::Count {
                    counter: 1,
                    per_group: 4,
                },
            },
            Step {
                entry: "three",
                dispatch: Dispatch::Count {
                    counter: 2,
                    per_group: 4,
                },
            },
        ],
        module: "@compute @workgroup_size(1) fn one() {}
@compute @workgroup_size(4) fn two() {}
@compute @workgroup_size(4) fn three() {}
",
        ..PassSpec::compute("specCounted", "specCounted/kernel/counts", SINGLE_RANGE)
    };
    let mut scene = Scene::new();
    let mut single = Single::new(&COUNTED, Pass::Gbuffer);
    single.repeats[0].counts = [DISPATCH_GROUPS_MOST + 1, 9, 0, 0];
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    warm(&mut scene, &mut kinds);
    let refused = kinds.0.run.stats().steps_refused;
    let log = next(&mut scene, &mut kinds);
    let counted = computes(&log, "specCounted/kernel/counts");
    assert_eq!(counted.len(), 1);
    // the first is past the limit, the third has nothing to do: the second runs, with no bind group (no binding)
    let groups: Vec<[u32; 3]> = counted[0].dispatches.iter().map(|d| d.groups).collect();
    assert_eq!(groups, [[3, 1, 1]]);
    let record = scene
        .device
        .inner
        .compute_pipeline(counted[0].dispatches[0].pipeline)
        .unwrap();
    assert_eq!(record.entry, "two");
    assert!(record.layouts.is_empty());
    assert!(counted[0].dispatches[0].bind_groups[0].is_null());
    assert_eq!(kinds.0.run.stats().steps_refused, refused + 1);
    assert_eq!(kinds.0.status, Status::Ok);

    // nothing to do at all: no device pass
    kinds.0.repeats[0].counts = [0; 4];
    let log = next(&mut scene, &mut kinds);
    assert!(computes(&log, "specCounted/kernel/counts").is_empty());
    assert!(!kinds.0.run.ran());
}

#[test]
fn a_spec_that_is_not_valid_declares_nothing_and_says_so() {
    // a compute spec with a target, a full-screen one with a dispatch, bindings out of order, no step
    static TARGETED: PassSpec<'static> = PassSpec {
        targets: &[Target {
            name: names::FINISH,
            format: TextureFormat::Rgba8Unorm,
            load: ColorLoad::Load,
            store: true,
            blend: None,
        }],
        steps: &[Step {
            entry: "main",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        }],
        module: "@compute @workgroup_size(1) fn main() {}",
        ..PassSpec::compute("specBad", "specBad/kernel/bad", SINGLE_RANGE)
    };
    static DISPATCHED: PassSpec<'static> = PassSpec {
        targets: TARGETED.targets,
        steps: TARGETED.steps,
        ..PassSpec::fullscreen("specBad", "specBad/draw/bad", SINGLE_RANGE)
    };
    static UNORDERED: PassSpec<'static> = PassSpec {
        bindings: &[
            Binding::new(1, Source::Given(0), Bind::StorageRead),
            Binding::new(0, Source::Given(1), Bind::StorageRead),
        ],
        steps: TARGETED.steps,
        ..PassSpec::compute("specBad", "specBad/kernel/bad", SINGLE_RANGE)
    };
    static STEPLESS: PassSpec<'static> =
        PassSpec::compute("specBad", "specBad/kernel/bad", SINGLE_RANGE);
    for spec in [&TARGETED, &DISPATCHED, &UNORDERED, &STEPLESS] {
        assert!(!spec.is_valid());
        let mut scene = Scene::new();
        let mut with: WithSingle = And(Single::new(spec, Pass::Gbuffer), BuiltIn::default());
        assert!(with.reserve(&scene.host.capacities));
        scene.end(&mut with);
        let plain = scene.host.core.graph.order().count();
        assert!(!scene
            .host
            .core
            .graph
            .order()
            .any(|(_, name)| name == "specBad"));
        assert!(plain > 0);
        for _ in 0..3 {
            scene.frame(&mut with);
        }
        assert_eq!(with.0.declared, Status::BadArgument);
        assert_eq!(with.0.run.pass(), render_core::graph::PassId::NONE);
        assert!(!with.0.run.ran());
        assert_eq!(scene.device.inner.log().dispatch_count(), 0);
    }
}

// --- A new device ---------------------------------------------------------------------------------------------------

#[test]
fn a_new_device_makes_the_spec_s_layout_and_pipelines_again_and_the_spec_runs_on_it() {
    let mut scene = Scene::new();
    let mut kinds = kernels(1);
    warm(&mut scene, &mut kinds);
    let log = next(&mut scene, &mut kinds);
    assert_eq!(computes(&log, FILL_LABEL).len(), 1);
    let ran = kinds.0.fill.stats().ran;

    // the device is replaced (a loss): its ids start again, and nothing of the old one may be given to it
    scene.device = gbuffer_host::Watched::new();
    frame::device_attached(&mut scene.host.core, scene.device.epoch());
    let mut ran_at = None;
    for frame in 0..WARM {
        scene.begin_moved();
        let status =
            frame::execute_frame_with(&mut scene.host.core, &mut kinds, &mut scene.device, 0);
        assert_eq!(status, Status::Ok, "{:?}", scene.host.core.graph.error());
        let log = scene.device.inner.take_log();
        let fills = computes(&log, FILL_LABEL);
        if let Some(fill) = fills.first() {
            ran_at.get_or_insert(frame);
            assert_eq!(fill.dispatches.len(), 2);
            // the kernels are this device's, made of the layout the run made on it
            let record = scene
                .device
                .inner
                .compute_pipeline(fill.dispatches[0].pipeline)
                .expect("a kernel of the new device");
            assert_eq!(record.entry, "clear");
            let (params, _) = bound_buffer(&scene, fill.dispatches[0].bind_groups[0], 0);
            assert_eq!(buffer_size(&scene, params), PARAMS_STRIDE);
        }
    }
    let ran_at = ran_at.expect("the spec ran on the new device");
    assert!(ran_at >= 1, "not in the frame its layout was made");
    assert!(kinds.0.fill.stats().ran > ran);
}
