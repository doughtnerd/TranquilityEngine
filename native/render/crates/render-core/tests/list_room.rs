//! Room for every draw and every instance of a frame's lists (the correctness review's P1, C5 and C3; `layouts.md`
//! section 17), on the null device through the interface `render-wasm` uses, over the World-less scene of
//! `gbuffer_host`: batches that share a mesh of several submeshes draw every submesh in a frame whose `ranges` count
//! each batch once a submesh; a frame whose capacities count less leaves the rest out and says so on the error ring,
//! by name with the count, once; a batch whose materials carry different geometry flags packs its instances once a
//! value.

mod gbuffer_host;

use gbuffer_host::common;
use gbuffer_host::{at_x, Host, ViewRow, Watched, BATCH, SUBMESH};
use render_abi::tables::{batch_flags, material_surface};
use render_abi::{Batch, Material, Status, Submesh};
use render_core::results::short;
use render_core::scene;

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
/// The cube's 36 indices as six submeshes of one face each.
const PARTS: u32 = 6;
const BATCHES: u32 = 40;
/// Every write's dirty group (as `gbuffer_host`'s).
const ALL: u8 = 1;
const MATERIAL: u32 = 5;

/// A host with room for the rows of [`many`], and `ranges` and `instances` as given.
fn host(ranges: u32, instances: u32) -> Host {
    let mut host = Host::new();
    host.capacities.drawables = 64;
    host.capacities.batches = 64;
    host.capacities.submeshes = 8;
    host.capacities.materials = 64;
    host.capacities.log_rows = 512;
    host.capacities.ranges = ranges;
    host.capacities.instances = instances;
    host.views = vec![ViewRow::camera(WHOLE)];
    host
}

fn write<T>(host: &mut Host, table: u32, column: usize, handle: u32, value: T) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, table, column, common::row(handle), value, ALL, log_rows);
}

/// The cube's six faces as six submesh rows, each drawn with the material of slot `slot_of(face)`; the first row.
fn faces(host: &mut Host, slot_of: impl Fn(u32) -> u16) -> u32 {
    let mut first = 0;
    for face in 0..PARTS {
        let submesh = scene::try_alloc(&mut host.core.scene, SUBMESH);
        assert_ne!(submesh, 0);
        write(host, SUBMESH, Submesh::index_start.index(), submesh, face * 6);
        write(host, SUBMESH, Submesh::index_count.index(), submesh, 6u32);
        write(host, SUBMESH, Submesh::material_slot.index(), submesh, slot_of(face));
        if face == 0 {
            first = common::row(submesh) as u32;
        } else {
            assert_eq!(common::row(submesh) as u32, first + face, "a run of rows");
        }
    }
    first
}

/// A batch of `mesh` drawn as the six submeshes from row `first`, with the `materials` rows from `material`.
fn batch(host: &mut Host, mesh: u32, first: u32, material: u32, materials: u16) -> u32 {
    let batch = scene::try_alloc(&mut host.core.scene, BATCH);
    assert_ne!(batch, 0);
    write(host, BATCH, Batch::flags.index(), batch, batch_flags::LIVE);
    write(host, BATCH, Batch::mesh.index(), batch, mesh);
    write(host, BATCH, Batch::material.index(), batch, material);
    write(host, BATCH, Batch::submesh_first.index(), batch, first);
    write(host, BATCH, Batch::submesh_count.index(), batch, PARTS as u16);
    write(host, BATCH, Batch::material_count.index(), batch, materials);
    batch
}

/// [`BATCHES`] batches over one mesh of [`PARTS`] submeshes, a material and a drawable each: the first frame begun.
fn many(host: &mut Host, device: &mut Watched) {
    host.begin();
    let mesh = host.cube(device);
    let first = faces(host, |_| 0);
    for at in 0..BATCHES {
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = batch(host, mesh, first, material, 1);
        host.drawable(batch, at_x(at as f32 * 0.01));
    }
}

/// Ends the first frame, runs two more (the pipelines are ready), then one whose geometry draws are returned: each
/// draw's first instance and instance count.
fn drawn(host: &mut Host, device: &mut Watched) -> Vec<(u32, u32)> {
    host.plan();
    host.execute(device);
    for _ in 0..2 {
        host.frame(device);
    }
    device.take();
    host.frame(device);
    device
        .take()
        .iter()
        .flat_map(|pass| pass.views())
        .flat_map(|view| view.draws)
        .map(|(_, first, count)| (first, count))
        .collect()
}

/// The lists the core has said were cut short since it was made (the error ring is never acknowledged here): the
/// list and the count.
fn said(host: &mut Host) -> Vec<(u32, u32)> {
    use render_abi::{RingHeader, WireRecord};
    let ring = render_core::results::errors_ptr(&mut host.core.frame.results);
    assert!(!ring.is_null());
    // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header.
    let header = unsafe { std::slice::from_raw_parts(ring, RingHeader::STRIDE as usize) };
    let header = RingHeader::decode(header).unwrap();
    assert_eq!(header.lost, 0);
    let bytes = (header.head - header.tail) as usize;
    // SAFETY: as above; the ring holds `bytes` from its tail, which is 0 (nothing was acknowledged).
    let data = unsafe {
        std::slice::from_raw_parts(ring.add(render_core::results::RING_DATA as usize), bytes)
    };
    data.chunks(render_abi::Error::STRIDE as usize)
        .map(|record| render_abi::Error::decode(record).unwrap())
        .map(|error| {
            assert_eq!(error.code, Status::BadArgument as u16);
            assert_eq!(error.severity, short::SEVERITY);
            assert!(error.text_id >= short::TEXT, "{error:?}");
            (error.text_id - short::TEXT, error.arg)
        })
        .collect()
}

#[test]
fn batches_that_share_a_mesh_draw_every_submesh_when_ranges_count_a_batch_once_a_submesh() {
    let mut device = Watched::new();
    // what the host counts for one list: a draw for each submesh of each batch; an instance a drawable
    let mut host = host(BATCHES * PARTS, BATCHES);
    many(&mut host, &mut device);
    let draws = drawn(&mut host, &mut device);
    assert_eq!(draws.len() as u32, BATCHES * PARTS);
    assert!(draws.iter().all(|&(_, count)| count == 1));
    assert_eq!(said(&mut host), []);
}

#[test]
fn a_frame_whose_ranges_count_a_batch_once_leaves_draws_out_and_says_how_many_once() {
    let mut device = Watched::new();
    // one range a batch: the count that was wrong (P1), 2 × (40 + 8) records for 240 draws
    let mut host = host(BATCHES, BATCHES);
    many(&mut host, &mut device);
    let draws = drawn(&mut host, &mut device);
    let left_out = BATCHES * PARTS - draws.len() as u32;
    assert!(left_out > 0, "{} draws", draws.len());
    // four frames, said once: the cameras' draw list, by the count
    assert_eq!(said(&mut host), [(short::VIEW_DRAWS, left_out)]);

    // the host's World goes (V5): the next one's frames say it again, once
    host.core.frame.results.forget_said();
    drawn(&mut host, &mut device);
    drawn(&mut host, &mut device);
    let list = (short::VIEW_DRAWS, left_out);
    assert_eq!(said(&mut host), [list, list]);
}

#[test]
fn a_frame_with_less_room_than_its_passes_list_says_which_list_and_how_many_once() {
    let mut device = Watched::new();
    // room for 10 of the pass's 40 ranges: the batch stage leaves 30 batches out, an instance each (and the draw
    // list, with the submesh rows' share, holds the 60 draws of the ten that are left)
    let mut short_of_ranges = host(10, BATCHES);
    short_of_ranges.capacities.submeshes = 64;
    many(&mut short_of_ranges, &mut device);
    assert_eq!(drawn(&mut short_of_ranges, &mut device).len(), 60);
    assert_eq!(
        said(&mut short_of_ranges),
        [(short::RANGES, 30), (short::INSTANCES, 30)]
    );

    // room for 25 of its 40 instances: 15 left out, and the cameras' records hold the 25 listed
    let mut device = Watched::new();
    let mut short_of_instances = host(BATCHES * PARTS, 25);
    many(&mut short_of_instances, &mut device);
    assert_eq!(drawn(&mut short_of_instances, &mut device).len(), 25 * 6);
    assert_eq!(said(&mut short_of_instances), [(short::INSTANCES, 15)]);
}

#[test]
fn a_frame_whose_instance_room_is_less_than_its_packings_says_how_many_records_were_left_out() {
    let mut device = Watched::new();
    // the batch of two flag values below, with room for its two instances once: the second packing has none
    let mut host = host(PARTS, 2);
    host.begin();
    let mesh = host.cube(&mut device);
    let first = faces(&mut host, |face| (face % 2) as u16);
    let plain = host.material(material_surface::OPAQUE, 0);
    let flagged = host.material(material_surface::OPAQUE, 0);
    write(&mut host, MATERIAL, Material::geometry_flags.index(), flagged, 1u8);
    let batch = batch(&mut host, mesh, first, plain, 2);
    host.drawable(batch, at_x(0.0));
    host.drawable(batch, at_x(0.01));
    let draws = drawn(&mut host, &mut device);
    assert_eq!(draws.len(), 3, "the submeshes of the first value");
    assert_eq!(said(&mut host), [(short::VIEW_INSTANCES, 2)]);
}

#[test]
fn a_batch_whose_materials_differ_in_geometry_flags_packs_its_instances_once_a_value() {
    let mut device = Watched::new();
    // one batch of six submeshes whose materials alternate between two values of the flags, two drawables: four
    // instance records (two a value), however often the value changes along the submeshes
    let mut host = host(PARTS, 4);
    host.begin();
    let mesh = host.cube(&mut device);
    let first = faces(&mut host, |face| (face % 2) as u16);
    let plain = host.material(material_surface::OPAQUE, 0);
    let flagged = host.material(material_surface::OPAQUE, 0);
    assert_eq!(common::row(flagged), common::row(plain) + 1, "a run of rows");
    write(&mut host, MATERIAL, Material::geometry_flags.index(), flagged, 1u8);
    let batch = batch(&mut host, mesh, first, plain, 2);
    host.drawable(batch, at_x(0.0));
    host.drawable(batch, at_x(0.01));
    let draws = drawn(&mut host, &mut device);
    assert_eq!(draws.len() as u32, PARTS);
    let mut firsts: Vec<u32> = draws.iter().map(|&(first, _)| first).collect();
    assert!(draws.iter().all(|&(_, count)| count == 2), "{draws:?}");
    firsts.sort_unstable();
    firsts.dedup();
    assert_eq!(firsts, [0, 2], "two packings: {draws:?}");
    assert_eq!(said(&mut host), []);
}
