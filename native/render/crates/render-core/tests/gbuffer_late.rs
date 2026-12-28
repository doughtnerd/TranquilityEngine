//! The geometry pass's late pass (task D8b″), on the null device with `kinds_host`'s scene and a kind registered the
//! way the engine's are (`kinds![Mine; BuiltIn]`): a record flagged `raster::LATE` is left out of the geometry pass
//! and drawn by a second pass over the same targets, which loads them, after the kind's pass named
//! `kinds::LATE_AFTER`; the colour pass draws it with the rest; and a frame with no late record has no second pass.

mod gbuffer_host;
mod kinds_host;

use kinds_host::{Scene, COLOUR, GEOMETRY};
use render_abi::tables::mesh_vertex_layout;
use render_core::gpu::{Label, PooledBuffer};
use render_core::graph::PassWork;
use render_core::passes::kinds::{
    raster, And, Buffer, BufferSlot, BuiltIn, DrawRecord, Instances, Kind, Kinds, Run, Setup,
    ViewPlan, LATE_AFTER,
};
use render_core::passes::{self, CoreFrame};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{ColorLoad, ComputePassDesc, DepthLoad, Device};
use render_null::PassRecord;

/// Frames before the one asserted on: the pipelines are ready and every buffer is made.
const WARM: usize = 8;

/// The label of the compute pass the kind marks its pass with.
const FILL: &str = "late/mark/kind";

/// The index counts of the kind's two records: what tells them apart in the log.
const FIRST_INDICES: u32 = 6;
const LATE_INDICES: u32 = 9;

/// Draws two records of its own in every view: one in the geometry pass, and with `late` one flagged late, which
/// its pass named [`LATE_AFTER`] (declared before the colour pass, as a cull against the drawn depth is) comes
/// before.
#[derive(Debug)]
struct Late {
    vertices: PooledBuffer,
    indices: PooledBuffer,
    instances: PooledBuffer,
    late: bool,
}

impl Kind for Late {
    const NAME: &'static str = "late";
    const KEY: u8 = 47;
    const KEYS: Option<u8> = None;

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        // its own pass, and the geometry pass's late pass of the view it gives a late record in
        if before == Pass::Colour && self.late {
            2
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before == Pass::Colour && self.late {
            setup.graph.add_pass(LATE_AFTER).work(PassWork::Compute);
        }
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        // an empty compute pass: the pass's place in the device's log
        let Ok(encoder) = frame.device.encoder_begin(FILL) else {
            return Status::Device;
        };
        let desc = ComputePassDesc {
            label: FILL,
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

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        let vertices = plan.buffer(Buffer::Pooled(self.vertices));
        let indices = plan.buffer(Buffer::Pooled(self.indices));
        let instances = plan.buffer(Buffer::Pooled(self.instances));
        let of = |count: u32| {
            DrawRecord::own(Self::KEY, vertices, indices)
                .with_vertices(mesh_vertex_layout::POSITION, 0, false)
                .with_indices(0, count)
                .with_instances(Instances::Buffers {
                    buffers: [instances, BufferSlot::NONE],
                    first: 0,
                    count: 1,
                })
        };
        // the late record is given first: the passes that draw both draw them in the order given
        if self.late {
            let mut record = of(LATE_INDICES);
            record.raster |= raster::LATE;
            plan.push(record);
        }
        plan.push(of(FIRST_INDICES));
    }
}

fn take(scene: &mut Scene, asset: &'static str, size: u64, usage: u32) -> PooledBuffer {
    scene
        .host
        .core
        .gpu
        .context
        .buffer(&mut scene.device, Label::new("late", "buffer", asset), size, usage)
        .expect("a buffer")
}

fn kinds_of(scene: &mut Scene, late: bool) -> render_core::kinds![Late; BuiltIn] {
    use render_device::buffer_usage::{INDEX, STORAGE, VERTEX};
    And(
        Late {
            vertices: take(scene, "vertices", 16 * 12, VERTEX),
            indices: take(scene, "indices", 16 * 2, INDEX),
            instances: take(scene, "instances", 144, STORAGE),
            late,
        },
        BuiltIn::default(),
    )
}

/// The index counts of the kind's draws in a device pass, in call order.
fn counts(pass: &PassRecord, kind: &Late) -> Vec<u32> {
    pass.draws
        .iter()
        .filter(|draw| draw.vertex_buffers[0] == kind.vertices.id)
        .map(|draw| draw.count)
        .collect()
}

#[test]
fn a_late_record_is_drawn_by_a_second_geometry_pass_that_loads_after_the_kinds_pass() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, true);
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the graph's order: the geometry pass, the kind's pass, the late pass, the colour pass
    let order: Vec<&str> = scene.host.core.graph.order().map(|(_, name)| name).collect();
    let at = |name: &str| {
        order
            .iter()
            .position(|&pass| pass == name)
            .unwrap_or_else(|| panic!("no pass {name}: {order:?}"))
    };
    assert!(
        at(Pass::Gbuffer.name()) < at(LATE_AFTER)
            && at(LATE_AFTER) < at("gbufferLate")
            && at("gbufferLate") < at(Pass::Colour.name()),
        "{order:?}"
    );

    // the device's geometry passes: the first clears and draws the record that is not late, the second loads every
    // target and draws the late one alone
    let geometry: Vec<&PassRecord> = log.passes.iter().filter(|pass| pass.label == GEOMETRY).collect();
    assert_eq!(geometry.len(), 2, "the geometry pass and its late pass");
    let (first, late) = (geometry[0], geometry[1]);
    assert_eq!(counts(first, &kinds.0), [FIRST_INDICES]);
    assert_eq!(counts(late, &kinds.0), [LATE_INDICES]);
    assert!(first.color_load.iter().all(|load| matches!(load, ColorLoad::Clear(_))));
    assert!(matches!(first.depth_load, Some(DepthLoad::Clear(_))));
    assert!(!late.color_load.is_empty() && late.color_load.iter().all(|load| *load == ColorLoad::Load));
    assert_eq!(late.depth_load, Some(DepthLoad::Load));
    assert_eq!((&late.color, late.depth), (&first.color, first.depth), "the same targets");
    // the scene's other draws stay in the first pass
    assert_eq!(late.draws.len(), 1, "the late pass draws late records only");
    assert!(first.draws.len() > 1, "the scene's meshes are in the first pass");

    // the kind's pass sits between the two: after the first geometry pass in the device's log, before the late one
    let first_at = log.passes.iter().position(|pass| core::ptr::eq(pass, first)).unwrap();
    let late_at = log.passes.iter().position(|pass| core::ptr::eq(pass, late)).unwrap();
    let fills: Vec<usize> = log
        .computes
        .iter()
        .filter(|compute| compute.label == FILL)
        .map(|compute| compute.passes)
        .collect();
    assert_eq!(fills.len(), 1, "the kind's pass, once");
    assert!(first_at < fills[0] && fills[0] <= late_at, "{first_at} < {} <= {late_at}", fills[0]);

    // the colour pass draws both, in the order they were given
    let colour: Vec<u32> = log
        .passes
        .iter()
        .filter(|pass| pass.label == COLOUR)
        .flat_map(|pass| counts(pass, &kinds.0))
        .collect();
    assert_eq!(colour, [LATE_INDICES, FIRST_INDICES]);
}

#[test]
fn a_frame_with_no_late_record_has_one_geometry_pass() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, false);
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    let order: Vec<&str> = scene.host.core.graph.order().map(|(_, name)| name).collect();
    assert!(!order.contains(&"gbufferLate"), "{order:?}");
    let geometry: Vec<&PassRecord> = log.passes.iter().filter(|pass| pass.label == GEOMETRY).collect();
    assert_eq!(geometry.len(), 1);
    assert_eq!(counts(geometry[0], &kinds.0), [FIRST_INDICES]);
}
