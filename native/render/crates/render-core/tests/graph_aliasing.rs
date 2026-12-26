//! Aliasing in the frame graph (task D1; `architecture.md` §10, "resources live from their first writer to their
//! last reader within a frame and are pooled by descriptor"): frame textures of one description whose uses do not
//! overlap share one texture; what the passes see is their targets (`GraphState::targets`, `texture`).

mod graph_host;

use graph_host::{textures_made, Host};
use render_core::graph::{GraphState, PassId, TextureDecl};
use render_device::{texture_usage, ColorLoad, TextureFormat};
use render_null::NullDevice;

const HALF: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);

/// A chain of blurs: `a` is drawn, `b` samples `a`, `c` samples `b`, `d` samples `c`; present samples `d`. `a` is
/// done once `b` is drawn, so `c` may draw into `a`'s texture, and `d` into `b`'s.
fn blurs(graph: &mut GraphState) -> [PassId; 4] {
    let a = graph
        .add_pass("a")
        .create("a", HALF)
        .colour("a", ColorLoad::Clear([0.0; 4]), true)
        .id();
    let mut ids = [a, PassId::NONE, PassId::NONE, PassId::NONE];
    for (at, (name, read)) in [("b", "a"), ("c", "b"), ("d", "c")].into_iter().enumerate() {
        ids[at + 1] = graph
            .add_pass(name)
            .create(name, HALF)
            .sample(read)
            .colour(name, ColorLoad::Clear([0.0; 4]), true)
            .id();
    }
    graph.add_pass("present").sample("d");
    ids
}

#[test]
fn textures_of_one_description_whose_uses_do_not_overlap_share_one_texture() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, blurs);
    let texture = |name| host.graph.texture(name).unwrap().texture;
    assert_eq!(texture("a"), texture("c"));
    assert_eq!(texture("b"), texture("d"));
    assert_ne!(texture("a"), texture("b"), "b reads a while it draws");
    assert_eq!(textures_made(&device), 2);
    // each pass reads one texture and draws into the other
    for pass in &passes[1..] {
        let targets = host.graph.targets(*pass).unwrap();
        assert_ne!(targets.reads[0].texture.view, targets.colour[0].view);
    }
}

#[test]
fn a_steady_frame_lends_the_same_textures_and_makes_nothing() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    host.frame(&mut device, blurs);
    let first: Vec<_> = ["a", "b", "c", "d"]
        .iter()
        .map(|name| host.graph.texture(name).unwrap())
        .collect();
    for _ in 0..100 {
        host.frame(&mut device, blurs);
        let now: Vec<_> = ["a", "b", "c", "d"]
            .iter()
            .map(|name| host.graph.texture(name).unwrap())
            .collect();
        assert_eq!(now, first);
    }
    assert_eq!(textures_made(&device), 2);
}

#[test]
fn another_description_overlapping_uses_or_a_history_never_share() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    host.frame(&mut device, |graph| {
        graph
            .add_pass("a")
            .create("a", HALF)
            .colour("a", ColorLoad::Clear([0.0; 4]), true);
        // after `a`'s last use, but 8-bit
        graph
            .add_pass("b")
            .create("b", TextureDecl::surface(TextureFormat::Rgba8Unorm))
            .sample("a")
            .colour("b", ColorLoad::Clear([0.0; 4]), true);
        // after `a`'s last use and of its description, but a history
        graph
            .add_pass("h")
            .create("h", HALF.history())
            .sample("b")
            .colour("h", ColorLoad::Clear([0.0; 4]), true);
        // after `a`'s last use and of its description, but half the size
        graph
            .add_pass("small")
            .create("small", TextureDecl::new(TextureFormat::Rgba16Float, render_core::graph::Size::Scaled(0.5)))
            .sample("h")
            .colour("small", ColorLoad::Clear([0.0; 4]), true);
        // of `a`'s description, after its last use: shares it
        graph
            .add_pass("late")
            .create("late", HALF)
            .sample("small")
            .colour("late", ColorLoad::Clear([0.0; 4]), true);
        graph.add_pass("present").sample("late").sample("b");
    });
    let texture = |name| host.graph.texture(name).unwrap().texture;
    assert_eq!(texture("late"), texture("a"));
    for other in ["b", "h", "small"] {
        assert_ne!(texture(other), texture("a"), "{other}");
    }
    assert_ne!(host.graph.previous("h").unwrap().texture, texture("a"));
    // a, b, the history's two, small
    assert_eq!(textures_made(&device), 5);
}

#[test]
fn an_unread_output_ends_at_its_write_in_a_rooted_frame_and_lives_to_the_end_without_a_root() {
    // `first` writes an output nobody reads beside one present reads; `second`, later, wants that description
    let setup = |root: bool| {
        move |graph: &mut GraphState| {
            // sampled by nobody, so made sampleable to be of `later`'s description
            graph
                .add_pass("first")
                .create("unread", HALF.usage(texture_usage::TEXTURE_BINDING))
                .create("read", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                .colour("unread", ColorLoad::Clear([0.0; 4]), true)
                .colour("read", ColorLoad::Clear([0.0; 4]), true);
            graph
                .add_pass("second")
                .create("later", HALF)
                .sample("read")
                .colour("later", ColorLoad::Clear([0.0; 4]), true);
            if root {
                graph.add_pass("present").sample("later");
            }
        }
    };
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, setup(true));
    assert_eq!(
        host.graph.texture("later").unwrap(),
        host.graph.texture("unread").unwrap()
    );

    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, setup(false));
    assert_ne!(
        host.graph.texture("later").unwrap(),
        host.graph.texture("unread").unwrap(),
        "with no root, what a frame makes is read outside the graph"
    );
}
