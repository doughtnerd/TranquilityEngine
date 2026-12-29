//! The pipeline manager (task C4a) through its own interface, over the recording device and a clock the test moves:
//! creation is spread over frames (two a frame, one after a slow frame), so 400 shaders never hold a frame over the
//! 250 ms gate; a key asked twice is made once, and keys of the same text share a module; a draw whose pipeline is
//! not ready uses its fallback and is counted; at most eight compile at once; every module and pipeline is made
//! through the GPU context with a three-part label; a new device's attach asks for every key again.
//!
//! [`Timed`] wraps the null device with a model of the GPU process (`boot/README.md`): making a module is 13 ms of
//! work that holds the next frame back (a large one 160 ms), starting a pipeline 22 ms (so two a frame give the
//! measured "200 pipelines in about 9 s"), and a compile is ready 300 ms after it was started.

use std::any::Any;
use std::cell::Cell;
use std::collections::HashMap;

use render_core::gpu::{self, GpuState, Label};
use render_core::pipeline::{self, KeyState, PipelineSource, PipelineState, NO_SLOT};
use render_core::FrameContext;
use render_device::{
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc, BufferId, Caps,
    CompareFunction, CullMode, DepthState, Device, DeviceResult, EncoderId, FrontFace, PassCommand,
    PipelineId, PipelineState as Made, RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId,
    ShaderDesc, ShaderId, SurfaceDesc, SurfaceId, TextureDesc, TextureFormat, TextureId,
    TextureViewDesc, TextureViewId, TextureWrite, Timestamp, Topology,
};
use render_null::NullDevice;

thread_local! {
    static NOW: Cell<u64> = const { Cell::new(0) };
}

/// The host's clock, as the core reads it: microseconds the test moves.
fn clock() -> u64 {
    NOW.with(Cell::get)
}

fn advance(micros: u64) {
    NOW.with(|now| now.set(now.get() + micros));
}

const MS: u64 = 1_000;
/// A frame with nothing to make (50 Hz, as the spike's display).
const FRAME: u64 = 20 * MS;
const MODULE_COST: u64 = 13 * MS;
const LARGE_MODULE_COST: u64 = 160 * MS;
const START_COST: u64 = 22 * MS;
const COMPILE_LATENCY: u64 = 300 * MS;

/// The null device with the GPU process's costs, and a record of what was made.
struct Timed {
    inner: NullDevice,
    /// GPU-process work queued since the last frame: it holds the next frame back.
    busy: u64,
    /// When each pipeline's compile is done.
    ready_at: HashMap<PipelineId, u64>,
    /// Every module and pipeline made: its kind and label.
    made: Vec<(&'static str, String)>,
    shaders: u32,
    pipelines: u32,
}

impl Timed {
    fn new() -> Self {
        Timed {
            inner: NullDevice::new(),
            busy: 0,
            ready_at: HashMap::new(),
            made: Vec::new(),
            shaders: 0,
            pipelines: 0,
        }
    }

    /// Pipelines started and not yet done.
    fn in_flight(&self) -> usize {
        let now = clock();
        self.ready_at.values().filter(|&&at| at > now).count()
    }
}

impl Device for Timed {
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
        self.inner.texture_create(desc)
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
        self.inner.texture_destroy(texture)
    }
    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        self.inner.sampler_create(desc)
    }
    fn sampler_destroy(&mut self, sampler: SamplerId) {
        self.inner.sampler_destroy(sampler)
    }
    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        self.made.push(("shader", String::from(desc.label)));
        self.shaders += 1;
        self.busy += if desc.wgsl.contains("// large") {
            LARGE_MODULE_COST
        } else {
            MODULE_COST
        };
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
        self.made.push(("pipeline", String::from(desc.label)));
        self.pipelines += 1;
        self.busy += START_COST;
        let pipeline = self.inner.render_pipeline_request(desc)?;
        self.ready_at.insert(pipeline, clock() + COMPILE_LATENCY);
        Ok(pipeline)
    }
    fn render_pipeline_state(&self, pipeline: PipelineId) -> Made {
        match self.ready_at.get(&pipeline) {
            Some(&at) if at > clock() => Made::Pending,
            _ => self.inner.render_pipeline_state(pipeline),
        }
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

/// The pipelines' one target: they draw depth alone.
const DEPTH: DepthState = DepthState {
    format: TextureFormat::Depth32Float,
    write: true,
    compare: CompareFunction::LessEqual,
    bias: 0,
    bias_slope_scale: 0.0,
    bias_clamp: 0.0,
};

/// A pass's shaders: key `k` is module `k` (named `k<k>`), but for the keys `shared` maps onto another's text, the
/// keys whose text is `large`, the keys with no text (`broken`), whose pipelines fail, and the keys the pass can no
/// longer describe (`dead`: a key of a generation of layouts made on a device since replaced), which fail as asked.
#[derive(Default)]
struct Shaders {
    names: HashMap<u32, String>,
    shared: HashMap<u32, u32>,
    large: Vec<u32>,
    broken: Vec<u32>,
    dead: Vec<u32>,
}

impl Shaders {
    fn with_keys(keys: impl IntoIterator<Item = u32>) -> Self {
        let mut shaders = Shaders::default();
        for key in keys {
            shaders.names.insert(key, format!("k{key}"));
        }
        shaders
    }
}

impl PipelineSource for Shaders {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(key)
    }
    fn module_text(&self, key: u32, text: &mut String) -> bool {
        if self.dead.contains(&key) {
            return false;
        }
        if self.broken.contains(&key) {
            return true; // no text: the device fails what is made of it
        }
        let of = self.shared.get(&key).copied().unwrap_or(key);
        text.push_str(&format!("// module {of}\n"));
        if self.large.contains(&of) {
            text.push_str("// large\n");
        }
        text.push_str(
            "@vertex fn vertex_all() -> @builtin(position) vec4f { return vec4f(0.0); }\n",
        );
        true
    }
    fn label(&self, key: u32) -> Label<'_> {
        Label::new(
            "test",
            "shaders",
            self.names.get(&key).map_or("none", String::as_str),
        )
    }
    fn describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&RenderPipelineDesc {
            label: "ignored",
            shader,
            vertex_entry: "vertex_all",
            fragment_entry: None,
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::Back,
            front_face: FrontFace::Ccw,
            depth: Some(DEPTH),
            color_targets: &[],
            samples: 1,
        })
    }
}

/// The core's two stages as a frame drives them: the GPU context, then the manager.
struct Core {
    gpu: GpuState,
    pipeline: PipelineState,
    frame: FrameContext,
}

/// What one frame did.
#[derive(Debug, Default)]
struct Frame {
    /// Since the last frame began.
    gap: u64,
    /// What `run` published for the frame before.
    out: pipeline::PipelineOut,
    /// The pipelines the frame's draws were drawn with, by slot.
    drawn: Vec<PipelineId>,
}

impl Core {
    fn new() -> Self {
        let mut core = Core {
            gpu: GpuState::default(),
            pipeline: PipelineState::default(),
            frame: FrameContext::new(clock),
        };
        let capacities = render_core::Capacities::default();
        assert_eq!(
            gpu::reserve(&mut core.gpu, &capacities),
            render_core::Status::Ok
        );
        assert_eq!(
            pipeline::reserve(&mut core.pipeline, &capacities),
            render_core::Status::Ok
        );
        core
    }

    /// One frame: the GPU process's queued work holds it back, then `plan`'s stages, then `execute`'s poll and the
    /// manager's service, then a draw of each of `draws`.
    fn frame(&mut self, device: &mut Timed, source: &Shaders, draws: &[u32]) -> Frame {
        let gap = FRAME + std::mem::take(&mut device.busy);
        advance(gap);
        gpu::run(&mut self.gpu, &mut self.frame);
        pipeline::run(&mut self.pipeline, &mut self.frame);
        let out = self.frame.pipeline;
        device.poll();
        pipeline::service(
            &mut self.pipeline,
            &mut self.gpu.context,
            &mut self.frame,
            device,
            source,
        )
        .expect("the device is not lost");
        let drawn = draws
            .iter()
            .map(|&slot| self.pipeline.pipelines.resolve(slot))
            .collect();
        Frame { gap, out, drawn }
    }
}

#[test]
fn four_hundred_shaders_never_hold_a_frame_over_250_ms() {
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys(0..=400);
    // large shaders, two of them side by side twice
    shaders.large = vec![36, 100, 101, 250, 251, 252];
    let mut core = Core::new();
    let fallback = core.pipeline.pipelines.request(0, NO_SLOT);
    let slots: Vec<u32> = (1..=400)
        .map(|key| core.pipeline.pipelines.request(key, fallback))
        .collect();

    let mut longest = 0;
    let mut frames = 0;
    let (mut fallback_draws, mut skipped_draws) = (0u64, 0u64);
    while core.pipeline.pipelines.stats()[1] < 401 {
        let frame = core.frame(&mut device, &shaders, &slots);
        frames += 1;
        assert!(frames < 2_000, "400 shaders are made within 2,000 frames");
        if frames > 1 {
            longest = longest.max(frame.gap);
        }
        assert!(
            frame.out.requested <= 2,
            "at most two pipelines started a frame"
        );
        assert!(frame.out.modules <= 2, "at most two modules made a frame");
        assert!(device.in_flight() <= 8, "at most eight compiling at once");
        fallback_draws += u64::from(frame.out.fallback_draws);
        skipped_draws += u64::from(frame.out.skipped_draws);
    }
    let last = core.frame(&mut device, &shaders, &slots);
    fallback_draws += u64::from(last.out.fallback_draws);
    skipped_draws += u64::from(last.out.skipped_draws);

    assert!(
        longest <= 250 * MS,
        "the longest frame gap was {} ms",
        longest / MS
    );
    assert_eq!(device.pipelines, 401, "each key made once");
    assert_eq!(device.shaders, 401, "each module made once");
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 401, 0]);
    // The fallback is started first and ready after its compile: until then every draw is skipped, after it every
    // draw whose own pipeline is not ready uses it.
    assert!(
        fallback_draws > 0,
        "draws used the fallback while compiling"
    );
    assert!(
        skipped_draws <= 400 * (COMPILE_LATENCY / FRAME + 1),
        "draws were skipped only until the fallback was ready ({skipped_draws})"
    );
    assert!(
        last.drawn.iter().all(|id| !id.is_null()),
        "once every key is ready, every draw has its pipeline"
    );
    assert_eq!(last.out.missing, 0);
}

#[test]
fn a_key_asked_twice_is_made_once_and_one_text_is_one_module() {
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys([7, 8, 9]);
    // 9's text is 8's: another module key, the same module
    shaders.shared.insert(9, 8);
    let mut core = Core::new();
    let seven = core.pipeline.pipelines.request(7, NO_SLOT);
    assert_eq!(core.pipeline.pipelines.request(7, NO_SLOT), seven);
    let eight = core.pipeline.pipelines.request(8, NO_SLOT);
    let nine = core.pipeline.pipelines.request(9, NO_SLOT);
    assert_eq!(core.pipeline.pipelines.len(), 3);
    for _ in 0..40 {
        core.frame(&mut device, &shaders, &[seven, eight, nine, seven]);
        // asked again while it compiles, and once it is ready
        assert_eq!(core.pipeline.pipelines.request(7, NO_SLOT), seven);
    }
    assert_eq!(device.pipelines, 3, "three keys, three pipelines");
    assert_eq!(device.shaders, 2, "keys 8 and 9 share their text's module");
    for slot in [seven, eight, nine] {
        assert_eq!(core.pipeline.pipelines.state(slot), Some(KeyState::Ready));
    }
}

#[test]
fn a_draw_not_ready_uses_the_fallback_and_is_counted() {
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys([0, 1, 2]);
    shaders.broken = vec![2];
    let mut core = Core::new();
    let fallback = core.pipeline.pipelines.request(0, NO_SLOT);
    let key = core.pipeline.pipelines.request(1, fallback);
    let broken = core.pipeline.pipelines.request(2, fallback);
    let draws = [key, key, broken];

    // Frame 1 starts the fallback and key 1 (two a frame, the fallback first); nothing is ready: skipped.
    let first = core.frame(&mut device, &shaders, &draws);
    assert_eq!(first.drawn, vec![PipelineId::NULL; 3]);
    let second = core.frame(&mut device, &shaders, &draws);
    assert_eq!(second.out.requested, 2, "the fallback and key 1");
    assert_eq!(second.out.skipped_draws, 3);
    assert_eq!(second.out.fallback_draws, 0);
    assert_eq!(
        second.out.missing, 2,
        "two keys missing, each counted once a frame"
    );
    // Key 2 has no text: started in frame 2, it fails at the next poll.

    // The fallback and key 1 compile together; wait them out (key 2 fails meanwhile).
    while core.pipeline.pipelines.state(fallback) != Some(KeyState::Ready)
        || core.pipeline.pipelines.state(broken) != Some(KeyState::Failed)
    {
        core.frame(&mut device, &shaders, &draws);
    }
    let ready = core.frame(&mut device, &shaders, &draws);
    let fallback_id = ready.drawn[2];
    assert!(
        !fallback_id.is_null(),
        "the failed key draws with the fallback"
    );
    assert_eq!(
        core.pipeline.pipelines.state(broken),
        Some(KeyState::Failed)
    );
    assert_eq!(core.pipeline.pipelines.state(key), Some(KeyState::Ready));
    assert_ne!(
        ready.drawn[0], fallback_id,
        "a ready key draws with its own"
    );
    let next = core.frame(&mut device, &shaders, &draws);
    assert_eq!(next.out.fallback_draws, 1, "the failed key's draw, counted");
    assert_eq!(next.out.skipped_draws, 0);
    assert_eq!(next.out.failed, 1);
}

#[test]
fn the_fallback_draws_while_a_key_compiles() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys([0, 1]);
    let mut core = Core::new();
    let fallback = core.pipeline.pipelines.request(0, NO_SLOT);
    // the fallback alone first, until it is ready
    while core.pipeline.pipelines.state(fallback) != Some(KeyState::Ready) {
        core.frame(&mut device, &shaders, &[]);
    }
    let key = core.pipeline.pipelines.request(1, fallback);
    let asked = core.frame(&mut device, &shaders, &[key]);
    let fallback_id = asked.drawn[0];
    assert!(!fallback_id.is_null());
    assert_eq!(
        core.pipeline.pipelines.state(key),
        Some(KeyState::Compiling)
    );
    let compiling = core.frame(&mut device, &shaders, &[key]);
    assert_eq!(compiling.drawn[0], fallback_id);
    assert_eq!(compiling.out.fallback_draws, 1);
    assert_eq!(compiling.out.missing, 1);
    while core.pipeline.pipelines.state(key) != Some(KeyState::Ready) {
        core.frame(&mut device, &shaders, &[key]);
    }
    let ready = core.frame(&mut device, &shaders, &[key]);
    assert_ne!(ready.drawn[0], fallback_id);
    assert!(!ready.drawn[0].is_null());
}

#[test]
fn at_most_eight_compile_at_once() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..32);
    let mut core = Core::new();
    for key in 0..32 {
        core.pipeline.pipelines.request(key, NO_SLOT);
    }
    // frames shorter than any compile: nothing finishes
    for _ in 0..10 {
        gpu::run(&mut core.gpu, &mut core.frame);
        pipeline::run(&mut core.pipeline, &mut core.frame);
        pipeline::service(
            &mut core.pipeline,
            &mut core.gpu.context,
            &mut core.frame,
            &mut device,
            &shaders,
        )
        .unwrap();
        device.busy = 0;
        advance(10 * MS);
    }
    assert_eq!(device.pipelines, 8);
    assert_eq!(device.in_flight(), 8);
    assert_eq!(core.pipeline.pipelines.stats(), &[32, 0, 0]);
}

#[test]
fn the_draws_of_this_frame_are_started_before_the_warm_up() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..20);
    let mut core = Core::new();
    let slots: Vec<u32> = (0..20)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    // keys 17 and 18 are drawn: started in the frame after the one their draw asked in
    core.frame(&mut device, &shaders, &[slots[17], slots[18]]);
    assert_eq!(
        core.pipeline.pipelines.state(slots[0]),
        Some(KeyState::Compiling)
    );
    core.frame(&mut device, &shaders, &[slots[17], slots[18]]);
    assert_eq!(
        core.pipeline.pipelines.state(slots[17]),
        Some(KeyState::Compiling)
    );
    assert_eq!(
        core.pipeline.pipelines.state(slots[18]),
        Some(KeyState::Compiling)
    );
    assert_eq!(
        core.pipeline.pipelines.state(slots[2]),
        Some(KeyState::Requested),
        "the warm-up waits"
    );
}

#[test]
fn every_module_and_pipeline_is_made_through_the_context_with_a_label() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..6);
    let mut core = Core::new();
    for key in 0..6 {
        core.pipeline.pipelines.request(key, NO_SLOT);
    }
    let mut made = 0;
    for _ in 0..30 {
        core.frame(&mut device, &shaders, &[]);
        made += core.frame.gpu.made;
    }
    gpu::run(&mut core.gpu, &mut core.frame);
    made += core.frame.gpu.made;
    assert_eq!(device.made.len(), 12, "six modules and six pipelines");
    assert_eq!(made, 12, "the context counted each");
    for (kind, label) in &device.made {
        let parts: Vec<&str> = label.split('/').collect();
        assert_eq!(parts.len(), 3, "{kind} labelled {label:?}");
        assert!(parts.iter().all(|part| !part.is_empty()));
        assert!(
            label.starts_with("test/shaders/k"),
            "{kind} labelled {label:?}"
        );
    }
}

#[test]
fn an_unlabelled_key_is_refused_and_fails() {
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys([0]);
    shaders.names.insert(0, String::new());
    let mut core = Core::new();
    let slot = core.pipeline.pipelines.request(0, NO_SLOT);
    core.frame(&mut device, &shaders, &[]);
    assert!(device.made.is_empty(), "nothing made without a label");
    assert_eq!(core.pipeline.pipelines.state(slot), Some(KeyState::Failed));
}

#[test]
fn a_new_device_asks_for_every_key_again() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..4);
    let mut core = Core::new();
    let slots: Vec<u32> = (0..4)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    for _ in 0..40 {
        core.frame(&mut device, &shaders, &slots);
    }
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 4, 0]);

    let mut replaced = Timed::new();
    assert_ne!(replaced.epoch(), device.epoch());
    let frame = core.frame(&mut replaced, &shaders, &slots);
    assert!(
        frame.drawn.iter().all(|id| id.is_null()),
        "no id of the old device is drawn with"
    );
    for _ in 0..40 {
        core.frame(&mut replaced, &shaders, &slots);
    }
    assert_eq!(
        replaced.pipelines, 4,
        "each key asked again on the new device"
    );
    assert_eq!(replaced.shaders, 4);
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 4, 0]);
}

#[test]
fn the_pipeline_budget_caps_the_frame() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..10);
    let mut core = Core::new();
    for key in 0..10 {
        core.pipeline.pipelines.request(key, NO_SLOT);
    }
    core.frame.settings.pipeline_budget = 1;
    core.frame(&mut device, &shaders, &[]);
    assert_eq!(device.pipelines, 1);
}

#[test]
fn the_budget_is_two_one_after_a_slow_frame_and_two_after_thirty_calm_ones() {
    use render_core::pipeline::Pacing;
    let mut pacing = Pacing::default();
    let mut now = 0;
    let mut step = |pacing: &mut Pacing, gap: u64| {
        now += gap;
        pacing.next(now, 0)
    };
    assert_eq!(step(&mut pacing, 0), 2, "the first frame has no gap");
    assert_eq!(step(&mut pacing, 16 * MS), 2);
    assert_eq!(step(&mut pacing, 100 * MS), 2, "100 ms is not over 100 ms");
    assert_eq!(step(&mut pacing, 101 * MS), 1, "a gap over 100 ms");
    for _ in 0..29 {
        assert_eq!(step(&mut pacing, 16 * MS), 1);
    }
    assert_eq!(
        step(&mut pacing, 60 * MS),
        1,
        "a frame of 40 ms or more starts the count again"
    );
    for _ in 0..29 {
        assert_eq!(step(&mut pacing, 39 * MS), 1);
    }
    assert_eq!(
        step(&mut pacing, 39 * MS),
        2,
        "the thirtieth calm frame in a row"
    );
    assert_eq!(step(&mut pacing, 16 * MS), 2);
}

#[test]
fn the_host_budget_is_the_ceiling() {
    use render_core::pipeline::Pacing;
    let mut pacing = Pacing::default();
    assert_eq!(pacing.next(0, 4), 4);
    assert_eq!(pacing.next(16 * MS, 1), 1);
    assert_eq!(
        pacing.next(200 * MS, 4),
        1,
        "a slow page starts one, whatever the host allows"
    );
}

#[test]
fn the_modules_made_since_start_are_counted_on_every_device() {
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys(0..4);
    // 3's text is 2's: one module for the two
    shaders.shared.insert(3, 2);
    let mut core = Core::new();
    assert_eq!(core.pipeline.pipelines.shaders_made(), 0);
    let slots: Vec<u32> = (0..4)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    for _ in 0..40 {
        core.frame(&mut device, &shaders, &slots);
    }
    assert_eq!(device.shaders, 3);
    assert_eq!(core.pipeline.pipelines.shaders_made(), 3);
    // asked again, nothing new is made
    core.pipeline.pipelines.request(1, NO_SLOT);
    core.frame(&mut device, &shaders, &slots);
    assert_eq!(core.pipeline.pipelines.shaders_made(), 3);
    // a replacement device makes its modules again: counted on top
    let mut replaced = Timed::new();
    for _ in 0..40 {
        core.frame(&mut replaced, &shaders, &slots);
    }
    assert_eq!(replaced.shaders, 3);
    assert_eq!(core.pipeline.pipelines.shaders_made(), 6);
}

#[test]
fn a_made_pipeline_answers_the_key_it_was_asked_under() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys([5, 9, 12]);
    let mut core = Core::new();
    let slots: Vec<u32> = [12, 5, 9]
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .to_vec();
    let mut last = Frame::default();
    for _ in 0..40 {
        last = core.frame(&mut device, &shaders, &slots);
    }
    let keys: Vec<Option<u32>> = last
        .drawn
        .iter()
        .map(|&id| core.pipeline.pipelines.key_of(id))
        .collect();
    assert_eq!(keys, [Some(12), Some(5), Some(9)]);
    assert_eq!(core.pipeline.pipelines.key_of(PipelineId::NULL), None);
    assert_eq!(core.pipeline.pipelines.key_of(PipelineId(9_999)), None);
    // on a replacement device the old ids name nothing, the new ones their keys
    let mut replaced = Timed::new();
    for _ in 0..40 {
        last = core.frame(&mut replaced, &shaders, &slots);
    }
    assert_eq!(
        core.pipeline.pipelines.key_of(last.drawn[1]),
        Some(5),
        "the new device's pipeline of key 5"
    );
}

// --- A lost device (task F7) --------------------------------------------------------------------------------------

/// One frame as the core frame runs a pass: `plan`'s stages, the pass's `setup` asking for `keys` (each with the
/// fallback `fallbacks` names for it, if any), then the manager's service, then one draw of each key asked. Returns the
/// frame and the slots asked.
#[test]
fn a_key_that_draws_nothing_is_started_after_every_key_that_waits_though_asked_first_and_every_frame() {
    let mut device = Timed::new();
    let shaders = Shaders::with_keys(0..12);
    let mut core = Core::new();
    // keys 0 and 1 are asked first, and asked for by a dispatch every frame; the picture is whole without them
    let later: Vec<u32> = (0..2)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    for key in 0..2 {
        core.pipeline.pipelines.defer(key, true);
    }
    // seven keys of the picture after them, one of them drawn
    let picture: Vec<u32> = (2..9)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    let asks = [later[0], later[1], picture[6]];
    // two a frame (the budget): the picture's first, the drawn one ahead of the others from the frame after its draw
    core.frame(&mut device, &shaders, &asks);
    assert_eq!(pipelines_made(&device), [2, 3]);
    core.frame(&mut device, &shaders, &asks);
    core.frame(&mut device, &shaders, &asks);
    assert_eq!(pipelines_made(&device), [2, 3, 8, 4, 5, 6]);
    for &slot in &later {
        assert_eq!(core.pipeline.pipelines.state(slot), Some(KeyState::Requested));
    }
    // a key of the picture asked for now is ahead of them too
    let late = core.pipeline.pipelines.request(9, NO_SLOT);
    core.frame(&mut device, &shaders, &asks);
    assert_eq!(pipelines_made(&device), [2, 3, 8, 4, 5, 6, 7, 9]);
    assert_ne!(core.pipeline.pipelines.state(late), Some(KeyState::Requested));
    // no other key waits: theirs is the frame's budget
    core.frame(&mut device, &shaders, &asks);
    assert_eq!(pipelines_made(&device), [2, 3, 8, 4, 5, 6, 7, 9, 0, 1]);

    // said otherwise, a key is started as any key a draw asks for: ahead of the warm-up, and of one that draws
    // nothing though that one was asked first
    let mut device = Timed::new();
    let mut core = Core::new();
    let slots: Vec<u32> = (0..12)
        .map(|key| core.pipeline.pipelines.request(key, NO_SLOT))
        .collect();
    core.pipeline.pipelines.defer(0, true);
    core.pipeline.pipelines.defer(11, true);
    core.pipeline.pipelines.defer(11, false);
    // (a key not asked for: nothing is kept of it)
    core.pipeline.pipelines.defer(400, true);
    core.frame(&mut device, &shaders, &[slots[0], slots[11]]);
    core.frame(&mut device, &shaders, &[slots[0], slots[11]]);
    assert_eq!(pipelines_made(&device), [1, 2, 11, 3]);
    // a key another names as its fallback is a fallback first, whatever was said of it
    let mut device = Timed::new();
    let mut core = Core::new();
    let fallback = core.pipeline.pipelines.request(0, NO_SLOT);
    core.pipeline.pipelines.defer(0, true);
    core.pipeline.pipelines.request(1, NO_SLOT);
    core.pipeline.pipelines.request(2, fallback);
    core.frame(&mut device, &shaders, &[]);
    assert_eq!(pipelines_made(&device), [0, 1]);
}

fn pass_frame(
    core: &mut Core,
    device: &mut Timed,
    source: &Shaders,
    keys: &[u32],
    fallbacks: &[(u32, u32)],
) -> (Frame, Vec<u32>) {
    let gap = FRAME + std::mem::take(&mut device.busy);
    advance(gap);
    gpu::run(&mut core.gpu, &mut core.frame);
    pipeline::run(&mut core.pipeline, &mut core.frame);
    let out = core.frame.pipeline;
    let slots: Vec<u32> = keys
        .iter()
        .map(|&key| {
            let fallback = fallbacks
                .iter()
                .find(|(of, _)| *of == key)
                .map_or(NO_SLOT, |&(_, fallback)| {
                    core.pipeline.pipelines.request(fallback, NO_SLOT)
                });
            core.pipeline.pipelines.request(key, fallback)
        })
        .collect();
    device.poll();
    pipeline::service(
        &mut core.pipeline,
        &mut core.gpu.context,
        &mut core.frame,
        device,
        source,
    )
    .expect("the device is not lost");
    let drawn = slots
        .iter()
        .map(|&slot| core.pipeline.pipelines.resolve(slot))
        .collect();
    (Frame { gap, out, drawn }, slots)
}

/// The keys `device` made pipelines of, by their labels (`test/shaders/k<key>`), in the order made.
fn pipelines_made(device: &Timed) -> Vec<u32> {
    device
        .made
        .iter()
        .filter(|(kind, _)| *kind == "pipeline")
        .map(|(_, label)| label.trim_start_matches("test/shaders/k").parse().unwrap())
        .collect()
}

#[test]
fn a_key_of_a_dead_generation_is_forgotten_on_the_new_device_and_fails_nothing() {
    // Keys 1 to 3 are a pass's of the first device's layouts (generation 1); on the replacement the pass makes new
    // layouts (generation 2) and asks for keys 11 to 13 in their place, and for key 0 (no generation: a present key)
    // again. It can no longer describe 1 to 3 (`dead`): asked again, each would fail and post an error.
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys([0, 1, 2, 3, 11, 12, 13]);
    let mut core = Core::new();
    let old = [0, 1, 2, 3];
    let mut slots = Vec::new();
    for _ in 0..40 {
        slots = pass_frame(&mut core, &mut device, &shaders, &old, &[]).1;
    }
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 4, 0]);

    shaders.dead = vec![1, 2, 3];
    let mut replaced = Timed::new();
    let new = [0, 11, 12, 13];
    let (first, _) = pass_frame(&mut core, &mut replaced, &shaders, &new, &[]);
    assert!(
        first.drawn.iter().all(|id| id.is_null()),
        "no id of the old device is drawn with"
    );
    let mut failed = 0;
    for _ in 0..40 {
        let (frame, _) = pass_frame(&mut core, &mut replaced, &shaders, &new, &[]);
        failed += frame.out.failed;
    }
    for &slot in &slots[1..] {
        assert_eq!(
            core.pipeline.pipelines.state(slot),
            Some(KeyState::Forgotten),
            "a key nothing asked for on the new device"
        );
    }
    let mut made = pipelines_made(&replaced);
    made.sort_unstable();
    assert_eq!(
        made,
        [0, 11, 12, 13],
        "made on the new device: what it asked for, once each"
    );
    assert_eq!(failed, 0, "no key failed");
    assert_eq!(
        core.pipeline.pipelines.stats(),
        &[0, 4, 0],
        "the forgotten keys count as neither pending nor failed"
    );
    // A forgotten key asked for later is made then.
    shaders.dead.clear();
    for _ in 0..40 {
        pass_frame(&mut core, &mut replaced, &shaders, &[0, 11, 12, 13, 2], &[]);
    }
    assert_eq!(
        core.pipeline.pipelines.state(slots[2]),
        Some(KeyState::Ready)
    );
    assert_eq!(
        pipelines_made(&replaced)
            .iter()
            .filter(|&&k| k == 2)
            .count(),
        1
    );
}

#[test]
fn a_key_a_pass_only_draws_with_is_made_again_on_the_new_device_with_its_fallback() {
    // A pass that keeps its slots across frames and draws with them (`resolve`), without asking again, still has its
    // pipeline on the new device: the draw asks for it. Its fallback, asked for nowhere, comes with it.
    let mut device = Timed::new();
    let shaders = Shaders::with_keys([0, 1]);
    let mut core = Core::new();
    let mut slots = Vec::new();
    for _ in 0..40 {
        slots = pass_frame(&mut core, &mut device, &shaders, &[1], &[(1, 0)]).1;
    }
    let fallback = core.pipeline.pipelines.request(0, NO_SLOT);
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 2, 0]);
    let mut replaced = Timed::new();
    let mut last = Frame::default();
    for _ in 0..40 {
        last = core.frame(&mut replaced, &shaders, &slots);
    }
    assert!(!last.drawn[0].is_null());
    assert_eq!(core.pipeline.pipelines.key_of(last.drawn[0]), Some(1));
    assert_eq!(
        core.pipeline.pipelines.state(fallback),
        Some(KeyState::Ready)
    );
    let mut made = pipelines_made(&replaced);
    made.sort_unstable();
    assert_eq!(made, [0, 1]);
}

#[test]
fn the_warm_up_asked_before_a_loss_drains_on_the_new_device_and_a_dead_key_does_not_hold_it() {
    // The host asked for keys 0 to 5 behind its loading screen and does not ask again; the device is lost with some
    // of them made. On the replacement they are all made, the warm-up counts them once each and drains; a pass's key
    // of the dead generation (9) neither holds the drain nor fails.
    let mut device = Timed::new();
    let mut shaders = Shaders::with_keys([0, 1, 2, 3, 4, 5, 9]);
    let mut core = Core::new();
    pipeline::warm_request(
        &mut core.pipeline,
        &[0u32, 1, 2, 3, 4, 5]
            .iter()
            .flat_map(|key| key.to_le_bytes())
            .collect::<Vec<u8>>(),
    );
    for _ in 0..4 {
        pass_frame(&mut core, &mut device, &shaders, &[9], &[]);
    }
    let midway = pipeline::warm_progress(&core.pipeline);
    assert_eq!(midway.asked, 6);
    assert!(!midway.drained, "lost in the middle of the warm-up");

    shaders.dead = vec![9];
    let mut replaced = Timed::new();
    let mut failed = 0;
    let mut frames = 0;
    while !pipeline::warm_progress(&core.pipeline).drained {
        let (frame, _) = pass_frame(&mut core, &mut replaced, &shaders, &[], &[]);
        failed += frame.out.failed;
        frames += 1;
        assert!(frames < 200, "the warm-up drains on the new device");
    }
    let done = pipeline::warm_progress(&core.pipeline);
    assert_eq!((done.asked, done.ready, done.failed), (6, 6, 0));
    assert_eq!(failed, 0);
    let mut made = pipelines_made(&replaced);
    made.sort_unstable();
    assert_eq!(made, [0, 1, 2, 3, 4, 5]);
}

#[test]
fn two_losses_in_a_row_make_each_key_once_on_the_last_device() {
    let mut first = Timed::new();
    let shaders = Shaders::with_keys([0, 1, 2, 3]);
    let mut core = Core::new();
    for _ in 0..40 {
        pass_frame(&mut core, &mut first, &shaders, &[0, 1, 2], &[]);
    }
    // The second device is lost after one frame (its keys started, none ready), the third keeps going.
    let mut second = Timed::new();
    let (on_second, _) = pass_frame(&mut core, &mut second, &shaders, &[0, 3], &[]);
    assert!(on_second.drawn.iter().all(|id| id.is_null()));
    let mut third = Timed::new();
    let mut last = Frame::default();
    let mut slots = Vec::new();
    for _ in 0..40 {
        (last, slots) = pass_frame(&mut core, &mut third, &shaders, &[0, 3], &[]);
    }
    assert!(last.drawn.iter().all(|id| !id.is_null()));
    let mut made = pipelines_made(&third);
    made.sort_unstable();
    assert_eq!(
        made,
        [0, 3],
        "each key the third device was asked for, once; 1 and 2 forgotten"
    );
    assert_eq!(
        core.pipeline.pipelines.state(slots[1]),
        Some(KeyState::Ready)
    );
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 2, 0]);
}

/// [`pass_frame`] for a pass that asks each key on the epoch of the device its description's objects are of
/// (`request_on`; 0: `request`), then draws with each.
fn pass_frame_on(
    core: &mut Core,
    device: &mut Timed,
    source: &Shaders,
    keys: &[(u32, u32)],
) -> (Frame, Vec<u32>) {
    let gap = FRAME + std::mem::take(&mut device.busy);
    advance(gap);
    gpu::run(&mut core.gpu, &mut core.frame);
    pipeline::run(&mut core.pipeline, &mut core.frame);
    let out = core.frame.pipeline;
    let pipelines = &mut core.pipeline.pipelines;
    let slots: Vec<u32> = keys
        .iter()
        .map(|&(key, epoch)| match epoch {
            0 => pipelines.request(key, NO_SLOT),
            epoch => pipelines.request_on(key, NO_SLOT, epoch),
        })
        .collect();
    device.poll();
    pipeline::service(
        &mut core.pipeline,
        &mut core.gpu.context,
        &mut core.frame,
        device,
        source,
    )
    .expect("the device is not lost");
    let drawn = slots
        .iter()
        .map(|&slot| core.pipeline.pipelines.resolve(slot))
        .collect();
    (Frame { gap, out, drawn }, slots)
}

#[test]
fn a_key_asked_on_the_device_before_is_never_described_on_the_new_one() {
    // A pass that makes its layouts in `execute` (after the service) asks, in the first frame on the replacement, for
    // its keys of the old layouts (1, and 2, which the warm-up asked for too) on the old device's epoch; key 0 names
    // no layout of its own. Neither 1 nor 2 is described on the new device, even when a draw asks for it; nothing
    // fails; the warm-up drains; the pass's new keys (11, 12), asked on the new epoch from the next frame, are made.
    let mut first = Timed::new();
    let shaders = Shaders::with_keys([0, 1, 2, 11, 12]);
    let mut core = Core::new();
    pipeline::warm_request(&mut core.pipeline, &2u32.to_le_bytes());
    let old = [(0, 0), (1, first.epoch()), (2, first.epoch())];
    let mut slots = Vec::new();
    for _ in 0..40 {
        slots = pass_frame_on(&mut core, &mut first, &shaders, &old).1;
    }
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 3, 0]);
    assert!(pipeline::warm_progress(&core.pipeline).drained);

    let mut second = Timed::new();
    let (on_attach, _) = pass_frame_on(&mut core, &mut second, &shaders, &old);
    assert!(on_attach.drawn.iter().all(|id| id.is_null()));
    for &slot in &slots[1..] {
        assert_eq!(
            core.pipeline.pipelines.state(slot),
            Some(KeyState::Forgotten),
            "asked this frame, drawn with, but of the device before"
        );
    }
    let new = [(0, 0), (11, second.epoch()), (12, second.epoch())];
    let mut failed = 0;
    let mut last = Frame::default();
    for _ in 0..40 {
        let (frame, _) = pass_frame_on(&mut core, &mut second, &shaders, &new);
        failed += frame.out.failed;
        last = frame;
    }
    assert!(last.drawn.iter().all(|id| !id.is_null()));
    let mut made = pipelines_made(&second);
    made.sort_unstable();
    assert_eq!(made, [0, 11, 12], "1 and 2 never described here");
    assert_eq!(failed, 0);
    assert_eq!(core.pipeline.pipelines.stats(), &[0, 3, 0]);
    let warm = pipeline::warm_progress(&core.pipeline);
    assert_eq!((warm.asked, warm.ready, warm.failed), (1, 0, 0));
    assert!(
        warm.drained,
        "a key that will not be made here holds no drain"
    );

    // asked again on this device's epoch (its pass made it new objects), the same key is made
    let again = [(1, second.epoch())];
    for _ in 0..40 {
        pass_frame_on(&mut core, &mut second, &shaders, &again);
    }
    assert_eq!(
        core.pipeline.pipelines.state(slots[1]),
        Some(KeyState::Ready)
    );
}
