//! Passes the host declares (task D8a; `render_core::graph::spec::host`), on the null device: a kernel over a buffer
//! of the host's and a draw over the finished frame that reads it run inside the core frame, beside the engine's own
//! kinds, from the frame their pipelines are ready; a pass whose buffer is gone records nothing; a pass that is not
//! valid is refused when it is declared; a slot declared anew never draws with the pass before's pipelines.
//!
//! The test stands where `render-wasm`'s `execute_frame` does: it resolves the passes' buffers before each frame
//! (`HostPasses::give`) and draws with the host's table before the engine's.

mod gbuffer_host;
mod kinds_host;

use kinds_host::{Scene, GEOMETRY};
use render_core::graph::spec::host::{
    self, HostBinding, HostDispatch, HostPassDesc, HostPasses, HostStep, HostTarget, HOST_KEYS,
    HOST_PASSES,
};
use render_core::graph::spec::{Bind, Given, Work};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{
    buffer_usage, BindingResource, BufferDesc, BufferId, ColorLoad, Device,
};
use render_null::DrawLog;

const KERNEL: &str = "@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16) fn fill(@builtin(global_invocation_id) id: vec3u) {
    data[id.x] = id.x * 3u + 1u;
}
";
const DRAW: &str = "@group(0) @binding(0) var<storage, read> data: array<u32>;
@fragment fn fs_bars(in: FullscreenOut) -> @location(0) vec4f {
    let at = u32(in.uv.x * 64.0);
    return vec4f(f32(data[at] % 7u) / 6.0, in.uv.y, 0.25, 1.0);
}
";
const KERNEL_LABEL: &str = "hostPass0/kernel/host";
const DRAW_LABEL: &str = "hostPass1/draw/host";

type Table = render_core::kinds![HostPasses; BuiltIn];

fn buffer(scene: &mut Scene, usage: u32) -> BufferId {
    scene
        .device
        .buffer_create(&BufferDesc {
            label: "host/buffer/data",
            size: 256,
            usage,
        })
        .unwrap()
}

fn kernel(buffer: u32) -> ([HostBinding; 1], [HostStep<'static>; 1]) {
    (
        [HostBinding {
            binding: 0,
            bind: Bind::StorageReadWrite,
            buffer,
            size: 0,
        }],
        [HostStep {
            entry: "fill",
            dispatch: HostDispatch::Fixed([4, 1, 1]),
        }],
    )
}

fn declare_kernel(passes: &mut HostPasses, buffer: u32) -> Result<u32, Status> {
    let (bindings, steps) = kernel(buffer);
    passes.declare(&HostPassDesc {
        work: Work::Compute,
        before: Pass::Gbuffer,
        target: None,
        bindings: &bindings,
        steps: &steps,
        module: KERNEL,
    })
}

fn declare_draw(passes: &mut HostPasses, buffer: u32) -> Result<u32, Status> {
    passes.declare(&HostPassDesc {
        work: Work::Fullscreen,
        before: Pass::Present,
        target: Some(HostTarget::Finish),
        bindings: &[HostBinding {
            binding: 0,
            bind: Bind::StorageRead,
            buffer,
            size: 0,
        }],
        steps: &[HostStep {
            entry: "fs_bars",
            dispatch: HostDispatch::Fixed([0; 3]),
        }],
        module: DRAW,
    })
}

/// One frame with the host's handle 7 naming `data` (the null buffer: the handle names nothing now).
fn frame(scene: &mut Scene, kinds: &mut Table, data: BufferId) -> DrawLog {
    kinds.0.give(|handle| match handle {
        7 if !data.is_null() => Given {
            buffer: data,
            generation: 1,
            size: 256,
        },
        _ => Given::default(),
    });
    scene.device.inner.take_log();
    scene.frame(kinds);
    scene.device.inner.take_log()
}

fn bound(scene: &Scene, group: render_device::BindGroupId) -> BufferId {
    match scene.device.inner.bind_group(group).expect("a group")[0].resource {
        BindingResource::Buffer { buffer, .. } => buffer,
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_host_kernel_and_a_host_draw_run_inside_the_core_frame_over_the_host_s_buffer() {
    let mut scene = Scene::new();
    let data = buffer(
        &mut scene,
        buffer_usage::STORAGE | buffer_usage::COPY_SRC | buffer_usage::COPY_DST,
    );
    let mut kinds: Table = And(HostPasses::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let kernel = declare_kernel(&mut kinds.0, 7).unwrap();
    let draw = declare_draw(&mut kinds.0, 7).unwrap();
    assert_ne!(kernel, 0);
    assert_ne!(draw, kernel);
    assert!(!kinds.0.ran(kernel), "not before a frame");

    let mut ran_at = None;
    let mut log = DrawLog::default();
    for at in 0..8 {
        log = frame(&mut scene, &mut kinds, data);
        let kernels = log.computes.iter().filter(|p| p.label == KERNEL_LABEL).count();
        assert_eq!(kinds.0.ran(kernel), kernels == 1, "frame {at}");
        if kernels == 1 {
            ran_at.get_or_insert(at);
        }
    }
    assert!(ran_at.expect("the kernel ran") >= 1, "its pipelines were made first");
    assert!(kinds.0.ran(draw));

    // the kernel: one dispatch of the host's size over the host's buffer
    let pass = log
        .computes
        .iter()
        .find(|pass| pass.label == KERNEL_LABEL)
        .unwrap();
    assert_eq!(pass.dispatches.len(), 1);
    assert_eq!(pass.dispatches[0].groups, [4, 1, 1]);
    assert_eq!(bound(&scene, pass.dispatches[0].bind_groups[0]), data);
    let made = scene
        .device
        .inner
        .compute_pipeline(pass.dispatches[0].pipeline)
        .unwrap();
    assert_eq!(made.entry, "fill");
    assert_eq!(made.label, "hostPass0/kernel/fill");

    // the draw: one triangle over the finished frame (what the tone map drew, kept), which present then shows
    let at = log
        .passes
        .iter()
        .position(|pass| pass.label == DRAW_LABEL)
        .expect("the host's draw");
    let drawn = &log.passes[at];
    assert_eq!(drawn.color_load, [ColorLoad::Load]);
    assert_eq!(drawn.color_store, [true]);
    assert_eq!(drawn.draws.len(), 1);
    assert_eq!(drawn.draws[0].count, 3);
    assert_eq!(bound(&scene, drawn.draws[0].bind_groups[0]), data);
    let tone_map = &log.passes[at - 1];
    assert_eq!(tone_map.color, drawn.color, "the frame the tone map finished");
    assert_eq!(at + 2, log.passes.len(), "then present, and nothing else");
    let pipeline = scene.device.inner.pipeline(drawn.draws[0].pipeline).unwrap();
    assert_eq!(pipeline.vertex_entry, "vs_fullscreen");
    assert_eq!(pipeline.fragment_entry.as_deref(), Some("fs_bars"));
    let text = scene.device.module_text(drawn.draws[0].pipeline);
    assert!(text.contains("fn vs_fullscreen(") && text.contains("fn fs_bars("));
    // the engine's frame is drawn as before, around them
    let geometry = log.passes.iter().position(|pass| pass.label == GEOMETRY).unwrap();
    assert!(pass.passes <= geometry, "the kernel before the geometry pass");
    assert!(!log.passes[geometry].draws.is_empty());
}

#[test]
fn a_pass_whose_buffer_is_gone_records_nothing_until_the_host_has_it_again() {
    let mut scene = Scene::new();
    let data = buffer(&mut scene, buffer_usage::STORAGE);
    let mut kinds: Table = And(HostPasses::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let kernel = declare_kernel(&mut kinds.0, 7).unwrap();
    for _ in 0..8 {
        frame(&mut scene, &mut kinds, data);
    }
    assert!(kinds.0.ran(kernel));
    let log = frame(&mut scene, &mut kinds, BufferId::NULL);
    assert!(log.computes.iter().all(|pass| pass.label != KERNEL_LABEL));
    assert!(!kinds.0.ran(kernel));
    let log = frame(&mut scene, &mut kinds, data);
    assert!(log.computes.iter().any(|pass| pass.label == KERNEL_LABEL));
    assert!(kinds.0.ran(kernel));
}

#[test]
fn a_pass_that_is_not_valid_is_refused_when_it_is_declared() {
    let mut passes = HostPasses::default();
    let (bindings, steps) = kernel(7);
    let good = HostPassDesc {
        work: Work::Compute,
        before: Pass::Gbuffer,
        target: None,
        bindings: &bindings,
        steps: &steps,
        module: KERNEL,
    };
    let bad = Err(Status::BadArgument);
    // a compute pass with a target; a draw with none; a draw over the finished frame before the frame is finished
    assert_eq!(passes.declare(&HostPassDesc { target: Some(HostTarget::Finish), ..good }), bad);
    assert_eq!(passes.declare(&HostPassDesc { work: Work::Fullscreen, ..good }), bad);
    assert_eq!(
        passes.declare(&HostPassDesc {
            work: Work::Fullscreen,
            target: Some(HostTarget::Finish),
            before: Pass::Colour,
            ..good
        }),
        bad
    );
    // no step; an entry point that is not a name; a module of the hybrid frame; a buffer that is no handle
    assert_eq!(passes.declare(&HostPassDesc { steps: &[], ..good }), bad);
    let unnamed = [HostStep { entry: "fill/..", ..steps[0] }];
    assert_eq!(passes.declare(&HostPassDesc { steps: &unnamed, ..good }), bad);
    assert_eq!(passes.declare(&HostPassDesc { before: Pass::Cascades, ..good }), bad);
    let unbound = [HostBinding { buffer: 0, ..bindings[0] }];
    assert_eq!(passes.declare(&HostPassDesc { bindings: &unbound, ..good }), bad);
    // bindings out of order; a texture, which a host pass cannot bind
    let unordered = [
        HostBinding { binding: 1, ..bindings[0] },
        HostBinding { binding: 0, buffer: 8, ..bindings[0] },
    ];
    assert_eq!(passes.declare(&HostPassDesc { bindings: &unordered, ..good }), bad);
    let sampler = [HostBinding {
        bind: Bind::Sampler {
            filter: render_device::FilterMode::Nearest,
            compare: None,
        },
        ..bindings[0]
    }];
    assert_eq!(passes.declare(&HostPassDesc { bindings: &sampler, ..good }), bad);
    // more buffers than a pass is given
    let many: Vec<HostBinding> = (0..9)
        .map(|at| HostBinding { binding: at, buffer: 10 + at, ..bindings[0] })
        .collect();
    assert_eq!(passes.declare(&HostPassDesc { bindings: &many, ..good }), bad);
    assert!(passes.is_empty());

    // as many as there are slots, then no more; a freed slot is declared again under another handle
    let handles: Vec<u32> = (0..HOST_PASSES)
        .map(|_| passes.declare(&good).unwrap())
        .collect();
    assert_eq!(passes.declare(&good), Err(Status::MemoryRefused));
    assert!(passes.free(handles[3]));
    assert!(!passes.free(handles[3]), "the handle is over");
    assert!(!passes.ran(handles[3]));
    let again = passes.declare(&good).unwrap();
    assert_ne!(again, handles[3]);
    assert_eq!(again & 0xFFFF, handles[3] & 0xFFFF);
    assert!(!passes.free(0));
}

#[test]
fn a_slot_declared_anew_draws_with_its_own_pipelines() {
    let mut scene = Scene::new();
    let data = buffer(&mut scene, buffer_usage::STORAGE);
    let mut kinds: Table = And(HostPasses::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let first = declare_kernel(&mut kinds.0, 7).unwrap();
    let mut log = DrawLog::default();
    for _ in 0..8 {
        log = frame(&mut scene, &mut kinds, data);
    }
    let before = log.computes.iter().find(|p| p.label == KERNEL_LABEL).unwrap().dispatches[0].pipeline;

    assert!(kinds.0.free(first));
    let log = frame(&mut scene, &mut kinds, data);
    assert!(log.computes.iter().all(|pass| pass.label != KERNEL_LABEL), "freed: not run");
    // the same slot, another kernel
    let (bindings, _) = kernel(7);
    let second = kinds
        .0
        .declare(&HostPassDesc {
            work: Work::Compute,
            before: Pass::Gbuffer,
            target: None,
            bindings: &bindings,
            steps: &[HostStep {
                entry: "other",
                dispatch: HostDispatch::Fixed([2, 2, 1]),
            }],
            module: "@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(8, 8) fn other() { data[0] = 9u; }
",
        })
        .unwrap();
    assert_eq!(second & 0xFFFF, first & 0xFFFF);
    let mut log = DrawLog::default();
    for _ in 0..8 {
        log = frame(&mut scene, &mut kinds, data);
    }
    let pass = log.computes.iter().find(|p| p.label == KERNEL_LABEL).expect("the new pass ran");
    assert_eq!(pass.dispatches[0].groups, [2, 2, 1]);
    assert_ne!(pass.dispatches[0].pipeline, before);
    let made = scene.device.inner.compute_pipeline(pass.dispatches[0].pipeline).unwrap();
    assert_eq!(made.entry, "other");
}

#[test]
fn the_frame_with_host_passes_is_the_engine_s_frame_with_them_added() {
    let mut scene = Scene::new();
    let data = buffer(&mut scene, buffer_usage::STORAGE);
    let mut none: Table = And(HostPasses::default(), BuiltIn::default());
    assert!(none.reserve(&scene.host.capacities));
    scene.end(&mut none);
    for _ in 0..8 {
        frame(&mut scene, &mut none, data);
    }
    // `host::execute_frame`, as `render-wasm` calls it: with no pass declared, the engine's frame; with one, the
    // same frame and the pass, the engine's kinds and the host's table both back where they were
    let mut passes = HostPasses::default();
    let mut labels = Vec::new();
    for round in 0..2 {
        if round == 1 {
            declare_kernel(&mut passes, 7).unwrap();
        }
        let mut log = DrawLog::default();
        for _ in 0..8 {
            passes.give(|_| Given {
                buffer: data,
                generation: 1,
                size: 256,
            });
            scene.device.inner.take_log();
            scene.begin_moved();
            let status =
                host::execute_frame(&mut scene.host.core, &mut passes, &mut scene.device, 0);
            assert_eq!(status, Status::Ok, "{:?}", scene.host.core.graph.error());
            log = scene.device.inner.take_log();
        }
        labels.push(log.passes.iter().map(|pass| pass.label.clone()).collect::<Vec<_>>());
        let kernels = log.computes.iter().filter(|p| p.label == KERNEL_LABEL).count();
        assert_eq!(kernels, round);
        assert_eq!(passes.is_empty(), round == 0);
    }
    // (with no present surface the graph keeps the passes a later frame reads: the shadow maps)
    assert!(!labels[0].is_empty(), "{labels:?}");
    assert_eq!(labels[0], labels[1], "the engine's render passes, unchanged");
    assert_eq!(HOST_KEYS, 255);
}

#[test]
fn a_draw_over_the_finished_frame_waits_while_no_pass_finishes_one() {
    let mut scene = Scene::new();
    let data = buffer(&mut scene, buffer_usage::STORAGE);
    let mut none: Table = And(HostPasses::default(), BuiltIn::default());
    assert!(none.reserve(&scene.host.capacities));
    scene.end(&mut none);
    for _ in 0..8 {
        frame(&mut scene, &mut none, data);
    }
    // no surface size (no present surface of this frame): the tone map declares no finished frame, so the draw has no
    // target. It is left out of the frame (a use of a name no pass created would refuse the whole frame), and the
    // kernel beside it still runs
    scene.host.core.graph.set_surface_size(0, 0);
    let mut passes = HostPasses::default();
    let kernel = declare_kernel(&mut passes, 7).unwrap();
    let draw = declare_draw(&mut passes, 7).unwrap();
    let mut log = DrawLog::default();
    for _ in 0..8 {
        passes.give(|_| Given {
            buffer: data,
            generation: 1,
            size: 256,
        });
        scene.device.inner.take_log();
        scene.begin_moved();
        let status = host::execute_frame(&mut scene.host.core, &mut passes, &mut scene.device, 0);
        assert_eq!(status, Status::Ok, "{:?}", scene.host.core.graph.error());
        log = scene.device.inner.take_log();
    }
    assert!(passes.ran(kernel));
    assert!(!passes.ran(draw));
    assert!(log.computes.iter().any(|p| p.label == KERNEL_LABEL));
    assert!(log.passes.iter().all(|p| p.label != DRAW_LABEL));
}
