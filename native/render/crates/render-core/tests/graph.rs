//! The frame graph v0 (task C6) through the interface the core frame's passes use: test passes declare themselves
//! in `setup` (`GraphState::add_pass`), the graph compiles through the GPU context's pool on the null device, and each
//! pass's `execute` begins its render pass with `GraphState::targets`. A frame here is what
//! `passes::execute_core_frame` does with the core frame's passes: `gpu::run` (in `plan`), `graph::begin`, the
//! setups, `graph::compile`, the executes, then the context's collect and the device's frame end
//! (`frame::execute_frame`).
//!
//! [`Recording`] wraps the null device to keep each texture's description, which the null device's log does not
//! (it keeps the label): the test's own device, not a member of either crate.

use std::any::Any;

use render_core::gpu::{self, GpuState, KEEP_FRAMES};
use render_core::graph::{
    self, names, GraphErrorKind, GraphState, PassId, Size, Subresource, TextureDecl, MAX_PASSES,
};
use render_core::{Capacities, FrameContext, Status};
use render_device::{
    texture_usage, BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc,
    BufferId, Caps, ColorLoad, DepthLoad, Device, DeviceResult, EncoderId, PassCommand, PipelineId,
    PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ShaderDesc,
    ShaderId, SurfaceDesc, SurfaceId, TextureDesc, TextureFormat, TextureId, TextureViewDesc,
    TextureViewId, TextureWrite, Timestamp,
};
use render_null::{MadeKind, NullDevice};

/// A texture as the device was asked for it.
#[derive(Clone, Debug, PartialEq)]
struct Made {
    id: TextureId,
    label: String,
    width: u32,
    height: u32,
    layers: u32,
    mips: u32,
    samples: u32,
    format: TextureFormat,
    usage: u32,
}

/// The null device, with every texture's description and every texture destroyed.
struct Recording {
    inner: NullDevice,
    made: Vec<Made>,
    destroyed: Vec<TextureId>,
}

impl Recording {
    fn new() -> Self {
        Recording {
            inner: NullDevice::new(),
            made: Vec::new(),
            destroyed: Vec::new(),
        }
    }

    fn made_named(&self, label: &str) -> Vec<&Made> {
        self.made
            .iter()
            .filter(|made| made.label == label)
            .collect()
    }

    /// Objects of every kind the device has made.
    fn creations(&self) -> usize {
        self.inner.log().made.len()
    }
}

impl Device for Recording {
    fn caps(&self) -> Caps {
        self.inner.caps()
    }
    fn epoch(&self) -> u32 {
        self.inner.epoch()
    }
    fn poll(&mut self) {
        self.inner.poll()
    }
    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        self.inner.buffer_create(desc)
    }
    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        self.inner.buffer_write(buffer, offset, data)
    }
    fn buffer_destroy(&mut self, buffer: BufferId) {
        self.inner.buffer_destroy(buffer)
    }
    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        let id = self.inner.texture_create(desc)?;
        self.made.push(Made {
            id,
            label: String::from(desc.label),
            width: desc.width,
            height: desc.height,
            layers: desc.depth_or_layers,
            mips: desc.mip_levels,
            samples: desc.samples,
            format: desc.format,
            usage: desc.usage,
        });
        Ok(id)
    }
    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()> {
        self.inner.texture_write(texture, write, data)
    }
    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        self.inner.texture_view_create(texture, desc)
    }
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn Any,
        desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        self.inner.texture_import(slot, source, desc)
    }
    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        self.inner.texture_imported(slot)
    }
    fn texture_view_destroy(&mut self, view: TextureViewId) {
        self.inner.texture_view_destroy(view)
    }
    fn texture_destroy(&mut self, texture: TextureId) {
        self.destroyed.push(texture);
        self.inner.texture_destroy(texture)
    }
    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        self.inner.sampler_create(desc)
    }
    fn sampler_destroy(&mut self, sampler: SamplerId) {
        self.inner.sampler_destroy(sampler)
    }
    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        self.inner.shader_create(desc)
    }
    fn shader_destroy(&mut self, shader: ShaderId) {
        self.inner.shader_destroy(shader)
    }
    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        self.inner.bind_group_layout_create(desc)
    }
    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId) {
        self.inner.bind_group_layout_destroy(layout)
    }
    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        self.inner.bind_group_create(desc)
    }
    fn bind_group_destroy(&mut self, group: BindGroupId) {
        self.inner.bind_group_destroy(group)
    }
    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        self.inner.render_pipeline_request(desc)
    }
    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        self.inner.render_pipeline_state(pipeline)
    }
    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        self.inner.pipeline_error(pipeline)
    }
    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.inner.render_pipeline_destroy(pipeline)
    }
    fn encoder_begin(&mut self, label: &str) -> DeviceResult<EncoderId> {
        self.inner.encoder_begin(label)
    }
    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.inner
            .render_pass(encoder, desc, commands, dynamic_offsets)
    }
    fn texture_copy(
        &mut self,
        encoder: EncoderId,
        copy: &render_device::TextureCopy,
    ) -> DeviceResult<()> {
        self.inner.texture_copy(encoder, copy)
    }
    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        self.inner.submit(encoder)
    }
    fn frame_end(&mut self) -> DeviceResult<()> {
        self.inner.frame_end()
    }
    fn surface_create(&mut self, target: &dyn Any) -> DeviceResult<SurfaceId> {
        self.inner.surface_create(target)
    }
    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        self.inner.surface_format(surface)
    }
    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        self.inner.surface_configure(surface, desc)
    }
    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
        self.inner.surface_acquire(surface)
    }
    fn surface_destroy(&mut self, surface: SurfaceId) {
        self.inner.surface_destroy(surface)
    }
    fn timestamps_take(&mut self, out: &mut [Timestamp]) -> usize {
        self.inner.timestamps_take(out)
    }
}

fn clock() -> u64 {
    0
}

/// What the core keeps across frames for the graph: the graph, the GPU context, the frame's context.
struct Host {
    graph: GraphState,
    gpu: GpuState,
    frame: FrameContext,
}

impl Host {
    fn new(width: u32, height: u32) -> Self {
        let mut host = Host {
            graph: GraphState::default(),
            gpu: GpuState::default(),
            frame: FrameContext::new(clock),
        };
        assert!(graph::reserve(&mut host.graph, &Capacities::default()).is_ok());
        assert!(gpu::reserve(&mut host.gpu, &Capacities::default()).is_ok());
        host.graph.set_surface_size(width, height);
        host
    }

    /// The first half of a frame: `plan`'s GPU stage, then the graph's begin, `setup`, compile.
    fn compile<D: Device, R>(
        &mut self,
        device: &mut D,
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

    /// The second half: each pass in the graph's order begins a render pass on its targets (labelled with its name)
    /// and ends it; then the context's collect and the device's frame end.
    fn execute<D: Device>(&mut self, device: &mut D) {
        for (pass, name) in self.graph.order() {
            let targets = self.graph.targets(pass).unwrap();
            let encoder = device.encoder_begin(name).unwrap();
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
            device.submit(encoder).unwrap();
        }
        self.gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
    }

    /// A whole frame of `setup`'s passes; its compile must succeed.
    fn frame<D: Device, R>(
        &mut self,
        device: &mut D,
        setup: impl FnOnce(&mut GraphState) -> R,
    ) -> R {
        let (status, passes) = self.compile(device, setup);
        assert_eq!(status, Status::Ok, "{:?}", self.graph.error());
        self.execute(device);
        passes
    }
}

/// The passes of the tests' frame, as a core frame declares them.
#[derive(Clone, Copy, Debug, Default)]
struct Passes {
    gbuffer: PassId,
    half: PassId,
    lut: PassId,
}

const HALF: &str = "half";
const LUT: &str = "lut";

/// A G-buffer pass (depth and two colour targets at the surface's size), a pass at half the size that samples the
/// albedo, and a pass that draws a fixed-size, layered target with mips.
fn three_passes(graph: &mut GraphState) -> Passes {
    let gbuffer = graph
        .add_pass("gbuffer")
        .create(
            names::DEPTH,
            TextureDecl::surface(TextureFormat::Depth32Float),
        )
        .create(
            names::GBUFFER_ALBEDO,
            TextureDecl::surface(TextureFormat::Rgba8Unorm),
        )
        .create(
            names::GBUFFER_NORMAL,
            TextureDecl::surface(TextureFormat::Rgba16Float),
        )
        .depth(names::DEPTH, DepthLoad::Clear(0.0), true)
        .colour(names::GBUFFER_ALBEDO, ColorLoad::Clear([0.0; 4]), true)
        .colour(
            names::GBUFFER_NORMAL,
            ColorLoad::Clear([0.5, 0.5, 1.0, 0.0]),
            false,
        )
        .id();
    let half = graph
        .add_pass("downsample")
        .create(
            HALF,
            TextureDecl::new(TextureFormat::Rgba16Float, Size::Scaled(0.5)),
        )
        .sample(names::GBUFFER_ALBEDO)
        .colour(HALF, ColorLoad::Clear([0.0; 4]), true)
        .id();
    let lut = graph
        .add_pass("lut")
        .create(
            LUT,
            TextureDecl::fixed(TextureFormat::R32Float, 32, 16)
                .layers(4)
                .mips(3)
                .usage(texture_usage::COPY_SRC),
        )
        .colour_at(LUT, Subresource::layer(2), ColorLoad::Load, true)
        .id();
    Passes { gbuffer, half, lut }
}

/// [`three_passes`] but the `lut` pass loads what it never had written: the first write of it is a clear.
fn three_passes_cleared(graph: &mut GraphState) -> Passes {
    let gbuffer = graph
        .add_pass("gbuffer")
        .create(
            names::DEPTH,
            TextureDecl::surface(TextureFormat::Depth32Float),
        )
        .create(
            names::GBUFFER_ALBEDO,
            TextureDecl::surface(TextureFormat::Rgba8Unorm),
        )
        .create(
            names::GBUFFER_NORMAL,
            TextureDecl::surface(TextureFormat::Rgba16Float),
        )
        .depth(names::DEPTH, DepthLoad::Clear(0.0), true)
        .colour(names::GBUFFER_ALBEDO, ColorLoad::Clear([0.0; 4]), true)
        .colour(
            names::GBUFFER_NORMAL,
            ColorLoad::Clear([0.5, 0.5, 1.0, 0.0]),
            false,
        )
        .id();
    let half = graph
        .add_pass("downsample")
        .create(
            HALF,
            TextureDecl::new(TextureFormat::Rgba16Float, Size::Scaled(0.5)),
        )
        .sample(names::GBUFFER_ALBEDO)
        .colour(HALF, ColorLoad::Clear([0.0; 4]), true)
        .id();
    let lut = graph
        .add_pass("lut")
        .create(
            LUT,
            TextureDecl::fixed(TextureFormat::R32Float, 32, 16)
                .layers(4)
                .mips(3)
                .usage(texture_usage::COPY_SRC),
        )
        .colour_at(LUT, Subresource::layer(2), ColorLoad::Clear([0.0; 4]), true)
        .id();
    Passes { gbuffer, half, lut }
}

/// The surface-sized names of [`three_passes`], with the pass that creates each.
const SURFACE_SIZED: [(&str, &str); 4] = [
    ("gbuffer", names::DEPTH),
    ("gbuffer", names::GBUFFER_ALBEDO),
    ("gbuffer", names::GBUFFER_NORMAL),
    ("downsample", HALF),
];

fn label(pass: &str, name: &str) -> String {
    format!("{pass}/{}/{name}", graph::TARGET_FEATURE)
}

#[test]
fn declared_textures_are_made_by_name_format_size_and_usage() {
    let mut host = Host::new(1280, 720);
    let mut device = Recording::new();
    host.frame(&mut device, three_passes_cleared);

    let attachment = texture_usage::RENDER_ATTACHMENT;
    let sampled = texture_usage::TEXTURE_BINDING;
    let expected = [
        (
            "gbuffer",
            names::DEPTH,
            1280,
            720,
            1,
            1,
            TextureFormat::Depth32Float,
            attachment,
        ),
        (
            "gbuffer",
            names::GBUFFER_ALBEDO,
            1280,
            720,
            1,
            1,
            TextureFormat::Rgba8Unorm,
            attachment | sampled,
        ),
        (
            "gbuffer",
            names::GBUFFER_NORMAL,
            1280,
            720,
            1,
            1,
            TextureFormat::Rgba16Float,
            attachment,
        ),
        (
            "downsample",
            HALF,
            640,
            360,
            1,
            1,
            TextureFormat::Rgba16Float,
            attachment,
        ),
        (
            "lut",
            LUT,
            32,
            16,
            4,
            3,
            TextureFormat::R32Float,
            attachment | texture_usage::COPY_SRC,
        ),
    ];
    assert_eq!(device.made.len(), expected.len());
    for (made, (pass, name, width, height, layers, mips, format, usage)) in
        device.made.iter().zip(expected)
    {
        assert_eq!(made.label, label(pass, name));
        assert_eq!(
            (
                made.width,
                made.height,
                made.layers,
                made.mips,
                made.samples
            ),
            (width, height, layers, mips, 1),
            "{name}"
        );
        assert_eq!(made.format, format, "{name}");
        assert_eq!(made.usage, usage, "{name}");
        // the null device's own log names the texture and its view the same
        let views: Vec<_> = device
            .inner
            .log()
            .made_of(MadeKind::View)
            .filter(|view| view.label == made.label)
            .collect();
        // and of the LUT, the view of the layer its pass draws
        assert_eq!(views.len(), 1 + usize::from(name == LUT), "{name}");
    }
    assert_eq!(device.inner.log().made_of(MadeKind::Texture).count(), 5);
    // what the graph hands the passes is what it made
    for made in &device.made {
        let name = made.label.rsplit('/').next().unwrap();
        assert_eq!(host.graph.texture(name).unwrap().texture, made.id);
    }
}

#[test]
fn a_size_scaled_from_the_surface_rounds_down_and_is_never_zero() {
    let mut host = Host::new(3, 1);
    let mut device = Recording::new();
    host.frame(&mut device, |graph| {
        graph
            .add_pass("p")
            .create(
                "t",
                TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Scaled(0.5)),
            )
            .colour("t", ColorLoad::Clear([0.0; 4]), true);
    });
    assert_eq!((device.made[0].width, device.made[0].height), (1, 1));
}

#[test]
fn passes_run_in_declared_order_with_the_attachments_declared() {
    let mut host = Host::new(800, 600);
    let mut device = Recording::new();
    let passes = host.frame(&mut device, three_passes_cleared);

    let order: Vec<_> = host.graph.order().collect();
    assert_eq!(
        order,
        [
            (passes.gbuffer, "gbuffer"),
            (passes.half, "downsample"),
            (passes.lut, "lut")
        ]
    );
    let view = |name| host.graph.texture(name).unwrap().view;

    // the targets as the passes' `execute` reads them
    let gbuffer = host.graph.targets(passes.gbuffer).unwrap();
    assert_eq!(gbuffer.name, "gbuffer");
    assert_eq!(gbuffer.size, [800, 600]);
    assert_eq!(gbuffer.samples, 1);
    let colour: Vec<_> = gbuffer
        .colour
        .iter()
        .map(|a| (a.view, a.load, a.store))
        .collect();
    assert_eq!(
        colour,
        [
            (
                view(names::GBUFFER_ALBEDO),
                ColorLoad::Clear([0.0; 4]),
                true
            ),
            (
                view(names::GBUFFER_NORMAL),
                ColorLoad::Clear([0.5, 0.5, 1.0, 0.0]),
                false
            ),
        ]
    );
    let depth = gbuffer.depth.unwrap();
    assert_eq!(
        (depth.view, depth.load, depth.store),
        (view(names::DEPTH), DepthLoad::Clear(0.0), true)
    );
    assert!(gbuffer.reads.is_empty());

    let half = host.graph.targets(passes.half).unwrap();
    assert_eq!(half.size, [400, 300]);
    assert!(half.depth.is_none());
    assert_eq!(
        half.read(names::GBUFFER_ALBEDO).unwrap(),
        host.graph.texture(names::GBUFFER_ALBEDO).unwrap()
    );
    assert_eq!(half.reads.len(), 1);
    assert!(half.read(names::GBUFFER_NORMAL).is_none());
    assert_eq!(half.colour[0].view, view(HALF));

    let lut = host.graph.targets(passes.lut).unwrap();
    assert_eq!(lut.size, [32, 16]);
    // one layer of one level of it, which is all a pass can draw into
    let layer = lut.colour[0].view;
    let shown = device.inner.view(layer).unwrap();
    assert_eq!(shown.texture, host.graph.texture(LUT).unwrap().texture);
    assert_eq!((shown.base_layer, shown.layer_count), (2, 1));
    assert_eq!((shown.base_mip, shown.mip_count), (0, 1));

    // and what the device was given, pass by pass, in order
    let log = device.inner.log();
    let recorded: Vec<_> = log
        .passes
        .iter()
        .map(|pass| {
            (
                pass.label.as_str(),
                pass.color.clone(),
                pass.depth,
                pass.depth_load,
            )
        })
        .collect();
    assert_eq!(
        recorded,
        [
            (
                "gbuffer",
                vec![view(names::GBUFFER_ALBEDO), view(names::GBUFFER_NORMAL)],
                Some(view(names::DEPTH)),
                Some(DepthLoad::Clear(0.0))
            ),
            ("downsample", vec![view(HALF)], None, None),
            ("lut", vec![layer], None, None),
        ]
    );
    assert!(log.passes.iter().all(|pass| pass.submitted));
}

#[test]
fn a_steady_frame_makes_nothing_over_a_hundred_frames() {
    let mut host = Host::new(1920, 1080);
    let mut device = Recording::new();
    let first = host.frame(&mut device, three_passes_cleared);
    let warm = device.creations();
    assert_eq!(
        warm, 11,
        "five textures, their views and one of the LUT's layer"
    );
    let views: Vec<_> = host
        .graph
        .order()
        .map(|(pass, _)| host.graph.targets(pass).unwrap().colour[0].view)
        .collect();
    for _ in 0..100 {
        let passes = host.frame(&mut device, three_passes_cleared);
        assert_eq!(passes.gbuffer, first.gbuffer);
        let now: Vec<_> = host
            .graph
            .order()
            .map(|(pass, _)| host.graph.targets(pass).unwrap().colour[0].view)
            .collect();
        assert_eq!(now, views);
    }
    assert_eq!(device.creations(), warm);
    assert!(device.destroyed.is_empty());
    assert_eq!(device.inner.log().passes.len(), 101 * 3);
}

#[test]
fn a_resize_remakes_the_surface_sized_targets_and_nothing_else() {
    let mut host = Host::new(1280, 720);
    let mut device = Recording::new();
    for _ in 0..3 {
        host.frame(&mut device, three_passes_cleared);
    }
    let before: Vec<_> = device.made.clone();
    assert_eq!(before.len(), 5);

    host.graph.set_surface_size(1920, 1080);
    host.frame(&mut device, three_passes_cleared);
    let remade = &device.made[before.len()..];
    let mut names: Vec<_> = remade.iter().map(|made| made.label.clone()).collect();
    names.sort();
    let mut expected: Vec<_> = SURFACE_SIZED.iter().map(|(p, n)| label(p, n)).collect();
    expected.sort();
    assert_eq!(names, expected, "every surface-sized target and only those");
    for made in remade {
        let half = made.label.ends_with(HALF);
        let size = if half { (960, 540) } else { (1920, 1080) };
        assert_eq!((made.width, made.height), size, "{}", made.label);
        let was = before.iter().find(|b| b.label == made.label).unwrap();
        assert_eq!(made.format, was.format);
        assert_eq!(made.usage, was.usage);
    }
    // the fixed-size target is the one it was
    let lut = before
        .iter()
        .find(|b| b.label == label("lut", LUT))
        .unwrap();
    assert_eq!(host.graph.texture(LUT).unwrap().texture, lut.id);

    // the old ones are given back, and destroyed once the keep-frames have passed
    let old: Vec<_> = before
        .iter()
        .filter(|b| !b.label.ends_with(LUT))
        .map(|b| b.id)
        .collect();
    for _ in 0..KEEP_FRAMES {
        host.frame(&mut device, three_passes_cleared);
        assert!(device.destroyed.is_empty());
    }
    host.frame(&mut device, three_passes_cleared);
    let mut destroyed = device.destroyed.clone();
    destroyed.sort_by_key(|t| t.0);
    assert_eq!(destroyed, old);
    // and nothing else was made since the resize
    assert_eq!(device.made.len(), before.len() + SURFACE_SIZED.len());
}

#[test]
fn a_resource_no_longer_declared_is_released_after_the_keep_frames() {
    let mut host = Host::new(640, 480);
    let mut device = Recording::new();
    host.frame(&mut device, three_passes_cleared);
    let lut = device.made_named(&label("lut", LUT))[0].id;

    let with_lut = |graph: &mut GraphState| {
        three_passes_cleared(graph);
    };
    // the frames after no longer declare the `lut` pass
    let two_passes = |graph: &mut GraphState| {
        graph
            .add_pass("gbuffer")
            .create(
                names::DEPTH,
                TextureDecl::surface(TextureFormat::Depth32Float),
            )
            .create(
                names::GBUFFER_ALBEDO,
                TextureDecl::surface(TextureFormat::Rgba8Unorm),
            )
            .create(
                names::GBUFFER_NORMAL,
                TextureDecl::surface(TextureFormat::Rgba16Float),
            )
            .depth(names::DEPTH, DepthLoad::Clear(0.0), true)
            .colour(names::GBUFFER_ALBEDO, ColorLoad::Clear([0.0; 4]), true)
            .colour(names::GBUFFER_NORMAL, ColorLoad::Clear([0.0; 4]), false);
        graph
            .add_pass("downsample")
            .create(
                HALF,
                TextureDecl::new(TextureFormat::Rgba16Float, Size::Scaled(0.5)),
            )
            .sample(names::GBUFFER_ALBEDO)
            .colour(HALF, ColorLoad::Clear([0.0; 4]), true);
    };
    // released in this frame: kept for the keep-frames, then destroyed, and nothing else
    host.frame(&mut device, two_passes);
    assert!(host.graph.texture(LUT).is_none());
    for _ in 0..KEEP_FRAMES {
        host.frame(&mut device, two_passes);
        assert!(device.destroyed.is_empty());
    }
    host.frame(&mut device, two_passes);
    assert_eq!(device.destroyed, [lut]);

    // declared again: made again
    let made = device.made.len();
    host.frame(&mut device, with_lut);
    assert_eq!(device.made.len(), made + 1);

    // declared again within the keep-frames: the pool hands the same texture back, nothing is made
    let lut = host.graph.texture(LUT).unwrap().texture;
    host.frame(&mut device, two_passes);
    host.frame(&mut device, with_lut);
    assert_eq!(host.graph.texture(LUT).unwrap().texture, lut);
    assert_eq!(device.made.len(), made + 1);
}

#[test]
fn a_read_of_a_resource_no_pass_wrote_is_a_status_and_runs_no_pass() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind, &str, &str); 4] = [
        (
            "a read of a name nobody created",
            |graph| {
                graph
                    .add_pass("tonemap")
                    .create(
                        names::FINISH,
                        TextureDecl::surface(TextureFormat::Rgba8Unorm),
                    )
                    .sample(names::SCENE_COLOUR)
                    .colour(names::FINISH, ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::NeverCreated,
            "tonemap",
            names::SCENE_COLOUR,
        ),
        (
            "a read of a texture created and never written",
            |graph| {
                graph.add_pass("colour").create(
                    names::SCENE_COLOUR,
                    TextureDecl::surface(TextureFormat::Rgba16Float),
                );
                graph.add_pass("tonemap").sample(names::SCENE_COLOUR);
            },
            GraphErrorKind::ReadBeforeWrite,
            "tonemap",
            names::SCENE_COLOUR,
        ),
        (
            "a load of an attachment nobody wrote before",
            |graph| {
                graph
                    .add_pass("colour")
                    .create(
                        names::SCENE_COLOUR,
                        TextureDecl::surface(TextureFormat::Rgba16Float),
                    )
                    .colour(names::SCENE_COLOUR, ColorLoad::Load, true);
            },
            GraphErrorKind::ReadBeforeWrite,
            "colour",
            names::SCENE_COLOUR,
        ),
        (
            "a read of what a later pass writes",
            |graph| {
                graph.add_pass("colour").create(
                    names::SCENE_COLOUR,
                    TextureDecl::surface(TextureFormat::Rgba16Float),
                );
                graph.add_pass("tonemap").sample(names::SCENE_COLOUR);
                graph.add_pass("late").colour(
                    names::SCENE_COLOUR,
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
            },
            GraphErrorKind::ReadBeforeWrite,
            "tonemap",
            names::SCENE_COLOUR,
        ),
    ];
    for (case, setup, kind, pass, resource) in cases {
        let mut host = Host::new(64, 64);
        let mut device = Recording::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        let error = host.graph.error().unwrap();
        assert_eq!(
            (error.kind, error.pass, error.resource),
            (kind, pass, resource),
            "{case}"
        );
        assert_eq!(host.graph.order().count(), 0, "{case}: no pass runs");
        assert!(device.made.is_empty(), "{case}: nothing made");
        host.execute(&mut device);

        // the next frame starts clean
        let (status, ()) = host.compile(&mut device, |graph| {
            three_passes_cleared(graph);
        });
        assert_eq!(status, Status::Ok, "{case}");
        assert!(host.graph.error().is_none());
    }
}

#[test]
fn a_bad_declaration_is_a_status_never_a_panic() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 11] = [
        (
            "a colour attachment of a depth format",
            |graph| {
                graph
                    .add_pass("p")
                    .create("d", TextureDecl::surface(TextureFormat::Depth24Plus))
                    .colour("d", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::WrongFormatForAttachment,
        ),
        (
            "a depth attachment of a colour format",
            |graph| {
                graph
                    .add_pass("p")
                    .create("c", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                    .depth("c", DepthLoad::Clear(1.0), true);
            },
            GraphErrorKind::WrongFormatForAttachment,
        ),
        (
            "a name created twice",
            |graph| {
                graph
                    .add_pass("a")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm));
                graph
                    .add_pass("b")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm));
            },
            GraphErrorKind::CreatedTwice,
        ),
        (
            "a name used before the pass that creates it",
            |graph| {
                graph
                    .add_pass("a")
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
                graph
                    .add_pass("b")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm));
            },
            GraphErrorKind::CreatedAfterUse,
        ),
        (
            "one name used twice by a pass",
            |graph| {
                graph
                    .add_pass("a")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                    .colour("t", ColorLoad::Clear([0.0; 4]), true)
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::UsedTwice,
        ),
        (
            "attachments of different sizes",
            |graph| {
                graph
                    .add_pass("a")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                    .create("u", TextureDecl::fixed(TextureFormat::Rgba8Unorm, 8, 8))
                    .colour("t", ColorLoad::Clear([0.0; 4]), true)
                    .colour("u", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::AttachmentsDiffer,
        ),
        (
            "a whole array as a colour attachment",
            |graph| {
                graph
                    .add_pass("a")
                    .create(
                        "t",
                        TextureDecl::fixed(TextureFormat::Rgba8Unorm, 8, 8).layers(2),
                    )
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::BadSubresource,
        ),
        (
            "a whole mip chain as a depth attachment",
            |graph| {
                graph
                    .add_pass("a")
                    .create(
                        "t",
                        TextureDecl::fixed(TextureFormat::Depth32Float, 8, 8).mips(4),
                    )
                    .depth("t", DepthLoad::Clear(1.0), true);
            },
            GraphErrorKind::BadSubresource,
        ),
        (
            "a fixed size of zero",
            |graph| {
                graph
                    .add_pass("a")
                    .create("t", TextureDecl::fixed(TextureFormat::Rgba8Unorm, 0, 8));
            },
            GraphErrorKind::BadDescription,
        ),
        (
            "a pass name with a slash",
            |graph| {
                graph.add_pass("a/b");
            },
            GraphErrorKind::BadDescription,
        ),
        (
            "more passes than the graph's room",
            |graph| {
                for _ in 0..=MAX_PASSES {
                    graph.add_pass("p");
                }
            },
            GraphErrorKind::TooMany,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = Recording::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
        assert_eq!(host.graph.order().count(), 0, "{case}");
    }
}

#[test]
fn a_pass_that_draws_a_level_has_that_level_s_size() {
    let mut host = Host::new(64, 64);
    let mut device = Recording::new();
    let pass = host.frame(&mut device, |graph| {
        graph
            .add_pass("p")
            .create(
                "chain",
                TextureDecl::fixed(TextureFormat::Rgba8Unorm, 32, 2).mips(3),
            )
            .create(
                "depth",
                TextureDecl::fixed(TextureFormat::Depth32Float, 8, 1),
            )
            .colour_at(
                "chain",
                Subresource::mip(2),
                ColorLoad::Clear([0.0; 4]),
                true,
            )
            .depth("depth", DepthLoad::Clear(1.0), true)
            .id()
    });
    assert_eq!(host.graph.targets(pass).unwrap().size, [8, 1]);
}

#[test]
fn a_surface_sized_target_without_a_surface_size_is_a_status_and_a_fixed_one_is_not() {
    let mut host = Host::new(0, 0);
    let mut device = Recording::new();
    let (status, passes) = host.compile(&mut device, three_passes_cleared);
    assert_eq!(status, Status::BadArgument);
    assert!(host.graph.targets(passes.gbuffer).is_none());
    assert!(host.graph.targets(PassId::NONE).is_none());
    let error = host.graph.error().unwrap();
    assert_eq!(
        (error.kind, error.resource),
        (GraphErrorKind::NoSurfaceSize, names::DEPTH)
    );
    host.execute(&mut device);
    host.frame(&mut device, |graph| {
        graph
            .add_pass("lut")
            .create(LUT, TextureDecl::fixed(TextureFormat::R32Float, 4, 4))
            .colour(LUT, ColorLoad::Clear([0.0; 4]), true);
    });
    assert_eq!(device.made.len(), 1);
}

#[test]
fn nothing_declared_compiles_and_makes_nothing() {
    let mut host = Host::new(0, 0);
    let mut device = Recording::new();
    host.frame(&mut device, |_| {});
    assert_eq!(host.graph.order().count(), 0);
    assert_eq!(device.creations(), 0);
}

#[test]
fn a_load_after_an_earlier_write_compiles() {
    let mut host = Host::new(64, 64);
    let mut device = Recording::new();
    let passes = host.frame(&mut device, |graph| {
        let first = three_passes_cleared(graph);
        // a later pass tests against the G-buffer's depth without writing it, and draws over the albedo
        let over = graph
            .add_pass("over")
            .depth(names::DEPTH, DepthLoad::Load, false)
            .colour(names::GBUFFER_ALBEDO, ColorLoad::Load, true)
            .id();
        (first, over)
    });
    let over = host.graph.targets(passes.1).unwrap();
    assert_eq!(over.depth.unwrap().load, DepthLoad::Load);
    assert!(!over.depth.unwrap().store);
    assert_eq!(over.colour[0].load, ColorLoad::Load);
    // and the `lut` pass that loads a target nothing wrote before is refused
    let (status, _) = host.compile(&mut device, three_passes);
    assert_eq!(status, Status::BadArgument);
    assert_eq!(host.graph.error().unwrap().resource, LUT);
}

#[test]
fn a_new_device_gets_its_own_textures() {
    let mut host = Host::new(64, 64);
    let mut first = Recording::new();
    host.frame(&mut first, three_passes_cleared);
    let mut second = Recording::new();
    let passes = host.frame(&mut second, three_passes_cleared);
    assert_eq!(
        second.made.len(),
        5,
        "everything made again on the new device"
    );
    // the views the passes were given are the new device's: it drew with them
    let gbuffer = host.graph.targets(passes.gbuffer).unwrap();
    assert!(second.inner.view(gbuffer.colour[0].view).is_some());
    assert_eq!(second.inner.log().passes.len(), 3);
    assert!(
        first.destroyed.is_empty(),
        "the old device's ids are dead, not destroyed"
    );
}
