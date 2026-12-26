//! Culling in the frame graph (task D1; `architecture.md` §10, "a pass nothing reads is culled", ADR 0821 gap 32;
//! the rule fixed in `graph/mod.rs`: a pass that writes no graph resource is a root and never culled): through the
//! declarations a pass makes and what its `execute` asks (`GraphState::targets` answers `None` for a culled pass).

mod graph_host;

use graph_host::{label, made_named, textures_made, Host};
use render_core::gpu::KEEP_FRAMES;
use render_core::graph::{GraphErrorKind, GraphState, PassId, TextureDecl};
use render_core::Status;
use render_device::{ColorLoad, DepthLoad, TextureFormat};
use render_null::NullDevice;

const COLOUR: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);

/// A pass `name` that creates `output` and clears it, sampling each of `reads`.
fn writer(graph: &mut GraphState, name: &'static str, output: &'static str, reads: &[&'static str]) -> PassId {
    let mut pass = graph.add_pass(name);
    pass.create(output, COLOUR);
    for read in reads {
        pass.sample(read);
    }
    pass.colour(output, ColorLoad::Clear([0.0; 4]), true).id()
}

/// `scene` → `bloom` (read by nobody) → `tonemap` (reads scene) → `present` (the root); `debug` reads only `bloom`.
#[derive(Clone, Copy)]
struct Chain {
    scene: PassId,
    bloom: PassId,
    debug: PassId,
    tonemap: PassId,
    present: PassId,
}

fn chain(graph: &mut GraphState) -> Chain {
    let scene = writer(graph, "scene", "scene", &[]);
    let bloom = writer(graph, "bloom", "bloom", &["scene"]);
    let debug = writer(graph, "debug", "debug", &["bloom"]);
    let tonemap = writer(graph, "tonemap", "finish", &["scene"]);
    let present = graph.add_pass("present").sample("finish").id();
    Chain {
        scene,
        bloom,
        debug,
        tonemap,
        present,
    }
}

#[test]
fn a_pass_nothing_reads_is_culled_and_so_is_one_only_a_culled_pass_reads() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, chain);

    for culled in [passes.bloom, passes.debug] {
        assert!(host.graph.culled(culled));
        assert!(host.graph.targets(culled).is_none());
    }
    for runs in [passes.scene, passes.tonemap, passes.present] {
        assert!(!host.graph.culled(runs));
        assert!(host.graph.targets(runs).is_some());
    }
    assert_eq!(host.graph.culled_count(), 2);
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, ["scene", "tonemap", "present"]);
    // nothing is made for what only culled passes use, and only the running passes reached the device
    assert!(host.graph.texture("bloom").is_none());
    assert!(host.graph.texture("debug").is_none());
    assert_eq!(made_named(&device, &label("bloom", "bloom")), 0);
    assert_eq!(textures_made(&device), 2);
    let drawn: Vec<_> = device.log().passes.iter().map(|p| p.label.as_str()).collect();
    assert_eq!(drawn, ["scene", "tonemap"]);
}

#[test]
fn a_frame_with_no_root_culls_nothing() {
    // what the core frame's passes do with no present surface (the tone map's tests read its draws on the device)
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (scene, unread) = host.frame(&mut device, |graph| {
        let scene = writer(graph, "scene", "scene", &[]);
        let unread = writer(graph, "unread", "unread", &["scene"]);
        (scene, unread)
    });
    assert!(!host.graph.culled(scene) && !host.graph.culled(unread));
    assert_eq!(host.graph.culled_count(), 0);
    assert_eq!(host.graph.order().count(), 2);
}

#[test]
fn a_cleared_attachment_ends_the_need_for_the_writes_before_it_and_a_load_keeps_it() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let setup = |load: ColorLoad| {
        move |graph: &mut GraphState| {
            let first = writer(graph, "first", "t", &[]);
            let second = graph.add_pass("second").colour("t", load, true).id();
            graph.add_pass("present").sample("t");
            (first, second)
        }
    };
    let (first, second) = host.frame(&mut device, setup(ColorLoad::Clear([0.0; 4])));
    assert!(host.graph.culled(first), "cleared over by the second");
    assert!(!host.graph.culled(second));

    let (first, second) = host.frame(&mut device, setup(ColorLoad::Load));
    assert!(!host.graph.culled(first), "the second draws over it");
    assert!(!host.graph.culled(second));
}

#[test]
fn a_depth_test_against_an_earlier_pass_keeps_that_pass() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (depth, colour) = host.frame(&mut device, |graph| {
        let depth = graph
            .add_pass("prepass")
            .create("depth", TextureDecl::surface(TextureFormat::Depth32Float))
            .depth("depth", DepthLoad::Clear(0.0), true)
            .id();
        let colour = graph
            .add_pass("colour")
            .create("scene", COLOUR)
            .depth("depth", DepthLoad::Load, false)
            .colour("scene", ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph.add_pass("present").sample("scene");
        (depth, colour)
    });
    assert!(!host.graph.culled(depth));
    assert!(!host.graph.culled(colour));
}

#[test]
fn a_pass_culled_later_gives_its_texture_back_after_the_keep_frames_and_runs_again_when_read() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let read = |graph: &mut GraphState| {
        writer(graph, "bloom", "bloom", &[]);
        graph.add_pass("present").sample("bloom");
    };
    let unread = |graph: &mut GraphState| {
        writer(graph, "bloom", "bloom", &[]);
        graph.add_pass("present");
    };
    host.frame(&mut device, read);
    let bloom = host.graph.texture("bloom").unwrap().texture;
    for _ in 0..=KEEP_FRAMES {
        host.frame(&mut device, unread);
        assert!(host.graph.texture("bloom").is_none());
        assert!(device.texture(bloom).is_some());
    }
    host.frame(&mut device, unread);
    assert!(device.texture(bloom).is_none(), "destroyed after the keep-frames");
    host.frame(&mut device, read);
    assert!(host.graph.texture("bloom").is_some());
    assert_eq!(made_named(&device, &label("bloom", "bloom")), 2);
}

#[test]
fn a_culled_pass_is_still_checked() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph.add_pass("unread").create("t", COLOUR).sample("never written");
        graph.add_pass("present");
    });
    assert_eq!(status, Status::BadArgument);
    assert_eq!(host.graph.error().unwrap().kind, GraphErrorKind::NeverCreated);
    assert_eq!(host.graph.culled_count(), 0, "a frame that did not compile culls nothing");
}

#[test]
fn a_root_with_nothing_to_read_runs_alone() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (scene, present) = host.frame(&mut device, |graph| {
        let scene = writer(graph, "scene", "scene", &[]);
        let present = graph.add_pass("present").id();
        (scene, present)
    });
    assert!(host.graph.culled(scene));
    assert!(!host.graph.culled(present));
    let targets = host.graph.targets(present).unwrap();
    assert!(targets.colour.is_empty() && targets.reads.is_empty());
    assert_eq!(textures_made(&device), 0);
}
