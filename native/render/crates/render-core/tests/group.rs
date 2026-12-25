//! The depth group's call (`execute_group(GROUP_DEPTH)`, layout revision 7, rulings R59 to R63; task C2) through
//! `Core` and the device interface, on the recording device's log: one call encodes every row of the group but those
//! the host left, in row order, into one command buffer and submits it; `done` names exactly the rows encoded; a
//! `leave` bit leaves its row's whole chain; a chain the core can't encode is decided before any row is encoded
//! (`Partial`); each call is one hand-over (`seams_last_frame`); each row encoded is timed under its row's
//! `key_hash`; and the proof's seams leave the group's rows alone.

mod passes_host;

use passes_host::casters_host::cull_host::{common, translation};
use passes_host::casters_host::{capacities, PassRow, PASS};
use passes_host::{cube, cut, Part, Scene, View};
use render_abi::tables::{
    cascade_flags, material_flags, material_surface, mesh_vertex_layout, pass_group, pass_kind,
    pass_which, seam,
};
use render_abi::{Pass, PassTime, RingHeader, WireRecord};
use render_core::results::{self, RING_DATA};
use render_core::{frame, Status};
use render_device::{DepthLoad, Device, TextureId};
use render_null::{NullDevice, PassRecord};

const MAP_SLOT: u16 = 3;
const FULL: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
const GROUP_DEPTH: u32 = pass_group::DEPTH as u32;

const IDENTITY: [f32; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// A cascade view as Babylon's map is drawn: clamped, upside down.
fn view(layer: u8) -> View {
    View {
        layer,
        flags: cascade_flags::DEPTH_CLAMP | cascade_flags::FLIP_Y,
        slot: MAP_SLOT,
        view_projection: IDENTITY,
        depth_bias: 0.001,
        normal_bias: 0.02,
        min_z: 0.0,
        max_z: 1.0,
        light: [0.0, -1.0, 0.0],
    }
}

const WHOLE: [Part; 1] = [Part {
    index_start: 0,
    index_count: 36,
    slot: 0,
}];

/// What the host writes of a group row besides kind, which and view: `load_mask` (1: load the depth), `key_hash`,
/// and the target it draws into (0: the cascade view's).
#[derive(Clone, Copy)]
struct GroupRow {
    row: usize,
    load: u8,
    key: u32,
    target: (u16, u16),
}

/// The depth group's rows of a frame: written after `frame_begin` (the host writes every pass row every frame).
fn write_group(scene: &mut Scene, rows: &[GroupRow]) {
    let core = &mut scene.host.core;
    for row in rows {
        // SAFETY: `cell` checked the row.
        unsafe {
            common::cell::<u8>(core, PASS, Pass::group.index(), row.row).write(pass_group::DEPTH);
            common::cell::<u8>(core, PASS, Pass::load_mask.index(), row.row).write(row.load);
            common::cell::<u32>(core, PASS, Pass::key_hash.index(), row.row).write(row.key);
            common::cell::<u16>(core, PASS, Pass::target_slot.index(), row.row).write(row.target.0);
            common::cell::<u16>(core, PASS, Pass::target_layer.index(), row.row)
                .write(row.target.1);
        }
    }
}

/// The masks block's `leave` and `done` halves, as the host reads them through `seam_masks_ptr`.
fn masks(scene: &mut Scene) -> (Vec<u32>, Vec<u32>) {
    let masks = &mut scene.host.core.frame.masks;
    let words = masks.words();
    let (leave, done) = masks.halves();
    assert_eq!((leave.len(), done.len()), (words, words));
    (leave.to_vec(), done.to_vec())
}

fn set_leave(scene: &mut Scene, word: u32) {
    let (leave, _) = scene.host.core.frame.masks.halves();
    leave[0] = word;
}

fn group(scene: &mut Scene, device: &mut NullDevice) -> Status {
    frame::execute_group(&mut scene.host.core, device, GROUP_DEPTH)
}

/// The layer a pass drew into, and the texture it is of.
fn target(device: &NullDevice, pass: &PassRecord) -> (TextureId, u32) {
    let view = device
        .view(pass.depth.expect("a depth target"))
        .expect("a live view");
    (view.texture, view.base_layer)
}

/// Every `PassTime` on the results ring, oldest first.
fn pass_times(scene: &mut Scene) -> Vec<PassTime> {
    let at = results::results_ptr(&mut scene.host.core.frame.results);
    assert!(!at.is_null());
    // SAFETY: a ring starts with its header record.
    let header =
        RingHeader::decode(unsafe { std::slice::from_raw_parts(at, RingHeader::STRIDE as usize) })
            .unwrap();
    // SAFETY: the data is `capacity` bytes, `RING_DATA` bytes after the header.
    let data =
        unsafe { std::slice::from_raw_parts(at.add(RING_DATA as usize), header.capacity as usize) };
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

/// Two cascades of one map: the near one cached (its still casters, then its movers, loading), the far one drawn
/// whole. Rows 0 and 1 are the host's view and casters passes (no group); rows 2 to 4 are the group's bits 0 to 2.
/// Five boxes; the second one moves from the second frame on. Returns the scene, the device, the map and the rows.
fn two_cascades() -> (Scene, NullDevice, TextureId, Vec<GroupRow>, Vec<u32>) {
    let mut device = NullDevice::new();
    let map = device
        .texture_import(u32::from(MAP_SLOT), &(), None)
        .unwrap();
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    scene.host.settle = 3;
    let near = scene.view(view(0));
    let far = scene.view(view(1));
    let still = scene.pass(near, pass_which::STILL);
    let moving = scene.pass(near, pass_which::MOVING);
    let all = scene.pass(far, pass_which::ALL);
    let rows = vec![
        GroupRow {
            row: still,
            load: 0,
            key: 0x5717,
            target: (0, 0),
        },
        GroupRow {
            row: moving,
            load: 1,
            key: 0x3071,
            target: (0, 0),
        },
        GroupRow {
            row: all,
            load: 0,
            key: 0xa11,
            target: (0, 0),
        },
    ];

    scene.begin();
    write_group(&mut scene, &rows);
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
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    let boxes = (0..5)
        .map(|i| scene.instance(batch, translation(i as f32, 0.0, 0.0), 0, 0.0))
        .collect();
    scene.plan();
    (scene, device, map, rows, boxes)
}

/// The next frame, the group's rows written, the second box moved.
fn next(scene: &mut Scene, rows: &[GroupRow], boxes: &[u32]) {
    let rows = rows.to_vec();
    let mover = boxes[1];
    scene.frame(move |scene| {
        write_group(scene, &rows);
        scene.host.set_world(mover, translation(1.0, 2.0, 0.0));
    });
}

#[test]
fn one_call_encodes_every_row_in_row_order_into_one_submit() {
    let (mut scene, mut device, map, rows, boxes) = two_cascades();

    // The first frame asks for the pipelines: nothing is encoded, nothing is done, and the call is one hand-over.
    assert_eq!(group(&mut scene, &mut device), Status::NotReady);
    assert!(device.log().passes.is_empty());
    assert_eq!(device.log().submits, 0);
    assert_eq!(masks(&mut scene).1, [0]);
    assert_eq!(scene.host.core.frame.masks.seams(), 1);

    next(&mut scene, &rows, &boxes);
    assert_eq!(
        scene.host.core.frame.masks.seams(),
        0,
        "frame_begin starts the count over"
    );
    let times = pass_times(&mut scene).len();
    assert_eq!(group(&mut scene, &mut device), Status::Ok);
    {
        let log = device.log();
        assert_eq!(
            (log.passes.len(), log.submits),
            (3, 1),
            "one command buffer, one submit"
        );
        assert!(log
            .passes
            .iter()
            .all(|pass| pass.submitted && pass.encoder == log.passes[0].encoder));
        // row order: the near cascade's stills (cleared), its movers (loaded), the far cascade (cleared)
        let layers: Vec<(TextureId, u32)> = log
            .passes
            .iter()
            .map(|pass| target(&device, pass))
            .collect();
        assert_eq!(layers, [(map, 0), (map, 0), (map, 1)]);
        let loads: Vec<_> = log.passes.iter().map(|pass| pass.depth_load).collect();
        assert_eq!(
            loads,
            [
                Some(DepthLoad::Clear(1.0)),
                Some(DepthLoad::Load),
                Some(DepthLoad::Clear(1.0))
            ]
        );
        let instances: Vec<_> = log
            .passes
            .iter()
            .map(|p| (p.draws[0].first_instance, p.draws[0].instance_count))
            .collect();
        assert_eq!(instances, [(0, 4), (4, 1), (5, 5)]);
    }
    assert_eq!(masks(&mut scene).1, [0b111], "done names every row encoded");
    assert_eq!(
        scene.host.core.frame.masks.seams(),
        1,
        "seams_last_frame: one hand-over"
    );
    assert_eq!(scene.host.core.frame.masks.left(), 0);
    let names: Vec<u32> = pass_times(&mut scene)[times..]
        .iter()
        .map(|time| time.pass_name)
        .collect();
    assert_eq!(
        names,
        [0x5717, 0x3071, 0xa11],
        "each row's PassTime carries its key_hash"
    );

    // The proof's seams leave the group's rows alone, and each is a hand-over of its own.
    let passes = device.log().passes.len();
    assert_eq!(scene.seam(&mut device, seam::CASCADES_BEFORE), Status::Ok);
    assert_eq!(scene.seam(&mut device, seam::CASCADES_AFTER), Status::Ok);
    assert_eq!(device.log().passes.len(), passes);
    assert_eq!(scene.host.core.frame.masks.seams(), 3);
}

#[test]
fn a_mover_row_with_nothing_to_draw_is_done_with_no_device_pass() {
    let (mut scene, mut device, map, rows, _) = two_cascades();
    assert_eq!(group(&mut scene, &mut device), Status::NotReady);
    // nothing moves: the near cascade's movers row has no ranges, and loads
    let again = rows.clone();
    scene.frame(move |scene| write_group(scene, &again));
    assert_eq!(group(&mut scene, &mut device), Status::Ok);
    let log = device.log();
    assert_eq!((log.passes.len(), log.submits), (2, 1));
    assert_eq!(target(&device, &log.passes[0]), (map, 0));
    assert_eq!(target(&device, &log.passes[1]), (map, 1));
    assert_eq!(masks(&mut scene).1, [0b111]);
}

#[test]
fn a_leave_bit_leaves_its_rows_whole_chain_to_the_host() {
    let (mut scene, mut device, map, rows, boxes) = two_cascades();
    assert_eq!(group(&mut scene, &mut device), Status::NotReady);
    next(&mut scene, &rows, &boxes);
    // the host leaves the near cascade's movers row: its stills row is on the same layer, so it is left too
    set_leave(&mut scene, 0b010);
    assert_eq!(group(&mut scene, &mut device), Status::Ok);
    let log = device.log();
    assert_eq!((log.passes.len(), log.submits), (1, 1));
    assert_eq!(target(&device, &log.passes[0]), (map, 1));
    assert_eq!(masks(&mut scene), (vec![0b010], vec![0b100]));
    assert_eq!(scene.host.core.frame.masks.left(), 2);

    // every row left: nothing is encoded, nothing submitted, and the call is still a hand-over
    next(&mut scene, &rows, &boxes);
    set_leave(&mut scene, 0b101);
    let submits = device.log().submits;
    assert_eq!(group(&mut scene, &mut device), Status::Ok);
    assert_eq!(device.log().submits, submits);
    assert_eq!(masks(&mut scene).1, [0]);
    assert_eq!(scene.host.core.frame.masks.left(), 3);
    assert_eq!(scene.host.core.frame.masks.seams(), 1);
}

#[test]
fn a_chain_the_core_cannot_encode_is_refused_before_any_row_is_encoded() {
    let (mut scene, mut device, map, mut rows, boxes) = two_cascades();
    // a cache restore into the far cascade's layer, after its row: the far chain holds a row of a kind the core
    // does not encode yet (task C17), so the far row, though ready and earlier, is not encoded either
    scene.host.passes.push(PassRow {
        kind: pass_kind::CACHE_RESTORE,
        which: 0,
        flags: 0,
        view: 0,
    });
    rows.push(GroupRow {
        row: 5,
        load: 1,
        key: 0x5e57,
        target: (MAP_SLOT, 1),
    });
    assert_eq!(group(&mut scene, &mut device), Status::NotReady);
    next(&mut scene, &rows, &boxes);
    assert_eq!(group(&mut scene, &mut device), Status::Partial);
    let log = device.log();
    assert_eq!((log.passes.len(), log.submits), (2, 1));
    assert!(
        log.passes
            .iter()
            .all(|pass| target(&device, pass) == (map, 0)),
        "only the near chain"
    );
    assert_eq!(
        masks(&mut scene).1,
        [0b0011],
        "done: the near chain's rows, and only those"
    );
    assert_eq!(scene.host.core.frame.masks.left(), 0);

    // with the far chain left, everything else the core can encode is: Ok
    next(&mut scene, &rows, &boxes);
    set_leave(&mut scene, 0b1000);
    assert_eq!(group(&mut scene, &mut device), Status::Ok);
    assert_eq!(masks(&mut scene).1, [0b0011]);
    assert_eq!(scene.host.core.frame.masks.left(), 2);
}

#[test]
fn a_group_other_than_the_depth_group_is_refused() {
    let (mut scene, mut device, _, _, _) = two_cascades();
    assert_eq!(
        frame::execute_group(&mut scene.host.core, &mut device, 2),
        Status::BadArgument
    );
    assert_eq!(
        frame::execute_group(&mut scene.host.core, &mut device, 0),
        Status::BadArgument
    );
    assert!(device.log().passes.is_empty());
    assert_eq!(scene.host.core.frame.masks.seams(), 0);
}
