//! The pilot of CM3's seam S0c (`passes/kinds`): three kinds that are in no engine file, each drawn by the four passes
//! that draw records without a change in those passes, on the null device (`kinds_host` holds the kinds and the
//! scene). Each kind is registered the way the engine's are: a table of kinds, here `kinds![Mine; BuiltIn]` (the
//! kind before the engine's own), reserved with `Kinds::reserve` and drawn with `frame::execute_frame_with`, the
//! function `frame::execute_frame` calls with the engine's table.
//!
//! Each test asserts the draws issued (the null device's log), the order of the passes, the key requested (its
//! range, and what its pipeline was made of: the kind's chunk in the module's text, the kind's stream in the vertex
//! buffers) and the counts (`PlanSummary.draw_calls`, `.triangles`).

mod gbuffer_host;
mod kinds_host;

use kinds_host::{
    Blocks, Culled, Extra, Greedy, Own, Scene, OWN_BASE_VERTEX, OWN_CASTER_INDICES, OWN_STREAM_STRIDE,
    OWN_VIEW_ARGS, BLOCKS_SKIN, BLOCKS_STREAM, BLOCKS_STREAM_STRIDE, CASCADE,
    COLOUR, CUBE_INDICES, CUBE_TRIANGLES, CULLED_ARGS, CULLED_CULL, CULLED_INSTANCES,
    CULLED_PYRAMID, EXTRA_INSTANCES, EXTRA_KERNEL, EXTRA_WORLDS, GEOMETRY, POINT, SPOT,
};
use render_abi::tables::{many_lights, tier_flags};
use render_core::graph::{GraphError, GraphErrorKind, MAX_PASSES};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::Status;
use render_core::pipeline::keys::{self, Pass};
use render_device::{BindingResource, BufferId, IndexFormat, PipelineId};
use render_null::{DrawLog, DrawRecord};

/// Frames before the one asserted on: the pipelines (the kinds' too) are ready and every buffer is made.
const WARM: usize = 8;
/// A cube's vertex bytes in the first mesh's layout (position, normal, UV: 32 bytes a vertex) and in the second's
/// (position, normal: 24).
const FIRST_VERTEX_BYTES: u64 = 24 * 32;
const SECOND_VERTEX_BYTES: u64 = 24 * 24;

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

fn last_at(order: &[&str], label: &str) -> usize {
    order
        .iter()
        .rposition(|&name| name == label)
        .unwrap_or_else(|| panic!("no pass {label} in {order:?}"))
}

/// The draws of every pass labelled `label`.
fn draws_of<'a>(log: &'a DrawLog, label: &'a str) -> impl Iterator<Item = &'a DrawRecord> {
    log.passes
        .iter()
        .filter(move |pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
}

/// The triangles the log's direct draws drew, every instance counted.
fn direct_triangles(log: &DrawLog) -> u32 {
    log.passes
        .iter()
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.indirect.is_none())
        .map(|draw| draw.count / 3 * draw.instance_count)
        .sum()
}

/// The size of the buffer `id`.
fn bytes_of(scene: &Scene, id: BufferId) -> u64 {
    scene.device.inner.buffer(id).expect("a buffer").size
}

/// The buffer bound at `binding` of the bind group at index `index` of `draw`.
fn bound_buffer(scene: &Scene, draw: &DrawRecord, index: usize, binding: u32) -> Option<BufferId> {
    let entries = scene.device.inner.bind_group(draw.bind_groups[index])?;
    entries.iter().find_map(|entry| match entry.resource {
        BindingResource::Buffer { buffer, .. } if entry.binding == binding => Some(buffer),
        _ => None,
    })
}

/// The key the pipeline `id` was asked for with.
fn key_of(scene: &Scene, id: PipelineId) -> u32 {
    scene
        .host
        .core
        .pipeline
        .pipelines
        .key_of(id)
        .expect("a key")
}

/// The module text the device was given for `pipeline`: what the frame's own pipeline source, with the kinds the
/// frame was drawn with, composed for its key (`frame::execute_frame_with` services the manager with it).
fn text_of(scene: &Scene, pipeline: PipelineId) -> &str {
    scene.device.module_text(pipeline)
}

/// The summary's counts are the log's: every draw one call, the direct draws' triangles and `stated` for the
/// indirect ones.
fn assert_counts(scene: &Scene, log: &DrawLog, stated: u32) {
    let summary = scene.host.core.frame.summary;
    assert_eq!(summary.draw_calls as usize, log.draw_count());
    assert_eq!(summary.triangles, direct_triangles(log) + stated);
}

#[test]
fn a_kind_draws_from_another_meshs_buffers_with_a_stream_and_a_vertex_chunk_of_its_own() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Blocks; BuiltIn] = And(
        Blocks {
            made: scene.made,
            ..Blocks::default()
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    let runs = kinds.0.runs;
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the order: its skin kernel once, before the shadow maps and the geometry
    let order = order(log);
    assert_eq!(kinds.0.runs - runs, 1);
    let skin = first_at(&order, BLOCKS_SKIN);
    assert_eq!(skin, last_at(&order, BLOCKS_SKIN), "{order:?}");
    assert!(skin < first_at(&order, CASCADE), "{order:?}");
    assert!(skin < first_at(&order, GEOMETRY), "{order:?}");

    let stream = scene
        .host
        .core
        .graph
        .buffer(BLOCKS_STREAM)
        .expect("the stream the kernel wrote");
    for (label, pass) in [(GEOMETRY, Pass::Gbuffer), (COLOUR, Pass::Colour)] {
        // the draws: the mover and the floor by the mesh kinds, and the special batch's two instances by the kind,
        // once, from the second mesh with its stream in vertex buffer 1
        let draws: Vec<&DrawRecord> = draws_of(log, label)
            .filter(|draw| draw.count == CUBE_INDICES)
            .collect();
        assert_eq!(draws.len(), 3, "{label}");
        let own: Vec<&DrawRecord> = draws
            .iter()
            .copied()
            .filter(|draw| draw.vertex_buffers[1] == stream.id)
            .collect();
        assert_eq!(own.len(), 1, "{label}");
        let draw = own[0];
        assert_eq!(bytes_of(&scene, draw.vertex_buffers[0]), SECOND_VERTEX_BYTES);
        assert_eq!((draw.first, draw.instance_count), (0, 2), "{label}");
        assert_eq!(draw.indirect, None);
        for other in draws.iter().filter(|other| !std::ptr::eq(**other, draw)) {
            assert_eq!(bytes_of(&scene, other.vertex_buffers[0]), FIRST_VERTEX_BYTES);
            assert!(other.vertex_buffers[1].is_null(), "{label}: a mesh reads no stream");
            assert_eq!(other.instance_count, 1, "{label}: not the special batch");
            assert_ne!(other.pipeline, draw.pipeline, "{label}");
        }

        // the key: in the pass's range, a pipeline of the kind's own made of its chunk and its stream
        let key = key_of(&scene, draw.pipeline);
        assert_eq!(keys::pass_of(key), Some(pass), "{label}");
        let text = text_of(&scene, draw.pipeline);
        assert!(text.contains("@location(8) kind_offset: vec3f,"), "{label}");
        assert!(text.contains("fn kind_vertex("), "{label}");
        let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
        assert_eq!(
            record.vertex_strides,
            [24, BLOCKS_STREAM_STRIDE],
            "{label}: the second mesh's layout, then the kind's stream"
        );
        let other = draws
            .iter()
            .find(|other| !std::ptr::eq(**other, draw))
            .expect("a mesh's draw");
        let mesh_key = key_of(&scene, other.pipeline);
        assert_ne!(mesh_key, key);
        assert!(!text_of(&scene, other.pipeline).contains("kind_offset"));
        let mesh = scene.device.inner.pipeline(other.pipeline).expect("made");
        assert_eq!(mesh.vertex_strides, [32], "{label}");
    }
    assert_counts(&scene, log, 0);
}

#[test]
fn a_kind_draws_indirect_with_instances_a_compute_pass_wrote_and_runs_before_and_after_the_geometry_pass(
) {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Culled; BuiltIn] = And(
        Culled {
            made: scene.made,
            ..Culled::default()
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    let (first_runs, later_runs, performed, stated) = (
        kinds.0.first_runs,
        kinds.0.later_runs,
        kinds.0.passes,
        kinds.0.stated,
    );
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the order: the cull before the geometry pass, the pass that reads its depth after it and before the colour;
    // the kind was called once at each place, with the one pass that is there
    let order = order(log);
    let cull = first_at(&order, CULLED_CULL);
    let pyramid = first_at(&order, CULLED_PYRAMID);
    assert_eq!(cull, last_at(&order, CULLED_CULL), "{order:?}");
    assert_eq!(pyramid, last_at(&order, CULLED_PYRAMID), "{order:?}");
    assert!(cull < first_at(&order, GEOMETRY), "{order:?}");
    assert!(last_at(&order, GEOMETRY) < pyramid, "{order:?}");
    assert!(pyramid < first_at(&order, COLOUR), "{order:?}");
    assert_eq!(kinds.0.first_runs - first_runs, 1);
    assert_eq!(kinds.0.later_runs - later_runs, 1);
    assert_eq!(kinds.0.passes - performed, 2);

    let instances = scene
        .host
        .core
        .graph
        .buffer(CULLED_INSTANCES)
        .expect("the instances the cull wrote");
    let args = scene
        .host
        .core
        .graph
        .buffer(CULLED_ARGS)
        .expect("the arguments the cull wrote");
    // the triangles the kind stated for the view's one draw, which both scene passes draw
    let triangles = kinds.0.stated - stated;
    assert_eq!(triangles, CUBE_TRIANGLES * 2);
    for (label, pass) in [(GEOMETRY, Pass::Gbuffer), (COLOUR, Pass::Colour)] {
        // the draws: the mover and the floor direct, the special batch once, indirect, its instances the cull's
        let draws: Vec<&DrawRecord> = draws_of(log, label)
            .filter(|draw| draw.indirect.is_some() || draw.count == CUBE_INDICES)
            .collect();
        assert_eq!(draws.len(), 3, "{label}");
        let own: Vec<&DrawRecord> = draws
            .iter()
            .copied()
            .filter(|draw| draw.indirect.is_some())
            .collect();
        assert_eq!(own.len(), 1, "{label}");
        let draw = own[0];
        assert_eq!(draw.indirect, Some((args.id, 0)), "{label}");
        assert_eq!(bytes_of(&scene, draw.vertex_buffers[0]), FIRST_VERTEX_BYTES);
        assert_eq!(
            bound_buffer(&scene, draw, 2, 0),
            Some(instances.id),
            "{label}: the instances' group is over the cull's buffer"
        );
        for other in draws.iter().filter(|other| other.indirect.is_none()) {
            assert_ne!(
                bound_buffer(&scene, other, 2, 0),
                Some(instances.id),
                "{label}: a mesh's draw reads the packed instances"
            );
            assert_eq!(other.instance_count, 1, "{label}: not the special batch");
            assert_ne!(other.pipeline, draw.pipeline, "{label}: another kind, another key");
        }
        // the key: in the pass's range, the mesh template (the kind fills no hook) for the first mesh's layout
        let key = key_of(&scene, draw.pipeline);
        assert_eq!(keys::pass_of(key), Some(pass), "{label}");
        let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
        assert_eq!(record.vertex_strides, [32], "{label}");
    }
    assert_eq!(log.indirect_draw_count(), 2);
    assert_eq!(log.dispatch_count(), 2, "the cull and the pyramid");
    assert_counts(&scene, log, 2 * triangles);
}

#[test]
fn a_kind_adds_casters_to_the_cascade_the_spot_and_the_point_shadow_passes() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Extra; BuiltIn] = And(
        Extra {
            made: scene.made,
            ..Extra::default()
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    let rows = kinds.0.rows;
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();

    // the order: its kernel before the shadow maps it adds casters to
    let order = order(log);
    assert!(first_at(&order, EXTRA_KERNEL) < first_at(&order, CASCADE), "{order:?}");

    let worlds = scene
        .host
        .core
        .graph
        .buffer(EXTRA_WORLDS)
        .expect("the worlds the kernel wrote");
    let mut added = 0;
    for (label, pass) in [
        (CASCADE, Pass::Shadows),
        (SPOT, Pass::LocalShadows),
        (POINT, Pass::LocalShadows),
    ] {
        let mut passes = 0;
        for device_pass in log.passes.iter().filter(|pass| pass.label == label) {
            passes += 1;
            // one caster of the kind's in every row drawn: the second mesh, its instances the kernel's worlds
            let own: Vec<&DrawRecord> = device_pass
                .draws
                .iter()
                .filter(|draw| bound_buffer(&scene, draw, 2, 0) == Some(worlds.id))
                .collect();
            assert_eq!(own.len(), 1, "{label}");
            let draw = own[0];
            assert_eq!(bytes_of(&scene, draw.vertex_buffers[0]), SECOND_VERTEX_BYTES);
            assert_eq!(
                (draw.count, draw.first_instance, draw.instance_count),
                (CUBE_INDICES, 0, EXTRA_INSTANCES),
                "{label}"
            );
            added += 1;
            // the row's other casters are the stage's, from the pass's own instances
            let others: Vec<&DrawRecord> = device_pass
                .draws
                .iter()
                .filter(|other| !std::ptr::eq(*other, draw))
                .collect();
            assert!(!others.is_empty(), "{label}: the stage's casters");
            // the key: in the pass's range, a caster pipeline made of the kind's chunk
            let key = key_of(&scene, draw.pipeline);
            assert_eq!(keys::pass_of(key), Some(pass), "{label}");
            assert!(text_of(&scene, draw.pipeline).contains("The extra casters' vertex stage."));
            for other in others {
                assert_eq!(bytes_of(&scene, other.vertex_buffers[0]), FIRST_VERTEX_BYTES);
                assert_ne!(other.pipeline, draw.pipeline, "{label}");
                assert!(!text_of(&scene, other.pipeline).contains("extra casters"));
            }
        }
        assert!(passes > 0, "{label}: a row drawn this frame");
    }
    // every row the kind added casters to drew them
    assert_eq!(added, kinds.0.rows - rows);
    assert_counts(&scene, log, 0);
}

/// The shadow rows the scene wants drawn in its first frame: two cascades, the spot map and the point light's six
/// faces.
const SHADOW_ROWS: usize = 9;

/// The device passes of the log that draw a shadow row.
fn shadow_rows(log: &DrawLog) -> usize {
    log.passes
        .iter()
        .filter(|pass| [CASCADE, SPOT, POINT].contains(&pass.label.as_str()))
        .count()
}

#[test]
fn the_shadow_passes_leave_the_graphs_room_to_the_passes_a_kind_says_it_will_declare() {
    // the kind's passes fill the graph but for the scene's four and a few rows of shadow maps
    let count = MAX_PASSES - 4 - 6;
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Greedy; BuiltIn] = And(
        Greedy {
            count,
            tells: true,
            performed: 0,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    // every frame fits: the shadow passes draw the rows there is room for and leave the others for a later frame
    scene.end(&mut kinds);
    assert_eq!(kinds.0.performed, count, "every pass of the kind's ran");
    let first = shadow_rows(scene.device.inner.log());
    assert!(first > 0 && first < SHADOW_ROWS, "{first} rows of {SHADOW_ROWS}");
    assert!(scene.host.core.graph.order().count() <= MAX_PASSES);
    for frame in 2..=12 {
        scene.begin();
        scene.end(&mut kinds);
        assert_eq!(kinds.0.performed, frame * count);
    }
    // and the rows left out were drawn in the frames after: every kind of map has been
    let log = scene.device.inner.log();
    for label in [CASCADE, SPOT, POINT] {
        assert!(draws_of(log, label).next().is_some(), "{label} drew");
    }
    assert!(shadow_rows(log) >= SHADOW_ROWS);

    // a frame that asks for the many lights leaves them the room their chains take
    let mut asking = Scene::new();
    asking.host.settings.many_lights = many_lights::LOW;
    asking.host.settings.tier_flags |= tier_flags::MANY_LIGHTS;
    // (made before: a frame of the scene was begun as it was)
    let mut kinds: render_core::kinds![Greedy; BuiltIn] = And(
        Greedy {
            count,
            tells: true,
            performed: 0,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&asking.host.capacities));
    asking.begin();
    asking.end(&mut kinds);
    let asked = shadow_rows(asking.device.inner.log());
    assert!(asked < first, "{asked} rows beside the module's room, {first} without");

    // a kind that declares as many and does not say so: the shadow passes take the room, and the frame's graph is full
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Greedy; BuiltIn] = And(
        Greedy {
            count,
            tells: false,
            performed: 0,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.host.plan();
    assert_ne!(scene.execute(&mut kinds), Status::Ok);
    assert_eq!(kinds.0.performed, 0);
    // the frame's error names the kind and what it did not say, not whichever pass found the graph full
    let understated = GraphError {
        kind: GraphErrorKind::TooMany,
        pass: "greedy",
        resource: "passes_wanted",
    };
    assert_eq!(scene.host.core.graph.error(), Some(understated));

    // and so does a kind that declares two passes it did not say, in a frame with room for them: what it says is
    // what the shadow passes budget with, so the same kind would fail a frame of more shadow rows in a pass of
    // another module's (the tone map's, the present's)
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Greedy; BuiltIn] = And(
        Greedy {
            count: 2,
            tells: false,
            performed: 0,
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.host.plan();
    assert_eq!(scene.execute(&mut kinds), Status::BadArgument);
    assert_eq!(scene.host.core.graph.error(), Some(understated));
    assert_eq!(kinds.0.performed, 0, "no pass of the frame ran");
    // said, it draws
    kinds.0.tells = true;
    scene.begin();
    scene.end(&mut kinds);
    assert_eq!(kinds.0.performed, 2);
}

#[test]
fn a_kind_draws_from_buffers_of_its_own_indexed_or_not_direct_or_indirect_in_views_and_shadow_rows(
) {
    let mut scene = Scene::new();
    let own = Own::new(&mut scene);
    let b = own.buffers;
    let mut kinds: render_core::kinds![Own; BuiltIn] = And(own, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    let (views, rows, stated_rows) = (kinds.0.stated_views, kinds.0.rows, kinds.0.stated_rows);
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    let mut stated = 0;

    // the views: after the batch stage's ranges, a draw of three vertices and an indirect one, not indexed, from
    // its vertices and its stream, with its own instance record
    assert_eq!(kinds.0.stated_views - views, 1, "one view planned");
    for (label, pass) in [(GEOMETRY, Pass::Gbuffer), (COLOUR, Pass::Colour)] {
        let own: Vec<&DrawRecord> = draws_of(log, label)
            .filter(|draw| draw.vertex_buffers[0] == b.vertices.id)
            .collect();
        assert_eq!(own.len(), 2, "{label}");
        for draw in &own {
            assert_eq!(draw.vertex_buffers[1], b.stream.id, "{label}");
            assert!(draw.index_buffer.is_null(), "{label}: not indexed");
            assert_eq!(draw.index_format, None, "{label}");
            assert_eq!(bound_buffer(&scene, draw, 2, 0), Some(b.instances.id));
            let key = key_of(&scene, draw.pipeline);
            assert_eq!(keys::pass_of(key), Some(pass), "{label}");
            assert!(text_of(&scene, draw.pipeline).contains("The own-buffer kind's vertex stage."));
            let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
            assert_eq!(record.vertex_strides, [12, OWN_STREAM_STRIDE], "{label}");
        }
        assert_eq!(own[0].indirect, None);
        assert_eq!(
            (own[0].first, own[0].count, own[0].first_instance, own[0].instance_count),
            (3, 3, 0, 1),
            "{label}"
        );
        assert_eq!(own[1].indirect, Some((b.args.id, u64::from(OWN_VIEW_ARGS))));
        stated += 1;
        // the draws before them are the meshes', with the packed instances
        let before: Vec<&DrawRecord> = draws_of(log, label)
            .take_while(|draw| draw.vertex_buffers[0] != b.vertices.id)
            .filter(|draw| draw.count == CUBE_INDICES)
            .collect();
        assert_eq!(before.len(), 3, "{label}: the mover, the floor and the special batch");
        for draw in before {
            assert_ne!(bound_buffer(&scene, draw, 2, 0), Some(b.instances.id));
            assert!(!draw.index_buffer.is_null(), "{label}");
        }
    }

    // the shadow rows: an indexed draw (16-bit) of six indices and an indirect indexed one, from its buffers and
    // its stream, its worlds and its fades in the instances' group
    let mut added = 0;
    for (label, pass) in [
        (CASCADE, Pass::Shadows),
        (SPOT, Pass::LocalShadows),
        (POINT, Pass::LocalShadows),
    ] {
        let mut passes = 0;
        for device_pass in log.passes.iter().filter(|pass| pass.label == label) {
            passes += 1;
            let own: Vec<&DrawRecord> = device_pass
                .draws
                .iter()
                .filter(|draw| draw.vertex_buffers[0] == b.vertices.id)
                .collect();
            assert_eq!(own.len(), 2, "{label}");
            for draw in &own {
                assert_eq!(draw.vertex_buffers[1], b.stream.id, "{label}");
                assert_eq!(draw.index_buffer, b.indices.id, "{label}");
                assert_eq!(draw.index_format, Some(IndexFormat::Uint16), "{label}");
                assert_eq!(bound_buffer(&scene, draw, 2, 0), Some(b.worlds.id), "{label}");
                assert_eq!(bound_buffer(&scene, draw, 2, 1), Some(b.fades.id), "{label}");
                let key = key_of(&scene, draw.pipeline);
                assert_eq!(keys::pass_of(key), Some(pass), "{label}");
                assert!(text_of(&scene, draw.pipeline).contains("The own-buffer kind's caster stage."));
                let record = scene.device.inner.pipeline(draw.pipeline).expect("made");
                assert_eq!(record.vertex_strides, [12, OWN_STREAM_STRIDE], "{label}");
            }
            assert_eq!(own[0].indirect, None);
            assert_eq!(
                (own[0].first, own[0].count, own[0].base_vertex, own[0].instance_count),
                (0, OWN_CASTER_INDICES, OWN_BASE_VERTEX, 1),
                "{label}"
            );
            assert_eq!(own[1].indirect, Some((b.args.id, 0)), "{label}");
            added += 1;
            // the stage's casters in the row read the pass's own worlds
            let others = device_pass
                .draws
                .iter()
                .filter(|draw| draw.vertex_buffers[0] != b.vertices.id);
            for draw in others {
                assert_ne!(bound_buffer(&scene, draw, 2, 0), Some(b.worlds.id), "{label}");
            }
        }
        assert!(passes > 0, "{label}: a row drawn this frame");
    }
    assert_eq!(added, kinds.0.rows - rows);
    stated += kinds.0.stated_rows - stated_rows;
    assert_eq!(log.indirect_draw_count() as u32, 2 + added);
    assert_counts(&scene, log, stated);
}
