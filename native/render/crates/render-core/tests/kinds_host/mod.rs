//! The pilot of CM3's seam S0c (`passes/kinds`): three kinds no engine file knows, each registered the way the
//! engine's own are (a table of kinds, `kinds![Mine; BuiltIn]`, drawn by `frame::execute_frame_with`: the function
//! the engine's `execute_frame` calls with its own table), and the scene they are drawn in.
//!
//! - [`Blocks`] (as D14's skinned stream will): claims one batch's ranges in a view and draws
//!   them from **a second mesh's buffers**, with **another stream mask** (a stream of its own in vertex buffer 1,
//!   which a kernel of its own writes before the shadow maps) and **its own vertex chunk**.
//! - [`Culled`] (as F25's instance cull and depth pyramid will): claims one batch's ranges and draws them
//!   **indirect**, with a stated triangle count, with **instances from a buffer a compute pass wrote this frame**;
//!   its passes sit **before the geometry pass** (the cull) **and after it** (a pass that reads the depth).
//! - [`Extra`]: **adds casters** to every shadow row (cascade, spot map, point face), from a buffer its kernel
//!   writes before the shadow maps, with its own caster chunk.
//! - [`Own`]: draws from **buffers of its own** (no mesh), not indexed and indexed, direct and indirect, with a
//!   stream, in the views and in every shadow row (its casters fade: their worlds and fades are its own).
//! - [`Greedy`]: declares many passes after the shadow maps, and tells the frame ahead or does not (the shadow
//!   passes' share of the graph's room).
//!
//! The scene, on `gbuffer_host`'s World-less host: one camera on a present surface, a cascaded sun (two cascades), a shadowed spot light
//! and a shadowed point light, a still 400 m floor, a per-object caster, and the *special* batch (two drawables of
//! the cube) the kinds claim. A second cube mesh in another layout is in no batch: the kinds draw from it.

#![allow(dead_code)]

use crate::gbuffer_host::{self, common, Host, ViewRow, Watched, FAR};
use render_abi::tables::{
    batch_flags, caster_key, frame_flags, light_flags, light_kind, material_flags,
    material_surface, mesh_streams, mesh_vertex_layout, pass_kind, shadow_filter, shadow_quality,
    view_flags,
};
use render_abi::{
    drawable_flags, Batch, Drawable, Instance, Light, Material, Pass as PassRow, View,
};
use render_core::gpu::{Label, PooledBuffer};
use render_core::graph::{names, BufferDecl, PassWork};
use render_core::passes::kinds::{
    Buffer, BufferSlot, Call, CasterPlan, DrawRecord, Hook, Hooks, Instances, Kind, Kinds, Range,
    Run, Setup, StreamLayout, ViewPlan,
};
use render_core::passes::{self, CoreFrame};
use render_core::pipeline::keys::{self, Pass};
use render_core::pipeline::{Pipelines, NO_SLOT};
use render_core::{frame, FrameSettings, Status};
use render_device::{
    ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device, ShaderId, VertexAttribute,
    VertexFormat,
};
use render_shader::geometry::GeometryVariant;

const DRAWABLE: u32 = 1;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const LIGHTS: u32 = 14;
/// The one dirty group of the light table.
const ALL: u8 = 1;

/// The render passes asserted on.
pub const GEOMETRY: &str = gbuffer_host::PASS_LABEL;
pub const COLOUR: &str = "colour/draw/scene";
pub const CASCADE: &str = "shadows/casters/cascades";
pub const SPOT: &str = "localShadows/casters/spot";
pub const POINT: &str = "localShadows/casters/point";

/// A cube's indices and triangles.
pub const CUBE_INDICES: u32 = 36;
pub const CUBE_TRIANGLES: u32 = 12;

// --- The kinds' own kernels ---------------------------------------------------------------------------------------

/// A kind's kernel: one compute pipeline, the key `1` of the kind's own range, asked for in `setup` and dispatched in
/// `execute`.
#[derive(Debug)]
pub struct Kernel {
    slot: u32,
}

impl Default for Kernel {
    fn default() -> Self {
        Kernel { slot: NO_SLOT }
    }
}

impl Kernel {
    /// The kernel's key in range `range`.
    pub fn key(range: u8) -> u32 {
        keys::key_in(range, 1).expect("a key")
    }

    pub fn ask(&mut self, range: u8, pipelines: &mut Pipelines) {
        self.slot = pipelines.request(Self::key(range), NO_SLOT);
    }

    /// One compute pass labelled `label` that dispatches the kernel once, in an encoder of its own; nothing until the
    /// pipeline is ready.
    pub fn dispatch<D: Device>(&self, frame: &mut CoreFrame<'_, D>, label: &'static str) -> Status {
        let pipeline = frame.pipelines.resolve_compute(self.slot);
        if pipeline.is_null() {
            return Status::Ok;
        }
        let Ok(encoder) = frame.device.encoder_begin(label) else {
            return Status::Device;
        };
        let recorded = passes::compute_pass(
            frame.device,
            &mut frame.drawn,
            encoder,
            &ComputePassDesc {
                label,
                timestamp: None,
            },
            &[
                ComputeCommand::SetPipeline(pipeline),
                ComputeCommand::Dispatch { x: 1, y: 1, z: 1 },
            ],
            &[],
        );
        let sent = frame.device.submit(encoder);
        if recorded.is_ok() && sent.is_ok() {
            Status::Ok
        } else {
            Status::Device
        }
    }

    pub fn text(text: &mut String, name: &str) -> bool {
        text.push_str("// ");
        text.push_str(name);
        text.push_str("\n@compute @workgroup_size(64) fn kernel() {}\n");
        true
    }

    pub fn describe<R>(
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        Some(make(&ComputePipelineDesc {
            label: "ignored",
            shader,
            entry: "kernel",
            layouts: &[],
        }))
    }
}

/// The pipeline methods of a kind whose one pipeline is its [`Kernel`].
macro_rules! kernel_pipelines {
    () => {
        fn pipeline_module_text(&self, _key: u32, text: &mut String) -> bool {
            Kernel::text(text, Self::NAME)
        }
        fn pipeline_label(&self, _key: u32) -> Label<'_> {
            Label::new(Self::NAME, "kernel", "none")
        }
        fn pipeline_is_compute(&self, _key: u32) -> bool {
            true
        }
        fn pipeline_describe_compute<R>(
            &self,
            _key: u32,
            shader: ShaderId,
            make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
        ) -> Option<R> {
            Kernel::describe(shader, make)
        }
    };
}

// --- (a) Blocks: another mesh's buffers, another stream mask, its own vertex chunk ---------------------------------

/// The stream [`Blocks`] reads in vertex buffer 1: an offset and a weight a vertex, 16 bytes.
pub const BLOCKS_STREAM: &str = "blocks.stream";
pub const BLOCKS_STREAM_STRIDE: u32 = 16;
/// Its kernel's graph pass, and the device pass's label.
pub const BLOCKS_SKIN_PASS: &str = "blocksSkin";
pub const BLOCKS_SKIN: &str = "blocksSkin/kernel/stream";
/// The stream mask of its draws.
pub const BLOCKS_STREAMS: u16 = mesh_streams::JOINTS;

const BLOCKS_INPUTS: &str = "    @location(8) kind_offset: vec3f,
    @location(9) kind_weight: f32,
";

const BLOCKS_VERTEX: &str = "// The blocks' vertex stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.previous = (*in).position + (*in).kind_offset * 0.5;
    kind.position = (*in).position + (*in).kind_offset * (*in).kind_weight;
    return kind;
}
";

/// What the test tells a kind of the scene: rows and handles of the tables.
#[derive(Clone, Copy, Debug, Default)]
pub struct Made {
    /// The special batch's row, and its material's row and handle.
    pub batch: u32,
    pub material: u32,
    pub material_handle: u32,
    /// The cube every batch draws: its mesh row, handle and `mesh_vertex_layout`.
    pub first: (u32, u32, u16),
    /// The second cube, in no batch.
    pub second: (u32, u32, u16),
    /// The per-object caster, which a test moves so the shadow maps are drawn again.
    pub mover: u32,
}

#[derive(Debug, Default)]
pub struct Blocks {
    pub made: Made,
    pub kernel: Kernel,
    /// Runs performed (`execute` calls).
    pub runs: u32,
}

impl Kind for Blocks {
    const NAME: &'static str = "blocks";
    const KEY: u8 = 40;
    const KEYS: Option<u8> = Some(keys::FIRST_FREE_ID);

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        usize::from(before == Pass::Shadows)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Shadows {
            return;
        }
        // the skin kernel, before the shadow maps: writes the stream the scene passes read as a vertex buffer
        setup
            .graph
            .add_pass(BLOCKS_SKIN_PASS)
            .work(PassWork::Compute)
            .create_buffer(
                BLOCKS_STREAM,
                BufferDecl::array(u64::from(BLOCKS_STREAM_STRIDE), 24),
            )
            .storage_write(BLOCKS_STREAM);
        self.kernel
            .ask(Self::KEYS.expect("a range"), setup.pipelines);
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.runs += 1;
        self.kernel.dispatch(frame, BLOCKS_SKIN)
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (first, count, _) = plan.pack_range(range.first, range.count, 0);
        if count != 0 {
            let stream = plan.buffer(Buffer::Graph(BLOCKS_STREAM));
            let (row, handle, layout) = self.made.second;
            plan.push(
                DrawRecord::mesh(Self::KEY, row, handle)
                    .with_vertices(layout, BLOCKS_STREAMS, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_stream(stream)
                    .with_instances(Instances::Packed { first, count })
                    .with_surface(self.made.material, variant_of(layout), 0),
            );
        }
        true
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, BLOCKS_INPUTS)
            .with(Hook::Vertex, BLOCKS_VERTEX)
    }

    fn stream_layout(&self, streams: u16) -> StreamLayout {
        if streams & BLOCKS_STREAMS == 0 {
            return StreamLayout::NONE;
        }
        let mut layout = StreamLayout::NONE;
        layout.stride = BLOCKS_STREAM_STRIDE;
        layout.attributes[0] = VertexAttribute {
            location: 8,
            format: VertexFormat::Float32x3,
            offset: 0,
        };
        layout.attributes[1] = VertexAttribute {
            location: 9,
            format: VertexFormat::Float32,
            offset: 12,
        };
        layout.count = 2;
        layout
    }

    kernel_pipelines!();
}

/// The geometry template's variant bits of a mesh in `layout`.
pub fn variant_of(layout: u16) -> u16 {
    let mut variant = 0;
    if mesh_vertex_layout::has_normal(layout) {
        variant |= GeometryVariant::NORMAL;
    }
    if mesh_vertex_layout::has_uv(layout) {
        variant |= GeometryVariant::UV;
    }
    variant
}

// --- (b) Culled: instances a compute pass wrote, an indirect draw, passes before and after the geometry pass -------

pub const CULLED_INSTANCES: &str = "culled.instances";
pub const CULLED_ARGS: &str = "culled.args";
/// Its two graph passes, and their device passes' labels.
pub const CULLED_CULL_PASS: &str = "culledCull";
pub const CULLED_PYRAMID_PASS: &str = "culledPyramid";
pub const CULLED_CULL: &str = "culledCull/kernel/instances";
pub const CULLED_PYRAMID: &str = "culledPyramid/kernel/depth";
/// The instance records the cull's buffer has room for (160 bytes each, the scene's instance record).
pub const CULLED_ROOM: u64 = 8;

#[derive(Debug, Default)]
pub struct Culled {
    pub made: Made,
    pub kernel: Kernel,
    /// Runs performed: the kind's first of a frame, and its later ones.
    pub first_runs: u32,
    pub later_runs: u32,
    /// Passes performed, over every run.
    pub passes: u32,
    /// The triangles its draws stated, summed over the views planned.
    pub stated: u32,
}

impl Kind for Culled {
    const NAME: &'static str = "culled";
    const KEY: u8 = 41;
    const KEYS: Option<u8> = Some(keys::FIRST_FREE_ID + 1);

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        usize::from(before == Pass::Gbuffer || before == Pass::Colour)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        match before {
            // before the geometry pass: the cull writes the instances and the indirect arguments it draws with
            Pass::Gbuffer => {
                setup
                    .graph
                    .add_pass(CULLED_CULL_PASS)
                    .work(PassWork::Compute)
                    .create_buffer(CULLED_INSTANCES, BufferDecl::array(160, CULLED_ROOM))
                    .create_buffer(CULLED_ARGS, BufferDecl::new(20))
                    .storage_write(CULLED_INSTANCES)
                    .storage_write(CULLED_ARGS);
                self.kernel
                    .ask(Self::KEYS.expect("a range"), setup.pipelines);
            }
            // after it: reads the depth it drew (a pyramid's first step)
            Pass::Colour => {
                setup
                    .graph
                    .add_pass(CULLED_PYRAMID_PASS)
                    .work(PassWork::Compute)
                    .sample(names::DEPTH);
            }
            _ => {}
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.first {
            self.first_runs += 1;
        } else {
            self.later_runs += 1;
        }
        for &pass in run.passes {
            self.passes += 1;
            let Some(name) = frame.graph.targets(pass).map(|targets| targets.name) else {
                continue;
            };
            let label = if name == CULLED_CULL_PASS {
                CULLED_CULL
            } else {
                CULLED_PYRAMID
            };
            let status = self.kernel.dispatch(frame, label);
            if status != Status::Ok {
                return status;
            }
        }
        Status::Ok
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let instances = plan.buffer(Buffer::Graph(CULLED_INSTANCES));
        let args = plan.buffer(Buffer::Graph(CULLED_ARGS));
        let (row, handle, layout) = self.made.first;
        // the triangles before the cull: every instance of the range
        let triangles = CUBE_TRIANGLES * range.count;
        if plan.push(
            DrawRecord::mesh(Self::KEY, row, handle)
                .with_vertices(layout, 0, true)
                .with_indices(0, CUBE_INDICES)
                .with_instances(Instances::Buffers {
                    buffers: [instances, BufferSlot::NONE],
                    first: 0,
                    count: range.count,
                })
                .with_call(Call::Indirect {
                    buffer: args,
                    offset: 0,
                    triangles,
                })
                .with_surface(self.made.material, variant_of(layout), 0),
        ) {
            self.stated += triangles;
        }
        true
    }

    kernel_pipelines!();
}

// --- (c) Extra: casters added to every shadow row ------------------------------------------------------------------

pub const EXTRA_WORLDS: &str = "extra.worlds";
/// Its kernel's graph pass, and the device pass's label.
pub const EXTRA_KERNEL_PASS: &str = "extraWorlds";
pub const EXTRA_KERNEL: &str = "extraWorlds/kernel/worlds";
/// The casters it adds to a row: instances of the second cube.
pub const EXTRA_INSTANCES: u32 = 2;

const EXTRA_CASTER: &str = "// The extra casters' vertex stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position * 1.25;
    return kind;
}
";

#[derive(Debug, Default)]
pub struct Extra {
    pub made: Made,
    pub kernel: Kernel,
    /// Shadow rows it added its casters to.
    pub rows: u32,
}

impl Kind for Extra {
    const NAME: &'static str = "extra";
    const KEY: u8 = 42;
    const KEYS: Option<u8> = Some(keys::FIRST_FREE_ID + 2);

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        usize::from(before == Pass::Shadows)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Shadows {
            return;
        }
        setup
            .graph
            .add_pass(EXTRA_KERNEL_PASS)
            .work(PassWork::Compute)
            .create_buffer(
                EXTRA_WORLDS,
                BufferDecl::array(64, u64::from(EXTRA_INSTANCES)),
            )
            .storage_write(EXTRA_WORLDS);
        self.kernel
            .ask(Self::KEYS.expect("a range"), setup.pipelines);
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.kernel.dispatch(frame, EXTRA_KERNEL)
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let worlds = plan.buffer(Buffer::Graph(EXTRA_WORLDS));
        let (row, handle, layout) = self.made.second;
        let mut variant = 0u32;
        if mesh_vertex_layout::has_normal(layout) {
            variant |= caster_key::NORMAL;
        }
        if mesh_vertex_layout::has_uv(layout) {
            variant |= caster_key::UV;
        }
        if plan.push(
            DrawRecord::mesh(Self::KEY, row, handle)
                .with_vertices(layout, 0, true)
                .with_indices(0, CUBE_INDICES)
                .with_instances(Instances::Buffers {
                    buffers: [worlds, BufferSlot::NONE],
                    first: 0,
                    count: EXTRA_INSTANCES,
                })
                .with_surface(0, variant as u16, 0),
        ) {
            self.rows += 1;
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE.with(Hook::CasterVertex, EXTRA_CASTER)
    }

    kernel_pipelines!();
}

// --- (d) Own: buffers of its own, not indexed and indexed, direct and indirect, in views and in shadow rows --------

/// The buffers [`Own`] draws from, taken from the GPU context's pool by the test: its vertices (positions alone, 12
/// bytes each), its 16-bit indices, its stream (a float a vertex, vertex buffer 1), a view's instance record, a
/// caster's world matrix and fade, and its indirect arguments.
#[derive(Clone, Copy, Debug)]
pub struct OwnBuffers {
    pub vertices: PooledBuffer,
    pub indices: PooledBuffer,
    pub stream: PooledBuffer,
    pub instances: PooledBuffer,
    pub worlds: PooledBuffer,
    pub fades: PooledBuffer,
    pub args: PooledBuffer,
}

/// The stream mask of [`Own`]'s draws, and its stream's stride.
pub const OWN_STREAMS: u16 = mesh_streams::MORPHS;
pub const OWN_STREAM_STRIDE: u32 = 4;
/// Its view draws: three vertices direct, and an indirect draw whose arguments are at this byte and which states
/// one triangle.
pub const OWN_VIEW_ARGS: u32 = 20;
/// Its casters: six indices direct, and an indirect indexed draw (arguments at byte 0) that states two triangles.
pub const OWN_CASTER_INDICES: u32 = 6;
/// The first vertex of the direct caster's mesh in its vertex buffer.
pub const OWN_BASE_VERTEX: i32 = 2;

const OWN_INPUTS: &str = "    @location(8) kind_lift: f32,
";

const OWN_VERTEX: &str = "// The own-buffer kind's vertex stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + vec3f(0.0, (*in).kind_lift, 0.0);
    return kind;
}
";

const OWN_CASTER: &str = "// The own-buffer kind's caster stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + vec3f(0.0, (*in).kind_lift, 0.0);
    return kind;
}
";

#[derive(Debug)]
pub struct Own {
    pub buffers: OwnBuffers,
    /// The triangles its indirect draws stated: in the views planned, and in the shadow rows.
    pub stated_views: u32,
    pub stated_rows: u32,
    /// Shadow rows it added its casters to.
    pub rows: u32,
}

impl Own {
    /// Takes the kind's buffers from the context's pool on `device`.
    pub fn new(scene: &mut Scene) -> Own {
        use render_device::buffer_usage::{INDEX, INDIRECT, STORAGE, VERTEX};
        let mut take = |asset: &'static str, size: u64, usage: u32| {
            scene
                .host
                .core
                .gpu
                .context
                .buffer(&mut scene.device, Label::new("own", "buffer", asset), size, usage)
                .expect("a buffer")
        };
        Own {
            buffers: OwnBuffers {
                vertices: take("vertices", 8 * 12, VERTEX),
                indices: take("indices", 6 * 2, INDEX),
                stream: take("stream", 8 * u64::from(OWN_STREAM_STRIDE), VERTEX),
                instances: take("instances", 160, STORAGE),
                worlds: take("worlds", 64, STORAGE),
                fades: take("fades", 16, STORAGE),
                args: take("args", 64, INDIRECT),
            },
            stated_views: 0,
            stated_rows: 0,
            rows: 0,
        }
    }
}

impl Kind for Own {
    const NAME: &'static str = "own";
    const KEY: u8 = 43;

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        let b = self.buffers;
        let vertices = plan.buffer(Buffer::Pooled(b.vertices));
        let stream = plan.buffer(Buffer::Pooled(b.stream));
        let instances = plan.buffer(Buffer::Pooled(b.instances));
        let args = plan.buffer(Buffer::Pooled(b.args));
        // not indexed, of the default material, one instance of its own
        let record = DrawRecord::own(Self::KEY, vertices, BufferSlot::NONE)
            .with_vertices(mesh_vertex_layout::POSITION, OWN_STREAMS, false)
            .with_stream(stream)
            .with_instances(Instances::Buffers {
                buffers: [instances, BufferSlot::NONE],
                first: 0,
                count: 1,
            });
        // direct: vertices 3 to 5
        plan.push(record.with_indices(3, 3));
        // indirect
        if plan.push(record.with_call(Call::Indirect {
            buffer: args,
            offset: OWN_VIEW_ARGS,
            triangles: 1,
        })) {
            self.stated_views += 1;
        }
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let b = self.buffers;
        let vertices = plan.buffer(Buffer::Pooled(b.vertices));
        let indices = plan.buffer(Buffer::Pooled(b.indices));
        let stream = plan.buffer(Buffer::Pooled(b.stream));
        let worlds = plan.buffer(Buffer::Pooled(b.worlds));
        let fades = plan.buffer(Buffer::Pooled(b.fades));
        let args = plan.buffer(Buffer::Pooled(b.args));
        // indexed (16-bit), fading: its worlds and its fades are its own
        let record = DrawRecord::own(Self::KEY, vertices, indices)
            .with_vertices(mesh_vertex_layout::POSITION, OWN_STREAMS, false)
            .with_stream(stream)
            .with_instances(Instances::Buffers {
                buffers: [worlds, fades],
                first: 0,
                count: 1,
            })
            .with_surface(0, caster_key::FADE as u16, 0);
        let direct = plan.push(
            record
                .with_indices(0, OWN_CASTER_INDICES)
                .with_base_vertex(OWN_BASE_VERTEX),
        );
        let indirect = plan.push(record.with_call(Call::Indirect {
            buffer: args,
            offset: 0,
            triangles: 2,
        }));
        if direct && indirect {
            self.rows += 1;
            self.stated_rows += 2;
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, OWN_INPUTS)
            .with(Hook::Vertex, OWN_VERTEX)
            .with(Hook::CasterVertex, OWN_CASTER)
    }

    fn stream_layout(&self, streams: u16) -> StreamLayout {
        if streams & OWN_STREAMS == 0 {
            return StreamLayout::NONE;
        }
        let mut layout = StreamLayout::NONE;
        layout.stride = OWN_STREAM_STRIDE;
        layout.attributes[0] = VertexAttribute {
            location: 8,
            format: VertexFormat::Float32,
            offset: 0,
        };
        layout.count = 1;
        layout
    }
}

// --- Greedy: many passes of its own, told ahead or not ------------------------------------------------------------

pub const GREEDY_PASS: &str = "greedy";

/// Declares `count` passes before the colour pass (each a root that draws nothing), and says so ahead
/// (`Kind::passes_wanted`) only when `tells`.
#[derive(Debug, Default)]
pub struct Greedy {
    pub count: usize,
    pub tells: bool,
    /// Passes performed, over every run.
    pub performed: usize,
}

impl Kind for Greedy {
    const NAME: &'static str = "greedy";

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        if self.tells && before == Pass::Colour {
            self.count
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before == Pass::Colour {
            for _ in 0..self.count {
                setup.graph.add_pass(GREEDY_PASS).work(PassWork::Compute);
            }
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, _frame: &mut CoreFrame<'_, D>) -> Status {
        self.performed += run.passes.len();
        Status::Ok
    }
}

// --- The scene -----------------------------------------------------------------------------------------------------

/// A cube `size` metres wide at `at`.
pub fn cube_at(at: [f32; 3], size: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = size;
    m[5] = size;
    m[10] = size;
    m[15] = 1.0;
    m[12] = at[0];
    m[13] = at[1];
    m[14] = at[2];
    m
}

/// Babylon's view matrix of a camera at `(0, 2, -10)` looking along +Z.
fn camera_view() -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
    ]
}

fn camera_projection() -> [f32; 16] {
    let sy = 1.0 / 30f32.to_radians().tan();
    let mut p = [0.0; 16];
    p[0] = sy / (16.0 / 9.0);
    p[5] = sy;
    p
}

pub struct Scene {
    /// (on the heap: a test's thread has a small stack)
    pub host: Box<Host>,
    pub device: Watched,
    pub made: Made,
    /// The present surface the frames finish on.
    surface: u32,
    number: u32,
}

impl Scene {
    /// The scene, its first frame begun and everything of it written; the frame is ended by [`Scene::end`].
    pub fn new() -> Scene {
        let mut host = Box::new(Host::new());
        host.capacities.passes = 48;
        host.capacities.cascades = 32;
        host.capacities.lights = 8;
        host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
        let mut device = Watched::new();
        let surface =
            passes::present_surface_attach(&mut host.core.passes, &mut device, Box::new(()));
        assert_ne!(surface, 0);
        let configured = passes::present_surface_configure(
            &mut host.core.passes,
            &mut host.core.graph,
            Some(&mut device),
            surface,
            640,
            360,
        );
        assert_eq!(configured, Status::Ok);
        frame::device_attached(&mut host.core, device.epoch());
        let mut scene = Scene {
            host,
            device,
            made: Made::default(),
            surface,
            number: 0,
        };
        scene.begin();
        scene.build();
        scene
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T, group: u8) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            table,
            column,
            row,
            value,
            group,
            log_rows,
        );
    }

    /// `frame_begin` (a core frame with the tier's shadows: two cascades of one cascaded light on 1,024 maps), then
    /// the camera's view row and geometry pass row.
    pub fn begin(&mut self) {
        self.number += 1;
        let cameras = self.host.views.len() as u16;
        let settings = FrameSettings {
            frame: self.number,
            flags: self.host.settings.flags | frame_flags::CORE_FRAME,
            view_count: cameras,
            pass_count: cameras,
            cascade_count: 0,
            settle_frames: 2,
            shadow_quality: shadow_quality::HIGH,
            shadow_map_log2: 10,
            shadow_cascades: 2,
            cascaded_lights: 1,
            cascade_lambda: 0.8,
            shadow_distance: 50.0,
            frame_record_bytes: self.host.records.len() as u32,
            ..self.host.settings
        };
        let Host { core, capacities, records, .. } = &mut *self.host;
        assert_eq!(
            frame::frame_begin_records(core, capacities, &settings, records),
            Status::Ok
        );
        let identity = gbuffer_host::at_x(0.0);
        for (row, camera) in self.host.views.clone().into_iter().enumerate() {
            let flags = if row == 0 { view_flags::MAIN } else { 0 };
            self.put(VIEWS, View::kind.index(), row, 0u8);
            self.put(VIEWS, View::flags.index(), row, flags);
            self.put(VIEWS, View::rect.index(), row, camera.rect);
            self.put(VIEWS, View::view_projection.index(), row, identity);
            self.put(VIEWS, View::prev_view_projection.index(), row, identity);
            self.put(VIEWS, View::view_matrix.index(), row, camera_view());
            self.put(VIEWS, View::projection.index(), row, camera_projection());
            self.put(VIEWS, View::planes.index(), row, camera.planes);
            self.put(VIEWS, View::geometry_targets.index(), row, camera.targets);
            self.put(VIEWS, View::near.index(), row, 0.1f32);
            self.put(VIEWS, View::far.index(), row, FAR);
            self.put(PASSES, PassRow::kind.index(), row, pass_kind::GEOMETRY);
            self.put(PASSES, PassRow::which.index(), row, 0u8);
            self.put(PASSES, PassRow::flags.index(), row, 0u16);
            self.put(PASSES, PassRow::view.index(), row, row as u16);
            self.put(PASSES, PassRow::layer_mask_lo.index(), row, u16::MAX);
            self.put(PASSES, PassRow::layer_mask_hi.index(), row, u16::MAX);
        }
    }

    /// Plans and executes the frame begun with the table of kinds `kinds`: `frame::execute_frame_with`, which the
    /// engine's `execute_frame` calls with its own table.
    pub fn end<K: Kinds>(&mut self, kinds: &mut K) {
        self.host.plan();
        let status = self.execute(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.host.core.graph.error());
    }

    /// The present surface the frames finish on: for a test that draws a frame with the core's own table
    /// (`frame::execute_frame`).
    pub fn surface(&self) -> u32 {
        self.surface
    }

    /// `frame::execute_frame_with` of the frame planned, with the table of kinds `kinds`.
    pub fn execute<K: Kinds>(&mut self, kinds: &mut K) -> Status {
        frame::execute_frame_with(&mut self.host.core, kinds, &mut self.device, self.surface)
    }

    /// Begins a frame in which the per-object caster moves (so every shadow map it touches is drawn again), and plans
    /// it.
    pub fn begin_moved(&mut self) {
        self.begin();
        let x = 0.01 * self.number as f32;
        let group = common::group("TRANSFORM");
        let row = common::row(self.made.mover);
        self.write(
            DRAWABLE,
            Drawable::world.index(),
            row,
            cube_at([x, 0.0, 0.0], 1.0),
            group,
        );
        self.host.plan();
    }

    /// A whole frame in which the per-object caster moves.
    pub fn frame<K: Kinds>(&mut self, kinds: &mut K) {
        self.begin_moved();
        let status = self.execute(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.host.core.graph.error());
    }

    /// The device is lost and the host attaches its replacement (`device_attach_web`): a new device with the present
    /// surface attached and configured again. The meshes are not committed to it again (the host's part of a
    /// restore), so the frames after make their layouts and their pipelines and draw no mesh. Call between frames.
    pub fn restore(&mut self) {
        self.restore_on(render_null::DEFAULT_CAPS);
    }

    /// [`Scene::restore`] on a device that can do what `caps` says.
    pub fn restore_on(&mut self, caps: render_device::Caps) {
        self.device = Watched {
            inner: render_null::NullDevice::with_caps(caps),
            ..Watched::new()
        };
        self.surface = passes::present_surface_attach(
            &mut self.host.core.passes,
            &mut self.device,
            Box::new(()),
        );
        assert_ne!(self.surface, 0);
        let configured = passes::present_surface_configure(
            &mut self.host.core.passes,
            &mut self.host.core.graph,
            Some(&mut self.device),
            self.surface,
            640,
            360,
        );
        assert_eq!(configured, Status::Ok);
        frame::device_attached(&mut self.host.core, self.device.epoch());
    }

    /// After [`Scene::restore`]: the scene's two cubes committed to the new device, as a host commits its meshes
    /// again, so the frames after draw them.
    pub fn commit_meshes(&mut self) {
        for (_, mesh, layout) in [self.made.first, self.made.second] {
            self.host.cube_commit(&mut self.device, mesh, layout, 0);
        }
    }

    fn light(&mut self, kind: u8, flags: u16) -> usize {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let row = common::row(handle);
        self.write(LIGHTS, Light::flags.index(), row, flags, ALL);
        self.write(LIGHTS, Light::kind.index(), row, kind, ALL);
        self.write(LIGHTS, Light::color.index(), row, [1.0f32, 1.0, 1.0], ALL);
        self.write(LIGHTS, Light::intensity.index(), row, 1.0f32, ALL);
        self.write(LIGHTS, Light::layer_mask.index(), row, u32::MAX, ALL);
        self.write(
            LIGHTS,
            Light::shadow_filter.index(),
            row,
            shadow_filter::PCF,
            ALL,
        );
        row
    }

    /// A drawable of `batch` at `world` that casts.
    pub fn cast(&mut self, batch: u32, world: [f32; 16]) -> u32 {
        let drawable = self.host.drawable(batch, world);
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
        let group = common::group("FLAGS");
        self.write(
            DRAWABLE,
            Drawable::flags.index(),
            common::row(drawable),
            flags,
            group,
        );
        drawable
    }

    /// Adds, to the frame begun, a cube with the streams `streams` beside its vertices (`mesh_streams`' bits; the
    /// first cube's layout) and a batch of its own with one drawable that casts, beside the mover: the mesh's row,
    /// handle and layout.
    pub fn streamed(&mut self, streams: u16) -> (u32, u32, u16) {
        let layout = mesh_vertex_layout::POSITION_NORMAL_UV;
        let mesh = self.host.cube_streams(&mut self.device, layout, streams);
        let batch = self.host.batch(mesh, self.made.material_handle);
        self.cast(batch, cube_at([0.0, 0.0, 3.0], 1.0));
        (common::row(mesh) as u32, mesh, layout)
    }

    /// Adds, to the frame begun, a material of its own (opaque, casting) and a batch of the first cube drawn with it,
    /// with one drawable that casts where the mover is (in the camera's view, under the point light, in the spot's
    /// cone), **which is the scene's mover from here on** (the caster a frame moves, so every shadow pass draws it
    /// in every frame; the mover before stays where it was): the material's row, whose shader words
    /// [`Scene::material_shader`] writes.
    pub fn shaded(&mut self) -> usize {
        common::row(self.shaded_as(material_surface::OPAQUE))
    }

    /// As [`Scene::shaded`], with a material of surface `surface` (`material_surface`): the material's handle. A
    /// cutout's base colour texture is the caller's to name (`Host::material_texture`): its casters have a fragment
    /// stage, so a shader's fragment code is in their modules too.
    pub fn shaded_as(&mut self, surface: u8) -> u32 {
        let material = self.host.material(surface, material_flags::CASTS);
        let batch = self.host.batch(self.made.first.1, material);
        self.made.mover = self.cast(batch, cube_at([0.0, 0.0, 0.0], 1.0));
        material
    }

    /// Writes, in the frame begun, material row `row`'s shader words as the host's material writer does (layout
    /// revision 12's `shader` and `keywords`, revision 11's `shading_model`), with the row's `ALL` bit.
    pub fn material_shader(&mut self, row: usize, shader: u32, keywords: [u32; 2], shading_model: u8) {
        let table = Material::DESC.id;
        self.write(table, Material::shader.index(), row, shader, ALL);
        self.write(table, Material::keywords.index(), row, keywords, ALL);
        self.write(table, Material::shading_model.index(), row, shading_model, ALL);
    }

    /// Writes, in the frame begun, material row `row`'s `material_flags`, with the row's `ALL` bit.
    pub fn material_flags(&mut self, row: usize, flags: u8) {
        self.write(Material::DESC.id, Material::flags.index(), row, flags, ALL);
    }

    /// Writes, in the frame begun, what material row `row` names of its own (layout revision 12's `values`,
    /// `textures` and `texture_samplers`) and the frame's features it turns on (`features`), with the row's `ALL`
    /// bit.
    pub fn material_own(
        &mut self,
        row: usize,
        values: [u32; 4],
        textures: [u32; 8],
        samplers: u32,
        features: [u32; 2],
    ) {
        let table = Material::DESC.id;
        self.write(table, Material::values.index(), row, values, ALL);
        self.write(table, Material::textures.index(), row, textures, ALL);
        self.write(table, Material::texture_samplers.index(), row, samplers, ALL);
        self.write(table, Material::features.index(), row, features, ALL);
    }

    /// Adds, to the frame begun, a batch of the first cube that crossfades (`batch_flags::FADE`: the fade variant a
    /// level's batch names, whose instances carry `inst_fade`) with one drawable, away from the others: the batch's
    /// row.
    pub fn fading(&mut self) -> u32 {
        let batch = self.host.batch(self.made.first.1, self.made.material_handle);
        let flags = batch_flags::LIVE | batch_flags::FADE;
        let row = common::row(batch);
        self.write(Batch::DESC.id, Batch::flags.index(), row, flags, ALL);
        self.host.drawable(batch, cube_at([0.0, 3.0, 3.0], 1.0));
        row as u32
    }

    /// Gives every entry of the instance streams the crossfade `fade`, as the batch stage does for the entries of a
    /// fading batch's ranges (the only ones it writes it for, and the only ones a draw may read it for): between a
    /// frame's plan ([`Scene::begin_moved`]) and its execution.
    pub fn set_fades(&mut self, fade: f32) {
        let table = Instance::DESC.id;
        let column = Instance::inst_fade.index();
        for entry in 0..render_core::scene::capacity(&self.host.core.scene, table) as usize {
            self.put(table, column, entry, fade);
        }
    }

    fn build(&mut self) {
        // the main directional light, cascaded
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED
            | light_flags::MAIN;
        let sun = self.light(light_kind::DIRECTIONAL, flags);
        let direction = [0.3f32, -1.0, 0.2, 0.0];
        self.write(LIGHTS, Light::direction.index(), sun, direction, ALL);
        self.write(
            LIGHTS,
            Light::source_size.index(),
            sun,
            0.53f32.to_radians(),
            ALL,
        );
        let params = [0.001f32, 0.02, 0.3, 100.0];
        self.write(LIGHTS, Light::shadow_params.index(), sun, params, ALL);
        // a spot light 10 m up pointing down, and a point light 3 m up, both casting
        let local = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        let spot = self.light(light_kind::SPOT, local);
        let at = [0.0f32, 10.0, 0.0, 30.0];
        self.write(LIGHTS, Light::position_range.index(), spot, at, ALL);
        let down = [0.0f32, -1.0, 0.0, 0.0];
        self.write(LIGHTS, Light::direction.index(), spot, down, ALL);
        self.write(LIGHTS, Light::spot_angles.index(), spot, [1.2f32, 1.0], ALL);
        let params = [0.00005f32, 0.01, 0.0, 0.0];
        self.write(LIGHTS, Light::shadow_params.index(), spot, params, ALL);
        let point = self.light(light_kind::POINT, local);
        let at = [0.0f32, 3.0, 0.0, 20.0];
        self.write(LIGHTS, Light::position_range.index(), point, at, ALL);
        self.write(LIGHTS, Light::shadow_params.index(), point, params, ALL);

        let opaque = self
            .host
            .material(material_surface::OPAQUE, material_flags::CASTS);
        let first = self.host.cube(&mut self.device);
        let second_layout = mesh_vertex_layout::POSITION_NORMAL;
        let second = self.host.cube_with(&mut self.device, second_layout);

        // the per-object caster that moves (under the point light, inside the spot's cone), and a still floor
        let solo = self.host.batch(first, opaque);
        let mover = self.cast(solo, cube_at([0.0, 0.0, 0.0], 1.0));
        let floor = self.host.batch(first, opaque);
        self.cast(floor, cube_at([0.0, -201.0, 0.0], 400.0));

        // the special batch: two drawables of the cube
        let special = self.host.batch(first, opaque);
        self.cast(special, cube_at([-2.0, 0.0, 1.0], 1.0));
        self.cast(special, cube_at([2.0, 0.0, 1.0], 1.0));

        self.made = Made {
            batch: common::row(special) as u32,
            material: common::row(opaque) as u32,
            material_handle: opaque,
            first: (
                common::row(first) as u32,
                first,
                mesh_vertex_layout::POSITION_NORMAL_UV,
            ),
            second: (common::row(second) as u32, second, second_layout),
            mover,
        };
    }
}
