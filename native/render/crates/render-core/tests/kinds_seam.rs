//! The pilot of CM3's seam fixes (task S0e), on the null device with `kinds_host`'s scene, each kind registered the
//! way the engine's are (`kinds![Mine; BuiltIn]`, `frame::execute_frame_with`):
//!
//! - **a mesh's extra streams reach a draw** (`passes/kinds/streams.rs`): a mesh with tangents and a second UV set
//!   is drawn by the plain mesh kind and by a kind with a stream of its own, in the scene passes and in the caster
//!   passes; each stream is bound at its slot, the kind's own after them, and the pipeline lists the same buffers;
//! - **the index buffer and its format follow the record**, not the vertex buffer: records that share their
//!   vertices and differ in their indices each draw with their own;
//! - **the LOD crossfade is the templates'**: a batch that fades draws with the scene templates' fade, its
//!   threshold from the instance records and its pattern's index from the view's;
//! - **a shadow pass uploads its records once a frame**, also when a kind's pass sits between two of its rows.

mod gbuffer_host;
mod kinds_host;

use kinds_host::{variant_of, Made, Scene, CASCADE, COLOUR, CUBE_INDICES, GEOMETRY, POINT, SPOT};
use render_abi::tables::{caster_key, mesh_streams, mesh_vertex_layout};
use render_core::gpu::{Label, PooledBuffer};
use render_core::graph::PassWork;
use render_core::passes::kinds::{
    And, Buffer, BufferSlot, BuiltIn, CasterPlan, DrawRecord, Hook, Hooks, Instances, Kind, Kinds,
    Range, Run, Setup, StreamLayout, ViewPlan,
};
use render_core::passes::{self, CoreFrame};
use render_core::pipeline::keys::{self, Pass};
use render_core::Status;
use render_device::{
    BindingResource, BufferId, ComputePassDesc, Device, IndexFormat, PipelineId, VertexAttribute,
    VertexFormat,
};
use render_null::{DrawLog, DrawRecord as Drawn, MadeKind};

/// Frames before the one asserted on: the pipelines are ready and every buffer is made.
const WARM: usize = 8;

/// The streams the mesh has beside its vertices, and the bytes of each for the cube's 24 vertices.
const MESH_STREAMS: u16 = mesh_streams::TANGENT | mesh_streams::UV2;
const TANGENT_BYTES: u64 = 24 * 16;
const UV2_BYTES: u64 = 24 * 8;
/// The cube's interleaved vertices (position, normal, UV).
const VERTEX_BYTES: u64 = 24 * 32;

fn take(scene: &mut Scene, asset: &'static str, size: u64, usage: u32) -> PooledBuffer {
    scene
        .host
        .core
        .gpu
        .context
        .buffer(&mut scene.device, Label::new("seam", "buffer", asset), size, usage)
        .expect("a buffer")
}

fn bytes_of(scene: &Scene, id: BufferId) -> u64 {
    scene.device.inner.buffer(id).expect("a buffer").size
}

fn draws_of<'a>(log: &'a DrawLog, label: &'a str) -> impl Iterator<Item = &'a Drawn> {
    log.passes
        .iter()
        .filter(move |pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
}

/// The vertex buffers the pipeline of `draw` lists: the slots the draw reads.
fn slots(scene: &Scene, draw: &Drawn) -> usize {
    let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
    record.vertex_strides.len()
}

fn key_of(scene: &Scene, id: PipelineId) -> u32 {
    scene
        .host
        .core
        .pipeline
        .pipelines
        .key_of(id)
        .expect("a key")
}

// --- Lifted: a kind with a stream of its own that draws a mesh of several streams ----------------------------------

/// The mark, in a record's stream mask, that the kind's own stream is read (a storage read's bit: it binds nothing).
const LIFTED_OWN: u16 = mesh_streams::JOINTS;
const LIFTED_STRIDE: u32 = 4;

const LIFTED_INPUTS: &str = "    @location(8) kind_lift: f32,
";

const LIFTED_VERTEX: &str = "// The lifted kind's vertex stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + vec3f(0.0, (*in).kind_lift, 0.0);
    return kind;
}
";

const LIFTED_CASTER: &str = "// The lifted kind's caster stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + vec3f(0.0, (*in).kind_lift, 0.0);
    return kind;
}
";

/// Claims the special batch's ranges in a view and draws them from the mesh of several streams, with the mesh's
/// streams and a stream of its own; adds one caster of the same to every shadow row.
#[derive(Debug)]
struct Lifted {
    made: Made,
    /// The mesh of several streams: its row, handle and layout, and the streams it has beside its vertices.
    mesh: (u32, u32, u16),
    streams: u16,
    stream: PooledBuffer,
    worlds: PooledBuffer,
}

impl Kind for Lifted {
    const NAME: &'static str = "lifted";
    const KEY: u8 = 44;

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (first, count, _) = plan.pack_range(range.first, range.count, 0);
        if count != 0 {
            let stream = plan.buffer(Buffer::Pooled(self.stream));
            let (row, handle, layout) = self.mesh;
            plan.push(
                DrawRecord::mesh(Self::KEY, row, handle)
                    .with_vertices(layout, self.streams | LIFTED_OWN, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_stream(stream)
                    .with_instances(Instances::Packed { first, count })
                    .with_surface(self.made.material, variant_of(layout), 0),
            );
        }
        true
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let stream = plan.buffer(Buffer::Pooled(self.stream));
        let worlds = plan.buffer(Buffer::Pooled(self.worlds));
        let (row, handle, layout) = self.mesh;
        plan.push(
            DrawRecord::mesh(Self::KEY, row, handle)
                .with_vertices(layout, self.streams | LIFTED_OWN, true)
                .with_indices(0, CUBE_INDICES)
                .with_stream(stream)
                .with_instances(Instances::Buffers {
                    buffers: [worlds, BufferSlot::NONE],
                    first: 0,
                    count: 1,
                })
                .with_surface(0, (caster_key::NORMAL | caster_key::UV) as u16, 0),
        );
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, LIFTED_INPUTS)
            .with(Hook::Vertex, LIFTED_VERTEX)
            .with(Hook::CasterVertex, LIFTED_CASTER)
    }

    fn stream_layout(&self, streams: u16) -> StreamLayout {
        if streams & LIFTED_OWN == 0 {
            return StreamLayout::NONE;
        }
        let mut layout = StreamLayout::NONE;
        layout.stride = LIFTED_STRIDE;
        layout.attributes[0] = VertexAttribute {
            location: 8,
            format: VertexFormat::Float32,
            offset: 0,
        };
        layout.count = 1;
        layout
    }
}

#[test]
fn a_meshs_streams_are_bound_at_their_slots_for_the_mesh_kind_and_for_a_kind_with_a_stream_of_its_own() {
    use render_device::buffer_usage::{STORAGE, VERTEX};
    let mut scene = Scene::new();
    let mesh = scene.streamed(MESH_STREAMS);
    let stream = take(&mut scene, "stream", 24 * u64::from(LIFTED_STRIDE), VERTEX);
    let worlds = take(&mut scene, "worlds", 64, STORAGE);
    let mut kinds: render_core::kinds![Lifted; BuiltIn] = And(
        Lifted {
            made: scene.made,
            mesh,
            streams: MESH_STREAMS,
            stream,
            worlds,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    // the frames so far: each shadow map's first drawing, with the casters that stand still
    let warm = scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the mesh's two stream buffers, as the scene passes bind them
    let mut tangents = BufferId::NULL;
    let mut uv2 = BufferId::NULL;
    for (label, pass) in [(GEOMETRY, Pass::Gbuffer), (COLOUR, Pass::Colour)] {
        // the cubes drawn: the mover and the floor (the first mesh, no stream), the mesh of several streams by the
        // mesh kind (its own batch), and the special batch by the kind, from the same mesh with its own stream too
        let draws: Vec<&Drawn> = draws_of(log, label)
            .filter(|draw| draw.count == CUBE_INDICES)
            .collect();
        assert_eq!(draws.len(), 4, "{label}");
        // (a draw reads the slots its pipeline lists; a slot above them keeps what an earlier draw set, as WebGPU's)
        let lifted: Vec<&Drawn> = draws
            .iter()
            .copied()
            .filter(|draw| slots(&scene, draw) == 4)
            .collect();
        assert_eq!(lifted.len(), 1, "{label}: the kind's draw");
        let lifted = lifted[0];
        assert_eq!(lifted.vertex_buffers[3], stream.id, "{label}: its own stream is the last, slot 3");
        let plain: Vec<&Drawn> = draws
            .iter()
            .copied()
            .filter(|draw| slots(&scene, draw) == 3)
            .collect();
        assert_eq!(plain.len(), 1, "{label}: the mesh kind's draw of the mesh of several streams");
        let plain = plain[0];
        for draw in [lifted, plain] {
            assert_eq!(bytes_of(&scene, draw.vertex_buffers[0]), VERTEX_BYTES, "{label}");
            assert_eq!(bytes_of(&scene, draw.vertex_buffers[1]), TANGENT_BYTES, "{label}: slot 1");
            assert_eq!(bytes_of(&scene, draw.vertex_buffers[2]), UV2_BYTES, "{label}: slot 2");
        }
        // the same mesh: the same three buffers, whichever kind draws it
        assert_eq!(lifted.vertex_buffers[..3], plain.vertex_buffers[..3], "{label}");
        tangents = plain.vertex_buffers[1];
        uv2 = plain.vertex_buffers[2];
        assert_eq!((lifted.instance_count, plain.instance_count), (2, 1), "{label}");

        // the pipelines list the same buffers: the layout, the tangents, the second UV set, then the kind's own
        let record = scene.device.inner.pipeline(lifted.pipeline).expect("made");
        assert_eq!(record.vertex_strides, [32, 16, 8, LIFTED_STRIDE], "{label}");
        assert_eq!(record.vertex_attributes, [3, 1, 1, 1], "{label}");
        let record = scene.device.inner.pipeline(plain.pipeline).expect("made");
        assert_eq!(record.vertex_strides, [32, 16, 8], "{label}");
        assert_eq!(record.vertex_attributes, [3, 1, 1], "{label}");
        assert_eq!(keys::pass_of(key_of(&scene, plain.pipeline)), Some(pass), "{label}");
        assert_eq!(keys::pass_of(key_of(&scene, lifted.pipeline)), Some(pass), "{label}");

        // a mesh with no stream draws as it did: one buffer, another pipeline
        let others: Vec<&Drawn> = draws
            .iter()
            .copied()
            .filter(|draw| slots(&scene, draw) == 1)
            .collect();
        assert_eq!(others.len(), 2, "{label}: the mover and the floor");
        for other in others {
            let record = scene.device.inner.pipeline(other.pipeline).expect("made");
            assert_eq!(record.vertex_strides, [32], "{label}");
            assert_ne!(other.vertex_buffers[0], plain.vertex_buffers[0], "{label}: the first mesh");
            assert_ne!(other.pipeline, plain.pipeline, "{label}: the streams are in the key");
        }
    }

    // the caster passes: the kind's caster reads the mesh's streams at slots 1 and 2 and its own at slot 3; the
    // mesh kind's caster of the same mesh names no stream (a shadow reads none of them) and binds slot 0 alone
    let vertices = draws_of(log, GEOMETRY)
        .find(|draw| draw.vertex_buffers[1] == tangents)
        .expect("drawn")
        .vertex_buffers[0];
    for label in [CASCADE, SPOT, POINT] {
        let lifted: Vec<&Drawn> = draws_of(log, label)
            .filter(|draw| slots(&scene, draw) == 4)
            .collect();
        assert!(!lifted.is_empty(), "{label}: the kind's casters");
        for draw in &lifted {
            assert_eq!(
                draw.vertex_buffers[..4],
                [vertices, tangents, uv2, stream.id],
                "{label}: the mesh's buffers, each at its slot, then the kind's own"
            );
            let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
            assert_eq!(record.vertex_strides, [32, 16, 8, LIFTED_STRIDE], "{label}");
            assert_eq!(record.vertex_attributes[1..], [1, 1, 1], "{label}");
        }
        // the mesh stands still, so its caster by the mesh kind is in a map's first drawing
        let plain: Vec<&Drawn> = draws_of(&warm, label)
            .filter(|draw| draw.vertex_buffers[0] == vertices && slots(&scene, draw) == 1)
            .collect();
        assert!(!plain.is_empty(), "{label}: the mesh kind's caster of the mesh");
        for draw in &plain {
            let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
            assert_eq!(record.vertex_strides, [32], "{label}");
        }
        assert!(
            draws_of(&warm, label)
                .chain(draws_of(log, label))
                .all(|draw| matches!(slots(&scene, draw), 1 | 4)),
            "{label}: no caster of the mesh kinds names a stream"
        );
    }
}

#[test]
fn a_mesh_with_all_three_streams_drawn_by_a_kind_with_a_stream_of_its_own_binds_five_vertex_buffers() {
    use render_device::buffer_usage::{STORAGE, VERTEX};
    // the most a draw binds (`kinds::streams::BUFFERS_MOST`): the layout, the tangents, the second UV set, the
    // colours, and the kind's own stream last, at slot 4
    let all = mesh_streams::TANGENT | mesh_streams::UV2 | mesh_streams::COLOR;
    const COLOUR_BYTES: u64 = 24 * 16;
    let mut scene = Scene::new();
    let mesh = scene.streamed(all);
    let stream = take(&mut scene, "stream", 24 * u64::from(LIFTED_STRIDE), VERTEX);
    let worlds = take(&mut scene, "worlds", 64, STORAGE);
    let mut kinds: render_core::kinds![Lifted; BuiltIn] = And(
        Lifted {
            made: scene.made,
            mesh,
            streams: all,
            stream,
            worlds,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    for label in [GEOMETRY, COLOUR, CASCADE, SPOT, POINT] {
        let lifted: Vec<&Drawn> = draws_of(log, label)
            .filter(|draw| slots(&scene, draw) == 5)
            .collect();
        assert!(!lifted.is_empty(), "{label}: the kind's draw");
        for draw in lifted {
            let sizes: Vec<u64> = draw.vertex_buffers[..4]
                .iter()
                .map(|&buffer| bytes_of(&scene, buffer))
                .collect();
            assert_eq!(sizes, [VERTEX_BYTES, TANGENT_BYTES, UV2_BYTES, COLOUR_BYTES], "{label}");
            assert_eq!(
                draw.vertex_buffers.get(4),
                Some(&stream.id),
                "{label}: its own stream is the last, slot 4"
            );
            let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
            assert_eq!(record.vertex_strides, [32, 16, 8, 16, LIFTED_STRIDE], "{label}");
            assert_eq!(record.vertex_attributes[1..], [1, 1, 1, 1], "{label}");
        }
    }
}

// --- Indexed: records that share their vertices and differ in their indices ----------------------------------------

/// Draws three records from one vertex buffer of its own: six 16-bit indices of one index buffer, three 32-bit
/// indices of another, and nine 16-bit indices of that second buffer; in every view and in every shadow row.
#[derive(Debug)]
struct Indexed {
    vertices: PooledBuffer,
    short: PooledBuffer,
    long: PooledBuffer,
    instances: PooledBuffer,
    worlds: PooledBuffer,
}

/// The index counts of the three records: what tells them apart in the log.
const SHORT_INDICES: u32 = 6;
const LONG_INDICES: u32 = 3;
const MIXED_INDICES: u32 = 9;

impl Indexed {
    fn records(&self, vertices: BufferSlot, short: BufferSlot, long: BufferSlot) -> [DrawRecord; 3] {
        let of = |index: BufferSlot, index_u32: bool, count: u32| {
            DrawRecord::own(Self::KEY, vertices, index)
                .with_vertices(mesh_vertex_layout::POSITION, 0, index_u32)
                .with_indices(0, count)
        };
        [
            of(short, false, SHORT_INDICES),
            of(long, true, LONG_INDICES),
            of(long, false, MIXED_INDICES),
        ]
    }
}

impl Kind for Indexed {
    const NAME: &'static str = "indexed";
    const KEY: u8 = 45;

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        let vertices = plan.buffer(Buffer::Pooled(self.vertices));
        let short = plan.buffer(Buffer::Pooled(self.short));
        let long = plan.buffer(Buffer::Pooled(self.long));
        let instances = plan.buffer(Buffer::Pooled(self.instances));
        for record in self.records(vertices, short, long) {
            plan.push(record.with_instances(Instances::Buffers {
                buffers: [instances, BufferSlot::NONE],
                first: 0,
                count: 1,
            }));
        }
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let vertices = plan.buffer(Buffer::Pooled(self.vertices));
        let short = plan.buffer(Buffer::Pooled(self.short));
        let long = plan.buffer(Buffer::Pooled(self.long));
        let worlds = plan.buffer(Buffer::Pooled(self.worlds));
        for record in self.records(vertices, short, long) {
            plan.push(record.with_instances(Instances::Buffers {
                buffers: [worlds, BufferSlot::NONE],
                first: 0,
                count: 1,
            }));
        }
    }
}

#[test]
fn records_that_share_a_vertex_buffer_draw_each_with_its_own_index_buffer_and_format() {
    use render_device::buffer_usage::{INDEX, STORAGE, VERTEX};
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Indexed; BuiltIn] = And(
        Indexed {
            vertices: take(&mut scene, "vertices", 16 * 12, VERTEX),
            short: take(&mut scene, "short", 16 * 2, INDEX),
            long: take(&mut scene, "long", 16 * 4, INDEX),
            instances: take(&mut scene, "instances", 160, STORAGE),
            worlds: take(&mut scene, "worlds", 64, STORAGE),
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    let (vertices, short, long) = (kinds.0.vertices.id, kinds.0.short.id, kinds.0.long.id);
    for label in [GEOMETRY, COLOUR, CASCADE, SPOT, POINT] {
        let draws: Vec<&Drawn> = draws_of(log, label)
            .filter(|draw| draw.vertex_buffers[0] == vertices)
            .collect();
        assert!(!draws.is_empty(), "{label}: the kind's draws");
        assert_eq!(draws.len() % 3, 0, "{label}: three records a view or row");
        for draw in draws {
            let (buffer, format) = match draw.count {
                SHORT_INDICES => (short, IndexFormat::Uint16),
                LONG_INDICES => (long, IndexFormat::Uint32),
                MIXED_INDICES => (long, IndexFormat::Uint16),
                other => panic!("{label}: a draw of {other} indices"),
            };
            assert_eq!(
                (draw.index_buffer, draw.index_format),
                (buffer, Some(format)),
                "{label}: the draw of {} indices",
                draw.count
            );
        }
    }
}

// --- The crossfade: a feature of the scene templates, for a draw of any kind ----------------------------------------

/// The buffer bound at `binding` of the bind group at index `index` of `draw`.
fn bound_buffer(scene: &Scene, draw: &Drawn, index: usize, binding: u32) -> Option<BufferId> {
    let entries = scene.device.inner.bind_group(draw.bind_groups[index])?;
    entries.iter().find_map(|entry| match entry.resource {
        BindingResource::Buffer { buffer, .. } if entry.binding == binding => Some(buffer),
        _ => None,
    })
}

/// The words `words` from byte `at` of the last write that began `buffer`.
fn written(scene: &Scene, buffer: BufferId, at: usize, words: usize) -> Vec<u32> {
    let (_, _, bytes) = scene
        .device
        .writes
        .iter()
        .rev()
        .find(|(id, offset, _)| *id == buffer && *offset == 0)
        .expect("a write of the buffer");
    bytes[at..at + 4 * words]
        .chunks_exact(4)
        .map(|word| u32::from_le_bytes(word.try_into().unwrap()))
        .collect()
}

#[test]
fn a_batch_that_crossfades_draws_with_the_templates_fade_from_its_instances_and_the_views_index() {
    const FADE: f32 = -0.25;
    let mut scene = Scene::new();
    scene.fading();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    // two frames in a row: the view's dither index is the same in both (no temporal resolve before CM6)
    for frame in 0..2 {
        scene.device.inner.take_log();
        scene.device.take_writes();
        scene.begin_moved();
        scene.set_fades(FADE);
        assert_eq!(scene.execute(&mut kinds), Status::Ok);
        let log = scene.device.inner.log();
        for label in [GEOMETRY, COLOUR] {
            // the cubes: the mover, the floor, the special batch (two instances) and the batch that fades
            let draws: Vec<&Drawn> = draws_of(log, label)
                .filter(|draw| draw.count == CUBE_INDICES)
                .collect();
            assert_eq!(draws.len(), 4, "{label}");
            let fading: Vec<&Drawn> = draws
                .iter()
                .copied()
                .filter(|draw| scene.device.module_text(draw.pipeline).contains("fn fade_keeps("))
                .collect();
            assert_eq!(fading.len(), 1, "{label}: one draw's pipeline has the crossfade");
            let fading = fading[0];
            assert_eq!(fading.instance_count, 1, "{label}");
            let text = scene.device.module_text(fading.pipeline);
            assert!(text.contains("    out.fade = bitcast<f32>(instance.tags.y);"), "{label}");
            assert!(
                text.contains("    if (!fade_keeps(in.position.xy, in.fade, view.dither)) {"),
                "{label}"
            );
            // the instances' records: the fading draw's holds its instance's fade in its second tag word; a draw
            // of a batch that does not fade holds none, whatever the stream has there
            let instances = bound_buffer(&scene, fading, 2, 0).expect("the instances");
            for draw in &draws {
                assert_eq!(bound_buffer(&scene, draw, 2, 0), Some(instances), "{label}");
                for instance in draw.first_instance..draw.first_instance + draw.instance_count {
                    let tags = written(&scene, instances, instance as usize * 160 + 128, 4);
                    let fade = if std::ptr::eq(*draw, fading) { FADE } else { 0.0 };
                    assert_eq!(tags, [0, fade.to_bits(), u32::MAX, 0], "{label}: instance {instance}");
                }
                if !std::ptr::eq(*draw, fading) {
                    assert_ne!(draw.pipeline, fading.pipeline, "{label}: the fade is in the key");
                    assert!(!scene.device.module_text(draw.pipeline).contains("fade_keeps"));
                }
            }
            // the view's record: the dither's index after the 224 bytes every variant reads, 0 on every frame (then
            // a shader's view values, task D3′: the time and the view target's size, which is no zero)
            let views = bound_buffer(&scene, fading, 0, 0).expect("the view's record");
            assert_eq!(
                written(&scene, views, 224, 1),
                [0],
                "{label}, frame {frame}: one fixed pattern"
            );
            let size = written(&scene, views, 232, 2);
            assert!(
                size.iter().all(|&word| f32::from_bits(word) >= 1.0),
                "{label}: the target's size, {size:?}"
            );
        }
    }
}

// --- A kind's pass between two rows of a shadow pass --------------------------------------------------------------

/// The label of the compute pass the kind marks each of its runs with.
const BETWEEN: &str = "between/mark/kind";

/// A kind with a pass behind the first row of the cascade pass and one behind the first row of the local shadow
/// pass (as a kernel that reads one map to cull for the next would sit): each shadow pass then has two runs in the
/// frame.
#[derive(Default)]
struct Between {
    runs: u32,
}

impl Kind for Between {
    const NAME: &'static str = "between";
    const KEY: u8 = 46;
    const KEYS: Option<u8> = None;

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        2 * usize::from(before == Pass::Shadows)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Shadows {
            return;
        }
        setup
            .graph
            .add_pass("between.cascades")
            .work(PassWork::Compute)
            .after(Pass::Shadows.name());
        setup
            .graph
            .add_pass("between.maps")
            .work(PassWork::Compute)
            .after(Pass::LocalShadows.name());
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.runs += 1;
        // an empty compute pass: the run's place in the device's log
        let Ok(encoder) = frame.device.encoder_begin(BETWEEN) else {
            return Status::Device;
        };
        let desc = ComputePassDesc {
            label: BETWEEN,
            timestamp: None,
        };
        let recorded = passes::compute_pass(frame.device, &mut frame.drawn, encoder, &desc, &[], &[]);
        let sent = frame.device.submit(encoder);
        if recorded.is_ok() && sent.is_ok() {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

#[test]
fn a_shadow_pass_whose_rows_a_kinds_pass_splits_uploads_its_records_once_a_frame() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Between; BuiltIn] =
        And(Between::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    // the buffers each shadow pass keeps its rows' views in: the last made under its label
    let views = |scene: &Scene, label: &str| {
        scene
            .device
            .inner
            .log()
            .made_of(MadeKind::Buffer)
            .filter(|made| made.label == label)
            .last()
            .map(|made| BufferId(made.id))
            .unwrap_or_else(|| panic!("no buffer {label}"))
    };
    let cascades = views(&scene, "shadows/views/cascades");
    let maps = views(&scene, "localShadows/views/maps");
    scene.device.inner.take_log();
    let runs = kinds.0.runs;
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the kind's passes sit inside each shadow pass, in the graph's order: a row of the cascade pass (a cached
    // layer's copy, a cascade's draws) before the first and after it, a local row before the second and after it;
    // so each shadow pass has two runs
    assert_eq!(kinds.0.runs - runs, 2, "a run each");
    assert_eq!(log.computes.iter().filter(|compute| compute.label == BETWEEN).count(), 2);
    let order: Vec<&str> = scene.host.core.graph.order().map(|(_, name)| name).collect();
    for (own, module) in [
        ("between.cascades", Pass::Shadows.name()),
        ("between.maps", Pass::LocalShadows.name()),
    ] {
        let at = order.iter().position(|&name| name == own).expect("the kind's pass");
        assert!(
            order[..at].contains(&module) && order[at..].contains(&module),
            "{own}: {order:?}"
        );
    }
    // every row still draws its casters, in the run before the kind's pass and in the run after it
    for device_pass in &log.passes {
        if [CASCADE, SPOT, POINT].contains(&device_pass.label.as_str()) {
            assert!(!device_pass.draws.is_empty(), "{}", device_pass.label);
        }
    }
    // and each pass's records went to the device once, not once a run
    for (label, buffer) in [(CASCADE, cascades), (SPOT, maps)] {
        let writes = log.writes.iter().filter(|write| write.buffer == buffer).count();
        assert_eq!(writes, 1, "{label}: writes of its views in the frame");
    }
    assert_eq!(log.made_of(MadeKind::Buffer).count(), 0, "no buffer made on a steady frame");
}
