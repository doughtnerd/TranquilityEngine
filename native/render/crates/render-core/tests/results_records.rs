//! Layout revision 6's side of the rings and the diagnostics record (`api-and-models.md` sections 3.6 and 4.5, task
//! B1): the four new result kinds travel the results ring as the proof's do, read back by stride; the error ring keeps
//! a device-lost record's text by id; the diagnostics' pipeline counts are the pipeline cache's; and what later tasks
//! fill (the packet counters, the rows of the tables the scene does not hold yet) is zero.

mod passes_host;

use passes_host::casters_host::capacities;
use passes_host::casters_host::cull_host::translation;
use passes_host::{cube, cut, Part, Scene, View};
use render_abi::tables::{
    asset_kind, cascade_flags, device_lost_reason, material_flags, material_surface,
    mesh_vertex_layout, pass_which, readback_kind, seam,
};
use render_abi::{
    AssetReady, CoreConfig, DeviceLost, DeviceRestored, Diagnostics, Readback, RingHeader,
    WireRecord,
};
use render_core::results::{self, RING_DATA};
use render_core::{passes, Capacities, Core, FrameSettings, Status};
use render_device::Device;
use render_null::NullDevice;

fn clock() -> u64 {
    0
}

fn header(at: *mut u8) -> RingHeader {
    assert!(!at.is_null());
    // SAFETY: a ring starts with its header record.
    let bytes = unsafe { std::slice::from_raw_parts(at, RingHeader::STRIDE as usize) };
    RingHeader::decode(bytes).unwrap()
}

/// The records from `tail` to `head`, by the rule `results.rs` states (a zero opcode, or fewer than 4 bytes before
/// the end, means "continue at 0"), each one's length its kind's stride in the family.
fn read_ring(at: *mut u8) -> Vec<(u16, Vec<u8>)> {
    let RingHeader {
        head,
        mut tail,
        capacity,
        ..
    } = header(at);
    // SAFETY: the data is `capacity` bytes, `RING_DATA` bytes after the header.
    let data = unsafe { std::slice::from_raw_parts(at.add(RING_DATA as usize), capacity as usize) };
    let mut records = Vec::new();
    while tail != head {
        let at = tail as usize;
        let opcode = if capacity - tail < 4 {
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
            .find(|record| record.opcode == opcode)
            .expect("a record of the render family")
            .stride;
        records.push((opcode, data[at..at + stride as usize].to_vec()));
        tail += stride;
        if tail == capacity {
            tail = 0;
        }
    }
    records
}

fn core_with(config: CoreConfig) -> Core {
    let mut core = Core::new(&config.encode(), clock).unwrap();
    let settings = FrameSettings {
        frame: 1,
        ..FrameSettings::default()
    };
    assert_eq!(
        render_core::frame::frame_begin(&mut core, &Capacities::default(), &settings),
        Status::Ok
    );
    core
}

fn diagnostics(core: &mut Core) -> Diagnostics {
    let mut bytes = [0u8; Diagnostics::STRIDE as usize];
    assert_eq!(results::diagnostics(core, &mut bytes), Diagnostics::STRIDE);
    Diagnostics::decode(&bytes).unwrap()
}

fn pick(frame: u32) -> Readback {
    Readback {
        frame,
        kind: readback_kind::PICK,
        view: 0,
        values: [0.25, 0.0, 0.0, 0.0],
        ids: [frame, 3, 0, 0],
    }
}

#[test]
fn the_new_result_kinds_travel_the_results_ring_by_their_strides() {
    let mut core = core_with(CoreConfig::default());
    let ready = AssetReady {
        handle: 0x0001_0004,
        kind: asset_kind::TEXTURE,
        status: 0,
        frame: 1,
    };
    let lost = DeviceLost {
        frame: 1,
        reason: device_lost_reason::DESTROYED,
        text_id: 12,
    };
    let restored = DeviceRestored { frame: 2 };
    assert!(core.frame.results.push(&pick(1)));
    assert!(core.frame.results.push(&ready));
    assert!(core.frame.results.push(&lost));
    assert!(core.frame.results.push(&restored));

    let ring = results::results_ptr(&mut core.frame.results);
    assert_eq!(
        header(ring).head,
        Readback::STRIDE + AssetReady::STRIDE + DeviceLost::STRIDE + DeviceRestored::STRIDE
    );
    let records = read_ring(ring);
    let opcodes: Vec<u16> = records.iter().map(|(opcode, _)| *opcode).collect();
    assert_eq!(
        opcodes,
        [
            Readback::OPCODE,
            AssetReady::OPCODE,
            DeviceLost::OPCODE,
            DeviceRestored::OPCODE
        ]
    );
    assert_eq!(Readback::decode(&records[0].1), Ok(pick(1)));
    assert_eq!(AssetReady::decode(&records[1].1), Ok(ready));
    assert_eq!(DeviceLost::decode(&records[2].1), Ok(lost));
    assert_eq!(DeviceRestored::decode(&records[3].1), Ok(restored));
    results::results_ack(&mut core.frame.results, 4);
    assert_eq!(header(ring).head, header(ring).tail);
}

#[test]
fn a_full_ring_drops_the_oldest_of_the_new_kinds_too_and_never_splits_one() {
    let mut core = core_with(CoreConfig {
        result_ring_bytes: 256,
        ..CoreConfig::default()
    });
    let ring = results::results_ptr(&mut core.frame.results);
    let mut pushed = Vec::new();
    for frame in 0..300u32 {
        if frame % 2 == 0 {
            assert!(core.frame.results.push(&pick(frame)));
        } else {
            assert!(core.frame.results.push(&DeviceRestored { frame }));
        }
        pushed.push(frame);
        let frames: Vec<u32> = read_ring(ring)
            .iter()
            .map(|(opcode, bytes)| {
                if *opcode == Readback::OPCODE {
                    Readback::decode(bytes).unwrap().frame
                } else {
                    DeviceRestored::decode(bytes).unwrap().frame
                }
            })
            .collect();
        assert_eq!(frames, pushed[pushed.len() - frames.len()..]);
        assert_eq!(header(ring).lost as usize + frames.len(), pushed.len());
    }
    assert_eq!(diagnostics(&mut core).results_lost, header(ring).lost);
}

#[test]
fn what_later_tasks_fill_is_zero() {
    let mut core = core_with(CoreConfig::default());
    let record = diagnostics(&mut core);
    // filled by B17
    assert_eq!((record.packets_dropped, record.packets_merged), (0, 0));
    // tables 14 to 18 are declared and not held
    assert_eq!(record.rows_live[14..], [0, 0]);
    assert_eq!(record.rows_live_high, [0; 16]);
    assert_eq!(record.rows_live_top, [0; 16]);
    // layout revision 7's two words, filled by task C2, and revision 8's two in the words it left reserved (filled
    // when the core frame's pipelines count them)
    assert_eq!(
        (record.seams_last_frame, record.group_passes_left_last_frame),
        (0, 0)
    );
    assert_eq!(
        (
            record.pipeline_fallback_draws,
            record.pipeline_skipped_draws
        ),
        (0, 0)
    );
    assert_eq!(record.shaders_made, 0);
    // a core without a pass that ran has no pipelines
    assert_eq!(
        (
            record.pipelines_pending,
            record.pipelines_done,
            record.pipelines_failed
        ),
        (0, 0, 0)
    );
}

const MAP_SLOT: u16 = 3;
const FULL: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
const IDENTITY: [f32; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// The pipelines pending, made and failed, as the pass state's entry point gives them.
fn stats(core: &mut Core) -> [u32; 3] {
    let at = passes::pipeline_stats(&mut core.passes);
    // SAFETY: three counters, as the entry point says.
    unsafe { [at.read(), at.add(1).read(), at.add(2).read()] }
}

fn counts(record: &Diagnostics) -> [u32; 3] {
    [
        record.pipelines_pending,
        record.pipelines_done,
        record.pipelines_failed,
    ]
}

#[test]
fn the_pipeline_counts_are_the_pipeline_caches() {
    let mut device = NullDevice::new();
    device
        .texture_import(u32::from(MAP_SLOT), &(), None)
        .unwrap();
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(View {
        layer: 0,
        flags: cascade_flags::DEPTH_CLAMP | cascade_flags::FLIP_Y,
        slot: MAP_SLOT,
        view_projection: IDENTITY,
        depth_bias: 0.001,
        normal_bias: 0.02,
        min_z: 0.0,
        max_z: 1.0,
        light: [0.0, -1.0, 0.0],
    });
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let (vertices, indices) = cube();
    let vertices = cut(&vertices, FULL);
    let mesh = scene.mesh(FULL, &vertices, &indices, false);
    assert!(scene.upload(&mut device, mesh, FULL, &vertices, &indices, false));
    let material = scene.material(
        material_surface::OPAQUE,
        material_flags::CASTS,
        0.0,
        0,
        [1.0, 1.0, 0.0, 0.0],
    );
    let whole = [Part {
        index_start: 0,
        index_count: 36,
        slot: 0,
    }];
    let batch = scene.batch(0, mesh, material, 1, &whole);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();

    // the first seam asks for the pipeline; the second's poll finds it made
    assert_eq!(
        scene.seam(&mut device, seam::CASCADES_BEFORE),
        Status::NotReady
    );
    let core = &mut scene.host.core;
    assert_eq!(stats(core), [1, 0, 0]);
    assert_eq!(counts(&diagnostics(core)), [1, 0, 0]);
    assert_eq!(
        scene.seam(&mut device, seam::CASCADES_AFTER),
        Status::NotReady
    );
    let core = &mut scene.host.core;
    assert_eq!(counts(&diagnostics(core)), stats(core));
    assert_eq!(stats(core), [0, 1, 0]);
}
