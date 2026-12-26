//! The core frame's seams (ADR 0834; seams T14 and T16 of `docs/plans/2026-12-core-frame.md`), through the interface
//! `render-wasm` uses: `frame::execute_frame` drives the graph and the core frame's passes in frame order, and the
//! dispatching pipeline source routes each key to its pass by range. Nothing here depends on what a pass draws: every
//! assertion holds for the stubs and for the filled passes, but those naming "until" a task, which that task changes.

use std::cell::Cell;

use render_core::gpu::{self, GpuState};
use render_core::graph::names;
use render_core::passes::{self, PassesState, CORE_FRAME};
use render_core::pipeline::keys::{self, Pass, LOCAL_BITS};
use render_core::pipeline::{self, KeyState, PipelineSource, PipelineState, NO_SLOT};
use render_core::{frame, Capacities, Core, FrameContext, FrameSettings, Status};
use render_device::{ColorLoad, TextureFormat};
use render_null::NullDevice;

thread_local! {
    static NOW: Cell<u64> = const { Cell::new(0) };
}

/// A clock 16 ms a read.
fn clock() -> u64 {
    NOW.with(|now| {
        now.set(now.get() + 16_000);
        now.get()
    })
}

fn begin_and_plan(core: &mut Core, frame_number: u32) {
    let settings = FrameSettings {
        frame: frame_number,
        ..FrameSettings::default()
    };
    assert_eq!(
        frame::frame_begin(core, &Capacities::default(), &settings),
        Status::Ok
    );
    frame::plan(core);
}

#[test]
fn the_core_frame_runs_geometry_then_colour_then_tone_map_then_present() {
    // after the shadow maps' two passes, which seam S0a put first (CM2: the cascades, then the local maps)
    assert_eq!(
        CORE_FRAME,
        [
            Pass::Shadows,
            Pass::LocalShadows,
            Pass::Gbuffer,
            Pass::Colour,
            Pass::Tonemap,
            Pass::Present
        ]
    );
}

#[test]
fn execute_frame_polls_and_ends_the_devices_frame_and_until_the_passes_are_filled_draws_nothing() {
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    for frame_number in 1..=2 {
        begin_and_plan(&mut core, frame_number);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
        assert_eq!(device.log().frames, frame_number);
        assert_eq!(device.log().polls, frame_number);
    }
    // until C7b, F5, D11a′ and D23 fill their files: with no surface size the frame declares and draws nothing
    assert!(device.log().passes.is_empty());
    assert!(device.log().made.is_empty());
    assert!(device.log().presents.is_empty());
}

#[test]
fn with_a_surface_size_the_stubs_make_the_scene_colour_and_the_finish_and_clear_each_once_a_frame()
{
    // Seam T17, the declared chain: with no view to draw, `scene_colour` exists at the surface's size in its frozen
    // format and is cleared to transparent black (what Babylon's path leaves where no camera draws), so the tone map
    // and present read what they will read.
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    core.graph.set_surface_size(640, 360);
    for frame_number in 1..=3 {
        begin_and_plan(&mut core, frame_number);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
    }
    let log = device.log();
    let clears: Vec<_> = log
        .passes
        .iter()
        .filter(|pass| pass.label == "colour/draw/scene")
        .collect();
    assert_eq!(clears.len(), 3, "one clear a frame");
    for pass in &clears {
        assert_eq!(pass.color.len(), 1);
        assert_eq!(pass.color_load, [ColorLoad::Clear([0.0; 4])]);
        assert_eq!(pass.color_store, [true]);
        assert_eq!(pass.depth, None);
        assert!(pass.draws.is_empty());
    }
    // one texture, made once and kept: the same view every frame
    assert!(clears.iter().all(|pass| pass.color == clears[0].color));
    let scene: Vec<_> = (1..=64)
        .filter_map(|id| device.texture(render_device::TextureId(id)))
        .collect();
    assert_eq!(
        scene.len(),
        2,
        "the stubs make the scene colour and the finish, once"
    );
    assert_eq!(scene[0].format, names::format(names::SCENE_COLOUR).unwrap());
    assert_eq!(scene[0].format, TextureFormat::Rgba16Float);
    assert_eq!(scene[1].format, names::format(names::FINISH).unwrap());
    assert_eq!(scene[1].format, TextureFormat::Rgba8Unorm);
    for texture in &scene {
        assert_eq!((texture.width, texture.height), (640, 360));
    }
    // the tone map (D11a′): the finish cleared once a frame, after the scene colour, into its own target (no view
    // rows here, so no draws: `tonemap_pass.rs` has them)
    let finishes: Vec<_> = log
        .passes
        .iter()
        .filter(|pass| pass.label == "tonemap/draw/finish")
        .collect();
    assert_eq!(finishes.len(), 3);
    assert!(finishes.iter().all(|pass| pass.color == finishes[0].color));
    assert_ne!(finishes[0].color, clears[0].color);
    let order: Vec<&str> = log.passes.iter().map(|pass| pass.label.as_str()).collect();
    assert_eq!(&order[..2], ["colour/draw/scene", "tonemap/draw/finish"]);
}

/// Every `PassTime` on the results ring, oldest first.
fn pass_times(core: &mut Core) -> Vec<render_abi::PassTime> {
    use render_abi::{PassTime, RingHeader, WireRecord};
    let at = render_core::results::results_ptr(&mut core.frame.results);
    assert!(!at.is_null());
    // SAFETY: a ring starts with its header record.
    let header =
        RingHeader::decode(unsafe { std::slice::from_raw_parts(at, RingHeader::STRIDE as usize) })
            .unwrap();
    // SAFETY: the data is `capacity` bytes, `RING_DATA` bytes after the header.
    let data = unsafe {
        std::slice::from_raw_parts(
            at.add(render_core::results::RING_DATA as usize),
            header.capacity as usize,
        )
    };
    let (mut tail, mut times) = (header.tail, Vec::new());
    while tail != header.head {
        let at = tail as usize;
        let opcode = if header.capacity - tail < 4 {
            0
        } else {
            u16::from_le_bytes([data[at], data[at + 1]])
        };
        if opcode == 0 {
            tail = 0;
            continue;
        }
        let stride = render_abi::FAMILY
            .records
            .iter()
            .find(|r| r.opcode == opcode)
            .unwrap()
            .stride;
        if opcode == PassTime::OPCODE {
            times.push(PassTime::decode(&data[at..at + stride as usize]).unwrap());
        }
        tail += stride;
        if tail == header.capacity {
            tail = 0;
        }
    }
    times
}

#[test]
fn a_timed_pass_of_the_core_frame_reaches_the_results_as_a_pass_time_of_the_frame_it_ran_in() {
    // C9: the colour pass is timed; the null device's clock gives a pass with no draws PASS_NANOS, readable at the
    // second poll after its frame, so frame 1's timing is written while frame 3 runs, named and dated as frame 1's.
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    core.graph.set_surface_size(64, 64);
    let mut seen = Vec::new();
    for frame_number in 1..=4 {
        begin_and_plan(&mut core, frame_number);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
        for time in pass_times(&mut core) {
            if time.pass_name == render_abi::tables::pass_name::COLOUR {
                seen.push((frame_number, time.frame, time.micros));
            }
        }
    }
    let micros = (render_null::PASS_NANOS / 1000) as u32;
    assert!(seen.contains(&(3, 1, micros)), "{seen:?}");
    assert!(seen.contains(&(4, 2, micros)), "{seen:?}");
    assert!(seen.iter().all(|&(read, ran, _)| ran < read), "{seen:?}");
}

#[test]
fn a_timing_tag_keeps_the_pass_and_the_frame_across_the_24_bit_wrap() {
    for (frame_number, now) in [
        (1u32, 3u32),
        (0x00FF_FFFF, 0x0100_0001),
        (0x0123_4567, 0x0123_4569),
        (u32::MAX, 1),
    ] {
        let tag = passes::timing_tag(frame_number, render_abi::tables::pass_name::PRESENT);
        assert_eq!(
            passes::timing_name(tag),
            render_abi::tables::pass_name::PRESENT
        );
        assert_eq!(passes::timing_frame(tag, now), frame_number);
    }
}

#[test]
fn the_hybrid_frames_execute_is_untouched_by_the_core_frames_passes() {
    // Two cores, one frame each through `execute`: one that has also run a core frame before, one that never has.
    // The cascade path draws the same (nothing, with no cascade rows) and makes the same objects.
    let mut plain = Core::new(&[], clock).unwrap();
    let mut mixed = Core::new(&[], clock).unwrap();
    let (mut plain_device, mut mixed_device) = (NullDevice::new(), NullDevice::new());
    begin_and_plan(&mut mixed, 1);
    assert_eq!(
        frame::execute_frame(&mut mixed, &mut mixed_device, 0),
        Status::Ok
    );
    mixed_device.take_log();
    begin_and_plan(&mut plain, 2);
    begin_and_plan(&mut mixed, 2);
    assert_eq!(
        frame::execute(&mut plain, &mut plain_device),
        frame::execute(&mut mixed, &mut mixed_device)
    );
    let (plain_log, mixed_log) = (plain_device.log(), mixed_device.log());
    assert_eq!(plain_log.passes, mixed_log.passes);
    assert_eq!(plain_log.made.len(), mixed_log.made.len());
    assert_eq!(plain_log.frames, mixed_log.frames);
}

#[test]
fn each_key_is_routed_to_the_pass_whose_range_holds_it() {
    let state = PassesState::default();
    let source = passes::core_pipelines(&state);
    for pass in CORE_FRAME {
        let key = keys::key(pass, 7).unwrap();
        assert_eq!(source.label(key).pass, pass.name(), "{pass:?}");
        // until each pass's task: no such pipeline
        let mut text = String::new();
        assert!(!source.module_text(key, &mut text), "{pass:?}");
        assert!(text.is_empty());
    }
    // the cascades keep their own pipelines; a key of no pass is routed nowhere
    let cascade_key = keys::key(Pass::Cascades, 7).unwrap();
    assert_eq!(source.label(cascade_key).pass, "cascades");
    assert!(!source.module_text(cascade_key, &mut String::new()));
    let unrouted = u32::from(keys::FIRST_FREE_ID) << LOCAL_BITS;
    assert_eq!(source.label(unrouted).pass, "frame");
    assert!(!source.module_text(unrouted, &mut String::new()));
}

#[test]
fn module_keys_of_two_passes_never_meet() {
    let state = PassesState::default();
    let source = passes::core_pipelines(&state);
    let mut seen: Vec<u64> = CORE_FRAME
        .iter()
        .map(|&pass| source.module_key(keys::key(pass, 7).unwrap()))
        .collect();
    seen.push(source.module_key(keys::key(Pass::Cascades, 7).unwrap()));
    for (at, key) in seen.iter().enumerate() {
        assert!(seen[..at].iter().all(|other| other != key), "{key:#x}");
        assert_eq!(key & 0xff_ffff, 7, "the pass's own module key is kept");
    }
}

#[test]
fn the_manager_fails_a_key_whose_pass_has_no_such_pipeline() {
    let mut gpu = GpuState::default();
    let mut pipelines = PipelineState::default();
    let mut frame = FrameContext::new(clock);
    let capacities = Capacities::default();
    assert_eq!(gpu::reserve(&mut gpu, &capacities), Status::Ok);
    assert_eq!(pipeline::reserve(&mut pipelines, &capacities), Status::Ok);
    let state = PassesState::default();
    let slots: Vec<u32> = CORE_FRAME
        .iter()
        .map(|&pass| {
            pipelines
                .pipelines
                .request(keys::key(pass, 1).unwrap(), NO_SLOT)
        })
        .collect();
    let mut device = NullDevice::new();
    for _ in 0..4 {
        gpu::run(&mut gpu, &mut frame);
        pipeline::run(&mut pipelines, &mut frame);
        pipeline::service(
            &mut pipelines,
            &mut gpu.context,
            &mut frame,
            &mut device,
            &passes::core_pipelines(&state),
        )
        .expect("the null device is never lost");
    }
    for slot in slots {
        assert_eq!(pipelines.pipelines.state(slot), Some(KeyState::Failed));
    }
    assert!(device.log().made.is_empty(), "nothing was made of no text");
}
