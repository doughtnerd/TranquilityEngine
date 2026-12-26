//! The graph's room for a frame's passes (`graph::MAX_PASSES`, 256): a tier's first frame on Ultra declares up to
//! 215 (16 cascade layers and 48 point-light faces, each a restore, a draw and a save, beside the scene's passes).
//! The pass sets the compiler keeps (roots, the passes that run, each resource's span, each held texture's busy
//! passes) cross the bits 63/64, 127/128 and 191/192 here: chains, fan-ins and culls over those boundaries, the
//! shadow frame's shape, and the limit itself, through the declarations a pass makes and what its `execute` asks.

mod graph_host;

use graph_host::Host;
use render_core::graph::{
    GraphErrorKind, GraphState, PassId, PassKind, PassWork, Phase, Subresource, TextureDecl,
    MAX_PASSES,
};
use render_core::Status;
use render_device::{ColorLoad, DepthLoad, TextureFormat};
use render_null::NullDevice;

const COLOUR: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);
const CLEAR: ColorLoad = ColorLoad::Clear([0.0; 4]);

/// `count` names `<prefix><n>`, kept for the test binary's life (a declaration takes `&'static str`).
fn names(prefix: &str, count: usize) -> Vec<&'static str> {
    (0..count)
        .map(|n| &*Box::leak(format!("{prefix}{n}").into_boxed_str()))
        .collect()
}

/// The passes that run, in their order.
fn order(graph: &GraphState) -> Vec<PassId> {
    graph.order().map(|(pass, _)| pass).collect()
}

/// A chain of `count` passes over one texture: the first clears `t`, each after it draws over it (a load: it needs
/// the one before), and the last, a root, samples it. A pass at each of `clears` clears it again, ending the need for
/// the passes before it, which are culled.
fn chain(graph: &mut GraphState, count: usize, clears: &[usize]) -> Vec<PassId> {
    let mut passes = Vec::with_capacity(count);
    passes.push(
        graph
            .add_pass("first")
            .create("t", COLOUR)
            .colour("t", CLEAR, true)
            .id(),
    );
    for at in 1..count - 1 {
        let load = if clears.contains(&at) {
            CLEAR
        } else {
            ColorLoad::Load
        };
        passes.push(graph.add_pass("over").colour("t", load, true).id());
    }
    passes.push(graph.add_pass("present").sample("t").id());
    passes
}

#[test]
fn the_graph_holds_256_passes_and_refuses_the_257th() {
    assert_eq!(MAX_PASSES, 256);
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, |graph| chain(graph, MAX_PASSES, &[]));
    assert!(passes.iter().all(|&pass| pass != PassId::NONE));
    assert_eq!(order(&host.graph), passes);
    assert_eq!(host.graph.culled_count(), 0);

    let (status, last) = host.compile(&mut device, |graph| {
        chain(graph, MAX_PASSES, &[]);
        graph.add_pass("one too many").id()
    });
    assert_eq!(status, Status::BadArgument);
    assert_eq!(last, PassId::NONE);
    let error = host.graph.error().unwrap();
    assert_eq!(
        (error.kind, error.pass),
        (GraphErrorKind::TooMany, "one too many")
    );
    assert_eq!(host.graph.order().count(), 0);
}

#[test]
fn chains_of_65_128_and_256_passes_run_whole_in_their_order() {
    for count in [65, 128, 129, 192, 193, 256] {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let passes = host.frame(&mut device, |graph| chain(graph, count, &[]));
        assert_eq!(order(&host.graph), passes, "{count}");
        assert_eq!(host.graph.culled_count(), 0, "{count}");
        for &pass in &passes {
            assert!(host.graph.targets(pass).is_some(), "{count}");
        }
        // every pass drew into the one texture
        let texture = host.graph.texture("t").unwrap().view;
        for &pass in &passes[..count - 1] {
            assert_eq!(host.graph.targets(pass).unwrap().colour[0].view, texture);
        }
    }
}

#[test]
fn a_clear_culls_the_passes_before_it_across_each_64_boundary() {
    for clear in [63, 64, 65, 127, 128, 129, 191, 192, 254] {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let passes = host.frame(&mut device, |graph| chain(graph, 256, &[clear]));
        for (at, &pass) in passes.iter().enumerate() {
            assert_eq!(
                host.graph.culled(pass),
                at < clear,
                "clear at {clear}, pass {at}"
            );
            assert_eq!(
                host.graph.targets(pass).is_none(),
                at < clear,
                "clear at {clear}, pass {at}"
            );
        }
        assert_eq!(host.graph.culled_count(), clear as u32, "clear at {clear}");
        assert_eq!(order(&host.graph), passes[clear..], "clear at {clear}");
    }
}

#[test]
fn a_fan_in_over_256_passes_keeps_what_the_last_reads_and_culls_what_nothing_reads() {
    // 63 textures, each drawn by a chain of passes spread over the frame (pass `at` draws texture `at % 63`), a 64th
    // drawn by passes at the boundaries that nothing reads, and the last pass sampling the 63
    let drawn = names("drawn", 63);
    let unread_at = [62usize, 63, 64, 127, 128, 191, 192, 200, 254];
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, |graph| {
        let mut passes = Vec::new();
        let mut made = [false; 63];
        let mut unread_made = false;
        let mut next = 0;
        for at in 0..MAX_PASSES - 1 {
            let mut pass = graph.add_pass("draw");
            if unread_at.contains(&at) {
                if !unread_made {
                    pass.create("unread", COLOUR);
                    unread_made = true;
                }
                pass.colour("unread", CLEAR, true);
            } else {
                let name = drawn[next % 63];
                let first = !made[next % 63];
                if first {
                    pass.create(name, COLOUR);
                    made[next % 63] = true;
                }
                pass.colour(name, if first { CLEAR } else { ColorLoad::Load }, true);
                next += 1;
            }
            passes.push(pass.id());
        }
        let mut last = graph.add_pass("present");
        for name in &drawn {
            last.sample(name);
        }
        passes.push(last.id());
        passes
    });
    let running: Vec<PassId> = passes
        .iter()
        .enumerate()
        .filter(|(at, _)| !unread_at.contains(at))
        .map(|(_, &pass)| pass)
        .collect();
    for (at, &pass) in passes.iter().enumerate() {
        assert_eq!(
            host.graph.culled(pass),
            unread_at.contains(&at),
            "pass {at}"
        );
    }
    assert_eq!(host.graph.culled_count(), unread_at.len() as u32);
    assert_eq!(order(&host.graph), running);
    assert!(host.graph.texture("unread").is_none());
    let present = host.graph.targets(*passes.last().unwrap()).unwrap();
    assert_eq!(present.reads.len(), 63);
}

/// The arrays of the shadow frame: a cascade array of 16 layers and two point-light arrays of 24 faces each, each
/// with as many layers again for its cache (layer `n + layers` keeps layer `n`'s static casters).
const ARRAYS: [(&str, u32); 3] = [("cascades", 16), ("points_a", 24), ("points_b", 24)];

/// A row of the shadow frame: which array, which layer, and its three passes.
#[derive(Clone, Copy, Debug)]
struct Row {
    array: &'static str,
    layer: u32,
    restore: PassId,
    draw: PassId,
    save: PassId,
}

/// The shadow frame's passes as they come in a tier's first frame on Ultra: the scene's 22 passes declared first (the
/// geometry, the lighting, a post chain, one pass nothing reads), then 64 rows of three passes (a restore copying a
/// layer's cache into it, a draw over it, a save copying it back), each writing one layer of one of three persistent
/// arrays, then present, which samples the arrays whole and the post chain's last texture. The rows name the shadow
/// phase, so the graph moves them before the scene's passes.
struct ShadowFrame {
    scene: Vec<PassId>,
    unread: PassId,
    rows: Vec<Row>,
    present: PassId,
}

fn shadow_frame(graph: &mut GraphState, posts: &[&'static str]) -> ShadowFrame {
    let mut scene = Vec::new();
    scene.push(
        graph
            .add_pass("prepass")
            .kind(PassKind::Geometry)
            .create("depth", TextureDecl::surface(TextureFormat::Depth32Float))
            .depth("depth", DepthLoad::Clear(0.0), true)
            .id(),
    );
    scene.push(
        graph
            .add_pass("gbuffer")
            .kind(PassKind::Geometry)
            .create("gbuffer", COLOUR)
            .depth("depth", DepthLoad::Load, false)
            .colour("gbuffer", CLEAR, true)
            .id(),
    );
    scene.push(
        graph
            .add_pass("lighting")
            .kind(PassKind::Render)
            .create("scene", COLOUR)
            .sample("gbuffer")
            .colour("scene", CLEAR, true)
            .id(),
    );
    let mut previous = "scene";
    for &post in posts {
        scene.push(
            graph
                .add_pass("post")
                .phase(Phase::Post)
                .create(post, COLOUR)
                .sample(previous)
                .colour(post, CLEAR, true)
                .id(),
        );
        previous = post;
    }
    let unread = graph
        .add_pass("unread")
        .phase(Phase::Post)
        .create("unread", COLOUR)
        .sample("scene")
        .colour("unread", CLEAR, true)
        .id();
    let mut rows = Vec::new();
    for (array, layers) in ARRAYS {
        for layer in 0..layers {
            let cache = layer + layers;
            let mut restore = graph.add_pass("restore");
            restore.phase(Phase::Shadows).work(PassWork::Copy);
            if layer == 0 {
                restore.create(
                    array,
                    TextureDecl::fixed(TextureFormat::Depth32Float, 256, 256)
                        .layers(2 * layers)
                        .persistent(),
                );
            }
            let restore = restore.copy_layer(array, cache, layer).id();
            let draw = graph
                .add_pass("draw")
                .phase(Phase::Shadows)
                .depth_at(array, Subresource::layer(layer), DepthLoad::Load, true)
                .id();
            let save = graph
                .add_pass("save")
                .phase(Phase::Shadows)
                .work(PassWork::Copy)
                .copy_layer(array, layer, cache)
                .id();
            rows.push(Row {
                array,
                layer,
                restore,
                draw,
                save,
            });
        }
    }
    let mut present = graph.add_pass("present");
    present.phase(Phase::Ui).sample(previous);
    for (array, _) in ARRAYS {
        present.sample(array);
    }
    let present = present.id();
    ShadowFrame {
        scene,
        unread,
        rows,
        present,
    }
}

#[test]
fn the_shadow_frame_of_215_passes_compiles_orders_each_row_and_culls_only_what_nothing_reads() {
    let posts = names("post", 18);
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let frame = host.frame(&mut device, |graph| shadow_frame(graph, &posts));
    assert_eq!(frame.scene.len() + 1 + 3 * frame.rows.len() + 1, 215);
    assert_eq!(frame.rows.len(), 64);

    // the rows first (the shadow phase), each row's restore, draw and save in that order, then the scene's passes in
    // theirs, then present
    let mut expected = Vec::new();
    for row in &frame.rows {
        expected.extend([row.restore, row.draw, row.save]);
    }
    expected.extend(&frame.scene);
    expected.push(frame.present);
    let first = order(&host.graph);
    assert_eq!(first, expected);
    let position = |pass: PassId| first.iter().position(|&p| p == pass).unwrap();
    for row in &frame.rows {
        assert!(position(row.restore) < position(row.draw), "{row:?}");
        assert!(position(row.draw) < position(row.save), "{row:?}");
    }

    // only the pass nothing reads is culled
    assert!(host.graph.culled(frame.unread));
    assert_eq!(host.graph.culled_count(), 1);
    for row in &frame.rows {
        let draw = host.graph.targets(row.draw).unwrap();
        assert!(draw.depth.is_some(), "{row:?}");
        let restore = host.graph.targets(row.restore).unwrap();
        let copies: Vec<_> = restore.copies().collect();
        assert_eq!(copies.len(), 1);
        let layers = ARRAYS.iter().find(|(a, _)| *a == row.array).unwrap().1;
        assert_eq!(
            (copies[0].source_layer, copies[0].destination_layer),
            (row.layer + layers, row.layer)
        );
        let save: Vec<_> = host.graph.targets(row.save).unwrap().copies().collect();
        assert_eq!(
            (save[0].source_layer, save[0].destination_layer),
            (row.layer, row.layer + layers)
        );
    }
    let present = host.graph.targets(frame.present).unwrap();
    assert_eq!(present.reads.len(), 4);

    // a second compile of the same declarations: the same order and culls, and nothing made
    let made = device.log().made.len();
    let again = host.frame(&mut device, |graph| shadow_frame(graph, &posts));
    assert_eq!(order(&host.graph), first);
    assert!(host.graph.culled(again.unread));
    assert_eq!(host.graph.culled_count(), 1);
    assert_eq!(
        device.log().made.len(),
        made,
        "a steady frame makes nothing"
    );
}

/// The 30 passes of a typical frame, declared out of their order: a post chain of 20 and one pass nothing reads (the
/// post phase), four cascades drawn into one array (the shadow phase), the prepass and the G-buffer, the lighting
/// (which samples the cascades), a history (TAA), and present. Its passes, in declaration order.
fn typical_frame(graph: &mut GraphState, posts: &[&'static str]) -> Vec<PassId> {
    let mut passes = Vec::with_capacity(30);
    let mut previous = "taa";
    for &post in posts {
        passes.push(
            graph
                .add_pass("post")
                .phase(Phase::Post)
                .create(post, COLOUR)
                .sample(previous)
                .colour(post, CLEAR, true)
                .id(),
        );
        previous = post;
    }
    passes.push(
        graph
            .add_pass("unread")
            .phase(Phase::Post)
            .create("unread", COLOUR)
            .sample("scene")
            .colour("unread", CLEAR, true)
            .id(),
    );
    for layer in 0..4 {
        let mut pass = graph.add_pass("cascade");
        pass.kind(PassKind::Clear).phase(Phase::Shadows);
        if layer == 0 {
            pass.create(
                "cascades",
                TextureDecl::fixed(TextureFormat::Depth32Float, 512, 512).layers(4),
            );
        }
        pass.depth_at(
            "cascades",
            Subresource::layer(layer),
            DepthLoad::Clear(1.0),
            true,
        );
        passes.push(pass.id());
    }
    passes.push(
        graph
            .add_pass("prepass")
            .kind(PassKind::Geometry)
            .create("depth", TextureDecl::surface(TextureFormat::Depth32Float))
            .depth("depth", DepthLoad::Clear(0.0), true)
            .id(),
    );
    passes.push(
        graph
            .add_pass("gbuffer")
            .kind(PassKind::Geometry)
            .create("gbuffer", COLOUR)
            .depth("depth", DepthLoad::Load, false)
            .colour("gbuffer", CLEAR, true)
            .id(),
    );
    passes.push(
        graph
            .add_pass("lighting")
            .kind(PassKind::Render)
            .create("scene", COLOUR)
            .sample("cascades")
            .sample("gbuffer")
            .depth("depth", DepthLoad::Load, false)
            .colour("scene", CLEAR, true)
            .id(),
    );
    passes.push(
        graph
            .add_pass("taa")
            .kind(PassKind::Taa)
            .create("taa", COLOUR.history())
            .sample("taa")
            .sample("scene")
            .colour("taa", CLEAR, true)
            .id(),
    );
    passes.push(
        graph
            .add_pass("present")
            .phase(Phase::Ui)
            .sample(previous)
            .id(),
    );
    passes
}

/// What a compile of the typical frame gives, written out: the passes that run in their order and the culled ones (by
/// declaration index), and which of the frame's textures each resource got, numbered as first met (the sharing is
/// aliasing, which follows the resources' lifetimes: from their first use to their last by a running pass).
fn compiled(host: &Host, passes: &[PassId], posts: &[&'static str]) -> String {
    let index = |pass: PassId| passes.iter().position(|&p| p == pass).unwrap();
    let running: Vec<usize> = host.graph.order().map(|(pass, _)| index(pass)).collect();
    let culled: Vec<usize> = (0..passes.len())
        .filter(|&at| host.graph.culled(passes[at]))
        .collect();
    let mut out = format!("order {running:?}\nculled {culled:?}\n");
    let mut slots: Vec<u32> = Vec::new();
    let resources = ["cascades", "depth", "gbuffer", "scene", "taa", "unread"]
        .into_iter()
        .chain(posts.iter().copied());
    for name in resources {
        let texture = host.graph.texture(name).map(|texture| {
            if !slots.contains(&texture.slot) {
                slots.push(texture.slot);
            }
            slots.iter().position(|&slot| slot == texture.slot).unwrap()
        });
        let previous = host.graph.previous(name).map(|texture| texture.slot);
        let history = previous
            .zip(host.graph.texture(name))
            .map(|(p, t)| p != t.slot);
        out += &format!("{name} {texture:?} {history:?}\n");
    }
    out
}

/// The typical frame's compile as it was with 64 passes' room (written from the base commit's run): the graph's
/// room grew, its answers for a small frame did not change.
const TYPICAL_COMPILED: &str = "\
order [21, 22, 23, 24, 25, 26, 27, 28, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 29]
culled [20]
cascades Some(0) Some(false)
depth Some(1) Some(false)
gbuffer Some(2) Some(false)
scene Some(3) Some(false)
taa Some(4) Some(true)
unread None None
post0 Some(2) Some(false)
post1 Some(3) Some(false)
post2 Some(2) Some(false)
post3 Some(3) Some(false)
post4 Some(2) Some(false)
post5 Some(3) Some(false)
post6 Some(2) Some(false)
post7 Some(3) Some(false)
post8 Some(2) Some(false)
post9 Some(3) Some(false)
post10 Some(2) Some(false)
post11 Some(3) Some(false)
post12 Some(2) Some(false)
post13 Some(3) Some(false)
post14 Some(2) Some(false)
post15 Some(3) Some(false)
post16 Some(2) Some(false)
post17 Some(3) Some(false)
post18 Some(2) Some(false)
post19 Some(3) Some(false)
";

#[test]
fn a_typical_frame_compiles_as_it_did_with_room_for_64() {
    let posts = names("post", 20);
    let mut host = Host::new(1280, 720);
    let mut device = NullDevice::new();
    for _ in 0..3 {
        let passes = host.frame(&mut device, |graph| typical_frame(graph, &posts));
        assert_eq!(passes.len(), 30);
        assert_eq!(compiled(&host, &passes, &posts), TYPICAL_COMPILED);
    }
}

/// The compile's cost, timed once by hand in release (`cargo test --release -p render-core --test graph_passes --
/// --ignored --nocapture`): 10,000 compiles of the typical frame's 30 passes, only `graph::compile` timed. A
/// measurement for a report, not a gate: nothing here asserts a time.
#[test]
#[ignore]
fn time_the_compile_of_a_30_pass_frame() {
    let posts = names("post", 20);
    time_compile("30 passes", 10_000, 29, |graph| {
        typical_frame(graph, &posts);
    });
}

/// The shadow frame's compile, timed as [`time_the_compile_of_a_30_pass_frame`] is (1,000 runs of 215 passes).
#[test]
#[ignore]
fn time_the_compile_of_the_215_pass_shadow_frame() {
    let posts = names("post", 18);
    time_compile("215 passes", 1_000, 214, |graph| {
        shadow_frame(graph, &posts);
    });
}

/// `runs` steady frames of `setup`'s passes (`running` of them run), only `graph::compile` timed; prints the time a
/// compile.
fn time_compile(what: &str, runs: u32, running: usize, setup: impl Fn(&mut GraphState)) {
    use render_core::gpu;
    use render_device::Device;
    let mut host = Host::new(1280, 720);
    let mut device = NullDevice::new();
    host.frame(&mut device, &setup);
    assert_eq!(host.graph.order().count(), running);
    let mut compiling = std::time::Duration::ZERO;
    for _ in 0..runs {
        gpu::run(&mut host.gpu, &mut host.frame);
        render_core::graph::begin(&mut host.graph, &host.frame);
        setup(&mut host.graph);
        let started = std::time::Instant::now();
        let status = render_core::graph::compile(
            &mut host.graph,
            &mut host.frame,
            &mut host.gpu.context,
            &mut device,
        );
        compiling += started.elapsed();
        assert_eq!(status, Status::Ok);
        host.gpu.context.collect(&mut device, gpu::KEEP_FRAMES);
        device.frame_end().unwrap();
        device.take_log();
    }
    println!(
        "graph::compile of {what}: {:.3} us a compile over {runs} runs ({:.1} ms in all)",
        compiling.as_secs_f64() * 1e6 / f64::from(runs),
        compiling.as_secs_f64() * 1e3
    );
}
