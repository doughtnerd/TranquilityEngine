//! The pipelines of a draw that fades and of the same draw when it no longer does (the correctness review's C10), on
//! the null device through the interface `render-wasm` uses, over the World-less scene of `gbuffer_host`: while a
//! batch that crossfades (`batch_flags::FADE`: an LOD level's fade twin, an HLOD proxy's) is listed, the scene passes
//! ask for the key without the fade beside the fading one, so the frame the row stops fading (a proxy at opacity 1
//! lists in its plain batch) draws at once; and a fading range the view sees no instance of is asked for all the
//! same, so a proxy that warms off screen is ready when the camera turns. And the other way round (K60): a batch with
//! a crossfade twin has the fading key asked for while it is drawn whole, so a fade's first frame draws at once.

mod gbuffer_host;

use gbuffer_host::common;
use gbuffer_host::{at_x, Host, ViewRow, Watched, BATCH};
use render_abi::tables::{batch_flags, material_flags, material_surface};
use render_abi::Batch;

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// A host over one view in its first frame (begun, not planned), with a cube batch that crossfades and a drawable
/// of it at `x`; the batch.
fn fading(device: &mut Watched, view: ViewRow, x: f32) -> (Host, u32) {
    let mut host = Host::new();
    host.views = vec![view];
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    flags(&mut host, batch, batch_flags::LIVE | batch_flags::FADE);
    host.drawable(batch, at_x(x));
    (host, batch)
}

fn flags(host: &mut Host, batch: u32, flags: u16) {
    let log_rows = host.capacities.log_rows;
    common::write(
        &mut host.core,
        BATCH,
        Batch::flags.index(),
        common::row(batch),
        flags,
        1,
        log_rows,
    );
}

/// Ends the first frame and runs frames until no pipeline is pending (what a host's warm wait reads).
fn settle(host: &mut Host, device: &mut Watched) {
    host.plan();
    host.execute(device);
    for _ in 0..6 {
        host.frame(device);
    }
    assert_eq!(host.core.pipeline.pipelines.stats()[0], 0, "none pending");
    device.take();
}

/// One more frame's geometry draws: each one's instance count.
fn draws(host: &mut Host, device: &mut Watched) -> Vec<u32> {
    host.frame(device);
    device
        .take()
        .iter()
        .flat_map(|pass| pass.views())
        .flat_map(|view| view.draws)
        .map(|(_, _, count)| count)
        .collect()
}

#[test]
fn the_frame_a_fading_batch_stops_fading_draws_with_a_pipeline_made_while_it_faded() {
    let mut device = Watched::new();
    let (mut host, batch) = fading(&mut device, ViewRow::camera(WHOLE), 0.0);
    settle(&mut host, &mut device);
    assert_eq!(draws(&mut host, &mut device), [1], "the fading draw");
    let ready = host.core.pipeline.pipelines.stats()[1];

    // opacity 1: the row lists in a batch that does not fade
    flags(&mut host, batch, batch_flags::LIVE);
    assert_eq!(draws(&mut host, &mut device), [1], "drawn in the first frame");
    let stats = *host.core.pipeline.pipelines.stats();
    assert_eq!(stats, [0, ready, 0], "no pipeline was first asked for then");
}

#[test]
fn a_fading_range_the_view_sees_no_instance_of_has_its_pipelines_made_all_the_same() {
    let mut device = Watched::new();
    // the view keeps x ≥ 0, and the drawable stands at x = -5: listed, and hidden by the cull
    let mut view = ViewRow::camera(WHOLE);
    view.planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, 0.0]);
    let (mut host, batch) = fading(&mut device, view, -5.0);
    settle(&mut host, &mut device);
    assert_eq!(draws(&mut host, &mut device), [] as [u32; 0], "nothing is drawn of it");
    let ready = host.core.pipeline.pipelines.stats()[1];

    // the camera turns: the fading draw is drawn in the first frame
    host.views[0].planes = [0.0; 24];
    assert_eq!(draws(&mut host, &mut device), [1]);
    // and so is the draw that no longer fades
    flags(&mut host, batch, batch_flags::LIVE);
    assert_eq!(draws(&mut host, &mut device), [1]);
    assert_eq!(*host.core.pipeline.pipelines.stats(), [0, ready, 0]);
}

/// The register's K60: a batch with a crossfade twin (`Batch.fade_batch`) has the twin's pipelines made while it is
/// drawn whole, so the first frame of a fade draws both sides.
#[test]
fn the_first_frame_of_a_crossfade_draws_both_sides_with_pipelines_made_while_they_were_whole() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE)];
    host.begin();
    let mesh = host.cube(&mut device);
    // two levels of materials that share no pipeline
    let [near, far] = [0, material_flags::DOUBLE_SIDED].map(|flags| {
        let material = host.material(material_surface::OPAQUE, flags);
        let batch = host.batch(mesh, material);
        (batch, host.twin(batch))
    });
    let drawables = [host.drawable(near.0, at_x(0.0)), host.drawable(far.0, at_x(0.0))];
    settle(&mut host, &mut device);
    assert_eq!(draws(&mut host, &mut device), [1, 1], "both whole");
    let ready = host.core.pipeline.pipelines.stats()[1];

    host.begin();
    host.relist(drawables[0], near.1);
    host.relist(drawables[1], far.1);
    host.plan();
    host.execute(&mut device);
    let log = device.take();
    let sides: Vec<u32> = log
        .iter()
        .flat_map(|pass| pass.views())
        .flat_map(|view| view.draws)
        .map(|(_, _, count)| count)
        .collect();
    assert_eq!(sides, [1, 1], "both fading");
    let stats = *host.core.pipeline.pipelines.stats();
    assert_eq!(stats, [0, ready, 0], "no pipeline was first asked for then, in either scene pass");
}

#[test]
fn a_batch_that_does_not_fade_asks_for_no_key_of_a_fading_one() {
    // the keys asked for beside a draw are the fading draw's: a plain batch makes the pipelines it made before
    let mut device = Watched::new();
    let (mut host, _) = fading(&mut device, ViewRow::camera(WHOLE), 0.0);
    settle(&mut host, &mut device);
    let with_fade = host.core.pipeline.pipelines.stats()[1];

    let mut device = Watched::new();
    let mut plain = Host::new();
    plain.views = vec![ViewRow::camera(WHOLE)];
    plain.begin();
    let mesh = plain.cube(&mut device);
    let material = plain.material(material_surface::OPAQUE, 0);
    let batch = plain.batch(mesh, material);
    plain.drawable(batch, at_x(0.0));
    settle(&mut plain, &mut device);
    // the geometry pass's and the colour pass's key without the fade, each once more
    assert_eq!(with_fade, plain.core.pipeline.pipelines.stats()[1] + 2);
}
