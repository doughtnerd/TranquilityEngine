//! The warm-up (task C4b; `architecture.md` section 3.3), through `warm_request`'s and `warm_progress`' bodies
//! (`render_core::pipeline::warm_request`, `warm_progress`), over the null device, which makes a pipeline in one poll
//! (`render-null`'s notes): a request of n keys reports asked n, then ready as the manager's pacing serves them (two a
//! frame), failed for a key no pass owns, and drained once nothing is pending and a frame after the request compiled
//! nothing; no pipeline is made twice. Frames are driven as `execute_frame` drives the manager: `run` (in `plan`),
//! the device's poll, the service.

use std::cell::Cell;
use std::collections::HashSet;

use render_core::gpu::{self, GpuState, Label};
use render_core::pipeline::keys::{self, Pass};
use render_core::pipeline::{self, PipelineSource, PipelineState, WarmProgress, NO_SLOT};
use render_core::{frame, Capacities, Core, FrameContext, FrameSettings, Status};
use render_device::{
    CompareFunction, CullMode, DepthState, Device, FrontFace, RenderPipelineDesc, ShaderId,
    TextureFormat, Topology,
};
use render_null::{MadeKind, NullDevice};

thread_local! {
    static NOW: Cell<u64> = const { Cell::new(0) };
}

/// The host's clock: 16 ms a read, so every frame is calm and the budget stays two.
fn clock() -> u64 {
    NOW.with(|now| {
        now.set(now.get() + 16_000);
        now.get()
    })
}

/// The pipelines' one target: they draw depth alone.
const DEPTH: DepthState = DepthState {
    format: TextureFormat::Depth32Float,
    write: true,
    compare: CompareFunction::LessEqual,
    bias: 0,
    bias_slope_scale: 0.0,
    bias_clamp: 0.0,
};

/// A pass's pipelines: the keys in `known` have a module each; `broken` ones have one with no text (the device fails
/// what is made of it); any other key has no pipeline (`module_text` false: no pass owns it).
#[derive(Default)]
struct Source {
    known: HashSet<u32>,
    broken: HashSet<u32>,
}

impl Source {
    fn of(keys: impl IntoIterator<Item = u32>) -> Self {
        Source {
            known: keys.into_iter().collect(),
            broken: HashSet::new(),
        }
    }
}

impl PipelineSource for Source {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(key)
    }
    fn module_text(&self, key: u32, text: &mut String) -> bool {
        if self.broken.contains(&key) {
            return true;
        }
        if !self.known.contains(&key) {
            return false;
        }
        text.push_str(&format!(
            "// key {key}\n@vertex fn vertex_all() -> @builtin(position) vec4f {{ return vec4f(0.0); }}\n"
        ));
        true
    }
    fn label(&self, _key: u32) -> Label<'_> {
        Label::new("test", "warm", "key")
    }
    fn describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&RenderPipelineDesc {
            label: "ignored",
            shader,
            vertex_entry: "vertex_all",
            fragment_entry: None,
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::Back,
            front_face: FrontFace::Ccw,
            depth: Some(DEPTH),
            color_targets: &[],
            samples: 1,
        })
    }
}

/// The GPU context and the manager, driven a frame at a time.
struct Stages {
    gpu: GpuState,
    pipeline: PipelineState,
    frame: FrameContext,
}

impl Stages {
    fn new() -> Self {
        let mut stages = Stages {
            gpu: GpuState::default(),
            pipeline: PipelineState::default(),
            frame: FrameContext::new(clock),
        };
        let capacities = Capacities::default();
        assert_eq!(gpu::reserve(&mut stages.gpu, &capacities), Status::Ok);
        assert_eq!(
            pipeline::reserve(&mut stages.pipeline, &capacities),
            Status::Ok
        );
        stages
    }

    /// One core frame's share of the manager: `run`, the device's poll, the service. Returns the progress after it.
    fn frame(&mut self, device: &mut NullDevice, source: &Source) -> WarmProgress {
        pipeline::run(&mut self.pipeline, &mut self.frame);
        device.poll();
        pipeline::service(
            &mut self.pipeline,
            &mut self.gpu.context,
            &mut self.frame,
            device,
            source,
        )
        .expect("the device is not lost");
        pipeline::warm_progress(&self.pipeline)
    }

    fn warm(&mut self, keys: &[u32]) -> Status {
        let bytes: Vec<u8> = keys.iter().flat_map(|key| key.to_le_bytes()).collect();
        pipeline::warm_request(&mut self.pipeline, &bytes)
    }
}

fn progress(asked: u32, ready: u32, failed: u32, drained: bool) -> WarmProgress {
    WarmProgress {
        asked,
        ready,
        failed,
        drained,
    }
}

fn pipelines_made(device: &NullDevice) -> usize {
    device.log().made_of(MadeKind::Pipeline).count()
}

#[test]
fn a_request_of_n_keys_is_asked_n_then_ready_two_a_frame_then_drained_after_a_frame_that_made_nothing(
) {
    let keys: Vec<u32> = (1..=6).collect();
    let source = Source::of(keys.clone());
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    assert_eq!(stages.warm(&keys), Status::Ok);
    assert_eq!(
        pipeline::warm_progress(&stages.pipeline),
        progress(6, 0, 0, false),
        "asked as soon as requested, before any frame"
    );
    let seen: Vec<WarmProgress> = (0..5).map(|_| stages.frame(&mut device, &source)).collect();
    assert_eq!(
        seen,
        [
            progress(6, 0, 0, false), // two started; the null device makes them at the next poll
            progress(6, 2, 0, false),
            progress(6, 4, 0, false),
            progress(6, 6, 0, false), // the last two became ready in this frame's service: it compiled
            progress(6, 6, 0, true),  // nothing to start and nothing compiling
        ]
    );
    assert_eq!(pipelines_made(&device), 6);
}

#[test]
fn a_key_no_pass_owns_and_one_whose_compile_fails_are_counted_failed_and_do_not_hold_the_drain() {
    let mut source = Source::of([1, 2]);
    source.broken.insert(3);
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    // 9 has no pipeline anywhere; 3's module has no text, so its pipeline fails on the device
    assert_eq!(stages.warm(&[1, 9, 2, 3]), Status::Ok);
    let mut last = WarmProgress::default();
    for _ in 0..8 {
        last = stages.frame(&mut device, &source);
        if last.drained {
            break;
        }
    }
    assert_eq!(last, progress(4, 2, 2, true));
}

#[test]
fn no_pipeline_is_made_twice_however_often_and_by_whomever_a_key_is_asked() {
    let source = Source::of([1, 2]);
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    // a pass asks for 1 first (its visible set), the warm-up then asks for 1 twice in one call and 2 in another
    let slot = stages.pipeline.pipelines.request(1, NO_SLOT);
    assert_eq!(stages.warm(&[1, 1, 2]), Status::Ok);
    assert_eq!(stages.warm(&[2]), Status::Ok);
    assert_eq!(pipeline::warm_progress(&stages.pipeline).asked, 2);
    for _ in 0..4 {
        stages.frame(&mut device, &source);
    }
    // asked again once made: counted ready at once, made no more
    assert_eq!(stages.warm(&[1, 2]), Status::Ok);
    assert_eq!(stages.pipeline.pipelines.warm(1), slot);
    stages.frame(&mut device, &source);
    assert_eq!(
        pipeline::warm_progress(&stages.pipeline),
        progress(2, 2, 0, true)
    );
    assert_eq!(pipelines_made(&device), 2);
}

#[test]
fn every_request_waits_for_a_frame_drawn_after_it_and_a_pass_key_still_to_make_holds_the_drain() {
    let source = Source::of([1, 2]);
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    assert_eq!(stages.warm(&[1]), Status::Ok);
    for _ in 0..3 {
        stages.frame(&mut device, &source);
    }
    assert!(pipeline::warm_progress(&stages.pipeline).drained);

    // a load's readiness asks with no keys: drained again only after a frame drawn since
    assert_eq!(stages.warm(&[]), Status::Ok);
    assert_eq!(
        pipeline::warm_progress(&stages.pipeline),
        progress(1, 1, 0, false)
    );
    assert!(stages.frame(&mut device, &source).drained);

    // a pass's key the warm-up never asked for still has to be made
    stages.pipeline.pipelines.request(2, NO_SLOT);
    assert!(!pipeline::warm_progress(&stages.pipeline).drained);
    let seen: Vec<bool> = (0..3)
        .map(|_| stages.frame(&mut device, &source).drained)
        .collect();
    assert_eq!(seen, [false, false, true]);
    assert_eq!(pipeline::warm_progress(&stages.pipeline).asked, 1);
}

#[test]
fn a_request_with_no_room_is_refused_and_asking_again_after_the_reserve_asks_each_key_once() {
    let mut state = PipelineState::default(); // nothing reserved: no room
    let keys: Vec<u8> = [1u32, 2].iter().flat_map(|k| k.to_le_bytes()).collect();
    assert_eq!(
        pipeline::warm_request(&mut state, &keys),
        Status::MemoryRefused
    );
    assert_eq!(pipeline::warm_progress(&state).asked, 0);
    assert_eq!(
        pipeline::reserve(&mut state, &Capacities::default()),
        Status::Ok
    );
    assert_eq!(pipeline::warm_request(&mut state, &keys), Status::Ok);
    assert_eq!(pipeline::warm_request(&mut state, &keys), Status::Ok);
    assert_eq!(pipeline::warm_progress(&state).asked, 2);
}

#[test]
fn a_key_a_pass_asked_for_with_no_room_is_pending_until_it_is_made() {
    let most = pipeline::KEY_ROOM as u32;
    let source = Source::of(1..=most + 1);
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    for key in 1..=most {
        assert_ne!(stages.pipeline.pipelines.request(key, NO_SLOT), NO_SLOT);
    }
    let settle = |stages: &mut Stages, device: &mut NullDevice| {
        for _ in 0..most {
            if stages.frame(device, &source).drained {
                break;
            }
        }
        *stages.pipeline.pipelines.stats()
    };
    assert_eq!(settle(&mut stages, &mut device), [0, most, 0]);
    // what a host that waits for the frame's pipelines reads: whether nothing is pending, and the drain
    let settled = |stages: &Stages| {
        (
            stages.pipeline.pipelines.stats()[0] == 0,
            pipeline::warm_progress(&stages.pipeline).drained,
        )
    };
    assert_eq!(settled(&stages), (true, true));

    // one key more, asked for by two draws of a frame that has no room for it: nothing else is left to make, and that
    // key is, before the frame's service, after it, and once the next frame has made the room, until it is asked again
    let one_more = most + 1;
    for _ in 0..2 {
        assert_eq!(stages.pipeline.pipelines.request(one_more, NO_SLOT), NO_SLOT);
    }
    assert_eq!(settled(&stages), (false, false), "asked, no room");
    assert_eq!(stages.pipeline.pipelines.stats(), &[1, most, 0]);
    pipeline::service(
        &mut stages.pipeline,
        &mut stages.gpu.context,
        &mut stages.frame,
        &mut device,
        &source,
    )
    .expect("the device is not lost");
    assert_eq!(settled(&stages), (false, false), "after the frame that asked");
    let reserved = pipeline::reserve(&mut stages.pipeline, &Capacities::default());
    assert_eq!(reserved, Status::Ok);
    assert_eq!(settled(&stages), (false, false), "room made, not asked again yet");
    pipeline::run(&mut stages.pipeline, &mut stages.frame);
    assert_eq!(settled(&stages), (false, false), "the next frame planned");
    assert_ne!(stages.pipeline.pipelines.request(one_more, NO_SLOT), NO_SLOT);
    assert_eq!(stages.pipeline.pipelines.stats(), &[1, most, 0]);
    assert_eq!(settle(&mut stages, &mut device), [0, one_more, 0]);
    assert_eq!(settled(&stages), (true, true));
}

#[test]
fn a_new_device_asks_for_the_warm_up_again_and_drains_it_again() {
    let source = Source::of([1, 2]);
    let mut stages = Stages::new();
    let mut device = NullDevice::new();
    assert_eq!(stages.warm(&[1, 2]), Status::Ok);
    for _ in 0..3 {
        stages.frame(&mut device, &source);
    }
    assert_eq!(
        pipeline::warm_progress(&stages.pipeline),
        progress(2, 2, 0, true)
    );
    let mut replacement = NullDevice::new();
    assert_eq!(
        stages.frame(&mut replacement, &source),
        progress(2, 0, 0, false)
    );
    assert_eq!(
        stages.frame(&mut replacement, &source),
        progress(2, 2, 0, false)
    );
    assert_eq!(
        stages.frame(&mut replacement, &source),
        progress(2, 2, 0, true)
    );
    assert_eq!(pipelines_made(&replacement), 2);
}

#[test]
fn through_the_core_frame_a_key_in_no_pass_range_and_one_its_pass_has_no_pipeline_for_fail() {
    // `execute_frame` services the manager with the core frame's dispatching source. Until the passes' tasks give
    // their keys pipelines, a key of theirs fails like a key in no range (5 and above) or the cascades' (which keep
    // their own pipelines): the warm-up counts each failed and drains.
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    let unowned = u32::from(keys::FIRST_FREE_ID) << keys::LOCAL_BITS;
    let gbuffer = keys::key(Pass::Gbuffer, 7).unwrap();
    let cascades = keys::key(Pass::Cascades, 1).unwrap();
    let bytes: Vec<u8> = [unowned, gbuffer, cascades]
        .iter()
        .flat_map(|k| k.to_le_bytes())
        .collect();
    let mut last = WarmProgress::default();
    for number in 1..=4 {
        let settings = FrameSettings {
            frame: number,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut core, &Capacities::default(), &settings),
            Status::Ok
        );
        if number == 1 {
            // between frames, as the host asks: the manager has its room from `frame_begin`
            assert_eq!(
                pipeline::warm_request(&mut core.pipeline, &bytes),
                Status::Ok
            );
        }
        frame::plan(&mut core);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
        last = pipeline::warm_progress(&core.pipeline);
        if last.drained {
            break;
        }
    }
    assert_eq!(last, progress(3, 0, 3, true));
    assert_eq!(pipelines_made(&device), 0);
}
