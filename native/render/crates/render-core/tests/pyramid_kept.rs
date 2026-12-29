//! The kept pyramid (CM3 seam S0i; `passes/kinds/pyramid.rs`' contract): the pyramid of the frame before, which a
//! pass before this frame's pyramid reads, belongs to the pyramid's kind and no longer to the clusters'. On the
//! null device, through the engine's own table of kinds: a frame with a reader and no cluster has it, made at the
//! head of the frame and filled at the pyramid's end; a frame with no reader has no resource and no pass of it; the
//! frame after a reader left keeps the buffer and does not fill it; a view two readers ask for has one place.
//!
//! The reader here is the GPU cull's rule of `pyramid::views` (`frame_flags::GPU_CULLING` and a geometry pass
//! without `pass_flags::SEEN_ONLY`), which task F25 fills and no host flags before it; the clusters are the other
//! (`clusters_frame.rs` drives a frame of theirs).

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::World;
use kinds_host::Scene;
use render_abi::tables::frame_flags;
use render_core::clusters::layout::pyramid_texels;
use render_core::passes::kinds::pyramid::{self, Pyramid};
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_device::{BufferCopy, BufferId};

fn kind(kinds: &BuiltIn) -> &Pyramid {
    &kinds.1 .1 .1 .1 .1 .1 .0
}

/// The names of the graph's passes that ran in the frame last drawn, in their order.
fn order(scene: &Scene) -> Vec<&'static str> {
    scene.host.core.graph.order().map(|(_, name)| name).collect()
}

fn at(order: &[&str], name: &str) -> usize {
    order
        .iter()
        .position(|&pass| pass == name)
        .unwrap_or_else(|| panic!("no pass {name} in {order:?}"))
}

fn buffer(scene: &Scene, name: &str) -> Option<BufferId> {
    scene.host.core.graph.buffer(name).map(|buffer| buffer.id)
}

/// One frame of `scene`, with the GPU cull asked for (a reader of the pyramid: its one view) or not; what the
/// device copied between buffers in it.
fn frame(scene: &mut Scene, kinds: &mut BuiltIn, reader: bool) -> Vec<BufferCopy> {
    scene.device.inner.take_log();
    scene.begin();
    if reader {
        scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
    }
    scene.end(kinds);
    let log = scene.device.inner.take_log();
    log.buffer_copies.iter().map(|record| record.copy).collect()
}

fn scene(kinds: &mut BuiltIn) -> Scene {
    let mut scene = Scene::new();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(kinds);
    scene
}

const KEPT: [&str; 3] = [pyramid::BEFORE_PASS, "pyramid", pyramid::KEEP_PASS];

#[test]
fn a_frame_with_no_reader_has_no_kept_pyramid_no_resource_and_no_pass() {
    let mut kinds = BuiltIn::default();
    let mut scene = scene(&mut kinds);
    for _ in 0..3 {
        let copies = frame(&mut scene, &mut kinds, false);
        let order = order(&scene);
        assert!(!order.iter().any(|name| KEPT.contains(name)), "{order:?}");
        assert_eq!(buffer(&scene, pyramid::BEFORE), None);
        assert_eq!(buffer(&scene, pyramid::PYRAMID), None);
        assert_eq!(copies, []);
    }
}

#[test]
fn a_frame_with_a_reader_and_no_clusters_has_the_kept_pyramid_made_first_and_filled_at_the_pyramids_end() {
    let mut kinds = BuiltIn::default();
    let mut scene = scene(&mut kinds);
    assert_eq!(scene.host.capacities.cluster_models, 0, "a World with no cluster model");
    let bytes = u64::from(pyramid_texels(640, 360)) * 4;
    let mut made = None;
    for number in 0..4 {
        let copies = frame(&mut scene, &mut kinds, true);
        let order = order(&scene);
        // made by the frame's first pass: before the shadow passes, the geometry pass and every kind's passes from
        // there on, so a reader anywhere in the table can name it
        assert_eq!(order[0], pyramid::BEFORE_PASS, "{order:?}");
        // filled straight after the pyramid's own pass (its upload's, then its kernel's)
        let built = at(&order, "pyramid") + 1;
        assert_eq!(order[built..built + 2], ["pyramid", pyramid::KEEP_PASS], "{order:?}");
        assert!(at(&order, "gbuffer") < built && built < at(&order, "colour"), "{order:?}");
        let kept = buffer(&scene, pyramid::BEFORE).expect("the kept pyramid");
        let texels = buffer(&scene, pyramid::PYRAMID).expect("the pyramid");
        assert_ne!(kept, texels);
        let record = scene.device.inner.buffer(kept).expect("a buffer");
        assert_eq!(record.size, bytes, "the pyramid's bytes");
        // the whole pyramid, once a frame
        assert_eq!(
            copies,
            [BufferCopy {
                source: texels,
                source_offset: 0,
                destination: kept,
                destination_offset: 0,
                size: bytes,
            }],
            "frame {number}"
        );
        // the same buffer every frame: what the frame before kept is what this frame's readers bind
        assert_eq!(*made.get_or_insert(kept), kept, "frame {number}");
        // the reader's view has the place the pyramid's kind laid out
        assert_eq!(kind(&kinds).first(0), Some(0));
        assert_eq!(kind(&kinds).size(0), Some([640, 360]));
    }
}

#[test]
fn the_frame_after_a_reader_left_keeps_the_buffer_unfilled_and_the_one_after_has_none() {
    let mut kinds = BuiltIn::default();
    let mut scene = scene(&mut kinds);
    frame(&mut scene, &mut kinds, true);
    frame(&mut scene, &mut kinds, true);
    let kept = buffer(&scene, pyramid::BEFORE).expect("the kept pyramid");
    let size = scene.device.inner.buffer(kept).expect("a buffer").size;

    // the reader left: the buffer is declared as it was (a reader back in the next frame finds the one it knew),
    // no pyramid is built and nothing is copied
    let copies = frame(&mut scene, &mut kinds, false);
    let order_after = order(&scene);
    assert_eq!(order_after[0], pyramid::BEFORE_PASS, "{order_after:?}");
    assert!(!order_after.contains(&"pyramid") && !order_after.contains(&pyramid::KEEP_PASS));
    assert_eq!(buffer(&scene, pyramid::BEFORE), Some(kept));
    assert_eq!(scene.device.inner.buffer(kept).expect("a buffer").size, size);
    assert_eq!(copies, []);

    // and back: the same buffer, filled again
    let copies = frame(&mut scene, &mut kinds, true);
    assert_eq!(buffer(&scene, pyramid::BEFORE), Some(kept));
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0].destination, kept);

    // two frames with no reader: nothing of it is left in the second
    frame(&mut scene, &mut kinds, false);
    let copies = frame(&mut scene, &mut kinds, false);
    let order_gone = order(&scene);
    assert!(!order_gone.iter().any(|name| KEPT.contains(name)), "{order_gone:?}");
    assert_eq!(buffer(&scene, pyramid::BEFORE), None);
    assert_eq!(copies, []);
}

#[test]
fn a_view_the_clusters_and_the_gpu_cull_both_ask_for_has_one_place_and_the_clusters_are_drawn_as_before() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let alone = world.next(&mut kinds);
    let kept = buffer(&world.scene, pyramid::BEFORE).expect("the kept pyramid");
    let bytes = u64::from(pyramid_texels(640, 360)) * 4;
    assert_eq!(world.scene.device.inner.buffer(kept).expect("a buffer").size, bytes);

    // the same frame with the GPU cull asked for too: the cluster view is the cull's view as well (its pass has no
    // `SEEN_ONLY`), listed once
    world.scene.device.inner.take_log();
    world.begin();
    world.scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let both = world.scene.device.inner.take_log();
    assert_eq!(buffer(&world.scene, pyramid::BEFORE), Some(kept));
    assert_eq!(world.scene.device.inner.buffer(kept).expect("a buffer").size, bytes);
    assert_eq!(kind(&kinds).first(0), Some(0));
    let draws = |log: &render_null::DrawLog| -> Vec<(String, usize)> {
        log.passes.iter().map(|pass| (pass.label.clone(), pass.draws.len())).collect()
    };
    assert_eq!(draws(&both), draws(&alone));
    assert_eq!(both.computes.len(), alone.computes.len());
    assert_eq!(both.buffer_copies.len(), alone.buffer_copies.len());
}

/// The frames (from 0) the device was asked for the kernels whose label starts with `prefix` in, first and last.
fn kernels_made(frames: &[Vec<String>], prefix: &str) -> (usize, usize) {
    let has = |labels: &Vec<String>| labels.iter().any(|label| label.starts_with(prefix));
    let first = frames.iter().position(has).unwrap_or_else(|| panic!("no {prefix} in {frames:?}"));
    (first, frames.iter().rposition(has).expect("found"))
}

#[test]
fn the_pyramids_kernels_wait_for_the_picture_only_when_no_cluster_view_reads_them() {
    // (task F25c, ruling R149) the GPU cull asked for from the scene's second frame on, in a scene whose view the
    // clusters draw in and in one with no cluster: the kernels the device is asked for, frame by frame
    // (a render pipeline's label is given as `render:<label>`)
    let kernels = |scene: &mut Scene| -> Vec<String> {
        let log = scene.device.inner.take_log();
        let render = log.made_of(render_null::MadeKind::Pipeline).map(|made| format!("render:{}", made.label));
        log.made_of(render_null::MadeKind::ComputePipeline).map(|made| made.label.clone()).chain(render).collect()
    };
    let made = |clusters: bool| -> Vec<Vec<String>> {
        let mut kinds = BuiltIn::default();
        let mut frames = Vec::new();
        if clusters {
            let mut world = World::new(&mut kinds);
            for at in 0..40 {
                if at != 0 {
                    world.begin();
                }
                world.scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
                assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
                frames.push(kernels(&mut world.scene));
            }
        } else {
            let mut scene = scene(&mut kinds);
            for _ in 0..40 {
                scene.begin();
                scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
                scene.end(&mut kinds);
                frames.push(kernels(&mut scene));
            }
        }
        frames
    };
    // the clusters draw nothing of a view before its pyramid was built: its kernels are the picture's, made in
    // their turn (the order asked: after the clusters' early kernels, before their late ones)
    let with = made(true);
    let (_, pyramid_last) = kernels_made(&with, "pyramid/");
    let (late_first, _) = kernels_made(&with, "clustersLate");
    assert!(pyramid_last <= late_first, "{with:?}");
    // with no cluster the pyramid is only the GPU cull's, which draws every instance without it: no kernel of it is
    // asked of the device before the last pipeline of the picture was
    let without = made(false);
    let (pyramid_first, _) = kernels_made(&without, "pyramid/");
    let (_, render_last) = kernels_made(&without, "render:");
    assert!(pyramid_first >= render_last, "{without:?}");
}
