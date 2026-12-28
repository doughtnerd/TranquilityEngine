//! The kept cascade layers after a packet of a new page (`packet_flags::NEW_PAGE`; the question the review of FX20 left
//! open): every layer a caster of the page before reached, and every layer one of the new page reaches, is drawn
//! again in the frame that applies it, and kept from the next on. Through the packet interface: a page's core written
//! and packed, a worker's that applies and plans a core frame, and the pass rows it planned.

mod common;

use render_abi::tables::{
    batch_flags, light_flags, light_kind, material_flags, mesh_flags, packet_flags, pass_kind, pass_which,
    view_flags,
};
use render_abi::{
    drawable_flags, frame_flags, Batch, Drawable, Light, Material, Mesh, PacketHeader, Pass, Submesh, View,
    WireRecord,
};
use render_core::scene::{self, packet};
use render_core::{frame, Capacities, Core, FrameSettings, Status};

const LOG_ROWS: u32 = 16;
/// The one dirty group of the batch, mesh, submesh, material and light tables.
const ALL: u8 = 1;
const RESYNC: u32 = frame_flags::FULL_RESYNC;
const CASCADES: usize = 4;

/// A slab that reaches every cascade, and a small box in the view near the camera.
const WIDE: [f32; 6] = [-300.0, -1.0, -300.0, 300.0, 0.0, 300.0];
const SMALL: [f32; 6] = [-1.0, 0.0, -1.0, 1.0, 2.0, 1.0];

fn capacities() -> Capacities {
    Capacities {
        drawables: 8,
        batches: 8,
        meshes: 8,
        submeshes: 8,
        materials: 8,
        views: 2,
        passes: 24,
        cascades: 8,
        lights: 2,
        instances: 64,
        ranges: 64,
        casters: 32,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

fn row<T>(core: &mut Core, table: u32, column: usize, handle: u32, value: T, group: u8) {
    common::write(core, table, column, common::row(handle), value, group, LOG_ROWS);
}

fn alloc(core: &mut Core, table: u32) -> u32 {
    let handle = scene::try_alloc(&mut core.scene, table);
    assert_ne!(handle, 0);
    handle
}

/// A still caster whose box is `local`, with a mesh, a material and a batch of its own.
fn caster(core: &mut Core, local: [f32; 6]) -> u32 {
    let of = kind_of_caster(core, local);
    drawn_as(core, of, 0.0)
}

/// A mesh whose box is `local`, with a material and a batch of its own: the mesh and the batch.
fn kind_of_caster(core: &mut Core, local: [f32; 6]) -> (u32, u32) {
    let (mesh, submesh, material, batch) = (
        alloc(core, Mesh::DESC.id),
        alloc(core, Submesh::DESC.id),
        alloc(core, Material::DESC.id),
        alloc(core, Batch::DESC.id),
    );
    row(core, Mesh::DESC.id, Mesh::flags.index(), mesh, mesh_flags::LIVE, ALL);
    row(core, Mesh::DESC.id, Mesh::local_bounds.index(), mesh, local, ALL);
    row(core, Submesh::DESC.id, Submesh::material_slot.index(), submesh, 0u16, ALL);
    row(core, Material::DESC.id, Material::flags.index(), material, material_flags::CASTS, ALL);
    let flags = batch_flags::LIVE | batch_flags::CAST_SHADOW;
    row(core, Batch::DESC.id, Batch::flags.index(), batch, flags, ALL);
    row(core, Batch::DESC.id, Batch::mesh.index(), batch, mesh, ALL);
    row(core, Batch::DESC.id, Batch::material.index(), batch, material, ALL);
    row(core, Batch::DESC.id, Batch::submesh_first.index(), batch, common::row(submesh) as u32, ALL);
    row(core, Batch::DESC.id, Batch::submesh_count.index(), batch, 1u16, ALL);
    (mesh, batch)
}

/// The matrix of a drawable `x` along X.
fn at(x: f32) -> [f32; 16] {
    let mut world = [0.0f32; 16];
    (world[0], world[5], world[10], world[15]) = (1.0, 1.0, 1.0, 1.0);
    world[12] = x;
    world
}

/// A drawable of `mesh` and `batch`, `x` along X.
fn drawn_as(core: &mut Core, (mesh, batch): (u32, u32), x: f32) -> u32 {
    let drawable = alloc(core, Drawable::DESC.id);
    let world = at(x);
    let batches = [common::row(batch) as u32; 8];
    let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
    let (state, shape) = (common::group("FLAGS"), common::group("MESH"));
    row(core, Drawable::DESC.id, Drawable::flags.index(), drawable, flags, state);
    row(core, Drawable::DESC.id, Drawable::layer_mask.index(), drawable, u32::MAX, state);
    row(core, Drawable::DESC.id, Drawable::vis_slot.index(), drawable, u32::MAX, state);
    row(core, Drawable::DESC.id, Drawable::mesh.index(), drawable, mesh, shape);
    row(core, Drawable::DESC.id, Drawable::level_batch.index(), drawable, batches, shape);
    row(core, Drawable::DESC.id, Drawable::caster_batch.index(), drawable, batches, shape);
    row(core, Drawable::DESC.id, Drawable::world.index(), drawable, world, common::group("TRANSFORM"));
    drawable
}

fn move_to(core: &mut Core, drawable: u32, x: f32) {
    let group = common::group("TRANSFORM");
    row(core, Drawable::DESC.id, Drawable::world.index(), drawable, at(x), group);
}

/// The page's cascaded sun, its first light.
fn sun(core: &mut Core) {
    let light = alloc(core, Light::DESC.id);
    let flags = light_flags::LIVE
        | light_flags::ENABLED
        | light_flags::CASTS_SHADOWS
        | light_flags::MAIN
        | light_flags::CASCADED;
    row(core, Light::DESC.id, Light::flags.index(), light, flags, ALL);
    row(core, Light::DESC.id, Light::kind.index(), light, light_kind::DIRECTIONAL, ALL);
    row(core, Light::DESC.id, Light::direction.index(), light, [0.3f32, -1.0, 0.2, 0.0], ALL);
}

/// One frame of `page` as its packet: the camera's view row, then `writes`.
fn page_frame(page: &mut Core, number: u32, flags: u32, writes: impl FnOnce(&mut Core)) -> Vec<u8> {
    page_frame_at(page, number, flags, [0.0; 3], writes)
}

/// [`page_frame`] with the render origin at `render_origin`.
fn page_frame_at(
    page: &mut Core,
    number: u32,
    flags: u32,
    render_origin: [f64; 3],
    writes: impl FnOnce(&mut Core),
) -> Vec<u8> {
    let settings = FrameSettings {
        render_origin,
        settle_frames: 10,
        frame: number,
        flags: flags | frame_flags::CORE_FRAME,
        view_count: 1,
        shadow_quality: 2,
        shadow_map_log2: 11,
        shadow_cascades: CASCADES as u8,
        cascaded_lights: 1,
        cascade_lambda: 0.8,
        shadow_distance: 150.0,
        ..FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(page, &capacities(), &settings), Status::Ok);
    // a camera at (0, 2, -10) that looks along +Z
    let view = [1.0f32, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0];
    let mut projection = [0.0f32; 16];
    (projection[0], projection[5]) = (0.974_278_6, 1.732_050_8);
    // SAFETY (each write): `cell` checked the row; each column is named with its own type.
    unsafe {
        let table = View::DESC.id;
        common::cell::<u16>(page, table, View::flags.index(), 0).write(view_flags::MAIN);
        common::cell::<[f32; 16]>(page, table, View::view_matrix.index(), 0).write(view);
        common::cell::<[f32; 16]>(page, table, View::projection.index(), 0).write(projection);
        common::cell::<f32>(page, table, View::near.index(), 0).write(0.1);
        common::cell::<f32>(page, table, View::far.index(), 0).write(1000.0);
    }
    writes(page);
    let mut out = vec![0u8; 1 << 20];
    let length = packet::pack(page, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    out
}

/// The worker's frame: the packet applied and planned. Returns, by cascade, whether its still casters are drawn again.
fn worker_frame(worker: &mut Core, bytes: &[u8]) -> [bool; CASCADES] {
    let (capacities, settings) = packet::frame_records(bytes).expect("a packet's records");
    assert_eq!(frame::frame_begin(worker, &capacities, &settings), Status::Ok);
    assert!(packet::apply(worker, bytes));
    frame::plan(worker);
    let mut drawn = [false; CASCADES];
    for at in 0..worker.frame.summary.pass_count as usize {
        let kind: u8 = common::read(worker, Pass::DESC.id, Pass::kind.index(), at);
        let which: u8 = common::read(worker, Pass::DESC.id, Pass::which.index(), at);
        let layer: u16 = common::read(worker, Pass::DESC.id, Pass::target_layer.index(), at);
        if kind == pass_kind::CASCADE && which != pass_which::MOVING {
            drawn[layer as usize] = true;
        }
    }
    drawn
}

/// Whether the worker's last frame drew a cascade's movers apart.
fn drew_movers(worker: &mut Core) -> bool {
    (0..worker.frame.summary.pass_count as usize).any(|at| {
        let kind: u8 = common::read(worker, Pass::DESC.id, Pass::kind.index(), at);
        let which: u8 = common::read(worker, Pass::DESC.id, Pass::which.index(), at);
        kind == pass_kind::CASCADE && which == pass_which::MOVING
    })
}

fn of_a_new_page(mut packet: Vec<u8>) -> Vec<u8> {
    let mut header = PacketHeader::decode(&packet).unwrap();
    header.flags |= packet_flags::NEW_PAGE;
    header.encode_into(&mut packet).unwrap();
    packet
}

/// A worker that keeps its cascades of a page with the casters `before`, then takes the first packet of a new page
/// with the casters `after`: the layers drawn again in that frame.
fn redrawn(before: &[[f32; 6]], after: &[[f32; 6]]) -> [bool; CASCADES] {
    let (mut page, mut worker) = (common::core(), common::core());
    let bytes = page_frame(&mut page, 1, 0, |core| {
        sun(core);
        before.iter().for_each(|&local| {
            caster(core, local);
        });
    });
    assert_eq!(worker_frame(&mut worker, &bytes), [true; CASCADES], "the first frame draws every layer");
    for number in 2..=3 {
        let drawn = worker_frame(&mut worker, &page_frame(&mut page, number, 0, |_| {}));
        assert_eq!(drawn, [false; CASCADES], "a still scene keeps its layers");
    }
    assert_eq!(worker.frame.summary.cascade_count as usize, CASCADES);

    let mut page = common::core();
    let bytes = page_frame(&mut page, 4, RESYNC, |core| {
        sun(core);
        after.iter().for_each(|&local| {
            caster(core, local);
        });
    });
    let drawn = worker_frame(&mut worker, &of_a_new_page(bytes));
    let next = worker_frame(&mut worker, &page_frame(&mut page, 5, 0, |_| {}));
    assert_eq!(next, [false; CASCADES], "the frame after keeps them again");
    drawn
}

/// A caster of a new page counts as settled, as any first seen does (`casters/owners.rs`; the register's D34):
/// whatever the drawable that had its row did, and wherever the origin of the page before was.
#[test]
fn a_still_caster_of_a_new_page_is_no_mover_for_the_one_that_had_its_row_nor_for_another_origin() {
    for (moves, origin) in [(true, [0.0; 3]), (false, [64.0, 0.0, 0.0])] {
        let (mut page, mut worker) = (common::core(), common::core());
        let mut held = 0;
        let bytes = page_frame(&mut page, 1, 0, |core| {
            sun(core);
            held = caster(core, SMALL);
        });
        worker_frame(&mut worker, &bytes);
        for number in 2..=4 {
            let bytes = page_frame(&mut page, number, 0, |core| {
                if moves {
                    move_to(core, held, number as f32 * 0.1);
                }
            });
            worker_frame(&mut worker, &bytes);
        }
        assert_eq!(drew_movers(&mut worker), moves);

        let mut page = common::core();
        let bytes = page_frame_at(&mut page, 5, RESYNC, origin, |core| {
            sun(core);
            assert_eq!(caster(core, SMALL), held, "the new page hands out the same row");
        });
        worker_frame(&mut worker, &of_a_new_page(bytes));
        assert!(!drew_movers(&mut worker), "moved before: {moves}, origin {origin:?}");
        let bytes = page_frame_at(&mut page, 6, 0, origin, |_| {});
        worker_frame(&mut worker, &bytes);
        assert!(!drew_movers(&mut worker), "the frame after: moved before: {moves}, origin {origin:?}");
    }
}

#[test]
fn every_layer_a_caster_of_the_page_before_reached_is_drawn_again() {
    // the caster in its row is a small one now
    assert_eq!(redrawn(&[WIDE], &[SMALL]), [true; CASCADES]);
    // its row is not in use any more
    assert_eq!(redrawn(&[SMALL, WIDE], &[SMALL]), [true; CASCADES]);
    // nothing casts any more
    assert_eq!(redrawn(&[WIDE], &[]), [true; CASCADES]);
}

#[test]
fn every_layer_a_caster_of_the_new_page_reaches_is_drawn_again() {
    assert_eq!(redrawn(&[SMALL], &[WIDE]), [true; CASCADES]);
    assert_eq!(redrawn(&[], &[WIDE]), [true; CASCADES]);
    // the same box in the same rows: another object's all the same, with a material of its own
    assert_eq!(redrawn(&[WIDE], &[WIDE]), [true; CASCADES]);
}

/// How the free of a caster's row and its next object reach a worker that took no packet between the two.
#[derive(Clone, Copy, Debug)]
enum Reuse {
    /// The two frames' packets merged.
    Merged,
    /// The same, the older of them with every table whole.
    MergedOverWhole,
    /// Both lost, and the page's full resync after them.
    Resync,
}

/// A worker that holds two casters of one mesh, the first moved by `moves` a frame or still; then the page frees that
/// one and makes another at `x` in its row, which the worker hears of by `reuse`. Whether each layer's still casters
/// are drawn again in that frame, and whether it or the one after draws movers.
fn reused(reuse: Reuse, moves: f32, x: f32) -> ([bool; CASCADES], bool) {
    let (mut page, mut worker) = (common::core(), common::core());
    let (mut of, mut held) = ((0, 0), 0);
    let bytes = page_frame(&mut page, 1, 0, |core| {
        sun(core);
        of = kind_of_caster(core, SMALL);
        held = drawn_as(core, of, 0.0);
        drawn_as(core, of, 1.0);
    });
    worker_frame(&mut worker, &bytes);
    for number in 2..=4 {
        let bytes = page_frame(&mut page, number, 0, |core| {
            if moves != 0.0 {
                move_to(core, held, number as f32 * moves);
            }
        });
        worker_frame(&mut worker, &bytes);
    }
    assert_eq!(drew_movers(&mut worker), moves != 0.0);

    let whole = if let Reuse::MergedOverWhole = reuse { RESYNC } else { 0 };
    let older = page_frame(&mut page, 5, whole, |core| {
        scene::free(&mut core.scene, Drawable::DESC.id, held);
    });
    let newer = page_frame(&mut page, 6, 0, |core| {
        let new = drawn_as(core, of, x);
        assert_eq!(common::row(new), common::row(held), "the page hands the row out again");
        assert_ne!(new, held, "for another drawable");
    });
    let (bytes, next) = match reuse {
        Reuse::Resync => (page_frame(&mut page, 7, RESYNC, |_| {}), 8),
        _ => {
            let mut merged = vec![0u8; 1 << 20];
            let length = packet::merge(&mut page, &older, &newer, &mut merged) as usize;
            assert_ne!(length, 0, "the merge failed");
            merged.truncate(length);
            (merged, 7)
        }
    };
    let drawn = worker_frame(&mut worker, &bytes);
    let mut movers = drew_movers(&mut worker);
    worker_frame(&mut worker, &page_frame(&mut page, next, 0, |_| {}));
    movers |= drew_movers(&mut worker);
    (drawn, movers)
}

/// The register's D35. The kept layers hold the still caster that was there and not the one that is there now, though
/// nothing of the page's packet but its row says so: the mesh, the batch and the material are the same.
#[test]
fn a_caster_in_a_row_used_again_has_the_layers_of_the_one_before_and_its_own_drawn_again() {
    for reuse in [Reuse::Merged, Reuse::MergedOverWhole, Reuse::Resync] {
        let (drawn, movers) = reused(reuse, 0.0, 3.0);
        assert!(drawn[0], "{reuse:?}: the nearest layer holds both places");
        assert!(!movers, "{reuse:?}: a caster first seen is settled");
    }
}

/// And it is no mover for what the one before did.
#[test]
fn a_still_caster_in_a_row_used_again_is_no_mover_for_the_one_that_had_it() {
    for reuse in [Reuse::Merged, Reuse::MergedOverWhole, Reuse::Resync] {
        let (_, movers) = reused(reuse, 0.1, 3.0);
        assert!(!movers, "{reuse:?}");
    }
}
