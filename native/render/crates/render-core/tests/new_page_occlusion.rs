//! Occlusion after a packet of a new page (`packet_flags::NEW_PAGE`; the register's D34): what the stage kept by view
//! key (a view's back-off, the scene view's reservation) is of the cameras of the page before. Through the packet
//! interface: a page's core written and packed, and a worker's that applies, plans and publishes what it found hidden.

mod occlusion_host;

use occlusion_host::{capacities, common, cube, looking_z, placed, Host, VIEW};
use render_abi::tables::{packet_flags, view_flags};
use render_abi::{frame_flags, Drawable, PacketHeader, View, ViewParams, WireRecord};
use render_core::occlusion::BACKOFF_FRAMES;
use render_core::scene::packet;
use render_core::{frame, Capacities, Core, FrameSettings, Status};

const VIEW_PARAMS: u32 = 20;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
/// `View.kind`: a game camera, the editor's scene view.
const CAMERA: u8 = 0;
const KIND_SCENE: u8 = 2;

fn caps() -> Capacities {
    let mut caps = capacities(8, 2, 8);
    caps.views = 2;
    caps
}

/// One frame of `page` as its packet: a view a `(key, kind)`, all at the origin and looking along +z, then `writes`.
fn page_frame(
    page: &mut Host,
    number: u32,
    flags: u32,
    views: &[(u32, u8)],
    writes: impl FnOnce(&mut Host),
) -> Vec<u8> {
    let settings = FrameSettings {
        frame: number,
        flags: flags | frame_flags::OCCLUSION,
        view_count: views.len() as u16,
        occlusion_buffer: 1,
        occluder_budget: 4000,
        occlusion_views: 1,
        ..FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(&mut page.core, &page.capacities, &settings), Status::Ok);
    let (matrix, planes, input) = looking_z([0.0; 3], 1.6);
    for (v, &(key, kind)) in views.iter().enumerate() {
        let core = &mut page.core;
        // SAFETY (each write): `cell` checked the row; each column is named with its own type.
        unsafe {
            common::cell::<u32>(core, VIEW, View::key_hash.index(), v).write(key);
            common::cell::<u8>(core, VIEW, View::kind.index(), v).write(kind);
            common::cell::<u16>(core, VIEW, View::flags.index(), v).write(view_flags::OCCLUDE);
            common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), v).write(matrix);
            common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), v).write(planes);
            common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), v).write(input.eye);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::near.index(), v).write(input.near);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::far.index(), v).write(input.far);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sx.index(), v).write(input.sx);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sy.index(), v).write(input.sy);
        }
        page.all_drawn(v);
    }
    writes(page);
    let mut out = vec![0u8; 1 << 20];
    let length = packet::pack(&mut page.core, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    out
}

/// A box of the page, at `at` and `size` large, that occludes and is occluded.
fn thing(page: &mut Host, slot: u32, at: [f32; 3], size: [f32; 3]) -> u32 {
    let handle = page.drawable(UNIT, placed(at, size), slot, 0);
    let log_rows = page.capacities.log_rows;
    let (row, group) = (common::row(handle), common::group("FLAGS"));
    common::write(&mut page.core, 1, Drawable::occluder.index(), row, 1u32, group, log_rows);
    handle
}

/// A page's first frame that shows a wall with a box behind it: the packet, and the box's row.
fn a_hidden_box(number: u32, views: &[(u32, u8)]) -> (Host, Vec<u8>, u32) {
    let mut page = Host::new(caps(), false);
    let mut hidden = 0;
    let bytes = page_frame(&mut page, number, frame_flags::FULL_RESYNC, views, |page| {
        thing(page, 0, [0.0, 0.0, 5.0], [20.0, 20.0, 0.5]);
        hidden = common::row(thing(page, 1, [0.0, 0.0, 9.0], [1.0; 3])) as u32;
    });
    (page, bytes, hidden)
}

fn worker() -> Host {
    let mut worker = Host::new(caps(), false);
    let (positions, indices, neighbors) = cube();
    worker.geometry(1, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    worker.occluder(1, &[1], UNIT, true);
    worker
}

/// The worker's frame: the packet applied and planned.
fn apply(worker: &mut Host, bytes: &[u8]) {
    let core: &mut Core = &mut worker.core;
    let (capacities, settings) = packet::frame_records(bytes).expect("a packet's records");
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    assert!(packet::apply(core, bytes));
    frame::plan(core);
}

fn of_a_new_page(mut packet: Vec<u8>) -> Vec<u8> {
    let mut header = PacketHeader::decode(&packet).unwrap();
    header.flags |= packet_flags::NEW_PAGE;
    header.encode_into(&mut packet).unwrap();
    packet
}

/// A worker whose view of key 1 hid nothing for so long that it is paused; the number of the next frame.
fn worker_whose_camera_backed_off() -> (Host, u32) {
    let (mut page, mut worker) = (Host::new(caps(), false), worker());
    for number in 1..=BACKOFF_FRAMES + 1 {
        let bytes = page_frame(&mut page, number, 0, &[(1, CAMERA)], |page| {
            if number == 1 {
                thing(page, 0, [0.0, 0.0, 5.0], [1.0; 3]);
            }
        });
        apply(&mut worker, &bytes);
        assert_eq!(worker.occluded(0), []);
    }
    (worker, BACKOFF_FRAMES + 2)
}

#[test]
fn a_camera_of_a_new_page_is_not_paused_for_the_one_that_had_its_key() {
    let (mut worker, number) = worker_whose_camera_backed_off();
    let (_, bytes, hidden) = a_hidden_box(number, &[(1, CAMERA)]);
    apply(&mut worker, &of_a_new_page(bytes));
    assert_eq!(worker.occluded(0), [hidden]);
}

#[test]
fn a_resync_of_the_page_the_worker_knows_keeps_the_pause() {
    let (mut worker, number) = worker_whose_camera_backed_off();
    let (_, bytes, _) = a_hidden_box(number, &[(1, CAMERA)]);
    apply(&mut worker, &bytes);
    assert_eq!(worker.occluded(0), []);
}

#[test]
fn a_scene_view_of_the_page_before_reserves_no_view_of_the_new_ones() {
    // the tier occludes one view: the scene view's while there is one
    let mut worker = worker();
    let (_, bytes, hidden) = a_hidden_box(1, &[(9, KIND_SCENE)]);
    apply(&mut worker, &bytes);
    assert_eq!(worker.occluded(0), [hidden]);
    let (_, bytes, hidden) = a_hidden_box(2, &[(1, CAMERA)]);
    apply(&mut worker, &of_a_new_page(bytes));
    assert_eq!(worker.occluded(0), [hidden]);
}
