//! History and persistent textures in the frame graph (task D1; `architecture.md` §10, "history resources (TAA,
//! exposure) are declared as such and live across frames"): a pass reads what the frame before wrote, through the
//! declaration calls a pass makes (`TextureDecl::history`, `TextureDecl::persistent`) and what its `execute` reads
//! (`GraphState::targets`, `history_valid`).

mod graph_host;

use graph_host::{label, made_named, textures_made, Host};
use render_core::gpu::KEEP_FRAMES;
use render_core::graph::{GraphErrorKind, GraphState, PassId, TextureDecl};
use render_core::Status;
use render_device::{ColorLoad, TextureFormat};
use render_null::NullDevice;

const HISTORY: &str = "taa.history";
const SCENE: &str = "scene";
const CACHE: &str = "cache";

const HISTORY_DECL: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float).history();

/// A frame of a TAA-like chain: `scene` drawn, then the resolve reads the history of the frame before and writes this
/// frame's, then a later pass samples the new history; `present` (which writes nothing) is the frame's root.
#[derive(Clone, Copy)]
struct Taa {
    resolve: PassId,
    after: PassId,
}

fn taa(graph: &mut GraphState) -> Taa {
    graph
        .add_pass("scene")
        .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
        .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
    let resolve = graph
        .add_pass("taa")
        .create(HISTORY, HISTORY_DECL)
        .sample(SCENE)
        .sample(HISTORY)
        .colour(HISTORY, ColorLoad::Clear([0.0; 4]), true)
        .id();
    let after = graph.add_pass("present").sample(HISTORY).id();
    Taa { resolve, after }
}

#[test]
fn the_resolve_reads_what_the_frame_before_wrote_from_two_textures_swapped_each_frame() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let mut last_written = None;
    for frame in 0..10 {
        let passes = host.frame(&mut device, taa);
        let resolve = host.graph.targets(passes.resolve).unwrap();
        let read = resolve.read(HISTORY).unwrap();
        let written = resolve.colour[0].view;
        assert_ne!(read.view, written, "frame {frame}: never read and write one texture");
        // the read is what the frame before wrote; valid from the second frame
        assert_eq!(host.graph.history_valid(HISTORY), frame > 0, "frame {frame}");
        if let Some(last) = last_written {
            assert_eq!(read.view, last, "frame {frame}");
        }
        assert_eq!(host.graph.previous(HISTORY), Some(read));
        assert_eq!(host.graph.texture(HISTORY).unwrap().view, written);
        // a pass after the write sees this frame's
        let after = host.graph.targets(passes.after).unwrap();
        assert_eq!(after.read(HISTORY).unwrap().view, written);
        last_written = Some(written);
    }
    // two history textures and the scene: made once
    assert_eq!(made_named(&device, &label("taa", HISTORY)), 2);
    assert_eq!(textures_made(&device), 3);
}

#[test]
fn a_read_before_the_first_write_sees_the_frame_before_and_one_after_sees_this_frame() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        let early = graph
            .add_pass("early")
            .create(HISTORY, HISTORY_DECL)
            .sample(HISTORY)
            .id();
        graph
            .add_pass("write")
            .colour(HISTORY, ColorLoad::Clear([0.0; 4]), true);
        let late = graph.add_pass("late").sample(HISTORY).id();
        (early, late)
    };
    for _ in 0..3 {
        let (early, late) = host.frame(&mut device, setup);
        let early = host.graph.targets(early).unwrap().reads[0].texture;
        let late = host.graph.targets(late).unwrap().reads[0].texture;
        assert_eq!(Some(early), host.graph.previous(HISTORY));
        assert_eq!(Some(late), host.graph.texture(HISTORY));
        assert_ne!(early, late);
    }
}

#[test]
fn a_resize_a_new_device_or_a_frame_that_did_not_write_it_starts_the_history_again() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    host.frame(&mut device, taa);
    host.frame(&mut device, taa);
    assert!(host.graph.history_valid(HISTORY));

    // a resize: two new textures of the new size, nothing to read yet
    host.graph.set_surface_size(640, 360);
    host.frame(&mut device, taa);
    assert!(!host.graph.history_valid(HISTORY));
    assert_eq!(made_named(&device, &label("taa", HISTORY)), 4);
    host.frame(&mut device, taa);
    assert!(host.graph.history_valid(HISTORY));

    // a new device
    let mut second = NullDevice::new();
    host.frame(&mut second, taa);
    assert!(!host.graph.history_valid(HISTORY));
    assert_eq!(made_named(&second, &label("taa", HISTORY)), 2);
    host.frame(&mut second, taa);
    assert!(host.graph.history_valid(HISTORY));

    // a frame that reads the history and does not write it: the frame after has nothing from the frame before
    host.frame(&mut second, |graph| {
        graph.add_pass("taa").create(HISTORY, HISTORY_DECL).sample(HISTORY);
    });
    assert!(host.graph.history_valid(HISTORY), "it read the frame before's");
    host.frame(&mut second, taa);
    assert!(!host.graph.history_valid(HISTORY));
    host.frame(&mut second, taa);
    assert!(host.graph.history_valid(HISTORY));
}

#[test]
fn a_history_no_longer_declared_gives_both_textures_back() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, taa);
    let both = [
        host.graph.texture(HISTORY).unwrap().texture,
        host.graph.previous(HISTORY).unwrap().texture,
    ];
    let without = |graph: &mut GraphState| {
        graph
            .add_pass("scene")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
    };
    for _ in 0..=KEEP_FRAMES {
        host.frame(&mut device, without);
        assert!(both.iter().all(|&t| device.texture(t).is_some()));
    }
    host.frame(&mut device, without);
    assert!(both.iter().all(|&t| device.texture(t).is_none()));
    // declared again: nothing from before
    host.frame(&mut device, taa);
    assert!(!host.graph.history_valid(HISTORY));
}

#[test]
fn a_persistent_texture_is_one_texture_whose_contents_survive_and_may_be_loaded_first() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        graph
            .add_pass("accumulate")
            .create(
                CACHE,
                TextureDecl::fixed(TextureFormat::Rgba16Float, 32, 32).persistent(),
            )
            .colour(CACHE, ColorLoad::Load, true)
            .id()
    };
    let mut first = None;
    for frame in 0..5 {
        let pass = host.frame(&mut device, setup);
        let targets = host.graph.targets(pass).unwrap();
        assert_eq!(targets.colour[0].load, ColorLoad::Load);
        let texture = host.graph.texture(CACHE).unwrap();
        assert_eq!(host.graph.previous(CACHE), Some(texture));
        assert_eq!(*first.get_or_insert(texture), texture);
        assert_eq!(host.graph.history_valid(CACHE), frame > 0, "frame {frame}");
    }
    assert_eq!(textures_made(&device), 1);
}

#[test]
fn a_frame_texture_has_no_history() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    for _ in 0..2 {
        host.frame(&mut device, taa);
    }
    assert!(!host.graph.history_valid(SCENE));
    assert!(!host.graph.history_valid("not declared"));
    assert_eq!(host.graph.previous(SCENE), host.graph.texture(SCENE));
}

#[test]
fn what_a_history_may_not_be_asked_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 4] = [
        (
            "a load of a history before the frame's first write (it would begin from two frames ago)",
            |graph| {
                graph
                    .add_pass("taa")
                    .create(HISTORY, HISTORY_DECL)
                    .colour(HISTORY, ColorLoad::Load, true);
            },
            GraphErrorKind::ReadBeforeWrite,
        ),
        (
            "a frame texture read and written by one pass",
            |graph| {
                graph
                    .add_pass("scene")
                    .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
                    .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
                graph
                    .add_pass("feedback")
                    .sample(SCENE)
                    .colour(SCENE, ColorLoad::Load, true);
            },
            GraphErrorKind::UsedTwice,
        ),
        (
            "a history read and written by a pass after its first write (one texture both ways)",
            |graph| {
                graph
                    .add_pass("taa")
                    .create(HISTORY, HISTORY_DECL)
                    .colour(HISTORY, ColorLoad::Clear([0.0; 4]), true);
                graph
                    .add_pass("again")
                    .sample(HISTORY)
                    .colour(HISTORY, ColorLoad::Load, true);
            },
            GraphErrorKind::UsedTwice,
        ),
        (
            "a persistent texture read and written by one pass",
            |graph| {
                graph
                    .add_pass("p")
                    .create(
                        CACHE,
                        TextureDecl::surface(TextureFormat::Rgba8Unorm).persistent(),
                    )
                    .sample(CACHE)
                    .colour(CACHE, ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::UsedTwice,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
}

#[test]
fn a_pass_that_writes_a_history_is_a_root_and_never_culled() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    // nothing this frame reads the history, and a present-like pass makes the frame rooted
    let (taa, unread) = host.frame(&mut device, |graph| {
        graph
            .add_pass("scene")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
        let taa = graph
            .add_pass("taa")
            .create(HISTORY, HISTORY_DECL)
            .sample(SCENE)
            .colour(HISTORY, ColorLoad::Clear([0.0; 4]), true)
            .id();
        let unread = graph
            .add_pass("unread")
            .create("unread", TextureDecl::surface(TextureFormat::Rgba8Unorm))
            .colour("unread", ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph.add_pass("present");
        (taa, unread)
    });
    assert!(!host.graph.culled(taa));
    assert!(host.graph.targets(taa).is_some());
    assert!(host.graph.culled(unread), "the control: a pass nothing reads is culled");
}
