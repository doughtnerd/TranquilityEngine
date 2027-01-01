//! The reflection probes and the probe volumes across core frames (task D13b; `render_core::passes::captures`), over the
//! recording device: which picture is made when and in how many frames, what a pixel is given of the probes meanwhile, what
//! is copied when their textures are made anew, and that a frame like the one before makes, writes and allocates nothing.
//! The device refuses a pass, a group, a copy or a view WebGPU would.

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{at_x, common, errors, Host, ViewRow, Watched, PASSES, VIEWS};
use render_abi::tables::{material_surface, mesh_vertex_layout, probe_flags, probe_kind, texture_format as fmt, texture_kind, tier_flags};
use render_abi::{GlobalIllumination, Pass, Probe, Status, View, WireRecord};
use render_core::gpu::GENERATE_MIPS;
use render_core::lights::probe::RECORD_WORDS;
use render_device::{BindGroupEntry, BindingResource, BufferId, Device, PassCommand, TextureId};
use render_null::{DrawLog, MadeKind, MadeRecord};
use render_shader::lighting::{bind, flag, LightingRow};

const PROBES: u32 = 15;
const ON: u16 = probe_flags::LIVE | probe_flags::ENABLED;
const SHOWN: u32 = 1 << 7;
const REFUSED: u32 = 1 << 6;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // (the device records what it is asked: its log is no allocation of the core's)
        if !gbuffer_host::IN_DEVICE.try_with(Cell::get).unwrap_or(false) {
            let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
        }
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

#[derive(Clone, Copy)]
struct Box3 {
    flags: u16,
    kind: u8,
    at: [f32; 4],
    half: [f32; 3],
    blend: f32,
    intensity: f32,
    texture: u32,
    version: u32,
    resolution: u16,
    live: bool,
}

const PROBE: Box3 = Box3 {
    flags: ON,
    kind: probe_kind::REFLECTION,
    at: [0.0; 4],
    half: [2.0; 3],
    blend: 0.5,
    intensity: 1.0,
    texture: 0,
    version: 0,
    resolution: 0,
    live: false,
};

struct World {
    host: Host,
    device: Watched,
    held: HashMap<BufferId, Vec<u8>>,
    versions: u32,
    mesh: u32,
    /// What the core allocated in the last frame.
    allocated: u64,
}

impl World {
    fn new() -> World {
        let mut host = Host::new();
        let mut device = Watched::new();
        host.present_on(&mut device);
        host.capacities.probes = 64;
        host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
        host.begin();
        let mesh = host.cube(&mut device);
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = host.batch(mesh, material);
        for x in [0.0, 6.0, 12.0] {
            host.drawable(batch, at_x(x));
        }
        host.plan();
        host.execute(&mut device);
        let mut world = World { host, device, held: HashMap::new(), versions: 0, mesh, allocated: 0 };
        for _ in 0..8 {
            world.frame(|_| {});
        }
        world
    }

    /// A frame in which `change` writes what it writes; what the device recorded of it.
    fn frame(&mut self, change: impl FnOnce(&mut World)) -> DrawLog {
        self.host.begin();
        change(self);
        let before = ALLOCATIONS.with(Cell::get);
        self.host.plan();
        self.host.execute(&mut self.device);
        self.allocated = ALLOCATIONS.with(Cell::get) - before;
        for (buffer, offset, bytes) in self.device.take_writes() {
            let held = self.held.entry(buffer).or_default();
            let end = offset as usize + bytes.len();
            held.resize(held.len().max(end), 0);
            held[offset as usize..end].copy_from_slice(&bytes);
        }
        self.device.inner.take_log()
    }

    fn put(&mut self, handle: u32, of: Box3) {
        let (core, row) = (&mut self.host.core, common::row(handle));
        let [x, y, z] = of.half;
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            common::cell::<u16>(core, PROBES, Probe::flags.index(), row).write(of.flags);
            common::cell::<u8>(core, PROBES, Probe::kind.index(), row).write(of.kind);
            common::cell::<[f32; 4]>(core, PROBES, Probe::position.index(), row).write(of.at);
            common::cell::<[f32; 4]>(core, PROBES, Probe::extent.index(), row).write([x, y, z, 0.0]);
            common::cell::<[f32; 4]>(core, PROBES, Probe::rotation.index(), row).write([0.0, 0.0, 0.0, 1.0]);
            common::cell::<f32>(core, PROBES, Probe::blend_distance.index(), row).write(of.blend);
            common::cell::<f32>(core, PROBES, Probe::intensity.index(), row).write(of.intensity);
            common::cell::<u32>(core, PROBES, Probe::texture.index(), row).write(of.texture);
            common::cell::<u32>(core, PROBES, Probe::version.index(), row).write(of.version);
            common::cell::<u16>(core, PROBES, Probe::resolution.index(), row).write(of.resolution);
            common::cell::<u16>(core, PROBES, Probe::capture_slot.index(), row).write(u16::from(of.live));
        }
    }

    /// Adds a row (in a frame's `change`).
    fn add(&mut self, of: Box3) -> u32 {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, PROBES);
        assert_ne!(handle, 0);
        self.put(handle, of);
        handle
    }

    /// A light texture of the table, whole: a cube's one level, or a volume's atlas.
    fn texture(&mut self, size: [u32; 3], format: u32) -> u32 {
        let (gpu, device) = (&mut self.host.core.gpu.context, &mut self.device);
        let texture = gpu.texture_alloc(Some(device), size, format, 1);
        let bytes = vec![0; (size[0] * size[1] * 8) as usize];
        for layer in 0..size[2] {
            assert_eq!(gpu.texture_write_layer(device, texture, 0, layer, &bytes), Status::Ok);
        }
        texture
    }

    /// A baked probe of `side` texels, with a version of its own.
    fn baked(&mut self, side: u32, of: Box3) -> Box3 {
        self.versions += 1;
        let texture = self.texture([side, side, 6], fmt::RGBA16_FLOAT | texture_kind::CUBE);
        Box3 { texture, version: self.versions, ..of }
    }

    fn answer(&self) -> u32 {
        self.host.core.passes.probe_capture()
    }

    /// Frames until version `version` is over, and what the device recorded of each.
    fn until(&mut self, version: u32) -> Vec<DrawLog> {
        let mut logs = Vec::new();
        while self.answer() >> 8 != version || self.answer() & (SHOWN | REFUSED) == 0 {
            assert!(logs.len() < 200, "version {version} is never over: {:x}", self.answer());
            logs.push(self.frame(|_| {}));
        }
        logs
    }

    fn entry(&self, binding: u32) -> BindingResource {
        let pass = self.device.lit.last().expect("a colour pass");
        let group = pass.commands.iter().find_map(|command| match *command {
            PassCommand::SetBindGroup { index: 3, group, .. } => Some(group),
            _ => None,
        });
        let entries: Vec<BindGroupEntry> = self.device.inner.bind_group(group.unwrap()).unwrap().to_vec();
        entries.iter().find(|entry| entry.binding == binding).unwrap().resource
    }

    fn row(&self) -> LightingRow {
        let BindingResource::Buffer { buffer, .. } = self.entry(bind::LIGHTING) else { panic!("a buffer") };
        gbuffer_host::lighting_row(&self.held[&buffer])
    }

    /// The records of lane `lane` (0 probes, 2 volumes).
    fn records(&self, lane: usize) -> Vec<Vec<u32>> {
        let row = self.row();
        let lit = [flag::CAPTURES, 0, flag::PROBE_VOLUMES][lane];
        assert_eq!(row.counts[0] & lit != 0, row.captures[lane] != 0);
        if row.captures[lane] == 0 {
            return Vec::new();
        }
        let BindingResource::Buffer { buffer, .. } = self.entry(bind::CAPTURES) else { panic!("a buffer") };
        let bytes = &self.held[&buffer];
        let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
        let first = 4 * row.capture_first[lane] as usize;
        words[first..].chunks(RECORD_WORDS).take(row.captures[lane] as usize).map(<[u32]>::to_vec).collect()
    }

    /// The slots of the probes a pixel reads, in their order.
    fn slots(&self) -> Vec<u32> {
        self.records(0).iter().map(|record| record[3]).collect()
    }

    /// The texture bound at `binding`, and its size and levels.
    fn bound(&self, binding: u32) -> (TextureId, [u32; 3], u32) {
        let BindingResource::TextureView(view) = self.entry(binding) else { panic!("a view") };
        let texture = self.device.inner.view(view).expect("a live view").texture;
        let of = self.device.inner.texture(texture).expect("a live texture");
        (texture, [of.width, of.height, of.depth_or_layers], of.mip_levels)
    }
}

fn labels(log: &DrawLog) -> Vec<&str> {
    log.computes.iter().map(|pass| pass.label.as_str()).chain(log.passes.iter().map(|pass| pass.label.as_str())).collect()
}

#[test]
fn a_baked_probe_is_filtered_over_frames_and_shown_when_it_is_whole() {
    let mut world = World::new();
    let probe = world.baked(128, PROBE);
    world.frame(|world| {
        world.add(probe);
    });
    assert_eq!((world.answer() >> 8, world.records(0).len()), (1, 0));
    let logs = world.until(1);
    assert_eq!(world.answer(), 1 << 8 | SHOWN | 0x3f);
    // 128 texels a face: 32 million reads of 1,024 samples a texel, in a frame's 67
    let drawn: Vec<usize> = logs.iter().map(|log| labels(log).iter().filter(|l| l.contains("filter")).count()).collect();
    assert_eq!(drawn.iter().filter(|&&draws| draws != 0).count(), 1, "{drawn:?}");
    world.frame(|_| {});
    assert_eq!(world.slots(), [0]);
    let record = world.records(0).remove(0);
    assert_eq!(record[13], 0, "no box projection, and the array's own first level");
    assert_eq!((f32::from_bits(record[12]), f32::from_bits(record[15])), (1.0, 128.0));
    assert_eq!((world.bound(bind::CAPTURE_CUBES).1, world.bound(bind::CAPTURE_CUBES).2), ([128, 128, 6], 8));

    // and a frame like the one before makes and does nothing for it
    for _ in 0..8 {
        world.frame(|_| {});
    }
    let log = world.frame(|_| {});
    assert_eq!(world.allocated, 0, "a steady frame allocates nothing");
    assert_eq!((log.made.len(), log.computes.len(), log.region_copies.len()), (0, 0, 0));
}

#[test]
fn the_picture_before_stays_until_the_next_is_whole() {
    let mut world = World::new();
    let first = world.baked(256, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(first));
    world.until(1);
    world.frame(|_| {});
    let array = world.bound(bind::CAPTURE_CUBES).0;
    // another picture, and the box moved with it: the box is the new one at once
    let next = Box3 { at: [1.0, 0.0, 0.0, 0.0], ..world.baked(256, PROBE) };
    world.frame(|world| world.put(handle, next));
    let mut frames = 0;
    while world.answer() & SHOWN == 0 {
        assert_eq!((world.slots(), world.bound(bind::CAPTURE_CUBES).0), (vec![0], array));
        assert_eq!(f32::from_bits(world.records(0)[0][0]), 1.0);
        world.frame(|_| {});
        frames += 1;
    }
    assert!(frames >= 8, "134 million reads, 17 a frame while there is one to show: {frames}");
    assert_eq!(world.answer() >> 8, 2);
}

#[test]
fn probes_that_need_more_room_keep_the_pictures_there_are() {
    let mut world = World::new();
    let first = world.baked(64, PROBE);
    world.frame(|world| {
        world.add(first);
    });
    world.until(1);
    world.frame(|_| {});
    let (small, volume) = (world.bound(bind::CAPTURE_CUBES), world.bound(bind::IRRADIANCE_VOLUME));
    assert_eq!((small.1, volume.1), ([64, 64, 6], [9, 1, 1]));

    // two more, of larger faces
    let more = [128, 128].map(|side| world.baked(side, Box3 { half: [4.0; 3], ..PROBE }));
    let mut copies = world.frame(|world| more.iter().for_each(|&probe| {
        world.add(probe);
    })).region_copies;
    while world.answer() != 3 << 8 | SHOWN | 0x3f {
        assert_eq!(world.slots()[0], 0, "the first is never away");
        let record = &world.records(0)[0];
        let large = world.bound(bind::CAPTURE_CUBES);
        assert_eq!(large.1, [128, 128, 24]);
        // its 64 texels stand one level down
        assert_eq!((record[13] >> 8, f32::from_bits(record[15])), (1, 64.0));
        copies.extend(world.frame(|_| {}).region_copies);
    }
    let kept: Vec<_> = copies.iter().filter(|copy| copy.copy.source.texture == small.0).collect();
    assert_eq!(kept.len(), 7, "its seven levels, once");
    for (level, copy) in kept.iter().enumerate() {
        let level = level as u32;
        assert_eq!((copy.copy.source.mip, copy.copy.destination.mip), (level, level + 1));
        assert_eq!(copy.copy.size, [64 >> level, 64 >> level, 6]);
    }
    assert_eq!(copies.iter().filter(|copy| copy.copy.source.texture == volume.0).count(), 1, "and its harmonics");
    world.frame(|_| {});
    assert_eq!(world.slots(), [0, 1, 2], "the smaller box first, then by row");
}

#[test]
fn a_probe_moved_or_switched_off_makes_nothing_and_one_deleted_gives_its_place_back() {
    let mut world = World::new();
    let [one, two] = [64, 64].map(|side| world.baked(side, PROBE));
    let mut handles = [0; 2];
    world.frame(|world| handles = [world.add(one), world.add(two)]);
    world.until(1);
    world.until(2);
    world.frame(|_| {});
    let quiet = |log: &DrawLog| (log.computes.len(), log.region_copies.len()) == (0, 0);

    let moved = Box3 { at: [3.0, 0.0, 0.0, 0.0], intensity: 0.5, ..one };
    assert!(quiet(&world.frame(|world| world.put(handles[0], moved))));
    assert_eq!([0, 12].map(|word| f32::from_bits(world.records(0)[0][word])), [3.0, 0.5]);
    assert!(quiet(&world.frame(|world| world.put(handles[0], Box3 { flags: probe_flags::LIVE, ..moved }))));
    assert_eq!(world.slots(), [1]);
    assert!(quiet(&world.frame(|world| world.put(handles[0], moved))), "its picture is still there");
    assert_eq!(world.slots(), [0, 1]);

    world.frame(|world| {
        world.put(handles[0], Box3 { flags: 0, ..PROBE });
        render_core::scene::free(&mut world.host.core.scene, PROBES, handles[0]);
    });
    assert_eq!(world.slots(), [1]);
    let three = world.baked(64, PROBE);
    let mut third = 0;
    world.frame(|world| third = world.add(three));
    assert_eq!(world.slots(), [1], "nothing of the one before in its place");
    world.until(3);
    world.frame(|_| {});
    let mut slots = world.slots();
    slots.sort_unstable();
    assert_eq!(slots, [0, 1]);
    // all of them gone, the textures go back
    world.frame(|world| [handles[1], third].iter().for_each(|&handle| world.put(handle, Box3 { flags: 0, ..PROBE })));
    world.frame(|_| {});
    assert_eq!(world.bound(bind::CAPTURE_CUBES).1, [1, 1, 6], "the group's own black");
}

#[test]
fn a_probe_is_read_where_a_camera_sees_its_box_and_not_where_none_does() {
    let mut world = World::new();
    let probe = world.baked(64, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(probe));
    world.until(1);
    // a camera that sees what is right of x = 5, and one of what is left of it
    let right = |least: f32, sign: f32| {
        let mut planes = [0.0; 24];
        planes[..4].copy_from_slice(&[sign, 0.0, 0.0, -sign * least]);
        planes
    };
    let camera = |rect, planes| ViewRow { planes, ..ViewRow::camera(rect) };
    world.host.views = vec![camera([0.0, 0.0, 1.0, 1.0], right(5.0, 1.0))];
    world.frame(|_| {});
    assert_eq!(world.slots(), [0; 0], "it reaches x = 2");
    world.frame(|world| world.put(handle, Box3 { at: [3.5, 0.0, 0.0, 0.0], ..probe }));
    assert_eq!(world.slots(), [0]);
    world.host.views = vec![
        camera([0.0, 0.0, 0.5, 1.0], right(9.0, 1.0)),
        camera([0.5, 0.0, 0.5, 1.0], right(5.0, -1.0)),
    ];
    world.frame(|_| {});
    assert_eq!(world.slots(), [0], "one of two cameras is enough");
}

#[test]
fn another_device_makes_every_picture_again() {
    let mut world = World::new();
    let probe = world.baked(64, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(probe));
    world.until(1);
    world.frame(|_| {});
    assert_eq!(world.slots(), [0]);
    let made = world.frame(|_| {}).made.len();
    assert_eq!(made, 0);

    world.device = Watched::new();
    world.held.clear();
    render_core::frame::device_attached(&mut world.host.core, world.device.epoch());
    world.host.present_on(&mut world.device);
    world.host.cube_commit(&mut world.device, world.mesh, mesh_vertex_layout::POSITION_NORMAL_UV, 0);
    for _ in 0..8 {
        world.frame(|_| {});
    }
    assert_eq!((world.answer(), world.records(0).len()), (0, 0), "nothing is said to be shown that is not");
    let again = world.baked(64, PROBE);
    world.frame(|world| world.put(handle, again));
    world.until(2);
    world.frame(|_| {});
    assert_eq!(world.slots(), [0]);
}

#[test]
fn what_the_device_refuses_is_said_once_and_answered() {
    let mut world = World::new();
    world.device.bare_kernels = Some("captures/build/cs_reduce");
    let two = [64, 64].map(|side| world.baked(side, PROBE));
    world.frame(|world| two.iter().for_each(|&probe| {
        world.add(probe);
    }));
    world.until(1);
    assert_eq!(world.answer(), 1 << 8 | REFUSED);
    // it is not tried again: the next has its turn
    world.until(2);
    for _ in 0..4 {
        world.frame(|_| {});
    }
    assert_eq!(errors(&mut world.host.core.frame.results).len(), 2, "a line each");
    assert_eq!(world.answer(), 2 << 8 | REFUSED);
}

/// An atlas of 4 by 3 by 5 probes: three channels of four across, five slices of three down.
fn volume(world: &mut World, of: Box3) -> Box3 {
    let texture = world.texture([12, 15, 1], fmt::RGBA16_FLOAT);
    Box3 { kind: probe_kind::VOLUME, texture, version: 1, resolution: 3, ..of }
}

#[test]
fn a_volume_is_put_in_its_slices_once_and_read_from_then_on() {
    let mut world = World::new();
    let large = volume(&mut world, Box3 { half: [6.0; 3], at: [1.0, 2.0, 3.0, 0.25], ..PROBE });
    let small = volume(&mut world, PROBE);
    let mut logs = Vec::new();
    logs.push(world.frame(|world| {
        world.add(large);
        world.add(small);
    }));
    for _ in 0..8 {
        logs.push(world.frame(|_| {}));
    }
    let placed: Vec<_> = logs.iter().flat_map(|log| &log.computes).collect();
    assert_eq!(placed.len(), 2, "one dispatch each");
    assert_eq!(placed.iter().map(|pass| pass.dispatches[0].groups).collect::<Vec<_>>(), [[2, 1, 2]; 2]);
    assert_eq!(world.bound(bind::IRRADIANCE_VOLUME).1, [12, 3, 11], "a slice for the harmonics, five each");
    let records = world.records(2);
    let floats = |record: &[u32]| -> Vec<f32> { record[..12].iter().map(|&word| f32::from_bits(word)).collect() };
    assert_eq!(floats(&records[0]), [-2.0, -2.0, -2.0, 0.5, 4.0, 4.0, 4.0, 0.0, 4.0, 3.0, 5.0, 1.0]);
    assert_eq!(floats(&records[1]), [-5.0, -4.0, -3.0, 0.5, 12.0, 12.0, 12.0, 0.25, 4.0, 3.0, 5.0, 1.0]);
    let texel = [12.0f32, 3.0, 11.0].map(|side| (1.0 / side).to_bits());
    assert_eq!([&records[0][12..], &records[1][12..]], [[1, texel[0], texel[1], texel[2]], [6, texel[0], texel[1], texel[2]]]);
    assert_eq!(world.answer(), 0, "a volume is no capture");
}

#[test]
fn a_frame_reads_the_four_volumes_nearest_to_a_camera() {
    let mut world = World::new();
    let rows: Vec<Box3> =
        (0..6).map(|at| volume(&mut world, Box3 { at: [10.0 * at as f32, 0.0, 0.0, 0.0], ..PROBE })).collect();
    world.frame(|world| rows.iter().for_each(|&row| {
        world.add(row);
    }));
    for _ in 0..4 {
        world.frame(|_| {});
    }
    let at: Vec<f32> = world.records(2).iter().map(|record| f32::from_bits(record[0]) + 2.0).collect();
    assert_eq!(at, [0.0, 10.0, 20.0, 30.0], "the camera is at the origin");
    assert_eq!(world.bound(bind::IRRADIANCE_VOLUME).1, [12, 3, 21]);
}

/// A texture that is no atlas of the probes its row says is left out, and so is one still on its way.
#[test]
fn a_volume_with_no_atlas_is_not_read() {
    let mut world = World::new();
    let odd = Box3 { resolution: 4, ..volume(&mut world, PROBE) };
    let (gpu, device) = (&mut world.host.core.gpu.context, &mut world.device);
    let unwritten = gpu.texture_alloc(Some(device), [12, 15, 1], fmt::RGBA16_FLOAT, GENERATE_MIPS);
    let late = Box3 { texture: unwritten, ..odd };
    world.frame(|world| {
        world.add(odd);
        world.add(Box3 { resolution: 3, ..late });
    });
    for _ in 0..4 {
        world.frame(|_| {});
    }
    assert_eq!(world.records(2).len(), 0);
}

/// A World with global illumination reads no volume that was baked, whose light its own probes find as it is now: from its
/// first frame, before those are there. Without it they are read again.
#[test]
fn a_baked_volume_is_not_read_in_a_world_with_global_illumination() {
    let mut world = World::new();
    let baked = volume(&mut world, PROBE);
    world.frame(|world| {
        world.add(baked);
    });
    for _ in 0..4 {
        world.frame(|_| {});
    }
    assert_eq!(world.records(2).len(), 1);
    let tier = GlobalIllumination {
        field_size: 128,
        voxel_size: 48,
        voxels_per_brick: 3,
        voxel_lights: 1,
        probe_grid: [24, 12, 24],
        probes_per_frame: 1024,
        ..GlobalIllumination::default()
    };
    world.host.records = tier.encode().to_vec();
    world.host.settings.tier_flags |= tier_flags::GLOBAL_ILLUMINATION;
    for _ in 0..4 {
        world.frame(|_| {});
        assert_eq!((world.records(2).len(), world.row().counts[0] & flag::PROBE_VOLUMES), (0, 0));
    }
    assert_eq!(world.bound(bind::IRRADIANCE_VOLUME).1, [72, 12, 97], "room for four clipmaps of the World's probes");
    world.host.settings.tier_flags = 0;
    for _ in 0..4 {
        world.frame(|_| {});
    }
    assert_eq!(world.records(2).len(), 1);
}

/// Live pictures: a face a frame, of a view the frame's own passes draw.
impl World {
    /// A live probe of `side` texels, with a version of its own.
    fn live(&mut self, side: u16, of: Box3) -> Box3 {
        self.versions += 1;
        Box3 { live: true, resolution: side, version: self.versions, ..of }
    }

    /// A frame with a view more, of `side` texels: face `face` of the probe `handle`'s picture.
    fn face(&mut self, handle: u32, face: u8, side: u16) -> DrawLog {
        let cameras = self.host.views.len();
        self.host.views.push(ViewRow::camera([0.0, 0.0, 1.0, 1.0]));
        let log = self.frame(|world| {
            let core = &mut world.host.core;
            let probe = common::row(handle);
            // SAFETY: `cell` checks the row; each column is written with its own row type.
            unsafe {
                common::cell::<u8>(core, VIEWS, View::kind.index(), cameras).write(4);
                common::cell::<u16>(core, VIEWS, View::width.index(), cameras).write(side);
                common::cell::<u16>(core, VIEWS, View::height.index(), cameras).write(side);
                common::cell::<u16>(core, PASSES, Pass::target_slot.index(), cameras).write(probe as u16);
                common::cell::<u16>(core, PASSES, Pass::target_layer.index(), cameras).write(u16::from(face));
            }
        });
        self.host.views.pop();
        log
    }

    /// The faces the core says are taken, a bit each.
    fn faces_taken(&self) -> u32 {
        self.answer() & 0x3f
    }
}

#[test]
fn a_live_picture_is_taken_a_face_a_frame_and_filtered_when_it_has_six() {
    let mut world = World::new();
    let probe = world.live(128, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(probe));
    assert_eq!(world.answer(), 0, "the host has sent no face of it");
    for face in 0..6 {
        let log = world.face(handle, face, 128);
        let copies: Vec<_> = log.copies.iter().filter(|copy| copy.extent == [128, 128]).collect();
        assert_eq!(copies.len(), 1, "face {face}: one copy");
        assert_eq!((copies[0].copy.source_layer, copies[0].copy.destination_layer), (0, u32::from(face)));
        let toned = labels(&log).iter().filter(|label| label.starts_with("tonemap")).count();
        assert_eq!(toned, 1, "face {face}: the camera's finish and none of the face's");
        assert_eq!(world.answer(), 1 << 8 | ((2 << face) - 1), "face {face}");
        assert_eq!(world.slots(), [0; 0]);
    }
    let logs = world.until(1);
    assert!(logs.iter().any(|log| labels(log).iter().any(|label| label.contains("filter"))));
    assert_eq!(world.answer(), 1 << 8 | SHOWN | 0x3f);
    world.frame(|_| {});
    assert_eq!(world.slots(), [0]);
}

/// Review Q41 at the core's side: a face drawn while a draw of it waits for its pipeline is not the World.
#[test]
fn a_face_with_a_draw_left_out_does_not_count() {
    let mut world = World::new();
    let probe = world.live(64, PROBE);
    let mut handle = 0;
    // a draw of a pipeline of its own, which is asked for in the frame it is first drawn in
    world.frame(|world| handle = world.add(probe));
    let material = world.host.material(material_surface::CUTOUT, 0);
    let batch = world.host.batch(world.mesh, material);
    world.host.drawable(batch, at_x(3.0));
    let mut waited = 0;
    while world.faces_taken() == 0 {
        world.face(handle, 0, 64);
        waited += 1;
        assert!(waited < 16);
    }
    assert!(waited > 1, "the first frame had no pipeline for the new draw");
    world.face(handle, 1, 64);
    assert_eq!(world.faces_taken(), 0b11, "and the next face counts at once");
}

#[test]
fn a_face_does_not_read_the_probe_that_is_being_taken_and_the_picture_before_stays() {
    let mut world = World::new();
    let baked = world.baked(64, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(baked));
    world.until(1);
    let again = world.live(64, PROBE);
    world.frame(|world| world.put(handle, again));
    assert_eq!(world.slots(), [0]);
    world.face(handle, 0, 64);
    let record = world.records(0).remove(0);
    assert_eq!(record[14], 2, "the view after the camera's reads no probe: its row, from 1");
    assert_eq!(record[3], 0);
    world.frame(|_| {});
    assert_eq!(world.records(0)[0][14], 0);
    // the faces of a probe that is switched off are given up, and its picture stays its own
    world.frame(|world| world.put(handle, Box3 { flags: probe_flags::LIVE, ..again }));
    let back = world.live(64, PROBE);
    world.frame(|world| world.put(handle, back));
    world.face(handle, 3, 64);
    assert_eq!(world.answer(), 3 << 8 | 0b1000, "the new picture begins with none of the old one's faces");
    assert_eq!(world.slots(), [0]);
}

/// The World's steady state with `everyFrame`: a face or a share of a filter every frame, for nothing on the heap.
#[test]
fn a_probe_taken_over_and_over_allocates_nothing_and_makes_nothing_new() {
    let mut world = World::new();
    let probe = world.live(64, PROBE);
    let mut handle = 0;
    world.frame(|world| handle = world.add(probe));
    let turn = |world: &mut World| {
        let next = Box3 { flags: ON | probe_flags::REALTIME, ..world.live(64, PROBE) };
        let mut logs = vec![world.frame(|world| world.put(handle, next))];
        let mut allocated = world.allocated;
        for face in 0..6 {
            logs.push(world.face(handle, face, 64));
            allocated += world.allocated;
        }
        assert_eq!(world.faces_taken(), 0x3f);
        while world.answer() & SHOWN == 0 {
            logs.push(world.frame(|_| {}));
            allocated += world.allocated;
        }
        // (a bind group not asked for in three frames is let go of, and made again)
        let kept = |made: &&MadeRecord| made.kind != MadeKind::BindGroup;
        (allocated, logs.iter().flat_map(|log| log.made.iter().filter(kept)).cloned().collect::<Vec<_>>())
    };
    turn(&mut world);
    turn(&mut world);
    assert_eq!(turn(&mut world), (0, Vec::new()));
}
