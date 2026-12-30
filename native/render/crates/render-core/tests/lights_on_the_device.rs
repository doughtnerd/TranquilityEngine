//! What a core frame puts on the device of its lights (task D9a): the records of the point and spot lights and of the
//! ambient lights of some layers, the clusters, and what the views' rows say of both; what a frame in which nothing
//! moved writes of them, which is nothing; the four suns; and what a World with too many is told, once.

mod gbuffer_host;

use std::collections::HashMap;

use gbuffer_host::{at_x, common, errors, Host, ViewRow, Watched};
use render_abi::tables::{frame_flags, light_flags, light_kind, material_surface, mesh_vertex_layout};
use render_abi::Light;
use render_core::lights::list;
use render_device::{BindGroupEntry, BindingResource, BufferId, Device, PassCommand};
use render_shader::lighting::{bind, flag, LightingRow, Sun, LIGHT_BYTES, LIGHT_WORDS};

const LIGHTS: u32 = 14;
const ON: u16 = light_flags::LIVE | light_flags::ENABLED;
/// Bytes from a view's row to the next.
const STRIDE: usize = 768;

#[derive(Clone, Copy)]
struct Lamp {
    kind: u8,
    flags: u16,
    layers: u32,
    at: [f32; 4],
    direction: [f32; 3],
    angles: [f32; 2],
    colour: [f32; 3],
    intensity: f32,
}

const POINT: Lamp = Lamp {
    kind: light_kind::POINT,
    flags: ON,
    layers: u32::MAX,
    at: [0.0, 0.0, 10.0, 3.0],
    direction: [0.0, 0.0, 1.0],
    angles: [1.0, 0.5],
    colour: [1.0, 0.5, 0.25],
    intensity: 2.0,
};
const SUN: Lamp = Lamp { kind: light_kind::DIRECTIONAL, ..POINT };
const AMBIENT: Lamp = Lamp { kind: light_kind::AMBIENT, ..POINT };

/// A host whose frames are settled, and what every buffer of the device holds by the writes it had.
struct World {
    host: Host,
    device: Watched,
    held: HashMap<BufferId, Vec<u8>>,
    mesh: u32,
}

impl World {
    /// Two views side by side of a cube, and `lamps` from row 1 on.
    fn new(lamps: &[Lamp]) -> World {
        let mut host = Host::new();
        let mut device = Watched::new();
        host.present_on(&mut device);
        host.capacities.lights = 16;
        host.settings.flags = frame_flags::LIGHTS;
        host.views = [[0.0, 0.0, 0.5, 1.0], [0.5, 0.0, 0.5, 1.0]].map(ViewRow::camera).to_vec();
        host.begin();
        for (row, lamp) in (1..).zip(lamps) {
            let handle = render_core::scene::try_alloc(&mut host.core.scene, LIGHTS);
            assert_eq!(common::row(handle), row);
            put(&mut host, row, lamp);
        }
        let mesh = host.cube(&mut device);
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(0.0));
        host.plan();
        host.execute(&mut device);
        let mut world = World { host, device, held: HashMap::new(), mesh };
        for _ in 0..8 {
            world.frame(|_| {});
        }
        world
    }

    /// A frame in which `change` writes what it writes; answers the writes it made to the lights' two buffers:
    /// `(binding, offset, bytes)`.
    fn frame(&mut self, change: impl FnOnce(&mut Host)) -> Vec<(u32, u64, usize)> {
        self.host.begin();
        change(&mut self.host);
        self.host.plan();
        self.host.execute(&mut self.device);
        let writes = self.device.take_writes();
        for (buffer, offset, bytes) in &writes {
            let held = self.held.entry(*buffer).or_default();
            let end = *offset as usize + bytes.len();
            held.resize(held.len().max(end), 0);
            held[*offset as usize..end].copy_from_slice(bytes);
        }
        let of = |to: &BufferId| [bind::LIGHTS, bind::CLUSTERS].into_iter().find(|&at| self.buffer(at) == *to);
        writes.iter().filter_map(|(to, offset, bytes)| Some((of(to)?, *offset, bytes.len()))).collect()
    }

    /// The buffer at `binding` of the last colour pass's lighting group.
    fn buffer(&self, binding: u32) -> BufferId {
        let pass = self.device.lit.last().expect("a colour pass");
        let group = pass.commands.iter().find_map(|command| match *command {
            PassCommand::SetBindGroup { index: 3, group, .. } => Some(group),
            _ => None,
        });
        let entries: Vec<BindGroupEntry> = self.device.inner.bind_group(group.unwrap()).unwrap().to_vec();
        let entry = entries.iter().find(|entry| entry.binding == binding).unwrap();
        let BindingResource::Buffer { buffer, .. } = entry.resource else {
            panic!("binding {binding} is no buffer")
        };
        buffer
    }

    /// The words the buffer at `binding` was written with, all of them.
    fn words(&self, binding: u32) -> Vec<u32> {
        let bytes = self.held.get(&self.buffer(binding)).map_or(&[][..], Vec::as_slice);
        bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    fn row(&self, view: usize) -> LightingRow {
        gbuffer_host::lighting_row(&self.held[&self.buffer(bind::LIGHTING)][view * STRIDE..])
    }

    /// The record at place `at`: its words, five by four.
    fn record(&self, at: usize) -> [[u32; 4]; LIGHT_WORDS / 4] {
        let words = self.words(bind::LIGHTS);
        core::array::from_fn(|k| core::array::from_fn(|c| words[at * LIGHT_WORDS + k * 4 + c]))
    }
}

fn put(host: &mut Host, row: usize, lamp: &Lamp) {
    let core = &mut host.core;
    let four = |[x, y, z]: [f32; 3]| [x, y, z, 0.0];
    // SAFETY: `cell` checks the row; each column is written with its own row type.
    unsafe {
        common::cell::<u16>(core, LIGHTS, Light::flags.index(), row).write(lamp.flags);
        common::cell::<u8>(core, LIGHTS, Light::kind.index(), row).write(lamp.kind);
        common::cell::<u32>(core, LIGHTS, Light::layer_mask.index(), row).write(lamp.layers);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::position_range.index(), row).write(lamp.at);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::direction.index(), row).write(four(lamp.direction));
        common::cell::<[f32; 2]>(core, LIGHTS, Light::spot_angles.index(), row).write(lamp.angles);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::color.index(), row).write(four(lamp.colour));
        common::cell::<f32>(core, LIGHTS, Light::intensity.index(), row).write(lamp.intensity);
    }
}

#[test]
fn a_world_with_no_local_light_puts_nothing_on_the_device() {
    let mut world = World::new(&[SUN, AMBIENT, Lamp { flags: light_flags::LIVE, ..POINT }]);
    assert_eq!(world.frame(|_| {}), []);
    let zeros = world.buffer(bind::LIGHTS);
    assert_eq!((world.buffer(bind::CLUSTERS), world.held.get(&zeros)), (zeros, None), "the buffer of zeros");
    let row = world.row(0);
    assert_eq!((row.counts[0] & flag::CLUSTERED, row.counts[2], row.clusters, row.cluster_refs), (0, 0, [0; 4], [0; 4]));
    assert_eq!(row.ambient_masked, [0; 4]);
}

#[test]
fn the_records_hold_each_local_light_and_after_them_the_ambient_lights_of_some_layers() {
    let spot = Lamp {
        kind: light_kind::SPOT,
        layers: 0b110,
        at: [1.0, 2.0, 12.0, -1.0],
        direction: [0.0, 3.0, -4.0],
        angles: [1.5, 0.75],
        ..POINT
    };
    let world = World::new(&[SUN, Lamp { layers: 0b10, ..AMBIENT }, POINT, AMBIENT, spot, Lamp { layers: 0b100, ..AMBIENT }]);
    let bits = |v: [f32; 4]| v.map(f32::to_bits);
    let (r, g, b) = (2.0f32.to_bits(), 1.0f32.to_bits(), 0.5f32.to_bits());
    let radius = Sun::RADIUS;
    let point = world.record(0);
    assert_eq!(point[..3], [bits([0.0, 0.0, 10.0, 3.0]), [r, g, b, u32::MAX], bits([0.0, 0.0, 1.0, radius])]);
    assert_eq!(point[3..], [[0, 0, 0, 3 << 8 | u32::from(light_kind::POINT)], [0; 4]]);
    let held = world.record(1);
    assert_eq!(held[..3], [bits([1.0, 2.0, 12.0, 0.0]), [r, g, b, 0b110], bits([0.0, 0.6, -0.8, radius])]);
    assert_eq!(held[3], [0, 0, 0, 5 << 8 | u32::from(light_kind::SPOT)]);
    // Babylon's angles: nothing at half the outer one, all of it at half the inner one
    let [scale, bias] = [0, 1].map(|k| f64::from(f32::from_bits(held[4][k])));
    for (angle, share) in [(0.75f64, 0.0), (0.375, 1.0)] {
        assert!((angle.cos() * scale + bias - share).abs() < 1e-6);
    }
    assert_eq!(held[4][2..], [0, 0], "no map, contact shadow, cookie or profile");
    // the masked ambients, by row; the one of every layer is in the views' rows alone
    for (at, layers, row) in [(2, 0b10, 2), (3, 0b100, 6)] {
        let ambient = world.record(at);
        assert_eq!((ambient[1], ambient[3][3]), ([r, g, b, layers], row << 8 | u32::from(light_kind::AMBIENT)));
    }
    assert_eq!(world.words(bind::LIGHTS).len(), 4 * LIGHT_WORDS);
    for view in 0..2 {
        let row = world.row(view);
        assert_eq!((row.ambient_masked, row.ambient_radiance), ([2, 2, 0, 0], [2.0, 1.0, 0.5, 0.0]));
    }
}

/// A cluster's records by the buffer and the view's row, as `lights.wgsl` finds them.
fn named(words: &[u32], row: &LightingRow, tile: [u32; 2], slice: u32) -> Vec<u32> {
    let [_, held, slices, _] = row.cluster_refs;
    let slice = slice.wrapping_sub(held);
    if slice >= slices {
        return Vec::new();
    }
    let [across, up, _, base] = row.clusters;
    let at = (base + (slice * up + tile[1]) * across + tile[0]) as usize;
    (row.cluster_refs[0] + words[at]..row.cluster_refs[0] + words[at + 1])
        .map(|place| words[place as usize / 2] >> ((place & 1) * 16) & 0xffff)
        .collect()
}

#[test]
fn the_clusters_on_the_device_are_the_stages_and_a_view_out_of_reach_has_none() {
    let far = Lamp { at: [0.5, 0.25, 60.0, 4.0], ..POINT };
    let mut world = World::new(&[POINT, far, Lamp { at: [0.0, 0.0, 9.0, 0.5], ..POINT }]);
    let check = |world: &World, lit: [bool; 2]| {
        let words = world.words(bind::CLUSTERS);
        let lights = &world.host.core.frame.lights;
        // SAFETY: between the frame's plan and the next `frame_begin`.
        let (ranges, refs) = unsafe { (lights.cluster_ranges.get(), lights.cluster_lights.get()) };
        let mut entries = 0;
        for (view, lit) in lit.into_iter().enumerate() {
            let row = world.row(view);
            assert_eq!(row.counts[0] & flag::CLUSTERED != 0, lit, "view {view}");
            for cluster in 0..list::CLUSTERS {
                let [first, count] = ranges[view * list::CLUSTERS + cluster];
                let wanted: Vec<u32> =
                    refs[first as usize..][..count as usize].iter().map(|&at| u32::from(at)).collect();
                entries += wanted.len();
                if lit {
                    let tile = [cluster % list::TILES, cluster / list::TILES % list::TILES].map(|v| v as u32);
                    let slice = (cluster / (list::TILES * list::TILES)) as u32;
                    assert_eq!(named(&words, &row, tile, slice), wanted, "view {view}, cluster {cluster}");
                } else {
                    assert_eq!(wanted, []);
                }
            }
        }
        assert!(entries > 0);
        entries
    };
    let entries = check(&world, [true, true]);
    // a word a cluster of the slices held and one more, a view; then two references a word
    let slices: u32 = (0..2).map(|view| world.row(view).cluster_refs[2]).sum();
    assert!(slices < 2 * list::SLICES as u32, "the empty slices are left out");
    let ranges = slices as usize * list::TILES * list::TILES + 2;
    assert_eq!(world.words(bind::CLUSTERS).len(), ranges + entries.div_ceil(2));

    // the first view looks away: it has no word in the buffer, the second's are the first
    world.host.views[0].planes[3] = -10.0;
    world.frame(|_| {});
    check(&world, [false, true]);
    assert_eq!(world.row(1).clusters[3], 0);
}

#[test]
fn a_light_without_end_is_named_once_for_every_view_and_lights_one_that_has_no_cluster() {
    let endless = Lamp { at: [0.0, 5.0, 0.0, 0.0], ..POINT };
    let mut world = World::new(&[POINT, endless]);
    world.host.views[0].planes[3] = -10.0;
    world.frame(|_| {});
    let words = world.words(bind::CLUSTERS);
    let rows = [0, 1].map(|view| world.row(view));
    for (row, slices) in rows.iter().zip([false, true]) {
        assert_eq!((row.counts[0] & flag::CLUSTERED != 0, row.cluster_refs[2] != 0), (true, slices));
        let [first, _, _, count] = row.cluster_refs;
        assert_eq!((count, words[first as usize / 2] >> (first % 2 * 16) & 0xffff), (1, 1), "the second record");
    }
    let clusters = rows[1].cluster_refs[1]..rows[1].cluster_refs[1] + rows[1].cluster_refs[2];
    let near: Vec<u32> = clusters.flat_map(|slice| named(&words, &rows[1], [32, 32], slice)).collect();
    assert!(!near.is_empty() && near.iter().all(|&record| record == 0), "{near:?}");

    // alone, it is the whole buffer: a word
    let mut world = World::new(&[endless]);
    assert_eq!(world.words(bind::CLUSTERS), [0]);
    assert_eq!(world.frame(|_| {}), []);
}

#[test]
fn a_frame_in_which_nothing_moved_writes_no_light() {
    let mut world = World::new(&[POINT, Lamp { at: [0.0, 0.0, 20.0, 3.0], ..POINT }, POINT, SUN]);
    assert_eq!(world.frame(|_| {}), []);
    let size = LIGHT_BYTES as u64;
    // a colour: the words from the first that changed to the last, of the one record; the clusters stay
    let written = world.frame(|host| put(host, 2, &Lamp { at: [0.0, 0.0, 20.0, 3.0], intensity: 3.0, ..POINT }));
    assert_eq!(written, [(bind::LIGHTS, size + 16, 12)]);
    assert_eq!(world.frame(|_| {}), []);
    // a place: its record and the clusters
    let written = world.frame(|host| put(host, 3, &Lamp { at: [0.5, 0.0, 10.0, 3.0], ..POINT }));
    assert_eq!(written[0], (bind::LIGHTS, 2 * size, 4));
    assert!(written.len() > 1 && written[1..].iter().all(|&(to, _, _)| to == bind::CLUSTERS), "{written:?}");
    assert_eq!(world.frame(|_| {}), []);
    // a sun is in the views' rows
    assert_eq!(world.frame(|host| put(host, 4, &Lamp { intensity: 5.0, ..SUN })), []);
    assert_eq!(world.row(0).suns[0].radiance, [5.0, 2.5, 1.25, 0.0]);
}

#[test]
fn a_new_device_gets_every_record_and_cluster_again() {
    let mut world = World::new(&[POINT]);
    let (records, clusters) = (world.words(bind::LIGHTS), world.words(bind::CLUSTERS));
    world.device = Watched::new();
    world.held.clear();
    render_core::frame::device_attached(&mut world.host.core, world.device.epoch());
    world.host.present_on(&mut world.device);
    world.host.cube_commit(&mut world.device, world.mesh, mesh_vertex_layout::POSITION_NORMAL_UV, 0);
    for _ in 0..8 {
        world.frame(|_| {});
    }
    assert_eq!((world.words(bind::LIGHTS), world.words(bind::CLUSTERS)), (records, clusters));
}

#[test]
fn four_suns_light_a_view_the_main_one_first_and_the_others_by_brightness_and_a_fifth_is_said_once() {
    let sun = |intensity: f32| Lamp { intensity, ..SUN };
    let main = Lamp { flags: ON | light_flags::MAIN, layers: 0b1, ..sun(0.5) };
    let mut world = World::new(&[sun(2.0), sun(4.0), main, Lamp { layers: 0b10, ..sun(3.0) }]);
    let rows = |world: &World| {
        let row = world.row(1);
        (row.suns.map(|sun| [sun.which[0], sun.which[2]]), row.counts[1])
    };
    let all = u32::MAX;
    assert_eq!(rows(&world), ([[3, 1], [2, all], [4, 0b10], [1, all]], 4));
    assert_eq!(world.row(0).suns[1].radiance, [4.0, 2.0, 1.0, 0.0]);
    assert_eq!(world.host.core.frame.lights.main, 3, "the lights stage's main light");
    let said = |world: &mut World| errors(&mut world.host.core.frame.results).len();
    assert_eq!(said(&mut world), 0);

    // two more: a black one, which is passed over, and one brighter than a chosen one, which takes its place
    let add = |world: &mut World, lamp: Lamp| {
        world.frame(|host| {
            let handle = render_core::scene::try_alloc(&mut host.core.scene, LIGHTS);
            put(host, common::row(handle), &lamp);
        })
    };
    add(&mut world, Lamp { colour: [0.0; 3], ..sun(9.0) });
    assert_eq!((rows(&world), said(&mut world)), (([[3, 1], [2, all], [4, 0b10], [1, all]], 4), 0));
    add(&mut world, sun(3.5));
    assert_eq!(rows(&world), ([[3, 1], [2, all], [6, all], [4, 0b10]], 4));
    assert_eq!(said(&mut world), 1);
    for _ in 0..3 {
        world.frame(|_| {});
    }
    assert_eq!(said(&mut world), 1, "once");
}
