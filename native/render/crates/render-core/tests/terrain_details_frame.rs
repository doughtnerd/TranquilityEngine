//! A terrain's details' frame (task D17a part 2; rulings R113, R136, R137 and R138), on the null device through the
//! engine's table of kinds, in a scene whose drawables and terrain all stand still: what draws a shadow map again
//! is the details alone.
//!
//! - **In a view** a row of table 30 is one instanced draw a submesh of its mesh, over the row's slots of the
//!   instances' buffer, unless the view's planes or its kind's distance rule it out.
//! - **The frame's records** hold this frame's eye, time and wind and the frame before's (the motion vectors' side:
//!   what the frame before drew), and after a gap this frame's twice.
//! - **The instances** are copied from the host's buffer when the copy or the buffer is new, a row's range when the
//!   row is written or draws for the first time, and not at all in a steady frame. A buffer that is new draws in
//!   its first frame.
//! - **In a shadow map** the rows that cast are drawn in the passes that draw movers, every frame; the pass of the
//!   still casters never holds a detail, whatever the camera does.
//! - What cannot be drawn is counted and said once.
//!
//! Nothing here runs a shader: the null device records what is bound and drawn, not what it looks like.

mod gbuffer_host;
mod kinds_host;
mod terrain_details_host;
mod terrain_host;

use gbuffer_host::common;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{mesh_flags, pass_kind, pass_which, terrain_detail_flags, terrain_flags};
use render_abi::{CascadeView, Material, Pass, TerrainDetail};
use render_core::passes::kinds::BuiltIn;
use render_core::terrain::details::layout::*;
use render_core::terrain::details::plan::LeftOut;
use render_core::terrain::details::{names, LEFT_OUT_TEXT};
use render_device::{BufferId, FrontFace, IndexFormat};
use render_null::DrawLog;
use terrain_details_host::{details, draws, Details, ARENA, FAR, NEAR, SIDE, SLOTS};
use terrain_host::{drawn, written, CORNER, WARM};

const MAPS: [&str; 3] = [CASCADE, SPOT, POINT];
const TERRAIN_LIVE: u16 =
    terrain_flags::LIVE | terrain_flags::CASTS | terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL;

fn start() -> (Details, BuiltIn) {
    let mut kinds = BuiltIn::default();
    let mut world = Details::new(&mut kinds);
    world.warm(&mut kinds);
    (world, kinds)
}

fn f32s(words: &[u32]) -> Vec<f32> {
    words.iter().map(|&word| f32::from_bits(word)).collect()
}

/// A draw's index range and instances.
fn ranges(found: &[&render_null::DrawRecord]) -> Vec<(u32, u32, u32, u32)> {
    found.iter().map(|draw| (draw.first, draw.count, draw.first_instance, draw.instance_count)).collect()
}

/// The two buffers a details draw of the frame reads: the frame's records and the instances.
fn buffers(world: &Details, log: &DrawLog) -> (BufferId, BufferId) {
    let draw = draws(world, log, GEOMETRY).first().copied().expect("a details draw");
    (world.world.buffer(&draw.bind_groups, 2, 8), world.world.buffer(&draw.bind_groups, 2, 9))
}

/// The frame's records as the device was given them in the frame `log` is of.
fn records(world: &mut Details, log: &DrawLog) -> Vec<u32> {
    let writes = world.world.scene.device.take_writes();
    written(&writes, buffers(world, log).0)
}

/// The copies into `slots` of the frame `log` is of: source, offset and size.
fn copies(log: &DrawLog, slots: BufferId) -> Vec<(BufferId, u64, u64)> {
    log.buffer_copies
        .iter()
        .filter(|record| record.copy.destination == slots)
        .map(|record| {
            assert_eq!(record.copy.source_offset, record.copy.destination_offset, "a slot is copied to its own place");
            (record.copy.source, record.copy.source_offset, record.copy.size)
        })
        .collect()
}

#[test]
fn a_view_draws_a_row_in_one_instanced_draw_a_submesh_over_its_slots() {
    let (mut world, mut kinds) = start();
    let log = world.next(&mut kinds);
    let mut seen = None;
    for label in [GEOMETRY, COLOUR] {
        let found = draws(&world, &log, label);
        // the near row's two submeshes over its slots 2 to 4, then the side row's over 9 to 12; the far row is
        // past its kind's distance
        assert_eq!(ranges(&found), [(0, 18, 2, 3), (18, 18, 2, 3), (0, 18, 9, 4), (18, 18, 9, 4)], "{label}");
        for draw in found {
            assert_eq!(draw.index_format, Some(IndexFormat::Uint32), "{label}");
            assert!(draw.indirect.is_none(), "{label}");
            let bound = (world.world.buffer(&draw.bind_groups, 2, 8), world.world.buffer(&draw.bind_groups, 2, 9));
            assert_eq!(*seen.get_or_insert(bound), bound, "{label}: every draw reads the same two buffers");
            // the mesh's own vertices and its tangents' stream
            let strides = &world.world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides;
            assert_eq!(strides[0], 32, "{label}: position, normal and UV");
            assert_eq!(strides[1], 16, "{label}: the tangents");
        }
    }
    let (frame, slots) = seen.expect("draws");
    assert_ne!(frame, slots);
    // the two submeshes draw with the two rows of the material run: two pipelines' worth of material blocks is
    // not seen here, but the records are
    let writes = world.world.scene.device.take_writes();
    assert_eq!(writes.iter().filter(|(id, _, _)| *id == frame).count(), 1, "the records are uploaded once a frame");
    let words = written(&writes, frame);
    let material = common::row(world.material);
    let geometry_flags: u8 =
        common::read(&mut world.world.scene.host.core, Material::DESC.id, Material::geometry_flags.index(), material);
    for at in [NEAR, FAR, SIDE] {
        let chunk = world.chunks[at];
        let record = DETAIL_FRAME_WORDS + world.row(at) as usize * DETAIL_ROW_WORDS;
        let word = |at: usize| &words[record + at..];
        // its terrain's matrix: upright at its corner
        let world_words = f32s(&word(DETAIL_ROW_WORLD)[..DETAIL_ROW_WORLD_WORDS]);
        assert_eq!(world_words[..9], [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0], "row {at}: its terrain's axes");
        assert_eq!(world_words[9..], CORNER, "row {at}: its terrain's place");
        assert_eq!(word(DETAIL_ROW_GEOMETRY_FLAGS)[0], u32::from(geometry_flags), "row {at}");
        assert_eq!(f32::from_bits(word(DETAIL_ROW_DISTANCE)[0]), chunk.distance, "row {at}");
        assert_eq!(f32s(&word(DETAIL_ROW_HEALTHY)[..3]), chunk.healthy, "row {at}");
        assert_eq!(f32s(&word(DETAIL_ROW_DRY)[..3]), chunk.dry, "row {at}");
        // its own columns of revision 13: the kind's sway, the tier's density, the mesh's height
        let kind = [DETAIL_ROW_SWAY, DETAIL_ROW_DENSITY, DETAIL_ROW_HEIGHT].map(|w| f32::from_bits(word(w)[0]));
        assert_eq!(kind, chunk.kind, "row {at}");
        // the near row alone keeps its mesh's normals on a back face (K77)
        assert_eq!(word(DETAIL_ROW_KEEPS_NORMALS)[0], u32::from(at == NEAR), "row {at}");
    }
    assert_eq!(words.len(), DETAIL_FRAME_WORDS + 4 * DETAIL_ROW_WORDS, "the header and the rows up to the third");
    assert_eq!(details(&kinds).plan().drawn(), (3, 9), "three rows, nine instances before the fade");
    assert_eq!(details(&kinds).plan().left_out, LeftOut::default());
    // a steady frame makes no buffer of the details' anew
    for name in [names::FRAME, names::SLOTS, names::INSTANCE, names::WORLDS] {
        assert!(!log.made.iter().any(|made| made.label.contains(name)), "{name} was made again");
    }
}

#[test]
fn a_row_past_its_kinds_distance_or_behind_a_views_plane_is_not_drawn() {
    let (mut world, mut kinds) = start();
    let first = |world: &Details, log: &DrawLog| -> Vec<u32> {
        let mut rows: Vec<u32> = draws(world, log, GEOMETRY).iter().map(|draw| draw.first_instance).collect();
        rows.dedup();
        rows
    };
    let log = world.next(&mut kinds);
    assert_eq!(first(&world, &log), [2, 9], "the far row is 58 m away, its kind ends at 40");
    // the camera goes to the far row: it draws, and the near row, now 50 m away, does not
    world.inputs.eye = [34.0, 2.0, 44.0];
    let log = world.next(&mut kinds);
    assert_eq!(first(&world, &log), [6, 9]);
    // the kind reaches further: the near row again, without its row being anywhere else
    world.begin();
    world.chunks[NEAR].distance = 60.0;
    world.write(NEAR);
    let log = world.finish(&mut kinds);
    assert_eq!(first(&world, &log), [2, 6, 9]);
    // a plane the side row (18 m to 22 m along x) is wholly behind: x <= 10
    world.world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 10.0]);
    world.inputs.eye = [0.0, 2.0, -10.0];
    let log = world.next(&mut kinds);
    assert_eq!(first(&world, &log), [2], "the far row is past its distance again, the side row behind the plane");
    // and a row with no instance draws nothing
    world.begin();
    world.put(NEAR, TerrainDetail::instance_count.index(), 0u32);
    let log = world.finish(&mut kinds);
    assert!(draws(&world, &log, GEOMETRY).is_empty());
    assert_eq!(details(&kinds).plan().left_out, LeftOut::default(), "an empty row is not left out: it is empty");
}

#[test]
fn the_records_hold_this_frames_eye_time_and_wind_and_the_frame_befores() {
    let (mut world, mut kinds) = start();
    let header = |world: &mut Details, kinds: &mut BuiltIn| -> Vec<f32> {
        let log = world.next(kinds);
        f32s(&records(world, &log)[..DETAIL_FRAME_WORDS])
    };
    let halves = |words: &[f32]| -> ([f32; 4], [f32; 4], [f32; 4], [f32; 4], [f32; 2]) {
        let four = |at: usize| [words[at], words[at + 1], words[at + 2], words[at + 3]];
        (
            four(DETAIL_FRAME_EYE),
            four(DETAIL_FRAME_PREV_EYE),
            four(DETAIL_FRAME_WIND),
            four(DETAIL_FRAME_PREV_WIND),
            [words[DETAIL_FRAME_PULSE], words[DETAIL_FRAME_PREV_PULSE]],
        )
    };
    // a steady frame: both halves are the frame's
    let steady = header(&mut world, &mut kinds);
    let (now, before, wind, wind_before, pulse) = halves(&steady);
    assert_eq!(now, [0.0, 2.0, -10.0, 0.0], "the main camera's eye and the time");
    assert_eq!((before, wind_before), (now, wind));
    assert_eq!(wind, [1.0, 0.0, 0.5, 0.25]);
    assert_eq!(pulse, [0.2, 0.2]);

    // the time jumps (a tab that slept): nothing was drawn to move from, so the frame before's values are this
    // frame's
    world.inputs.time = 10.0;
    world.inputs.wind = [0.6, 0.8, 0.7, 0.5];
    world.inputs.pulse = 0.3;
    world.inputs.eye = [1.0, 2.0, -9.0];
    let jumped = header(&mut world, &mut kinds);
    let (now, before, wind, wind_before, pulse) = halves(&jumped);
    assert_eq!(now, [1.0, 2.0, -9.0, 10.0]);
    assert_eq!((before, wind_before, pulse), (now, wind, [0.3, 0.3]), "after a gap the two halves are one");

    // the next frame, a sixtieth later: the camera, the wind and the render origin moved. The frame before's half
    // is what that frame drew with, its eye in this frame's render space
    world.inputs.time = 10.0 + 1.0 / 60.0;
    world.inputs.wind = [0.0, 1.0, 0.9, 0.1];
    world.inputs.pulse = 0.4;
    world.inputs.origin = [5.0, 0.0, -3.0];
    world.inputs.eye = [-3.5, 2.0, -5.5];
    let moved = header(&mut world, &mut kinds);
    let (now, before, wind, wind_before, pulse) = halves(&moved);
    assert_eq!(now, [-3.5, 2.0, -5.5, (10.0f64 + 1.0 / 60.0) as f32]);
    assert_eq!(before, [1.0 - 5.0, 2.0, -9.0 + 3.0, 10.0], "the frame before's eye, less the origin's step");
    assert_eq!((wind, wind_before), ([0.0, 1.0, 0.9, 0.1], [0.6, 0.8, 0.7, 0.5]));
    assert_eq!(pulse, [0.4, 0.3]);
    assert_eq!(moved[DETAIL_FRAME_ORIGIN..DETAIL_FRAME_ORIGIN + 2], [5.0, -3.0], "the render origin's x and z");

    // the time goes back (a World started again): a gap
    world.inputs.time = 2.0;
    let back = header(&mut world, &mut kinds);
    let (now, before, wind, wind_before, pulse) = halves(&back);
    assert_eq!((before, wind_before, pulse), (now, wind, [0.4, 0.4]));
    // and a step of just the longest kept
    world.inputs.time = 2.0 + DETAIL_GAP_SECONDS;
    let kept = header(&mut world, &mut kinds);
    assert_eq!((kept[DETAIL_FRAME_TIME], kept[DETAIL_FRAME_PREV_TIME]), (2.25, 2.0));
    world.inputs.time += DETAIL_GAP_SECONDS + 0.001;
    let lost = header(&mut world, &mut kinds);
    assert_eq!(lost[DETAIL_FRAME_TIME], lost[DETAIL_FRAME_PREV_TIME]);
}

#[test]
fn the_instances_are_copied_whole_when_new_a_range_when_a_row_changes_and_not_in_a_steady_frame() {
    let mut kinds = BuiltIn::default();
    let mut world = Details::new(&mut kinds);
    // the far row's mesh is on its way: the row is there, its slots are written, it does not draw
    let late = world.another_mesh();
    world.mesh_flags(late, 0);
    world.put(FAR, TerrainDetail::mesh.index(), late);
    let host = world.given[0].given.buffer;
    let size = u64::from(SLOTS) * DETAIL_SLOT_BYTES;

    // the first frame: the copy is new, so the host's whole buffer is copied
    let log = world.finish(&mut kinds);
    let whole: Vec<_> = log.buffer_copies.iter().filter(|record| record.copy.source == host).collect();
    assert_eq!(whole.len(), 1);
    let slots = whole[0].copy.destination;
    assert_eq!(copies(&log, slots), [(host, 0, size)]);
    assert_eq!(details(&kinds).copies(), [1, 0]);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 1, buffers: 0 }, "the far row has no mesh yet");
    for _ in 0..WARM {
        world.frame(&mut kinds);
    }
    // steady frames copy nothing, whatever the time and the camera do
    for step in 0..3 {
        world.inputs.time += 1.0 / 60.0;
        world.inputs.eye[0] += 0.5 * step as f32;
        let log = world.next(&mut kinds);
        assert_eq!(buffers(&world, &log).1, slots, "the draws read the copy");
        assert_eq!(copies(&log, slots), [], "a steady frame copies nothing");
    }
    assert_eq!(details(&kinds).copies(), [1, 0]);
    if let Some(bytes) = world.world.scene.device.inner.buffer_bytes(slots) {
        let held: Vec<u32> = bytes.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        assert_eq!(held, world.slots);
    }

    // the plugin hands the near chunk again, with two instances: the host writes its range and its row, and the
    // core copies the two instances and no slot before them (a row's range is its instances: no head, revision 13)
    world.begin();
    world.chunks[NEAR].count = 2;
    world.fill(NEAR);
    world.upload(2, 2);
    world.write(NEAR);
    let log = world.finish(&mut kinds);
    assert_eq!(copies(&log, slots), [(host, 2 * DETAIL_SLOT_BYTES, 2 * DETAIL_SLOT_BYTES)]);
    assert_eq!(ranges(&draws(&world, &log, GEOMETRY))[0], (0, 18, 2, 2));
    assert_eq!(copies(&world.next(&mut kinds), slots), [], "once");

    // the far chunk's instances change while its mesh is still on its way: nothing draws them, nothing is copied
    world.begin();
    world.chunks[FAR].kind = [0.1, 0.2, 0.3];
    world.fill(FAR);
    world.upload(6, 2);
    world.write(FAR);
    world.put(FAR, TerrainDetail::mesh.index(), late);
    let log = world.finish(&mut kinds);
    assert_eq!(copies(&log, slots), []);
    // its mesh arrives, its row is not written again: its range is copied in the frame it first draws
    world.inputs.eye = [34.0, 2.0, 30.0];
    world.begin();
    world.mesh_flags(late, mesh_flags::LIVE);
    let log = world.finish(&mut kinds);
    assert_eq!(copies(&log, slots), [(host, 6 * DETAIL_SLOT_BYTES, 2 * DETAIL_SLOT_BYTES)]);
    assert_eq!(details(&kinds).plan().left_out, LeftOut::default());
    assert_eq!(copies(&world.next(&mut kinds), slots), [], "once");
    assert_eq!(details(&kinds).copies(), [1, 2]);

    // the device's buffer of the handle is another (the host made it again): copied whole, into the same copy
    let again = world.give(2, SLOTS);
    let log = world.next(&mut kinds);
    assert_eq!(copies(&log, slots), [(again, 0, size)]);
    assert_eq!(copies(&world.next(&mut kinds), slots), []);

    // the host's buffer grows: a new copy of its size, filled whole, and the rows draw in that very frame
    world.slots.resize(64 * DETAIL_SLOT_WORDS, 0);
    let grown = world.give(3, 64);
    let before = ranges(&draws(&world, &log, GEOMETRY));
    let log = world.next(&mut kinds);
    assert!(log.made.iter().any(|made| made.label.contains(names::SLOTS)), "a copy of the new size");
    let slots = buffers(&world, &log).1;
    assert_eq!(copies(&log, slots), [(grown, 0, 64 * DETAIL_SLOT_BYTES)]);
    assert_eq!(ranges(&draws(&world, &log, GEOMETRY)), before, "a buffer that is new draws in its first frame");
    assert!(!before.is_empty());
    assert_eq!(details(&kinds).copies(), [3, 2]);
}

/// The shadow rows of the frame just planned: each pass row that is a shadow map's, with what it draws
/// (`pass_which`) and its planes.
fn shadow_rows(world: &mut Details) -> Vec<(u8, u8, Vec<[f32; 4]>)> {
    let core = &mut world.world.scene.host.core;
    let rows = u32::from(core.frame.settings.pass_count);
    let mut out = Vec::new();
    for row in 0..rows as usize {
        let kind: u8 = common::read(core, Pass::DESC.id, Pass::kind.index(), row);
        if ![pass_kind::CASCADE, pass_kind::LOCAL_SPOT, pass_kind::LOCAL_POINT_FACE].contains(&kind) {
            continue;
        }
        let which: u8 = common::read(core, Pass::DESC.id, Pass::which.index(), row);
        let view = usize::from(common::read::<u16>(core, Pass::DESC.id, Pass::view.index(), row));
        let table = CascadeView::DESC.id;
        let floats: [f32; 64] = common::read(core, table, CascadeView::planes.index(), view);
        let count = usize::from(common::read::<u8>(core, table, CascadeView::plane_count.index(), view));
        out.push((kind, which, floats.chunks_exact(4).take(count).map(|p| [p[0], p[1], p[2], p[3]]).collect()));
    }
    out
}

/// Whether the box `b` is wholly behind one of `planes`.
fn behind(b: &[f32; 6], planes: &[[f32; 4]]) -> bool {
    planes.iter().any(|p| {
        let corner = [0, 1, 2].map(|k| if p[k] >= 0.0 { b[k + 3] } else { b[k] });
        p[0] * corner[0] + p[1] * corner[1] + p[2] * corner[2] + p[3] < 0.0
    })
}

#[test]
fn a_detail_casts_in_the_passes_that_draw_movers_and_a_kept_layer_never_holds_one() {
    let (mut world, mut kinds) = start();
    let casts = |world: &Details, log: &DrawLog| MAPS.map(|label| draws(world, log, label).len());
    let near = world.chunks[NEAR].bounds;
    const KINDS: [u8; 3] = [pass_kind::CASCADE, pass_kind::LOCAL_SPOT, pass_kind::LOCAL_POINT_FACE];
    // The details' draws in each shadow pass the device drew, by kind of map, in the order drawn; and what each
    // planned row should hold: two submeshes of the near row in a pass that draws movers and whose planes meet
    // it, nothing in a pass of the still casters. (The far row is past its distance, the side row does not cast.)
    let per_pass = |world: &Details, log: &DrawLog| -> [Vec<usize>; 3] {
        MAPS.map(|label| {
            let passes = log.passes.iter().filter(|pass| pass.label == label);
            passes
                .map(|pass| {
                    let own = |draw: &&render_null::DrawRecord| {
                        world.world.scene.device.module_text(draw.pipeline).contains("detail_slots")
                    };
                    pass.draws.iter().filter(own).count()
                })
                .collect()
        })
    };
    let planned = |rows: &[(u8, u8, Vec<[f32; 4]>)]| -> [Vec<usize>; 3] {
        KINDS.map(|kind| {
            let of_kind = rows.iter().filter(|(k, _, _)| *k == kind);
            of_kind
                .map(|(_, which, planes)| if *which == pass_which::STILL || behind(&near, planes) { 0 } else { 2 })
                .collect()
        })
    };
    let mut drew = [0usize; 3];
    // steady frames, the wind blowing, the camera where it was: every frame the maps over the near row draw their
    // movers, the near row in them, and no pass of the still casters is planned at all
    for step in 0..4 {
        world.inputs.time += 1.0 / 60.0;
        let log = world.next(&mut kinds);
        let rows = shadow_rows(&mut world);
        assert!(!rows.is_empty(), "the details are told as movers every frame");
        assert!(rows.iter().all(|(_, which, _)| *which != pass_which::STILL), "a kept layer stays kept: {rows:?}");
        assert_eq!(per_pass(&world, &log), planned(&rows), "frame {step}");
        for label in MAPS {
            for draw in draws(&world, &log, label) {
                assert_eq!((draw.first_instance, draw.instance_count), (2, 3), "{label}: the near row's slots");
                assert_eq!(draw.count, 18, "{label}: a submesh");
                let bound = (world.world.buffer(&draw.bind_groups, 2, 8), world.world.buffer(&draw.bind_groups, 2, 9));
                assert_eq!(buffers(&world, &log), bound, "{label}: the views' two buffers");
            }
        }
        for (sum, count) in drew.iter_mut().zip(casts(&world, &log)) {
            *sum += count;
        }
    }
    assert!(drew.iter().all(|&count| count != 0), "every kind of map drew the near row: {drew:?}");

    // The camera walks, so what is drawn of the details changes with it, until a cascade's box follows it and its
    // still casters are drawn again: that pass holds no detail, in that frame or any other (R136: the kept layer
    // is a function of the map and the still casters alone)
    let mut redrawn = 0;
    for step in 0..40 {
        world.inputs.time += 1.0 / 60.0;
        world.inputs.eye[0] += 0.25;
        let log = world.next(&mut kinds);
        let rows = shadow_rows(&mut world);
        assert_eq!(per_pass(&world, &log), planned(&rows), "walking, frame {step}");
        redrawn += rows.iter().filter(|(_, which, _)| *which == pass_which::STILL).count();
    }
    assert_ne!(redrawn, 0, "the walk drew a cascade's still casters again");

    // a still caster changes (the terrain's row is written): the maps' still casters are drawn again, in passes
    // that hold no detail
    world.begin();
    world.world.flags(TERRAIN_LIVE);
    let log = world.finish(&mut kinds);
    let rows = shadow_rows(&mut world);
    let still = rows.iter().filter(|(_, which, _)| *which == pass_which::STILL).count();
    assert_ne!(still, 0, "the still casters' passes are planned in this frame: {rows:?}");
    assert_eq!(per_pass(&world, &log), planned(&rows), "the details are in the movers' passes alone");
    assert_ne!(casts(&world, &log), [0; 3]);

    // the near row stops casting: its box is told once more (what it left is drawn again), then no map is drawn
    world.begin();
    world.put(NEAR, TerrainDetail::flags.index(), terrain_detail_flags::LIVE);
    let log = world.finish(&mut kinds);
    assert_eq!(casts(&world, &log), [0; 3]);
    // the spot's map keeps no still casters apart: it held the details, so it is drawn again without them
    assert_ne!(drawn(&log, SPOT), 0, "where the details were is told once more");
    let mut quiet = 0;
    for _ in 0..4 {
        let log = world.next(&mut kinds);
        assert_eq!(casts(&world, &log), [0; 3]);
        quiet = MAPS.map(|label| drawn(&log, label)).iter().sum::<usize>();
    }
    assert_eq!(quiet, 0, "no detail casts: the maps are kept");
    // and the views go on drawing it
    let log = world.next(&mut kinds);
    assert_eq!(draws(&world, &log, GEOMETRY).len(), 4);
}

#[test]
fn what_cannot_be_drawn_is_counted_and_said_once() {
    let (mut world, mut kinds) = start();
    let errors = |world: &mut Details| common::diagnostics(&mut world.world.scene.host.core).errors_reported;
    let said = errors(&mut world);
    let firsts = |world: &Details, log: &DrawLog, label: &str| -> Vec<u32> {
        let mut rows: Vec<u32> = draws(world, log, label).iter().map(|draw| draw.first_instance).collect();
        rows.dedup();
        rows
    };

    // the near row's range runs past the buffer's end: counted, said once, and it casts nothing. (What the
    // cameras planned of it draws nothing either: the chunks leave out a slot past the buffer's end.)
    world.begin();
    world.put(NEAR, TerrainDetail::instance_count.index(), SLOTS);
    let log = world.finish(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 1, buffers: 0 });
    assert_eq!(errors(&mut world), said + 1);
    assert_eq!(MAPS.map(|label| draws(&world, &log, label).len()), [0; 3]);
    let log = world.next(&mut kinds);
    assert_eq!(errors(&mut world), said + 1, "said once, not every frame");
    assert_eq!(firsts(&world, &log, GEOMETRY), [2, 9]);
    world.begin();
    world.put(NEAR, TerrainDetail::instance_count.index(), 3u32);
    world.finish(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut::default());

    // the side row names no slot (slot 0 is no row's)
    world.begin();
    world.put(SIDE, TerrainDetail::first_instance.index(), 0u32);
    let log = world.finish(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 1, buffers: 0 });
    assert_eq!(firsts(&world, &log, GEOMETRY), [2]);
    assert_eq!(errors(&mut world), said + 2);
    // it names another buffer than the frame's first row
    world.begin();
    world.write(SIDE);
    world.put(SIDE, TerrainDetail::instances.index(), ARENA + 1);
    let log = world.finish(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 0, buffers: 1 });
    assert_eq!(firsts(&world, &log, GEOMETRY), [2]);
    assert_eq!(errors(&mut world), said + 3);
    world.begin();
    world.write(SIDE);
    world.finish(&mut kinds);

    // the host gives no buffer: every row is counted, nothing casts, nothing is copied
    let given = std::mem::take(&mut world.given);
    let log = world.next(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 0, buffers: 3 });
    assert_eq!(MAPS.map(|label| draws(&world, &log, label).len()), [0; 3]);
    assert!(log.buffer_copies.is_empty());
    assert_eq!(errors(&mut world), said + 4);
    // it comes back: copied whole in that frame, and everything draws
    world.given = given;
    let log = world.next(&mut kinds);
    assert_eq!(details(&kinds).plan().left_out, LeftOut::default());
    assert_eq!(copies(&log, buffers(&world, &log).1).len(), 1);
    assert_eq!(firsts(&world, &log, GEOMETRY), [2, 9]);
    assert_eq!(errors(&mut world), said + 4);
    // the text ids are the details' own, and the host's words are keyed by them (`listShort.ts`, pinned there by
    // `Results.test.ts`)
    assert_eq!(LEFT_OUT_TEXT, 0x7464_0001);
}

/// The front faces of the details' draws in the passes labelled `label`, waiting the frames a pipeline that is
/// first asked for takes to be made.
fn front_faces(world: &mut Details, kinds: &mut BuiltIn, mut log: DrawLog, label: &str, most: usize) -> Vec<FrontFace> {
    for _ in 0..4 {
        if draws(world, &log, label).len() == most {
            break;
        }
        log = world.next(kinds);
    }
    let found = draws(world, &log, label);
    found.iter().map(|draw| world.world.scene.device.inner.pipeline(draw.pipeline).unwrap().front_face).collect()
}

#[test]
fn a_detail_stands_in_its_terrains_axes_and_a_terrain_with_no_matrix_draws_none() {
    let (mut world, mut kinds) = start();
    let log = world.next(&mut kinds);
    let front = front_faces(&mut world, &mut kinds, log, GEOMETRY, 4);
    assert_eq!(front.len(), 4);

    // the terrain's node turns a quarter about y and doubles its x: its matrix is every row's record's, three axes
    // and a place, and a turn that mirrors nothing changes no draw
    let mut matrix = terrain_host::upright(CORNER);
    (matrix[0], matrix[2]) = (0.0, 2.0);
    (matrix[8], matrix[10]) = (-1.0, 0.0);
    world.begin();
    world.world.place(matrix);
    let log = world.finish(&mut kinds);
    let words = records(&mut world, &log);
    for at in [NEAR, FAR, SIDE] {
        let record = DETAIL_FRAME_WORDS + world.row(at) as usize * DETAIL_ROW_WORDS + DETAIL_ROW_WORLD;
        let held = f32s(&words[record..record + DETAIL_ROW_WORLD_WORDS]);
        assert_eq!(held[..9], [0.0, 0.0, 2.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0], "row {at}: its terrain's axes");
        assert_eq!(held[9..], CORNER, "row {at}: its terrain's place");
    }
    assert_eq!(ranges(&draws(&world, &log, GEOMETRY)), [(0, 18, 2, 3), (18, 18, 2, 3), (0, 18, 9, 4), (18, 18, 9, 4)]);
    assert_eq!(front_faces(&mut world, &mut kinds, log, GEOMETRY, 4), front);

    // a matrix that mirrors (its z axis turned round) mirrors every instance that stands in it: the views' draws
    // and the shadow maps' take the front face turned round
    world.inputs.time += 1.0 / 60.0;
    let log = world.next(&mut kinds);
    let cast = front_faces(&mut world, &mut kinds, log, CASCADE, 2);
    assert!(!cast.is_empty());
    (matrix[8], matrix[10]) = (1.0, 0.0);
    world.begin();
    world.world.place(matrix);
    let log = world.finish(&mut kinds);
    let mirrored = front_faces(&mut world, &mut kinds, log, GEOMETRY, 4);
    assert_eq!(mirrored.len(), 4);
    assert!(mirrored.iter().zip(&front).all(|(now, was)| now != was), "{mirrored:?} and {front:?}");
    world.inputs.time += 1.0 / 60.0;
    let log = world.next(&mut kinds);
    let cast_mirrored = front_faces(&mut world, &mut kinds, log, CASCADE, 2);
    assert_eq!(cast_mirrored.len(), cast.len());
    assert!(cast_mirrored.iter().zip(&cast).all(|(now, was)| now != was), "{cast_mirrored:?} and {cast:?}");

    // a terrain whose matrix is no number places nothing: its rows are left out, counted and said
    let errors = |world: &mut Details| common::diagnostics(&mut world.world.scene.host.core).errors_reported;
    let said = errors(&mut world);
    matrix[13] = f32::NAN;
    world.begin();
    world.world.place(matrix);
    let log = world.finish(&mut kinds);
    assert!(draws(&world, &log, GEOMETRY).is_empty());
    assert_eq!(MAPS.map(|label| draws(&world, &log, label).len()), [0; 3]);
    assert_eq!(details(&kinds).plan().left_out, LeftOut { rows: 3, buffers: 0 });
    assert!(errors(&mut world) > said);
}

#[test]
fn a_submesh_draws_with_the_row_its_slot_is_at_in_the_rows_run_and_the_default_past_it() {
    let (mut world, mut kinds) = start();
    world.next(&mut kinds);
    let material = common::row(world.material) as u32;
    let near = world.row(NEAR);
    let of = |kinds: &BuiltIn, slot: u16| {
        let rows = details(kinds).plan().rows();
        rows.iter().find(|row| row.row == near).expect("the near row draws").material_of(slot)
    };
    // the run is two rows: a submesh's slot is its row in the run, and a slot past the run draws the default
    assert_eq!([0, 1, 2].map(|slot| of(&kinds, slot)), [material, material + 1, 0]);
    // the row's column says the run is one row: the second submesh is past it
    world.begin();
    world.chunks[NEAR].materials = 1;
    world.write(NEAR);
    let log = world.finish(&mut kinds);
    assert_eq!([0, 1].map(|slot| of(&kinds, slot)), [material, 0]);
    assert_eq!(draws(&world, &log, GEOMETRY).len(), 4, "the second submesh draws, with the default material");
    // a count of 0 is one row; a row that names no material draws the default whatever its count
    world.begin();
    world.chunks[NEAR].materials = 0;
    world.write(NEAR);
    world.finish(&mut kinds);
    assert_eq!([0, 1].map(|slot| of(&kinds, slot)), [material, 0]);
    world.begin();
    world.chunks[NEAR].materials = 2;
    world.write(NEAR);
    world.put(NEAR, TerrainDetail::material.index(), 0u32);
    world.finish(&mut kinds);
    assert_eq!([0, 1].map(|slot| of(&kinds, slot)), [0, 0]);
}
