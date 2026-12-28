//! Layered textures in the frame graph (CM2, seam S0b; ruling R80) through the interface the shadow passes use: a
//! pass draws one layer of a persistent depth array (`PassBuilder::depth_at`), a later pass samples the array
//! (`sample_at`), a copy pass saves and restores a layer (`PassBuilder::copy`, performed by `graph::copy` through
//! `Device::texture_copy`); the array survives frames that do not write it, and is made again on a tier change or a new
//! device. The null device's log is what each test reads.

use render_core::gpu::{self, GpuState, KEEP_FRAMES};
use render_core::graph::{
    self, names, GraphErrorKind, GraphState, PassId, PassWork, Subresource, TextureDecl,
};
use render_core::{Capacities, FrameContext, Status};
use render_device::{
    ColorLoad, DepthLoad, Device, RenderPassDesc, TextureCopy, TextureFormat, TextureViewDimension,
};
use render_null::{MadeKind, NullDevice, ViewRecord};

fn clock() -> u64 {
    0
}

/// The graph, the GPU context and the frame's context, as the core keeps them.
struct Host {
    graph: GraphState,
    gpu: GpuState,
    frame: FrameContext,
}

impl Host {
    fn new() -> Self {
        let mut host = Host {
            graph: GraphState::default(),
            gpu: GpuState::default(),
            frame: FrameContext::new(clock),
        };
        assert!(graph::reserve(&mut host.graph, &Capacities::default()).is_ok());
        assert!(gpu::reserve(&mut host.gpu, &Capacities::default()).is_ok());
        host.graph.set_surface_size(640, 360);
        host
    }

    /// `plan`'s GPU stage, the graph's begin, the setups, the compile.
    fn compile<R>(
        &mut self,
        device: &mut NullDevice,
        setup: impl FnOnce(&mut GraphState) -> R,
    ) -> (Status, R) {
        gpu::run(&mut self.gpu, &mut self.frame);
        graph::begin(&mut self.graph, &self.frame);
        let passes = setup(&mut self.graph);
        let status = graph::compile(
            &mut self.graph,
            &mut self.frame,
            &mut self.gpu.context,
            device,
        );
        (status, passes)
    }

    /// Each pass in the graph's order, in one encoder: a copy pass's copies (`graph::copy`), any other pass's render
    /// pass on its targets; then the context's collect and the frame's end.
    fn execute(&mut self, device: &mut NullDevice) {
        let encoder = device.encoder_begin("frame").unwrap();
        for (pass, name) in self.graph.order() {
            let targets = self.graph.targets(pass).unwrap();
            if targets.work == PassWork::Copy {
                graph::copy(&self.graph, pass, device, encoder).unwrap();
                continue;
            }
            if targets.colour.is_empty() && targets.depth.is_none() {
                continue; // it draws to the surface, which is present's own pass (`passes::present`)
            }
            device
                .render_pass(
                    encoder,
                    &RenderPassDesc {
                        label: name,
                        color: targets.colour,
                        depth: targets.depth,
                        timestamp: None,
                    },
                    &[],
                    &[],
                )
                .unwrap();
        }
        device.submit(encoder).unwrap();
        self.gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
    }

    /// A whole frame; its compile must succeed.
    fn frame<R>(&mut self, device: &mut NullDevice, setup: impl FnOnce(&mut GraphState) -> R) -> R {
        let (status, passes) = self.compile(device, setup);
        assert_eq!(status, Status::Ok, "{:?}", self.graph.error());
        self.execute(device);
        passes
    }
}

/// The tier's shadow map size in the tests (medium), and a tier change's (high).
const MEDIUM: u32 = 1024;
const HIGH: u32 = 2048;
/// One cascaded light of four cascades: a four-layer array.
const CASCADES: u32 = 4;

#[derive(Clone, Copy, Debug, Default)]
struct Passes {
    shadow: PassId,
    colour: PassId,
}

/// A shadow pass that clears and draws layer `layer` of the cascades (if any), a colour pass that samples every
/// cascade and draws the scene colour, and a present pass that samples that (the frame's root, as it writes no graph
/// resource).
fn shadow_frame(map_size: u32, layer: Option<u32>) -> impl FnOnce(&mut GraphState) -> Passes {
    move |graph| {
        let mut shadow = graph.add_pass("shadow");
        shadow.create(
            names::SHADOW_CASCADES,
            names::shadow_cascades(map_size, 1, CASCADES),
        );
        if let Some(layer) = layer {
            shadow.depth_at(
                names::SHADOW_CASCADES,
                Subresource::layer(layer),
                DepthLoad::Clear(1.0),
                true,
            );
        }
        let shadow = shadow.id();
        let colour = graph
            .add_pass("colour")
            .create(
                names::SCENE_COLOUR,
                TextureDecl::surface(TextureFormat::Rgba16Float),
            )
            .sample_at(names::SHADOW_CASCADES, Subresource::layers(0, CASCADES))
            .colour(names::SCENE_COLOUR, ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph.add_pass("present").sample(names::SCENE_COLOUR);
        Passes { shadow, colour }
    }
}

/// The view a pass's read of the cascades shows, on the null device.
fn sampled(host: &Host, device: &NullDevice, pass: PassId) -> ViewRecord {
    let read = host
        .graph
        .targets(pass)
        .unwrap()
        .read(names::SHADOW_CASCADES)
        .unwrap();
    device.view(read.view).unwrap()
}

#[test]
fn a_pass_draws_layer_two_of_a_four_layer_depth_array_and_a_later_pass_samples_the_array() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, shadow_frame(MEDIUM, Some(2)));

    let map = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    let made = device.texture(map.texture).unwrap();
    assert_eq!(
        (made.format, made.width, made.depth_or_layers),
        (TextureFormat::Depth32Float, 1024, 4)
    );
    // the shadow pass drew into layer 2 alone, through a 2D view of it
    assert!(!host.graph.culled(passes.shadow));
    let shadow = &device.log().passes[0];
    assert_eq!(shadow.label, "shadow");
    assert_eq!(
        shadow.depth_view,
        Some(ViewRecord {
            texture: map.texture,
            dimension: TextureViewDimension::D2,
            base_layer: 2,
            layer_count: 1,
            base_mip: 0,
            mip_count: 1,
        })
    );
    // the colour pass samples all four layers as one array: the pool's own view of the whole texture
    assert_eq!(
        sampled(&host, &device, passes.colour),
        ViewRecord {
            texture: map.texture,
            dimension: TextureViewDimension::D2Array,
            base_layer: 0,
            layer_count: 0,
            base_mip: 0,
            mip_count: 0,
        }
    );
    let read = host.graph.targets(passes.colour).unwrap();
    assert_eq!(read.read(names::SHADOW_CASCADES).unwrap().view, map.view);
    assert_eq!(read.reads[0].sub, Subresource::layers(0, CASCADES));
    // the array's views are labelled as its texture is
    let label = format!(
        "shadow/{}/{}",
        graph::TARGET_FEATURE,
        names::SHADOW_CASCADES
    );
    assert!(device
        .log()
        .made_of(MadeKind::View)
        .all(|view| view.label == label || !view.label.starts_with("shadow/")));
}

#[test]
fn a_layer_is_saved_by_a_copy_pass_and_restored_after_the_movers_are_drawn_over_it() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        graph
            .add_pass("shadow")
            .create(
                names::SHADOW_CASCADES,
                names::shadow_cascades(MEDIUM, 1, CASCADES),
            )
            .create(
                names::SHADOW_CASCADES_SAVED,
                names::shadow_cascades_saved(MEDIUM, 1),
            )
            .depth_at(
                names::SHADOW_CASCADES,
                Subresource::layer(2),
                DepthLoad::Clear(1.0),
                true,
            );
        graph.add_pass("shadow_save").work(PassWork::Copy).copy(
            names::SHADOW_CASCADES,
            Subresource::layer(2),
            names::SHADOW_CASCADES_SAVED,
            Subresource::layer(0),
        );
        graph.add_pass("shadow_movers").depth_at(
            names::SHADOW_CASCADES,
            Subresource::layer(2),
            DepthLoad::Load,
            true,
        );
        graph.add_pass("shadow_restore").work(PassWork::Copy).copy(
            names::SHADOW_CASCADES_SAVED,
            Subresource::layer(0),
            names::SHADOW_CASCADES,
            Subresource::layer(2),
        );
    };
    host.frame(&mut device, setup);

    let map = host.graph.texture(names::SHADOW_CASCADES).unwrap().texture;
    let saved = host
        .graph
        .texture(names::SHADOW_CASCADES_SAVED)
        .unwrap()
        .texture;
    let log = device.log();
    let labels: Vec<&str> = log.passes.iter().map(|pass| pass.label.as_str()).collect();
    assert_eq!(labels, ["shadow", "shadow_movers"]);
    assert_eq!(log.copies.len(), 2);
    assert_eq!(log.copies[0].copy, TextureCopy::layer(map, 2, saved, 0));
    assert_eq!(log.copies[0].passes, 1, "saved after the stills were drawn");
    assert_eq!(log.copies[1].copy, TextureCopy::layer(saved, 0, map, 2));
    assert_eq!(log.copies[1].passes, 2, "restored after the movers");
    assert_eq!(log.copies[1].extent, [1024, 1024]);
}

#[test]
fn layers_are_copied_within_one_array_when_they_do_not_overlap() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        graph
            .add_pass("shadow")
            .create(
                names::SHADOW_CASCADES,
                names::shadow_cascades(MEDIUM, 2, CASCADES),
            )
            .depth_at(
                names::SHADOW_CASCADES,
                Subresource::layer(0),
                DepthLoad::Clear(1.0),
                true,
            );
        graph
            .add_pass("shadow_save")
            .work(PassWork::Copy)
            .copy_layer(names::SHADOW_CASCADES, 0, 4);
    };
    host.frame(&mut device, setup);
    let map = host.graph.texture(names::SHADOW_CASCADES).unwrap().texture;
    assert_eq!(
        device.log().copies[0].copy,
        TextureCopy::layer(map, 0, map, 4)
    );
}

#[test]
fn a_persistent_array_survives_frames_that_do_not_write_it_and_a_steady_frame_makes_nothing() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    host.frame(&mut device, shadow_frame(MEDIUM, Some(2)));
    let first = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    assert!(!host.graph.history_valid(names::SHADOW_CASCADES));

    // every cascade kept: no pass draws the array, the colour pass samples what an earlier frame drew
    let made = device.log().made.len();
    let passes = host.frame(&mut device, shadow_frame(MEDIUM, None));
    assert_eq!(host.graph.texture(names::SHADOW_CASCADES), Some(first));
    assert!(host.graph.history_valid(names::SHADOW_CASCADES));
    assert_eq!(
        device.log().made.len(),
        made,
        "a steady frame makes nothing"
    );
    assert_eq!(
        sampled(&host, &device, passes.colour).texture,
        first.texture
    );
    let array_view = host
        .graph
        .targets(passes.colour)
        .unwrap()
        .read(names::SHADOW_CASCADES)
        .unwrap()
        .view;

    // nothing uses it at all this frame (no colour pass): still declared, it keeps its texture
    let declared_only = |graph: &mut GraphState| {
        graph
            .add_pass("shadow")
            .create(
                names::SHADOW_CASCADES,
                names::shadow_cascades(MEDIUM, 1, CASCADES),
            )
            .create(
                names::FINISH,
                TextureDecl::surface(TextureFormat::Rgba8Unorm),
            )
            .colour(names::FINISH, ColorLoad::Clear([0.0; 4]), true);
    };
    for _ in 0..KEEP_FRAMES + 2 {
        host.frame(&mut device, declared_only);
    }
    assert_eq!(host.graph.texture(names::SHADOW_CASCADES), Some(first));
    assert!(device.texture(first.texture).is_some(), "not destroyed");
    let passes = host.frame(&mut device, shadow_frame(MEDIUM, Some(1)));
    assert_eq!(host.graph.texture(names::SHADOW_CASCADES), Some(first));
    assert!(host.graph.history_valid(names::SHADOW_CASCADES));
    let again = host
        .graph
        .targets(passes.colour)
        .unwrap()
        .read(names::SHADOW_CASCADES)
        .unwrap()
        .view;
    assert_eq!(again, array_view, "its views were kept with it");
}

#[test]
fn a_tier_change_and_a_new_device_make_the_array_again() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    let passes = host.frame(&mut device, shadow_frame(MEDIUM, Some(2)));
    let layer_view = host
        .graph
        .targets(passes.shadow)
        .unwrap()
        .depth
        .unwrap()
        .view;
    host.frame(&mut device, shadow_frame(MEDIUM, None));
    let medium = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    assert!(host.graph.history_valid(names::SHADOW_CASCADES));

    // a tier change: another size, a new texture, nothing to read
    host.frame(&mut device, shadow_frame(HIGH, None));
    let high = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    assert_ne!(high.texture, medium.texture);
    assert_eq!(device.texture(high.texture).unwrap().width, 2048);
    assert!(!host.graph.history_valid(names::SHADOW_CASCADES));
    host.frame(&mut device, shadow_frame(HIGH, Some(0)));
    for _ in 0..KEEP_FRAMES + 1 {
        host.frame(&mut device, shadow_frame(HIGH, None));
    }
    assert_eq!(host.graph.texture(names::SHADOW_CASCADES), Some(high));
    assert!(host.graph.history_valid(names::SHADOW_CASCADES));
    // the old texture went back with the views of its layers
    assert!(device.texture(medium.texture).is_none());
    assert!(device.view(layer_view).is_none());
    // back to medium: a new texture (perhaps in the old one's pool slot), whose layer 2 is drawn through a view of its
    // own, never the old texture's
    let passes = host.frame(&mut device, shadow_frame(MEDIUM, Some(2)));
    let back = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    let view = host
        .graph
        .targets(passes.shadow)
        .unwrap()
        .depth
        .unwrap()
        .view;
    let shown = device.view(view).expect("a live view");
    assert_eq!((shown.texture, shown.base_layer), (back.texture, 2));

    // a new device: every id is dead, the array is made on the new one and starts empty
    let mut replacement = NullDevice::new();
    let passes = host.frame(&mut replacement, shadow_frame(HIGH, None));
    let again = host.graph.texture(names::SHADOW_CASCADES).unwrap();
    let made = replacement.texture(again.texture).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (2048, 4));
    assert!(!host.graph.history_valid(names::SHADOW_CASCADES));
    assert_eq!(
        sampled(&host, &replacement, passes.colour).texture,
        again.texture
    );
}

#[test]
fn a_cleared_layer_does_not_end_the_need_for_what_an_earlier_pass_drew_into_another() {
    let mut host = Host::new();
    let mut device = NullDevice::new();
    let decl = TextureDecl::fixed(TextureFormat::Depth32Float, 256, 256).layers(2);
    let passes = host.frame(&mut device, |graph: &mut GraphState| {
        let first = graph
            .add_pass("first")
            .create("faces", decl)
            .depth_at("faces", Subresource::layer(0), DepthLoad::Clear(1.0), true)
            .id();
        let second = graph
            .add_pass("second")
            .depth_at("faces", Subresource::layer(1), DepthLoad::Clear(1.0), true)
            .id();
        // writes nothing: the frame's root
        graph.add_pass("read").sample("faces");
        [first, second]
    });
    assert!(!host.graph.culled(passes[0]), "layer 0 is read");
    assert!(!host.graph.culled(passes[1]));
    assert_eq!(host.graph.culled_count(), 0);
}

#[test]
fn a_part_the_resource_has_not_or_a_copy_that_does_not_pair_is_a_declaration_error() {
    let mut device = NullDevice::new();
    let cascades = names::shadow_cascades(MEDIUM, 1, CASCADES);
    let mut error = |setup: &dyn Fn(&mut GraphState)| {
        let mut host = Host::new();
        let (status, ()) = host.compile(&mut device, |graph| setup(graph));
        assert_eq!(status, Status::BadArgument, "{:?}", host.graph.error());
        host.graph.error().unwrap().kind
    };
    // layer 4 of four
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow")
                .create(names::SHADOW_CASCADES, cascades)
                .depth_at(
                    names::SHADOW_CASCADES,
                    Subresource::layer(4),
                    DepthLoad::Clear(1.0),
                    true,
                );
        }),
        GraphErrorKind::BadSubresource
    );
    // an attachment of two layers
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow")
                .create(names::SHADOW_CASCADES, cascades)
                .depth_at(
                    names::SHADOW_CASCADES,
                    Subresource::layers(0, 2),
                    DepthLoad::Clear(1.0),
                    true,
                );
        }),
        GraphErrorKind::BadSubresource
    );
    // a cube of four layers
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow")
                .create(names::SHADOW_CASCADES, cascades)
                .sample_at(names::SHADOW_CASCADES, Subresource::cube(0));
        }),
        GraphErrorKind::BadSubresource
    );
    // a copy into a map of another size, a source without a destination, a layer over itself
    let small = TextureDecl::fixed(TextureFormat::Depth32Float, 512, 512).persistent();
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow_save")
                .create(names::SHADOW_CASCADES, cascades)
                .create("small", small)
                .work(PassWork::Copy)
                .copy(
                    names::SHADOW_CASCADES,
                    Subresource::layer(0),
                    "small",
                    Subresource::layer(0),
                );
        }),
        GraphErrorKind::BadCopy
    );
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow_save")
                .create(names::SHADOW_CASCADES, cascades)
                .work(PassWork::Copy)
                .copy_from(names::SHADOW_CASCADES);
        }),
        GraphErrorKind::BadCopy
    );
    assert_eq!(
        error(&|graph| {
            graph
                .add_pass("shadow_save")
                .create(names::SHADOW_CASCADES, cascades)
                .work(PassWork::Copy)
                .copy(
                    names::SHADOW_CASCADES,
                    Subresource::layers(0, 2),
                    names::SHADOW_CASCADES,
                    Subresource::layers(1, 2),
                );
        }),
        GraphErrorKind::UsedTwice
    );
}
