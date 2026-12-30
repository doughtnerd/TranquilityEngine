//! The pilot of CM3's task S0f (ruling R111; `passes/kinds/data.rs`): **a kind's own data**, on the null device with
//! `kinds_host`'s scene, each kind registered the way the engine's are (`kinds![Mine; BuiltIn]`,
//! `frame::execute_frame_with`) and no pass file knowing it:
//!
//! - a kind whose chunks read a storage buffer at binding 8 of group 2, a buffer of the graph its own kernel writes,
//!   draws in the geometry pass, the colour pass and both casters (the cascades; the spot and point maps) with the
//!   pass's instances and its buffer in one group, with a layout of its own, after its kernel;
//! - kinds that state different data in one pass draw with distinct layouts and distinct keys, kinds that state the
//!   same share one layout, and a kind that states none draws with the layout every draw had;
//! - a kind that states more than the limit fails the frame by name;
//! - a record that leaves a stated buffer unnamed is left out;
//! - a new device gets the kinds' layouts again, and the pipelines are described with them.

mod gbuffer_host;
#[macro_use]
mod kinds_host;

use kinds_host::{
    variant_of, Kernel, Made, Scene, CASCADE, COLOUR, CUBE_INDICES, GEOMETRY, POINT, SPOT,
};
use render_abi::tables::{caster_key, mesh_vertex_layout};
use render_core::gpu::{Label, PooledBuffer};
use render_core::graph::{BufferDecl, GraphError, GraphErrorKind, PassWork};
use render_core::passes::kinds::{
    data, And, Buffer, BufferSlot, BuiltIn, CasterPlan, DataLayout, DrawRecord, Hook, Hooks,
    Instances, Kind, Kinds, Range, Run, Setup, ViewPlan,
};
use render_core::passes::CoreFrame;
use render_core::pipeline::keys::{self, Pass};
use render_core::Status;
use render_device::{
    shader_stage, BindGroupLayoutId, BindingResource, BindingType, BufferId, ComputePipelineDesc,
    DepthLoad, Device, PipelineId, ShaderId,
};
use render_null::{DrawLog, DrawRecord as Drawn, MadeKind};

/// Frames before the one asserted on: the pipelines (the kinds' too) are ready and every buffer is made.
const WARM: usize = 8;

/// A buffer of the context's pool for the kind named `kind` (the pool keeps one buffer a label).
fn take(scene: &mut Scene, kind: &'static str, asset: &'static str, size: u64, usage: u32) -> PooledBuffer {
    scene
        .host
        .core
        .gpu
        .context
        .buffer(&mut scene.device, Label::new(kind, "buffer", asset), size, usage)
        .expect("a buffer")
}

fn bytes_of(scene: &Scene, id: BufferId) -> u64 {
    scene.device.inner.buffer(id).expect("a buffer").size
}

/// The draws of every pass labelled `label`, in the logs `logs`.
fn draws_of<'a>(logs: &[&'a DrawLog], label: &'a str) -> Vec<&'a Drawn> {
    logs.iter()
        .flat_map(|log| log.passes.iter())
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .collect()
}

/// The buffer `draw`'s group `index` binds at `binding`.
fn bound(scene: &Scene, draw: &Drawn, index: usize, binding: u32) -> Option<BufferId> {
    let entries = scene.device.inner.bind_group(draw.bind_groups[index])?;
    entries.iter().find_map(|entry| match entry.resource {
        BindingResource::Buffer { buffer, .. } if entry.binding == binding => Some(buffer),
        _ => None,
    })
}

/// The bindings of `draw`'s group `index`, in order.
fn bindings(scene: &Scene, draw: &Drawn, index: usize) -> Vec<u32> {
    let entries = scene
        .device
        .inner
        .bind_group(draw.bind_groups[index])
        .expect("a group");
    entries.iter().map(|entry| entry.binding).collect()
}

/// The layouts the pipeline of `draw` was described with.
fn layouts(scene: &Scene, draw: &Drawn) -> Vec<BindGroupLayoutId> {
    let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
    record.layouts.clone()
}

/// A layout's entries as the device was given them: binding, visibility, type.
fn entries(scene: &Scene, layout: BindGroupLayoutId) -> Vec<(u32, u32, BindingType)> {
    let (_, entries) = scene.device.layout(layout);
    entries
        .iter()
        .map(|entry| (entry.binding, entry.visibility, entry.ty))
        .collect()
}

/// The entry of a kind's buffer at `binding`, seen by the stages `visibility`: read-only storage of any size.
fn data_entry(binding: u32, visibility: u32) -> (u32, u32, BindingType) {
    let ty = BindingType::StorageBuffer {
        read_only: true,
        dynamic_offset: false,
        min_size: 0,
    };
    (binding, visibility, ty)
}

/// The layouts the engine's own kinds make under each of the kinds' labels, whatever a frame draws: four, the four
/// data buffers of the clusters and of the skinned crowds (`passes/kinds/clusters_early.rs`, task D8b′; `crowds.rs`,
/// task D8c′), the three of the crowds' other tiers, the terrain's one buffer that both stages read
/// (`passes/kinds/terrain.rs`, task D17a) and the details' two that the vertex stage reads
/// (`passes/kinds/terrain_details.rs`, task D17a part 2), none of which a kind here states.
const BUILT_IN_LAYOUTS: usize = 4;

/// How many layouts the device made under `label` for the kinds of a test: beyond the engine's own.
fn made_layouts(scene: &Scene, label: &str) -> usize {
    let made = scene
        .device
        .layouts
        .iter()
        .filter(|(_, made, _)| made == label)
        .count();
    made - BUILT_IN_LAYOUTS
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

/// The frame's device passes in the order they were recorded: each render pass's label, and each compute pass's at
/// its place among them.
fn order(log: &DrawLog) -> Vec<&str> {
    let mut out = Vec::new();
    let mut computes = log.computes.iter().peekable();
    for (at, pass) in log.passes.iter().enumerate() {
        while let Some(compute) = computes.next_if(|compute| compute.passes <= at) {
            out.push(compute.label.as_str());
        }
        out.push(pass.label.as_str());
    }
    out.extend(computes.map(|compute| compute.label.as_str()));
    out
}

fn first_at(order: &[&str], label: &str) -> usize {
    order
        .iter()
        .position(|&name| name == label)
        .unwrap_or_else(|| panic!("no pass {label} in {order:?}"))
}

/// The scene passes, and the caster passes whose group 2 a kind's data is in.
const SCENE_PASSES: [&str; 2] = [GEOMETRY, COLOUR];
const CASTER_PASSES: [&str; 3] = [CASCADE, SPOT, POINT];

/// Every pass that draws records: its label, the label its family's layouts of a kind's group 2 are made under, and
/// the bindings of the family's own entries of the group (the scene passes' instance records; the casters' worlds
/// and fades).
const PASSES: [(&str, &str, &[u32]); 5] = [
    (GEOMETRY, "gbuffer/layout/kind", &[0]),
    (COLOUR, "gbuffer/layout/kind", &[0]),
    (CASCADE, "shadows/layout/kind", &[0, 1]),
    (SPOT, "localShadows/layout/kind", &[0, 1]),
    (POINT, "localShadows/layout/kind", &[0, 1]),
];

// --- Swayed: a buffer of the graph its kernel writes, read by its vertex stage in every pass ------------------------

/// The buffer [`Swayed`]'s chunks read at binding 8: an offset an instance, written by its kernel.
const SWAYED_OFFSETS: &str = "swayed.offsets";
const SWAYED_BYTES: u64 = 16 * 5;
/// Its kernel's graph pass, and the device pass's label.
const SWAYED_PASS: &str = "swayedOffsets";
const SWAYED_KERNEL: &str = "swayedOffsets/kernel/offsets";

const OFFSETS_DECLARED: &str = "@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;";

const ONE_VERTEX: &str = "// The kind's data: an offset an instance, beside the instances.
@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + kind_offsets[0].xyz;
    return kind;
}
";

const ONE_CASTER: &str = "// The kind's data in a shadow map: the same offsets.
@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + kind_offsets[0].xyz;
    return kind;
}
";

/// Claims the special batch's ranges, in the views and in the shadow rows, and draws them from the cube with the
/// pass's own instances and its offsets: a buffer of the graph, which its kernel writes before the shadow maps.
#[derive(Debug, Default)]
struct Swayed {
    made: Made,
    kernel: Kernel,
    /// Runs performed (`execute` calls).
    runs: u32,
}

impl Kind for Swayed {
    const NAME: &'static str = "swayed";
    const KEY: u8 = 47;
    const KEYS: Option<u8> = Some(keys::FIRST_FREE_ID + 3);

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
            .add_pass(SWAYED_PASS)
            .work(PassWork::Compute)
            .create_buffer(SWAYED_OFFSETS, BufferDecl::array(16, SWAYED_BYTES / 16))
            .storage_write(SWAYED_OFFSETS);
        self.kernel
            .ask(Self::KEYS.expect("a range"), setup.pipelines);
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.runs += 1;
        self.kernel.dispatch(frame, SWAYED_KERNEL)
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (first, count, _) = plan.pack_range(range.first, range.count, 0);
        if count != 0 {
            let offsets = plan.buffer(Buffer::Graph(SWAYED_OFFSETS));
            let (row, handle, layout) = self.made.first;
            plan.push(
                DrawRecord::mesh(Self::KEY, row, handle)
                    .with_vertices(layout, 0, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_instances(Instances::Packed { first, count })
                    .with_surface(self.made.material, variant_of(layout), 0)
                    .with_data(&[offsets]),
            );
        }
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let offsets = plan.buffer(Buffer::Graph(SWAYED_OFFSETS));
        let (row, handle, layout) = self.made.first;
        plan.push(
            DrawRecord::mesh(Self::KEY, row, handle)
                .with_vertices(layout, 0, true)
                .with_indices(0, CUBE_INDICES)
                .with_instances(Instances::Packed {
                    first: range.first,
                    count: range.count,
                })
                .with_surface(0, (caster_key::NORMAL | caster_key::UV) as u16, 0)
                .with_data(&[offsets]),
        );
        true
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::Vertex, ONE_VERTEX)
            .with(Hook::CasterVertex, ONE_CASTER)
    }

    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(1)
    }

    kernel_pipelines!();
}

#[test]
fn a_kind_reads_a_buffer_its_kernel_wrote_at_binding_8_of_the_instances_group_in_the_scene_passes_and_both_casters() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Swayed; BuiltIn] = And(
        Swayed {
            made: scene.made,
            ..Swayed::default()
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    // the special batch stands still: its casters are in each shadow map's first drawing, read a frame at a time
    // (a group no draw has used for some frames is given back)
    let mut casters = [(0, 0); CASTER_PASSES.len()];
    let mut frame_checked = |scene: &mut Scene| {
        let log = scene.device.inner.take_log();
        for (at, (drawn, compared)) in swayed_casters(scene, &log).into_iter().enumerate() {
            casters[at].0 += drawn;
            casters[at].1 += compared;
        }
        log
    };
    scene.end(&mut kinds);
    frame_checked(&mut scene);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
        frame_checked(&mut scene);
    }
    scene.frame(&mut kinds);
    let log = &frame_checked(&mut scene);
    for (label, (drawn, compared)) in CASTER_PASSES.into_iter().zip(casters) {
        assert!(drawn > 0, "{label}: the kind's casters were drawn");
        assert!(compared > 0, "{label}: beside a mesh kind's");
    }
    assert_eq!(made_layouts(&scene, "shadows/layout/kind"), 1);
    assert_eq!(made_layouts(&scene, "localShadows/layout/kind"), 1);

    // the scene passes: the special batch by the kind, the mover and the floor by the mesh kind
    let mut shared = Vec::new();
    for label in SCENE_PASSES {
        let cubes: Vec<&Drawn> = draws_of(&[log], label)
            .into_iter()
            .filter(|draw| draw.count == CUBE_INDICES)
            .collect();
        assert_eq!(cubes.len(), 3, "{label}");
        let (swayed, plain): (Vec<&Drawn>, Vec<&Drawn>) = cubes
            .iter()
            .partition(|draw| bound(&scene, draw, 2, data::FIRST).is_some());
        assert_eq!((swayed.len(), plain.len()), (1, 2), "{label}");
        let (swayed, plain) = (swayed[0], plain[0]);
        assert_eq!(swayed.instance_count, 2, "{label}: the special batch's two");

        // one group: the pass's own instance records, as the mesh kind's draw binds them, and the kind's offsets
        assert_eq!(bindings(&scene, swayed, 2), [0, data::FIRST], "{label}");
        assert_eq!(bindings(&scene, plain, 2), [0], "{label}");
        assert_eq!(bound(&scene, swayed, 2, 0), bound(&scene, plain, 2, 0), "{label}");
        let offsets = bound(&scene, swayed, 2, data::FIRST).expect("bound");
        assert_eq!(bytes_of(&scene, offsets), SWAYED_BYTES, "{label}: the graph's buffer");
        assert_ne!(swayed.bind_groups[2], plain.bind_groups[2], "{label}");
        // the other groups are the pass's, as for any draw
        assert_eq!(swayed.bind_groups[0], plain.bind_groups[0], "{label}");

        // the pipeline's layouts: group 2 is the kind's, the others the pass's own
        let (of_kind, own) = (layouts(&scene, swayed), layouts(&scene, plain));
        assert_eq!(of_kind.len(), own.len(), "{label}");
        for group in 0..own.len() {
            assert_eq!(of_kind[group] == own[group], group != 2, "{label}: group {group}");
        }
        let mut wanted = entries(&scene, own[2]);
        assert_eq!(wanted.len(), 1, "{label}: the instance records");
        wanted.push(data_entry(data::FIRST, shader_stage::VERTEX));
        assert_eq!(entries(&scene, of_kind[2]), wanted, "{label}");
        assert_eq!(scene.device.layout(of_kind[2]).0, "gbuffer/layout/kind");
        shared.push(of_kind[2]);

        // the module the pipeline was made of declares the buffer and calls the kind's stage
        let text = scene.device.module_text(swayed.pipeline);
        assert!(text.contains(OFFSETS_DECLARED), "{label}");
        assert!(text.contains("let kind = kind_vertex(&in);"), "{label}");
        assert!(!scene.device.module_text(plain.pipeline).contains("@group(2) @binding(8)"), "{label}");
        assert_ne!(
            key_of(&scene, swayed.pipeline),
            key_of(&scene, plain.pipeline),
            "{label}"
        );
    }
    assert_eq!(shared[0], shared[1], "the scene passes share the kind's layout");
    assert_eq!(made_layouts(&scene, "gbuffer/layout/kind"), 1);

    // the order: the kernel that writes the buffer runs, once, before every pass that reads it
    assert_eq!(kinds.0.runs as usize, 1 + WARM + 1, "a run a frame");
    let order = order(log);
    let kernel = first_at(&order, SWAYED_KERNEL);
    assert_eq!(
        order.iter().filter(|&&name| name == SWAYED_KERNEL).count(),
        1,
        "{order:?}"
    );
    assert!(kernel < first_at(&order, GEOMETRY), "{order:?}");
    assert!(kernel < first_at(&order, COLOUR), "{order:?}");
}

/// Checks [`Swayed`]'s casters in the frame whose log is `log`, while their groups are alive: each reads the pass's
/// own worlds and fades and the kind's offsets in one group of the kind's layout, after the kernel that writes
/// them. Returns, for each of [`CASTER_PASSES`], how many there were and how many were compared with a mesh kind's
/// caster of the same pass.
fn swayed_casters(scene: &Scene, log: &DrawLog) -> [(usize, usize); CASTER_PASSES.len()] {
    let mut counts = [(0, 0); CASTER_PASSES.len()];
    for (at, label) in CASTER_PASSES.into_iter().enumerate() {
        let (mut drawn, mut compared) = (0, 0);
        let all = draws_of(&[log], label);
        let (swayed, plain): (Vec<&Drawn>, Vec<&Drawn>) = all
            .iter()
            .partition(|draw| bound(scene, draw, 2, data::FIRST).is_some());
        if swayed.is_empty() {
            continue;
        }
        // the kernel ran before the first pass that reads its buffer
        let order = order(log);
        assert!(first_at(&order, SWAYED_KERNEL) < first_at(&order, label), "{order:?}");
        for draw in &swayed {
            drawn += 1;
            assert_eq!(draw.count, CUBE_INDICES, "{label}");
            assert_eq!(bindings(scene, draw, 2), [0, 1, data::FIRST], "{label}");
            let offsets = bound(scene, draw, 2, data::FIRST).expect("bound");
            assert_eq!(bytes_of(scene, offsets), SWAYED_BYTES, "{label}: the graph's buffer");
            let of_kind = layouts(scene, draw);
            let made = entries(scene, of_kind[2]);
            assert_eq!(made.len(), 3, "{label}: the worlds, the fades, the offsets");
            assert_eq!(made[2], data_entry(data::FIRST, shader_stage::VERTEX), "{label}");
            let text = scene.device.module_text(draw.pipeline);
            assert!(text.contains(OFFSETS_DECLARED), "{label}");
            assert!(text.contains("let kind = kind_vertex(&in);"), "{label}");
            // beside a mesh kind's caster: the pass's worlds and fades, the pass's other layouts, its own group 2
            let Some(mesh) = plain.first() else {
                continue;
            };
            compared += 1;
            for binding in [0, 1] {
                assert_eq!(
                    bound(scene, draw, 2, binding),
                    bound(scene, mesh, 2, binding),
                    "{label}: binding {binding}"
                );
            }
            assert_eq!(bindings(scene, mesh, 2), [0, 1], "{label}");
            let own = layouts(scene, mesh);
            assert_eq!(of_kind[..2], own[..2], "{label}");
            assert_ne!(of_kind[2], own[2], "{label}");
            assert_eq!(made[..2], entries(scene, own[2])[..], "{label}");
            assert_ne!(key_of(scene, draw.pipeline), key_of(scene, mesh.pipeline), "{label}");
        }
        counts[at] = (drawn, compared);
    }
    counts
}

// --- Reader: buffers the kind holds, as many as it states; from buffers of its own ----------------------------------

const TINTS_DECLARED: &str = "@group(2) @binding(9) var<storage, read> kind_tints: array<vec4f>;";

const NONE_VERTEX: &str = "// A vertex stage with no data.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    return kind_bound(*in);
}
";

const TWO_VERTEX: &str = "// The kind's data: the offsets, and tints the fragment stage reads.
@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;
@group(2) @binding(9) var<storage, read> kind_tints: array<vec4f>;

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + kind_offsets[0].xyz;
    return kind;
}
";

const TWO_SURFACE: &str =
    "fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour = (*surface).base_colour * kind_tints[0].x;
}
";

/// Draws one triangle list from buffers of its own in every view and every shadow row, with an instance buffer of
/// its own (a view's records; a caster's worlds) and the data it names. `K` is its key kind.
#[derive(Clone, Copy, Debug)]
struct Reader<const K: u8> {
    /// What it states (`Kind::data_layout`).
    layout: DataLayout,
    /// How many of `buffers` its records name, in order.
    named: usize,
    buffers: [PooledBuffer; 5],
    /// Its indices: what tells its draws apart in the log.
    indices: u32,
    vertices: PooledBuffer,
    index: PooledBuffer,
    instances: PooledBuffer,
    worlds: PooledBuffer,
}

impl<const K: u8> Reader<K> {
    /// Takes the kind's buffers from the context's pool on the scene's device: it states `layout`, names as many
    /// buffers as it states, and draws `indices` indices.
    fn new(scene: &mut Scene, layout: DataLayout, indices: u32) -> Self {
        use render_device::buffer_usage::{INDEX, STORAGE, VERTEX};
        // each data buffer its own size: what tells them apart
        let name = Self::NAME;
        let buffers = [
            take(scene, name, "data0", 160, STORAGE),
            take(scene, name, "data1", 176, STORAGE),
            take(scene, name, "data2", 192, STORAGE),
            take(scene, name, "data3", 208, STORAGE),
            take(scene, name, "data4", 224, STORAGE),
        ];
        Reader {
            layout,
            named: usize::from(layout.count).min(buffers.len()),
            buffers,
            indices,
            vertices: take(scene, name, "vertices", 8 * 12, VERTEX),
            index: take(scene, name, "indices", 16 * 2, INDEX),
            instances: take(scene, name, "instances", 160, STORAGE),
            worlds: take(scene, name, "worlds", 64, STORAGE),
        }
    }

    fn record(&self, slot: &mut dyn FnMut(Buffer) -> BufferSlot, instances: PooledBuffer) -> DrawRecord {
        let vertices = slot(Buffer::Pooled(self.vertices));
        let index = slot(Buffer::Pooled(self.index));
        let instances = slot(Buffer::Pooled(instances));
        let mut named = [BufferSlot::NONE; 5];
        for (at, name) in named[..self.named].iter_mut().enumerate() {
            *name = slot(Buffer::Pooled(self.buffers[at]));
        }
        DrawRecord::own(K, vertices, index)
            .with_vertices(mesh_vertex_layout::POSITION, 0, false)
            .with_indices(0, self.indices)
            .with_instances(Instances::Buffers {
                buffers: [instances, BufferSlot::NONE],
                first: 0,
                count: 1,
            })
            .with_data(&named[..self.named])
    }
}

impl<const K: u8> Kind for Reader<K> {
    const NAME: &'static str = match K {
        48 => "reader48",
        49 => "reader49",
        50 => "reader50",
        _ => "reader51",
    };
    const KEY: u8 = K;

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        let record = self.record(&mut |buffer| plan.buffer(buffer), self.instances);
        plan.push(record);
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let record = self.record(&mut |buffer| plan.buffer(buffer), self.worlds);
        plan.push(record);
    }

    fn hooks(&self) -> Hooks {
        match self.layout.count {
            0 => Hooks::NONE.with(Hook::Vertex, NONE_VERTEX),
            1 => Hooks::NONE
                .with(Hook::Vertex, ONE_VERTEX)
                .with(Hook::CasterVertex, ONE_CASTER),
            _ => Hooks::NONE
                .with(Hook::Vertex, TWO_VERTEX)
                .with(Hook::Surface, TWO_SURFACE)
                .with(Hook::CasterVertex, ONE_CASTER),
        }
    }

    fn data_layout(&self) -> DataLayout {
        self.layout
    }
}

/// The one draw of `count` indices in the passes labelled `label`.
fn reader<'a>(logs: &[&'a DrawLog], label: &'a str, count: u32) -> Option<&'a Drawn> {
    draws_of(logs, label)
        .into_iter()
        .rev()
        .find(|draw| draw.count == count)
}

/// The draws of `counts` indices, each the last of its count, in the last device pass labelled `label` that has
/// every one of them.
fn together<'a>(logs: &[&'a DrawLog], label: &str, counts: &[u32]) -> Option<Vec<&'a Drawn>> {
    logs.iter()
        .rev()
        .flat_map(|log| log.passes.iter().rev())
        .filter(|pass| pass.label == label)
        .find_map(|pass| {
            counts
                .iter()
                .map(|&count| pass.draws.iter().rev().find(|draw| draw.count == count))
                .collect()
        })
}

type Readers =render_core::kinds![Reader<48>; render_core::kinds![Reader<49>; render_core::kinds![Reader<50>; render_core::kinds![Reader<51>; BuiltIn]]]];

#[test]
fn kinds_with_different_data_draw_with_distinct_layouts_and_keys_and_kinds_with_the_same_share_a_layout() {
    let mut scene = Scene::new();
    // one buffer; two, the second read by the fragment stage; one again; none
    let one = Reader::<48>::new(&mut scene, DataLayout::buffers(1), 6);
    let two = Reader::<49>::new(&mut scene, DataLayout::buffers(2).with_fragment(1), 9);
    let same = Reader::<50>::new(&mut scene, DataLayout::buffers(1), 12);
    let none = Reader::<51>::new(&mut scene, DataLayout::NONE, 15);
    let mut kinds: Readers = And(one, And(two, And(same, And(none, BuiltIn::default()))));
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    // four kinds' pipelines in five passes, a few started a frame: more frames than one kind's take
    for _ in 0..4 * WARM {
        scene.frame(&mut kinds);
    }
    let warm = scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    let logs = [&warm, log];

    let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
    for (label, family, own_bindings) in PASSES {
        let own_entries = own_bindings.len();
        let scene_pass = own_entries == 1;
        // the four kinds' draws and a mesh kind's cube, of one device pass
        let drawn = together(&logs, label, &[6, 9, 12, 15, CUBE_INDICES])
            .unwrap_or_else(|| panic!("{label}: every kind drawn in one pass"));
        let (one_drawn, two_drawn, same_drawn, none_drawn, mesh) =
            (drawn[0], drawn[1], drawn[2], drawn[3], drawn[4]);

        // each kind its own pipeline and key
        for (at, a) in drawn.iter().enumerate() {
            for b in &drawn[at + 1..] {
                assert_ne!(a.pipeline, b.pipeline, "{label}");
                assert_ne!(key_of(&scene, a.pipeline), key_of(&scene, b.pipeline), "{label}");
            }
        }

        // group 2's layout: the family's own for the kind with no data, one a statement for the others
        let own = layouts(&scene, mesh);
        let group2 = |draw: &Drawn| layouts(&scene, draw)[2];
        assert_eq!(layouts(&scene, none_drawn), own, "{label}: no data, the layouts every draw has");
        assert_eq!(group2(one_drawn), group2(same_drawn), "{label}: the same statement");
        assert_ne!(group2(one_drawn), own[2], "{label}");
        assert_ne!(group2(two_drawn), own[2], "{label}");
        assert_ne!(group2(one_drawn), group2(two_drawn), "{label}: another statement");
        for draw in [one_drawn, two_drawn, same_drawn] {
            let of_kind = layouts(&scene, draw);
            assert_eq!(of_kind.len(), own.len(), "{label}");
            for group in 0..own.len() {
                assert_eq!(of_kind[group] == own[group], group != 2, "{label}: group {group}");
            }
            assert_eq!(scene.device.layout(of_kind[2]).0, family, "{label}");
        }
        let base = entries(&scene, own[2]);
        assert_eq!(base.len(), own_entries, "{label}");
        let mut wanted = base.clone();
        wanted.push(data_entry(8, shader_stage::VERTEX));
        assert_eq!(entries(&scene, group2(one_drawn)), wanted, "{label}");
        let mut wanted = base.clone();
        wanted.push(data_entry(8, shader_stage::VERTEX));
        wanted.push(data_entry(9, both));
        assert_eq!(entries(&scene, group2(two_drawn)), wanted, "{label}");

        // the groups: the kind's own instances (a caster's worlds, with the pass's fades), then the buffers it named
        let instances = |reader_instances: PooledBuffer, reader_worlds: PooledBuffer| {
            if scene_pass {
                reader_instances.id
            } else {
                reader_worlds.id
            }
        };
        let with = |more: &[u32]| [own_bindings, more].concat();
        assert_eq!(bindings(&scene, one_drawn, 2), with(&[8]), "{label}");
        assert_eq!(bindings(&scene, two_drawn, 2), with(&[8, 9]), "{label}");
        assert_eq!(bindings(&scene, same_drawn, 2), with(&[8]), "{label}");
        assert_eq!(bindings(&scene, none_drawn, 2), with(&[]), "{label}");
        let (k1, k2, k3, k4) = (&kinds.0, &kinds.1 .0, &kinds.1 .1 .0, &kinds.1 .1 .1 .0);
        assert_eq!(bound(&scene, one_drawn, 2, 0), Some(instances(k1.instances, k1.worlds)), "{label}");
        assert_eq!(bound(&scene, two_drawn, 2, 0), Some(instances(k2.instances, k2.worlds)), "{label}");
        assert_eq!(bound(&scene, same_drawn, 2, 0), Some(instances(k3.instances, k3.worlds)), "{label}");
        assert_eq!(bound(&scene, none_drawn, 2, 0), Some(instances(k4.instances, k4.worlds)), "{label}");
        assert_eq!(bound(&scene, one_drawn, 2, 8), Some(k1.buffers[0].id), "{label}");
        assert_eq!(bound(&scene, two_drawn, 2, 8), Some(k2.buffers[0].id), "{label}");
        assert_eq!(bound(&scene, two_drawn, 2, 9), Some(k2.buffers[1].id), "{label}");
        assert_eq!(bound(&scene, same_drawn, 2, 8), Some(k3.buffers[0].id), "{label}");
        if !scene_pass {
            // the pass's own fades, beside a kind's worlds
            let fades = bound(&scene, mesh, 2, 1);
            assert!(fades.is_some(), "{label}");
            for draw in [one_drawn, two_drawn, same_drawn, none_drawn] {
                assert_eq!(bound(&scene, draw, 2, 1), fades, "{label}");
            }
        }

        // the modules declare what each kind's chunks read
        let text = scene.device.module_text(two_drawn.pipeline);
        assert!(text.contains(OFFSETS_DECLARED), "{label}");
        assert_eq!(text.contains(TINTS_DECLARED), scene_pass, "{label}: the tints are the surface's");
        assert_eq!(text.contains("kind_surface(in, front, &surface)"), scene_pass, "{label}");
        assert!(!scene.device.module_text(none_drawn.pipeline).contains("@group(2) @binding(8)"), "{label}");
    }
    // a point face drawn over its kept layer: the same three groups, group 2 the kind's
    let over: Vec<&Drawn> = logs
        .iter()
        .flat_map(|log| log.passes.iter())
        .filter(|pass| pass.label == POINT && pass.depth_load == Some(DepthLoad::Load))
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.count == 9)
        .collect();
    assert!(!over.is_empty(), "a kind with data drawn over a kept face");
    for draw in over {
        let of_kind = layouts(&scene, draw);
        assert_eq!(of_kind.len(), 3);
        assert_eq!(scene.device.layout(of_kind[2]).0, "localShadows/layout/kind");
        assert_eq!(bindings(&scene, draw, 2), [0, 1, 8, 9]);
    }
    // two statements among the four kinds: two layouts a family, whichever pass draws
    assert_eq!(made_layouts(&scene, "gbuffer/layout/kind"), 2);
    assert_eq!(made_layouts(&scene, "shadows/layout/kind"), 2);
    assert_eq!(made_layouts(&scene, "localShadows/layout/kind"), 2);
}

#[test]
fn a_kind_with_no_data_makes_no_layout_and_draws_with_the_group_every_draw_had() {
    // the layouts a scene of the engine's kinds alone makes
    let mut scene = Scene::new();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let labels = |scene: &Scene| -> Vec<String> {
        let mut labels: Vec<String> = scene
            .device
            .layouts
            .iter()
            .map(|(_, label, _)| label.clone())
            .collect();
        labels.sort();
        labels
    };
    let before = labels(&scene);
    assert!(!before.is_empty());

    // and with a kind that fills a hook and states no data: the same, not one more
    let mut scene = Scene::new();
    let none = Reader::<51>::new(&mut scene, DataLayout::NONE, 15);
    let mut kinds: render_core::kinds![Reader<51>; BuiltIn] = And(none, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert_eq!(labels(&scene), before);
    let log = scene.device.inner.log();
    for (label, _, _) in PASSES {
        let drawn = together(&[log], label, &[15, CUBE_INDICES])
            .unwrap_or_else(|| panic!("{label}: drawn beside a mesh kind's cube"));
        let (drawn, mesh) = (drawn[0], drawn[1]);
        assert_eq!(layouts(&scene, drawn), layouts(&scene, mesh), "{label}");
        assert_eq!(bindings(&scene, drawn, 2), bindings(&scene, mesh, 2), "{label}");
    }
}

#[test]
fn a_kind_that_states_more_data_than_the_limit_fails_the_frame_by_name() {
    let refused = GraphError {
        kind: GraphErrorKind::TooMany,
        pass: "reader48",
        resource: "data_layout",
    };
    for layout in [
        // a fifth buffer
        DataLayout::buffers(data::MOST as u8 + 1),
        // a fragment bit for a buffer the layout does not have
        DataLayout::buffers(1).with_fragment(1),
    ] {
        let mut scene = Scene::new();
        let over = Reader::<48>::new(&mut scene, layout, 6);
        let mut kinds: render_core::kinds![Reader<48>; BuiltIn] = And(over, BuiltIn::default());
        assert!(kinds.reserve(&scene.host.capacities));
        scene.host.plan();
        assert_eq!(scene.execute(&mut kinds), Status::BadArgument, "{layout:?}");
        assert_eq!(scene.host.core.graph.error(), Some(refused), "{layout:?}");
        assert!(scene.device.inner.log().passes.is_empty(), "no pass of the frame ran");
        // and every frame while it says so
        scene.begin();
        scene.host.plan();
        assert_eq!(scene.execute(&mut kinds), Status::BadArgument, "{layout:?}");
        assert_eq!(scene.host.core.graph.error(), Some(refused), "{layout:?}");
    }

    // the limit itself draws: four buffers, the fragment stage reading every one
    let mut scene = Scene::new();
    let mut layout = DataLayout::buffers(data::MOST as u8);
    for buffer in 0..data::MOST as u8 {
        layout = layout.with_fragment(buffer);
    }
    let most = Reader::<48>::new(&mut scene, layout, 6);
    let mut kinds: render_core::kinds![Reader<48>; BuiltIn] = And(most, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let log = scene.device.inner.log();
    let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
    for (label, _, own) in PASSES {
        let own_entries = own.len();
        let drawn = reader(&[log], label, 6).unwrap_or_else(|| panic!("{label}: drawn"));
        assert_eq!(bindings(&scene, drawn, 2), [own, &[8, 9, 10, 11]].concat(), "{label}");
        for at in 0..data::MOST {
            let binding = data::FIRST + at as u32;
            assert_eq!(bound(&scene, drawn, 2, binding), Some(kinds.0.buffers[at].id), "{label}");
        }
        let made = entries(&scene, layouts(&scene, drawn)[2]);
        let of_kind: Vec<(u32, u32, BindingType)> = (8..12).map(|b| data_entry(b, both)).collect();
        assert_eq!(made[own_entries..], of_kind[..], "{label}");
        // the storage buffers a stage reads, over the whole pipeline: inside WebGPU's default of eight
        for stage in [shader_stage::VERTEX, shader_stage::FRAGMENT] {
            let storage: usize = layouts(&scene, drawn)
                .iter()
                .map(|&layout| {
                    entries(&scene, layout)
                        .iter()
                        .filter(|(_, visibility, ty)| {
                            visibility & stage != 0
                                && matches!(ty, BindingType::StorageBuffer { .. })
                        })
                        .count()
                })
                .sum();
            assert!(storage <= data::STAGE_STORAGE, "{label}: {storage} in stage {stage}");
        }
    }
}

#[test]
fn a_record_that_leaves_a_stated_buffer_unnamed_is_left_out_and_one_that_names_more_binds_what_is_stated() {
    let mut scene = Scene::new();
    let mut two = Reader::<48>::new(&mut scene, DataLayout::buffers(2).with_fragment(1), 6);
    two.named = 1;
    let mut kinds: render_core::kinds![Reader<48>; BuiltIn] = And(two, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let log = scene.device.inner.take_log();
    for (label, _, _) in PASSES {
        assert!(reader(&[&log], label, 6).is_none(), "{label}: a buffer short");
        assert!(reader(&[&log], label, CUBE_INDICES).is_some(), "{label}: the others draw");
    }

    // every buffer named: drawn
    kinds.0.named = 2;
    for _ in 0..2 {
        scene.frame(&mut kinds);
    }
    let log = scene.device.inner.take_log();
    for (label, _, own) in PASSES {
        let drawn = reader(&[&log], label, 6).unwrap_or_else(|| panic!("{label}: drawn"));
        assert_eq!(bindings(&scene, drawn, 2), [own, &[8, 9]].concat(), "{label}");
    }

    // more named than stated: the stated ones are bound, in order
    kinds.0.named = 4;
    for _ in 0..2 {
        scene.frame(&mut kinds);
    }
    let log = scene.device.inner.take_log();
    for (label, _, own) in PASSES {
        let drawn = reader(&[&log], label, 6).unwrap_or_else(|| panic!("{label}: drawn"));
        assert_eq!(bindings(&scene, drawn, 2), [own, &[8, 9]].concat(), "{label}");
        assert_eq!(bound(&scene, drawn, 2, 8), Some(kinds.0.buffers[0].id), "{label}");
        assert_eq!(bound(&scene, drawn, 2, 9), Some(kinds.0.buffers[1].id), "{label}");
    }
}

#[test]
fn a_new_device_gets_the_kinds_layouts_again_and_their_pipelines_are_described_with_them() {
    let mut scene = Scene::new();
    let one = Reader::<48>::new(&mut scene, DataLayout::buffers(1), 6);
    let mut kinds: render_core::kinds![Reader<48>; BuiltIn] = And(one, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    for (label, _, _) in PASSES {
        let log = scene.device.inner.log();
        assert!(reader(&[log], label, 6).is_some(), "{label}: drawn");
    }

    // the device is lost; the kind takes its buffers again on the one the host attaches
    scene.restore();
    let layout = kinds.0.layout;
    kinds.0 = Reader::<48>::new(&mut scene, layout, 6);
    for _ in 0..WARM {
        scene.begin();
        scene.end(&mut kinds);
    }
    assert_eq!(made_layouts(&scene, "gbuffer/layout/kind"), 1, "once on the new device");
    assert_eq!(made_layouts(&scene, "shadows/layout/kind"), 1, "once on the new device");
    assert_eq!(made_layouts(&scene, "localShadows/layout/kind"), 1, "once on the new device");
    let log = scene.device.inner.log();
    for (label, family, _) in PASSES {
        let drawn = reader(&[log], label, 6).unwrap_or_else(|| panic!("{label}: drawn again"));
        let group2 = layouts(&scene, drawn)[2];
        assert_eq!(scene.device.layout(group2).0, family, "{label}: a layout this device made");
        assert_eq!(bound(&scene, drawn, 2, 8), Some(kinds.0.buffers[0].id), "{label}");
    }
    // every pipeline the new device made is described with layouts it made
    let made: Vec<u32> = log
        .made
        .iter()
        .filter(|made| made.kind == MadeKind::Pipeline)
        .map(|made| made.id)
        .collect();
    assert!(!made.is_empty());
    for id in made {
        let record = scene.device.inner.pipeline(PipelineId(id)).expect("made");
        for &layout in &record.layouts {
            assert!(
                scene.device.layouts.iter().any(|(made, _, _)| *made == layout),
                "{}: a layout of the device before",
                record.label
            );
        }
    }
}
