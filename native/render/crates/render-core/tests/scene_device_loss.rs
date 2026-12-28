//! A lost device replaced under the scene passes (task F7, the stale key found in the browser): on the null device,
//! which refuses a bind-group layout it did not make as a real device does, through the interface `render-wasm` uses
//! (`frame::frame_begin`, `frame::plan`, `frame::execute_frame`). The geometry and colour passes make their layouts in
//! `execute`, after the pipeline manager is serviced, so in the frame a new device is first drawn on they still hold
//! the layouts of the device before, and their keys of that generation: none of those keys is described on the new
//! device, no pipeline fails and no error is posted; the passes ask for the new generation's keys from the next frame
//! and draw again; two losses in a row do the same.

mod gbuffer_host;

use gbuffer_host::{at_x, cube, Host, ViewRow, Watched};
use render_abi::tables::{material_surface, mesh_vertex_layout};
use render_abi::{Error, RingHeader, WireRecord};
use render_core::passes;
use render_null::{MadeKind, PassRecord};

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const COLOUR_LABEL: &str = "colour/draw/scene";

/// The errors the core has posted since it was made (the error ring is never acknowledged here).
fn errors(host: &mut Host) -> Vec<Error> {
    let ring = render_core::results::errors_ptr(&mut host.core.frame.results);
    assert!(!ring.is_null());
    // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header.
    let header = unsafe { std::slice::from_raw_parts(ring, RingHeader::STRIDE as usize) };
    let header = RingHeader::decode(header).unwrap();
    assert_eq!(header.lost, 0);
    let bytes = (header.head - header.tail) as usize;
    // SAFETY: as above; the ring holds `bytes` from its tail, which is 0 (nothing was acknowledged).
    let data = unsafe {
        std::slice::from_raw_parts(ring.add(render_core::results::RING_DATA as usize), bytes)
    };
    data.chunks(Error::STRIDE as usize)
        .map(|record| Error::decode(record).unwrap())
        .collect()
}

/// Sends `mesh`'s cube bytes again and commits them on `device`, as the host does on a new device.
fn commit_again(host: &mut Host, device: &mut Watched, mesh: u32) {
    let (vertices, indices) = cube();
    let vertex_bytes = vertices.len() * 4;
    let room = passes::mesh_alloc(
        &mut host.core.passes,
        mesh,
        vertex_bytes as u32,
        (indices.len() * 4) as u32,
        u32::from(mesh_vertex_layout::POSITION_NORMAL_UV),
    );
    assert!(!room.is_null());
    // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
    unsafe {
        let at = room.cast::<f32>();
        for (i, &value) in vertices.iter().enumerate() {
            at.add(i).write(value);
        }
        let at = room.add(vertex_bytes.next_multiple_of(4)).cast::<u32>();
        for (i, &index) in indices.iter().enumerate() {
            at.add(i).write(index);
        }
    }
    commit(host, device, mesh);
}

/// Commits `mesh`'s bytes on `device`: whether it took them.
fn commit(host: &mut Host, device: &mut Watched, mesh: u32) -> bool {
    let core = &mut host.core;
    passes::mesh_commit(&mut core.passes, &mut core.frame.results, device, mesh)
}

/// The indexed draws of the last render pass labelled `label` the device recorded since its log was taken.
fn drawn(device: &Watched, label: &str) -> usize {
    device
        .inner
        .log()
        .passes
        .iter()
        .rev()
        .find(|pass: &&PassRecord| pass.label == label)
        .map_or(0, |pass| {
            pass.draws
                .iter()
                .filter(|draw| draw.index_format.is_some())
                .count()
        })
}

/// A host with one whole view and one opaque cube on `device`, drawn until both scene passes draw it.
fn drawing(device: &mut Watched) -> (Host, u32) {
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE)];
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(device);
    for _ in 0..3 {
        host.frame(device);
    }
    assert_eq!(drawn(device, gbuffer_host::PASS_LABEL), 1);
    assert_eq!(drawn(device, COLOUR_LABEL), 1);
    (host, mesh)
}

/// Draws on `device`, a replacement, from its first frame: the mesh's bytes sent again in that frame (before it is
/// planned), as the host does. Answers the frame (counted from 1 on this device) in which both scene passes drew the
/// cube again.
fn recover(host: &mut Host, device: &mut Watched, mesh: u32) -> u32 {
    for number in 1..=6 {
        host.begin();
        if number == 1 {
            commit_again(host, device, mesh);
        }
        host.plan();
        host.execute(device);
        if drawn(device, gbuffer_host::PASS_LABEL) == 1 && drawn(device, COLOUR_LABEL) == 1 {
            return number;
        }
    }
    panic!("the scene passes did not draw again on the new device");
}

/// The failed count of the pipeline manager's stats.
fn failed(host: &Host) -> u32 {
    host.core.pipeline.pipelines.stats()[2]
}

/// The pipelines `device` was asked for whose label starts with `pass` (`<pass>/<feature>/<view>`).
fn made(device: &Watched, pass: &str) -> usize {
    device
        .inner
        .log()
        .made_of(MadeKind::Pipeline)
        .filter(|made| made.label.starts_with(pass))
        .count()
}

#[test]
fn on_a_replaced_device_no_key_of_the_dead_generation_is_described_and_no_error_is_posted() {
    let mut first = Watched::new();
    let (mut host, mesh) = drawing(&mut first);
    assert!(errors(&mut host).is_empty());

    let mut second = Watched::new();
    let frames = recover(&mut host, &mut second, mesh);
    assert_eq!(
        errors(&mut host),
        [],
        "no pipeline of the dead generation failed"
    );
    assert_eq!(failed(&host), 0);
    // the first frame makes the layouts; the second asks for the new generation's keys; the third draws with them
    assert_eq!(frames, 3, "drawn again as soon as the new keys are made");
    // one pipeline a scene pass on the new device: its new generation's key, never the dead one's
    assert_eq!(
        (made(&second, "gbuffer/"), made(&second, "colour/")),
        (1, 1)
    );
}

#[test]
fn two_losses_in_a_row_post_nothing_and_the_last_device_draws() {
    let mut first = Watched::new();
    let (mut host, mesh) = drawing(&mut first);

    // the second device draws one frame (its layouts made, nothing ready) and is lost
    let mut second = Watched::new();
    host.begin();
    commit_again(&mut host, &mut second, mesh);
    host.plan();
    host.execute(&mut second);

    let mut third = Watched::new();
    let frames = recover(&mut host, &mut third, mesh);
    assert_eq!(errors(&mut host), []);
    assert_eq!(failed(&host), 0);
    assert_eq!(frames, 3);
}

#[test]
fn a_loss_before_anything_was_made_posts_nothing() {
    // lost in the first frame, while the first device's keys were still being made (the warm-up's frames)
    let mut first = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE)];
    host.begin();
    let mesh = host.cube(&mut first);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(&mut first);
    host.frame(&mut first);

    let mut second = Watched::new();
    let frames = recover(&mut host, &mut second, mesh);
    assert_eq!(errors(&mut host), []);
    assert_eq!(failed(&host), 0);
    assert_eq!(frames, 3);
}

#[test]
fn a_mesh_the_device_refuses_is_said_by_name_once_and_drawn_at_the_commit_it_takes() {
    let mut first = Watched::new();
    let (mut host, mesh) = drawing(&mut first);
    let mut device = Watched::new();
    device.refuse_writes = true;
    host.begin();
    commit_again(&mut host, &mut device, mesh);
    let said = errors(&mut host);
    assert_eq!(said.len(), 1, "{said:?}");
    assert_eq!(said[0].arg, mesh);
    assert_eq!(
        host.core.frame.results.refused(said[0].text_id),
        Some(
            format!(
                "mesh row {} is not drawn: the device refused the buffer cascades/casters/vertices: the device has \
                 no memory for it",
                render_core::scene::handles::index_of(mesh)
            )
            .as_str()
        )
    );
    // its bytes are kept for another try, which is a commit alone: refused again (nothing more said), then taken
    assert!(!commit(&mut host, &mut device, mesh));
    assert_eq!(errors(&mut host).len(), 1);
    device.refuse_writes = false;
    assert!(commit(&mut host, &mut device, mesh));
    host.plan();
    host.execute(&mut device);
    for _ in 0..3 {
        host.frame(&mut device);
    }
    assert_eq!(drawn(&device, COLOUR_LABEL), 1);
    assert!(commit(&mut host, &mut device, mesh), "nothing left to hand over");
}

#[test]
fn a_mesh_past_the_devices_limit_is_refused_for_good_and_taken_once_allocated_again() {
    let mut first = Watched::new();
    let (mut host, mesh) = drawing(&mut first);
    let mut device = Watched::new();
    host.begin();
    // no room for the bytes now: refused, not for good
    device.refuse_writes = true;
    commit_again(&mut host, &mut device, mesh);
    assert!(!host.core.passes.mesh_refused_for_good(mesh));
    device.refuse_writes = false;
    // one position more than WebGPU's default `maxBufferSize` holds, which is the null device's
    const VERTEX: u32 = 12;
    let bytes = (256 << 20) / VERTEX * VERTEX + VERTEX;
    let layout = u32::from(mesh_vertex_layout::POSITION);
    assert!(!passes::mesh_alloc(&mut host.core.passes, mesh, bytes, 12, layout).is_null());
    assert!(!commit(&mut host, &mut device, mesh));
    assert!(host.core.passes.mesh_refused_for_good(mesh));
    assert_eq!(errors(&mut host).len(), 2);
    // asked again, here or on another device: the same answer, for nothing, and nothing more said
    let mut next = Watched::new();
    assert!(!commit(&mut host, &mut device, mesh));
    assert!(!commit(&mut host, &mut next, mesh));
    assert_eq!(errors(&mut host).len(), 2);
    assert_eq!(next.inner.log().made_of(MadeKind::Buffer).count(), 0);
    // allocated again: another mesh, and no refusal
    commit_again(&mut host, &mut next, mesh);
    assert!(!host.core.passes.mesh_refused_for_good(mesh));
    assert!(commit(&mut host, &mut next, mesh), "taken: nothing left to hand over");
    assert!(next.inner.log().made_of(MadeKind::Buffer).count() > 0);
}

/// The pipeline key of the cube's draw in the last render pass labelled `label`.
fn key_drawn(host: &Host, device: &Watched, label: &str) -> u32 {
    let pass = device
        .inner
        .log()
        .passes
        .iter()
        .rev()
        .find(|pass: &&PassRecord| pass.label == label)
        .expect("the pass");
    let draw = pass
        .draws
        .iter()
        .find(|draw| draw.index_format.is_some())
        .expect("the cube's draw");
    host.core
        .pipeline
        .pipelines
        .key_of(draw.pipeline)
        .expect("a key the manager holds")
}

#[test]
fn a_hundred_devices_in_a_row_draw_with_the_keys_of_the_first_and_add_none_of_the_scene_passes() {
    // CM3's seam S0e: each device's layouts are a new generation, and a pass asks for the keys it draws with again.
    // A key keeps its number across them (the pass's table re-stamps it), so neither the table nor the manager
    // grows by the scene passes' pipelines a device restored.
    let mut device = Watched::new();
    let (mut host, mesh) = drawing(&mut device);
    let held = host.core.pipeline.pipelines.len();
    let keys = [gbuffer_host::PASS_LABEL, COLOUR_LABEL].map(|label| key_drawn(&host, &device, label));
    for restore in 1..=100 {
        device = Watched::new();
        let frames = recover(&mut host, &mut device, mesh);
        assert_eq!(frames, 3, "restore {restore}");
        assert_eq!(
            [gbuffer_host::PASS_LABEL, COLOUR_LABEL].map(|label| key_drawn(&host, &device, label)),
            keys,
            "restore {restore}: the keys the first device drew with"
        );
        // the manager holds one more key a device, and it is the tone map's (whose key holds its own generation in
        // its bits: no table): none of the scene passes'
        assert_eq!(
            host.core.pipeline.pipelines.len(),
            held + restore,
            "restore {restore}: the keys the manager holds"
        );
        assert_eq!(made(&device, "tonemap/"), 1, "restore {restore}");
        // one pipeline a scene pass on each device, as on the first
        assert_eq!(
            (made(&device, "gbuffer/"), made(&device, "colour/")),
            (1, 1),
            "restore {restore}"
        );
    }
    assert_eq!(errors(&mut host), []);
    assert_eq!(failed(&host), 0);
}
