//! Planar mirrors across core frames (task D13c; `render_core::passes::planar`), over the recording device: that a
//! mirror's own colour pass comes before every pass that reads it, what each target set's layer holds, which camera reads
//! which picture and for how long, what becomes of a picture when its mirror moves, is off, deleted or resized, and that a
//! frame like the one before makes and allocates nothing. The device refuses a pass, a group, a copy or a view WebGPU
//! would.

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{at_x, common, errors, Host, ViewRow, Watched, LIT_LABEL, PASSES, VIEWS};
use render_abi::tables::{environment_flags, fog_mode, sky_flags, light_flags, light_kind, material_surface, mesh_vertex_layout, probe_flags, probe_kind, tier_flags};
use render_abi::{AmbientOcclusion, Light, Pass, Probe, SkyValues, View, ViewParams, WireRecord};
use render_device::{BindingResource, BufferId, Device, PassCommand, TextureId};
use render_null::{DrawLog, MadeKind};
use render_shader::lighting::bind;

const LIGHTS: u32 = 14;
const PROBES: u32 = 15;
const VIEW_PARAMS: u32 = 20;
const ON: u16 = probe_flags::LIVE | probe_flags::ENABLED;
const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const INSET: [f32; 4] = [0.75, 0.75, 0.25, 0.25];
const RESOLVE: &str = "planar/mirror/resolve";
const SKY: &str = "sky/draw/scene";
const FOG: &str = "fogOver/draw/scene";
/// The blocks of the views that have a sky.
const SKY_VIEWS: &str = "skyViews/buffer/sky.views";
/// The cameras' entities.
const FIRST: u32 = 70;
const SECOND: u32 = 71;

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
struct Mirror {
    flags: u16,
    at: [f32; 3],
    half: [f32; 2],
    depth: f32,
    max_roughness: f32,
    rough: bool,
    /// The row whose picture it reads; its own by default.
    leader: Option<u32>,
}

const MIRROR: Mirror =
    Mirror { flags: ON, at: [0.0; 3], half: [0.5, 0.25], depth: 0.1, max_roughness: 0.5, rough: true, leader: None };

/// A view beside the cameras: a mirror's, or a probe's face.
#[derive(Clone, Copy)]
struct Extra {
    kind: u8,
    row: u32,
    camera: u32,
    size: [u16; 2],
    keep: u16,
    /// The picture it is drawn into; of a probe's face, the face.
    place: u16,
}

fn seen_in(handle: u32, camera: u32, size: [u16; 2]) -> Extra {
    Extra { kind: 1, row: common::row(handle) as u32, camera, size, keep: 0, place: 0 }
}

struct World {
    host: Host,
    device: Watched,
    held: HashMap<BufferId, Vec<u8>>,
    /// The mirrors' buffers, by the label they were made with.
    named: HashMap<String, BufferId>,
    /// The cameras: entity and rectangle.
    cameras: Vec<(u32, [f32; 4])>,
    /// How far the render origin moves in the next frame.
    shift: [f32; 4],
    /// Whether the cameras clear to a colour.
    cleared: bool,
    mesh: u32,
    /// What the core allocated in the last frame.
    allocated: u64,
}

/// A colour or a planar pass of a frame, in the order they ran.
#[derive(Clone, Debug, PartialEq)]
enum Ran {
    /// The World's light, into a texture so large.
    Lit([u32; 2]),
    /// What stands behind the World, or the fog over it, into a texture so large.
    Sky([u32; 2]),
    Fogged([u32; 2]),
    /// A mirror's light taken into a picture.
    Taken([u32; 2]),
    /// The mirrors laid on a target set so large: the triangles.
    Laid([u32; 2], usize),
}

impl World {
    fn new() -> World {
        let mut host = Host::new();
        let mut device = Watched::new();
        host.present_on(&mut device);
        host.capacities.lights = 8;
        host.capacities.probes = 64;
        host.capacities.views = 16;
        host.capacities.passes = 16;
        host.views = vec![ViewRow::camera(WHOLE)];
        host.begin();
        let mesh = host.cube(&mut device);
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(0.0));
        host.plan();
        host.execute(&mut device);
        let cameras = vec![(FIRST, WHOLE)];
        let mut world = World { host, device, held: HashMap::new(), named: HashMap::new(), cameras, shift: [0.0; 4], cleared: false, mesh, allocated: 0 };
        for _ in 0..8 {
            world.frame(&[]);
        }
        world
    }

    /// A frame with the cameras and `extra` views; what the device recorded of it.
    fn frame(&mut self, extra: &[Extra]) -> DrawLog {
        self.device.lit.clear();
        self.host.views = self.cameras.iter().map(|&(_, rect)| ViewRow::camera(rect)).collect();
        self.host.views.extend(extra.iter().map(|_| ViewRow::camera(WHOLE)));
        self.host.begin();
        let cameras = self.cameras.len();
        let core = &mut self.host.core;
        // SAFETY: `cell` checks each row; each column is written with its own row type.
        unsafe {
            for view in 0..cameras + extra.len() {
                common::cell::<[f32; 4]>(core, VIEWS, View::origin_shift.index(), view).write(self.shift);
            }
            for (view, (camera, _)) in self.cameras.iter().enumerate() {
                common::cell::<u32>(core, VIEW_PARAMS, ViewParams::owner.index(), view).write(*camera);
                if self.cleared {
                    common::cell::<[f32; 4]>(core, VIEWS, View::clear.index(), view).write([0.2, 0.3, 0.4, 1.0]);
                }
            }
            for (at, view) in extra.iter().enumerate() {
                let row = cameras + at;
                common::cell::<u8>(core, VIEWS, View::kind.index(), row).write(view.kind);
                common::cell::<u16>(core, VIEWS, View::width.index(), row).write(view.size[0]);
                common::cell::<u16>(core, VIEWS, View::height.index(), row).write(view.size[1]);
                common::cell::<u32>(core, VIEW_PARAMS, ViewParams::owner.index(), row).write(view.camera);
                common::cell::<u16>(core, PASSES, Pass::target_slot.index(), row).write(view.row as u16);
                common::cell::<u16>(core, PASSES, Pass::target_layer.index(), row).write(view.place);
                common::cell::<u16>(core, PASSES, Pass::source_layer.index(), row).write(view.keep);
            }
        }
        self.shift = [0.0; 4];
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
        let log = self.device.inner.take_log();
        for made in log.made.iter().filter(|made| made.kind == MadeKind::Buffer && (made.label.starts_with("planar/") || made.label == SKY_VIEWS)) {
            self.named.insert(made.label.clone(), BufferId(made.id));
        }
        log
    }

    /// A sun with contact shadows, on a tier that draws them.
    fn contact(&mut self) {
        self.host.settings.tier_flags |= tier_flags::CONTACT_SHADOWS;
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let (core, row) = (&mut self.host.core, common::row(handle));
        let flags = light_flags::LIVE | light_flags::ENABLED | light_flags::CONTACT_SHADOWS;
        // SAFETY: as in `put`.
        unsafe {
            common::cell::<u16>(core, LIGHTS, Light::flags.index(), row).write(flags);
            common::cell::<u8>(core, LIGHTS, Light::kind.index(), row).write(light_kind::DIRECTIONAL);
            common::cell::<[f32; 3]>(core, LIGHTS, Light::direction.index(), row).write([0.0, -1.0, 0.0]);
            common::cell::<f32>(core, LIGHTS, Light::intensity.index(), row).write(1.0);
            common::cell::<u32>(core, LIGHTS, Light::layer_mask.index(), row).write(u32::MAX);
            common::cell::<f32>(core, LIGHTS, Light::contact_shadow_length.index(), row).write(0.3);
        }
    }

    /// The first camera's ambient occlusion.
    fn occlusion(&mut self) {
        let asked = AmbientOcclusion { view: 0, intensity: 2.0, radius: 1.0, ratio: 0.5, samples: 32, ..AmbientOcclusion::default() };
        self.host.records = asked.encode().to_vec();
    }

    /// What a frame with `extra` views does first.
    fn first(&mut self, extra: &[Extra]) -> Ran {
        let log = self.frame(extra);
        self.ran(&log).swap_remove(0)
    }

    fn put(&mut self, handle: u32, of: Mirror) {
        let (core, row) = (&mut self.host.core, common::row(handle));
        let [x, y, z] = of.at;
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            common::cell::<u16>(core, PROBES, Probe::flags.index(), row).write(of.flags);
            common::cell::<u8>(core, PROBES, Probe::kind.index(), row).write(probe_kind::PLANAR);
            common::cell::<[f32; 4]>(core, PROBES, Probe::position.index(), row).write([x, y, z, of.max_roughness]);
            let extent = [of.half[0], of.half[1], 0.0, f32::from(u8::from(of.rough))];
            common::cell::<[f32; 4]>(core, PROBES, Probe::extent.index(), row).write(extent);
            common::cell::<[f32; 4]>(core, PROBES, Probe::rotation.index(), row).write([0.0, 0.0, 0.0, 1.0]);
            common::cell::<f32>(core, PROBES, Probe::blend_distance.index(), row).write(of.depth);
            common::cell::<f32>(core, PROBES, Probe::intensity.index(), row).write(1.0);
            let leader = of.leader.map_or(row, |leader| common::row(leader));
            common::cell::<u16>(core, PROBES, Probe::capture_slot.index(), row).write(leader as u16 + 1);
        }
    }

    fn add(&mut self, of: Mirror) -> u32 {
        // (a table grows at a frame's start: the first frames had room for every row)
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, PROBES);
        assert_ne!(handle, 0);
        self.put(handle, of);
        handle
    }

    /// A reflection probe the core captures, of `side` texels.
    fn reflection(&mut self, side: u16) -> u32 {
        let probe = self.add(MIRROR);
        let (core, row) = (&mut self.host.core, common::row(probe));
        // SAFETY: as in `put`.
        unsafe {
            common::cell::<u8>(core, PROBES, Probe::kind.index(), row).write(probe_kind::REFLECTION);
            common::cell::<u16>(core, PROBES, Probe::resolution.index(), row).write(side);
            common::cell::<u32>(core, PROBES, Probe::version.index(), row).write(1);
        }
        probe
    }

    fn size(&self, texture: TextureId) -> [u32; 2] {
        let of = self.device.inner.texture(texture).expect("a live texture");
        [of.width, of.height]
    }

    /// The colour passes, the copies and the resolves of a frame in the order they were recorded, each encoder being
    /// submitted before the next is begun.
    fn ran(&self, log: &DrawLog) -> Vec<Ran> {
        let mut out = Vec::new();
        for at in 0..=log.passes.len() {
            for copy in log.region_copies.iter().filter(|copy| copy.passes == at) {
                out.push(Ran::Taken([copy.copy.size[0], copy.copy.size[1]]));
            }
            let Some(pass) = log.passes.get(at) else { break };
            let size = pass.color_views.first().copied().flatten().map(|view| self.size(view.texture));
            match (pass.label.as_str(), size) {
                (LIT_LABEL, Some(size)) => out.push(Ran::Lit(size)),
                (SKY, Some(size)) => out.push(Ran::Sky(size)),
                (FOG, Some(size)) => out.push(Ran::Fogged(size)),
                (RESOLVE, Some(size)) => out.push(Ran::Laid(size, pass.draws.len())),
                _ => {}
            }
        }
        out
    }

    /// The words of the buffer the device labels `label`.
    fn words(&self, label: &str) -> Vec<u32> {
        self.held[&self.named[label]].as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    /// The block of the frame's `at`th triangle.
    fn block(&self, at: usize) -> Vec<u32> {
        self.words("planar/mirror/views")[64 * at..][..48].to_vec()
    }

    /// The textures that are pictures, alive.
    fn pictures(&self, log: &DrawLog) -> Vec<TextureId> {
        log.region_copies.iter().map(|copy| copy.copy.destination.texture).collect()
    }

    /// The layer the colour pass of `at`th place reads the mirrors in, -1 for none, and the view of `screen_light` it has.
    fn layer(&self, at: usize) -> i32 {
        let pass = &self.device.lit[at];
        let (group, first) = pass
            .commands
            .iter()
            .find_map(|command| match *command {
                PassCommand::SetBindGroup { index: 3, group, offset_first, .. } => Some((group, offset_first)),
                _ => None,
            })
            .expect("the lights' group");
        let entries = self.device.inner.bind_group(group).unwrap();
        let entry = entries.iter().find(|entry| entry.binding == bind::LIGHTING).unwrap();
        let BindingResource::Buffer { buffer, .. } = entry.resource else { panic!("a buffer") };
        let offset = pass.offsets[first as usize] as usize;
        gbuffer_host::lighting_row(&self.held[&buffer][offset..]).screen_other[0]
    }
}

#[test]
fn a_mirror_is_drawn_and_taken_before_every_pass_that_reads_it_with_stacked_cameras_and_a_probes_face_too() {
    let mut world = World::new();
    world.cameras = vec![(FIRST, WHOLE), (SECOND, INSET)];
    let [one, two] = [world.add(MIRROR), world.add(MIRROR)];
    let probe = world.reflection(64);
    let face = Extra { kind: 4, row: common::row(probe) as u32, camera: 0, size: [64, 64], keep: 0, place: 0 };
    let views = [
        seen_in(one, FIRST, [320, 180]),
        Extra { place: 1, ..seen_in(two, FIRST, [160, 90]) },
        Extra { place: 2, ..seen_in(two, SECOND, [80, 45]) },
        face,
    ];
    for _ in 0..4 {
        world.frame(&views);
    }
    let log = world.frame(&views);
    // the mirrors' sets and the face's are cleared before anything is lit; then each picture before what reads it
    assert_eq!(
        world.ran(&log),
        [
            Ran::Laid([320, 180], 0),
            Ran::Laid([160, 90], 0),
            Ran::Laid([80, 45], 0),
            Ran::Laid([64, 64], 0),
            Ran::Lit([320, 180]),
            Ran::Lit([160, 90]),
            Ran::Lit([80, 45]),
            Ran::Taken([320, 180]),
            Ran::Taken([160, 90]),
            Ran::Taken([80, 45]),
            Ran::Laid([640, 360], 2),
            Ran::Laid([160, 90], 1),
            Ran::Lit([640, 360]),
            Ran::Lit([160, 90]),
            Ran::Lit([64, 64]),
        ]
    );
    assert_eq!([0, 1, 2, 3, 4, 5].map(|at| world.layer(at)), [0; 6], "each reads a layer of its own set, which something wrote");
    assert!(errors(&mut world.host.core.frame.results).is_empty());
}

/// A lake shows the sky and the haze over its far shore: both are laid on the mirror's light before its picture is taken.
#[test]
fn a_mirrors_picture_has_the_sky_and_the_fog_of_the_world() {
    let mut world = World::new();
    let mirror = world.add(MIRROR);
    world.host.settings.environment_flags = environment_flags::SKYBOX;
    world.host.settings.fog_mode = fog_mode::LINEAR;
    world.host.settings.fog_distance = [10.0, 60.0, 0.02, 0.5];
    let sky = SkyValues { sun_direction: [0.0, 1.0, 0.0], sun_radiance: 30.0, unit_scale: 1.0, flags: sky_flags::LIVE, rayleigh: 1.0, mie: 1.0, ..SkyValues::default() };
    world.host.records = sky.encode().to_vec();
    // (the camera's picture is cleared to a colour, which is what gives it a sky)
    world.cleared = true;
    let views = [seen_in(mirror, FIRST, [320, 180])];
    for _ in 0..8 {
        world.frame(&views);
    }
    let log = world.frame(&views);
    assert_eq!(
        world.ran(&log),
        [
            Ran::Laid([320, 180], 0),
            Ran::Lit([320, 180]),
            Ran::Sky([320, 180]),
            Ran::Fogged([320, 180]),
            Ran::Taken([320, 180]),
            Ran::Laid([640, 360], 1),
            Ran::Lit([640, 360]),
            Ran::Sky([640, 360]),
            Ran::Fogged([640, 360]),
        ]
    );
    // an eye sees it: the sun's disc and the stars are in it, as in the camera's (they are not in a probe's face)
    let views = world.words(SKY_VIEWS);
    assert_eq!([views[63], views[64 + 63]].map(f32::from_bits), [0.0, 0.0]);
    assert_eq!(world.allocated, 0);
    assert!(errors(&mut world.host.core.frame.results).is_empty());
}

#[test]
fn a_mirror_has_a_layer_beside_the_terms_that_made_the_texture_before_it() {
    for (terms, ask) in [
        (1, &World::contact as &dyn Fn(&mut World)),
        (1, &World::occlusion),
        (2, &|world: &mut World| {
            world.contact();
            world.occlusion();
        }),
    ] {
        let mut world = World::new();
        world.cameras = vec![(FIRST, WHOLE), (SECOND, INSET)];
        ask(&mut world);
        let one = world.add(MIRROR);
        let views = [seen_in(one, FIRST, [320, 180])];
        for _ in 0..4 {
            world.frame(&views);
        }
        let log = world.frame(&views);
        assert_eq!(
            world.ran(&log),
            [
                Ran::Laid([160, 90], 0),
                Ran::Laid([320, 180], 0),
                Ran::Lit([320, 180]),
                Ran::Taken([320, 180]),
                Ran::Laid([640, 360], 1),
                Ran::Lit([640, 360]),
                Ran::Lit([160, 90]),
            ],
            "with {terms} other terms"
        );
        assert_eq!([0, 1, 2].map(|at| world.layer(at)), [terms; 3], "the layer after the others'");
        assert!(errors(&mut world.host.core.frame.results).is_empty());
    }
}

#[test]
fn a_frame_with_no_mirror_has_no_layer_and_no_pass_and_one_like_the_last_makes_nothing() {
    let mut world = World::new();
    let plain = world.frame(&[]);
    assert_eq!((world.ran(&plain), world.layer(0)), (vec![Ran::Lit([640, 360])], -1));
    let one = world.add(MIRROR);
    let views = [seen_in(one, FIRST, [320, 180])];
    for _ in 0..8 {
        world.frame(&views);
    }
    let log = world.frame(&views);
    assert_eq!((world.allocated, log.made.len()), (0, 0), "a steady frame allocates and makes nothing");
    // the five levels of 320 by 180 under the first, the last 10 by 5: a compute pass each
    let blurs: Vec<_> = log.computes.iter().filter(|pass| pass.label == "planar/mirror/blur").collect();
    assert_eq!(blurs.len(), 5);
    let [picture] = world.pictures(&log)[..] else { panic!("one picture") };
    assert_eq!(world.device.inner.texture(picture).unwrap().mip_levels, 6);
}

#[test]
fn a_camera_reads_its_own_picture_and_a_mirror_that_shares_a_plane_its_leaders() {
    let mut world = World::new();
    world.cameras = vec![(FIRST, WHOLE), (SECOND, INSET)];
    let one = world.add(MIRROR);
    world.add(Mirror { at: [0.4, 0.0, 0.0], max_roughness: 0.25, leader: Some(one), ..MIRROR });
    let views = [seen_in(one, FIRST, [320, 180]), Extra { place: 1, ..seen_in(one, SECOND, [80, 45]) }];
    for _ in 0..4 {
        world.frame(&views);
    }
    let log = world.frame(&views);
    // the first camera's triangle has picture 0 with receivers 0 and 1, the second's picture 1 with 2 and 3
    assert_eq!([0, 1].map(|at| world.block(at)[8..12].to_vec()), [vec![1, 0, 0, 2], vec![1, 1, 2, 2]]);
    let receivers = world.words("planar/mirror/receivers");
    let floats = |at: usize| receivers[at..at + 4].iter().map(|&word| f32::from_bits(word)).collect::<Vec<_>>();
    assert_eq!([floats(12), floats(16)], [[0.5, 0.25, 0.1, 1.0], [0.5, 0.0, 1.0, 0.0]]);
    assert_eq!(floats(20 + 16), [0.25, 0.0, 1.0, 0.0]);
    assert_eq!(floats(60 + 16), [0.25, 1.0, 1.0, 0.0]);
    // each triangle covers its receivers alone: x from -0.5 to 0.9 of the clip space, y from -0.25 to 0.25
    let laid: Vec<_> = log.passes.iter().filter(|pass| pass.label == RESOLVE && !pass.draws.is_empty()).collect();
    assert_eq!(laid.len(), 2);
    // and it is of the size it was drawn at that a rough surface's level is told
    assert_eq!([0, 1].map(|at| f32::from_bits(world.block(at)[44])), [90.0, 22.5]);
}

#[test]
fn a_picture_of_an_earlier_frame_is_read_while_the_host_lets_it_and_where_it_was() {
    let mut world = World::new();
    let one = world.add(MIRROR);
    let kept = Extra { keep: 2, ..seen_in(one, FIRST, [320, 180]) };
    for _ in 0..3 {
        world.frame(&[kept]);
    }
    let before = world.block(0)[28..44].to_vec();
    // two frames without a new one: it is laid again, and nothing is copied or blurred
    let log = world.frame(&[]);
    assert_eq!(world.ran(&log), [Ran::Laid([640, 360], 1), Ran::Lit([640, 360])]);
    assert_eq!((log.computes.len(), world.block(0)[28..44].to_vec()), (0, before));
    world.shift = [2.0, 0.0, -1.0, 0.0];
    world.frame(&[]);
    let words = world.block(0);
    let moved: Vec<f32> = words[40..44].iter().map(|&word| f32::from_bits(word)).collect();
    assert_eq!(moved, [2.0, 0.0, -1.0, 1.0], "what it shows stays where it was, the render origin moved");
    // the third is too many: the surfaces have no answer, and the layer is there, cleared
    let log = world.frame(&[]);
    assert_eq!(world.ran(&log), [Ran::Laid([640, 360], 0), Ran::Lit([640, 360])]);
    assert_eq!(world.layer(0), 0);
    // one the host lets nobody keep is read in its own frame alone
    world.frame(&[Extra { keep: 0, ..kept }]);
    let log = world.frame(&[]);
    assert_eq!(world.ran(&log)[0], Ran::Laid([640, 360], 0));
}

#[test]
fn a_mirror_off_or_deleted_or_whose_camera_is_gone_gives_its_picture_back() {
    let mut world = World::new();
    let mut one = world.add(MIRROR);
    let drawn = |one: u32| Extra { keep: u16::MAX, ..seen_in(one, FIRST, [320, 180]) };
    for _ in 0..3 {
        world.frame(&[drawn(one)]);
    }
    let log = world.frame(&[drawn(one)]);
    let [picture] = world.pictures(&log)[..] else { panic!("one picture") };
    // off: no layer, no pass, and the texture goes once the pool has kept it a while
    world.put(one, Mirror { flags: probe_flags::LIVE, ..MIRROR });
    let log = world.frame(&[]);
    assert_eq!((world.ran(&log), world.layer(0)), (vec![Ran::Lit([640, 360])], -1));
    for _ in 0..200 {
        world.frame(&[]);
    }
    assert!(world.device.inner.texture(picture).is_none());

    // on again without a new picture: it has none, whatever it had
    world.put(one, MIRROR);
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 0));
    world.frame(&[drawn(one)]);
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 1));

    // deleted, and another in its row before the passes ran again: a frame was planned and never drawn
    render_core::scene::free(&mut world.host.core.scene, PROBES, one);
    world.host.begin();
    world.host.plan();
    world.host.begin();
    let row = common::row(one);
    one = world.add(MIRROR);
    assert_eq!(common::row(one), row, "the row is taken again");
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 0), "not the one before it's");
    world.frame(&[drawn(one)]);
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 1));

    // its camera is another, and then it is back
    world.cameras = vec![(SECOND, WHOLE)];
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 0));
    world.cameras = vec![(FIRST, WHOLE)];
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 0));
}

#[test]
fn a_mirror_drawn_at_another_size_has_another_picture() {
    let mut world = World::new();
    let one = world.add(MIRROR);
    let mut sizes = Vec::new();
    for size in [[320, 180], [320, 180], [160, 90]] {
        world.frame(&[seen_in(one, FIRST, size)]);
        let log = world.frame(&[seen_in(one, FIRST, size)]);
        let [picture] = world.pictures(&log)[..] else { panic!("one picture") };
        let of = world.device.inner.texture(picture).unwrap();
        sizes.push((picture, [of.width, of.height], of.mip_levels));
    }
    assert_eq!(sizes[0], sizes[1]);
    assert_eq!((sizes[0].1, sizes[2].1), ([320, 180], [160, 90]));
    // one that no rough surface reads has one level
    world.put(one, Mirror { rough: false, ..MIRROR });
    let log = world.frame(&[seen_in(one, FIRST, [160, 90])]);
    let [picture] = world.pictures(&log)[..] else { panic!("one picture") };
    assert_eq!(world.device.inner.texture(picture).unwrap().mip_levels, 1);
    assert!(log.computes.iter().all(|pass| pass.label != "planar/mirror/blur"));
}

#[test]
fn a_replaced_device_has_no_picture_until_the_host_draws_one() {
    let mut world = World::new();
    let one = world.add(MIRROR);
    let kept = Extra { keep: u16::MAX, ..seen_in(one, FIRST, [320, 180]) };
    for _ in 0..3 {
        world.frame(&[kept]);
    }
    world.device = Watched::new();
    world.held.clear();
    render_core::frame::device_attached(&mut world.host.core, world.device.epoch());
    world.host.present_on(&mut world.device);
    world.host.cube_commit(&mut world.device, world.mesh, mesh_vertex_layout::POSITION_NORMAL_UV, 0);
    for _ in 0..4 {
        let log = world.frame(&[]);
        assert!(world.ran(&log).iter().all(|ran| !matches!(ran, Ran::Taken(_) | Ran::Laid(_, 1..))));
    }
    world.frame(&[kept]);
    let log = world.frame(&[]);
    assert_eq!(world.ran(&log)[0], Ran::Laid([640, 360], 1));
    assert!(errors(&mut world.host.core.frame.results).is_empty());
}

#[test]
fn a_pipeline_the_device_refuses_is_said_once_and_the_surfaces_keep_their_probes() {
    for blur in [false, true] {
        let mut world = World::new();
        if blur {
            world.device.bare_kernels = Some("planar/");
        } else {
            world.device.bare_pipelines = Some("planar/");
        }
        let one = world.add(MIRROR);
        for _ in 0..5 {
            let log = world.frame(&[seen_in(one, FIRST, [320, 180])]);
            assert!(world.ran(&log).contains(&Ran::Laid([640, 360], 0)));
        }
        assert_eq!(errors(&mut world.host.core.frame.results).len(), 1);
    }
}

#[test]
fn a_picture_given_to_another_mirror_is_that_ones_and_a_mirror_has_one_for_a_camera() {
    let mut world = World::new();
    let [one, two] = [world.add(MIRROR), world.add(MIRROR)];
    let kept = |of: u32, place: u16| Extra { keep: u16::MAX, place, ..seen_in(of, FIRST, [320, 180]) };
    let shown = |world: &mut World, views: &[Extra]| {
        let log = world.frame(views);
        (world.pictures(&log), world.block(0)[9], world.first(&[]))
    };
    for _ in 0..3 {
        world.frame(&[kept(one, 3)]);
    }
    let (first, at, laid) = shown(&mut world, &[kept(one, 3)]);
    assert_eq!((at, laid), (3, Ran::Laid([640, 360], 1)));
    // the other takes the place: its texture stays, and the first mirror has nothing to show
    let (second, _, laid) = shown(&mut world, &[kept(two, 3)]);
    assert_eq!((&second, laid), (&first, Ran::Laid([640, 360], 1)));
    // a second place for the same mirror empties the first
    let (_, at, laid) = shown(&mut world, &[kept(two, 5)]);
    assert_eq!((at, laid), (5, Ran::Laid([640, 360], 1)));
    // all eight at once, and a ninth place there is none of
    let more: Vec<u32> = (0..6).map(|_| world.add(MIRROR)).collect();
    let all: Vec<u32> = [one, two].into_iter().chain(more).collect();
    for (at, some) in all.chunks(4).enumerate() {
        world.frame(&some.iter().zip(4 * at as u16..).map(|(&of, place)| kept(of, place)).collect::<Vec<_>>());
    }
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 8));
    world.frame(&[kept(one, 8)]);
    assert_eq!(world.first(&[]), Ran::Laid([640, 360], 8));
    assert!(errors(&mut world.host.core.frame.results).is_empty());
}
