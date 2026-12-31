//! The environment's light across frames (CM4, task D13a; `render_core::passes::environment`) over the recording device: what
//! a frame is lit by for what its settings ask, what is drawn to make it and over how many frames, and that a steady
//! frame makes, draws and allocates nothing. The device refuses a pass, a group or a view WebGPU would, so a frame
//! that says it drew drew what WebGPU takes.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_abi::tables::{environment_flags, texture_format as fmt, texture_kind};
use render_abi::{FrameSettings, Status};
use render_core::gpu::harmonics::Harmonics;
use render_core::gpu::{self, GpuContext, GpuState, GENERATE_MIPS};
use render_core::passes::environment::{prepare, EnvironmentInputs, EnvironmentState};
use render_core::passes::lighting::Sky;
use render_core::results::Results;
use render_core::{Capacities, FrameContext};
use render_device::{ColorLoad, Device, TextureFormat, TextureViewDimension, TextureViewId};
use render_null::{DrawLog, NullDevice};

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// What a frame is lit by, by name: the row's lanes ([`Sky`]), and whose the cube is.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Lit {
    cube: Option<(TextureViewId, u32)>,
    harmonics: Harmonics,
    turn: [f32; 2],
    intensity: f32,
    side: u32,
    last_level: u32,
    of_map: bool,
}

fn lit(sky: Option<Sky>, of_map: bool) -> Lit {
    let Some(Sky { cube, light }) = sky else {
        return Lit { of_map, ..Lit::default() };
    };
    let [cosine, sine, intensity, side] = light.turn;
    Lit {
        cube: Some(cube),
        harmonics: Harmonics(light.harmonics.map(|[r, g, b, _]| [r, g, b])),
        turn: [cosine, sine],
        intensity,
        side: side as u32,
        last_level: light.levels[0] as u32,
        of_map,
    }
}

struct Scene {
    gpu: GpuState,
    environment: EnvironmentState,
    device: NullDevice,
    settings: FrameSettings,
    frames: u32,
}

impl Scene {
    fn new() -> Scene {
        let mut gpu = GpuState::default();
        assert!(gpu::reserve(&mut gpu, &Capacities::default()).is_ok());
        let settings = FrameSettings {
            environment: [1.0, 1.0, 0.0, 0.0],
            ..FrameSettings::default()
        };
        Scene {
            gpu,
            environment: EnvironmentState::default(),
            device: NullDevice::new(),
            settings,
            frames: 0,
        }
    }

    fn studio(&mut self) {
        self.settings.environment_image = 0;
        self.settings.environment_flags |= environment_flags::STUDIO;
    }

    fn cx(&mut self) -> &mut GpuContext {
        &mut self.gpu.context
    }

    /// A frame, as the core's: the device's answers, the environment, then what the context collects.
    fn frame(&mut self) -> Lit {
        self.frames += 1;
        assert!(self.frames < 1000, "what a test waits for never comes");
        gpu::run(&mut self.gpu, &mut FrameContext::new(|| 0));
        self.device.poll();
        self.gpu.context.texture_answers(&mut self.device, &mut Results::default());
        let inputs = EnvironmentInputs::of(&self.settings);
        prepare(&mut self.environment, &inputs, None, &mut self.gpu.context, &mut self.device);
        let light = lit(self.environment.sky(&inputs), self.environment.of_map().is_some());
        self.gpu.context.collect(&mut self.device, gpu::KEEP_FRAMES);
        light
    }

    /// Frames until one is lit by a cube of `side` texels, and how many it took.
    fn until(&mut self, side: u32) -> (Lit, usize) {
        for frames in 1..200 {
            let light = self.frame();
            if light.side == side {
                return (light, frames);
            }
        }
        panic!("no cube of {side} in 200 frames: {:?}", self.device.refusals());
    }

    fn panorama(&mut self, light: [u16; 3]) -> u32 {
        let (gpu, device) = (&mut self.gpu.context, &mut self.device);
        let map = gpu.texture_alloc(Some(device), [64, 32, 1], fmt::RGBA16_FLOAT, GENERATE_MIPS);
        assert_eq!(gpu.texture_write(device, map, 0, &flat(64 * 32, light)), Status::Ok);
        map
    }

    fn cube(&mut self, side: u32, levels: u32) -> u32 {
        let (gpu, device) = (&mut self.gpu.context, &mut self.device);
        let format = fmt::RGBA16_FLOAT | texture_kind::CUBE;
        let map = gpu.texture_alloc(Some(device), [side, side, 6], format, levels);
        for level in 0..levels.max(1) {
            for face in 0..6 {
                let data = flat((side >> level).max(1).pow(2), [0x3c00; 3]);
                assert_eq!(gpu.texture_write_layer(device, map, level, face, &data), Status::Ok);
            }
        }
        map
    }

    fn log(&mut self) -> DrawLog {
        self.device.take_log()
    }

    fn side_of(&self, view: TextureViewId) -> u32 {
        let record = self.device.view(view).expect("a live view");
        assert_eq!(record.dimension, TextureViewDimension::Cube);
        let texture = self.device.texture(record.texture).unwrap();
        assert_eq!(texture.format, TextureFormat::Rgba16Float);
        texture.width
    }
}

/// `count` texels of one light, as halves.
fn flat(count: u32, [r, g, b]: [u16; 3]) -> Vec<u8> {
    (0..count).flat_map(|_| [r, g, b, 0x3c00]).flat_map(u16::to_le_bytes).collect()
}

/// The draws of a log's environment passes: their instance words, and the rows each covered. Each draws the face and
/// the level its word names, over the whole width.
fn draws(log: &DrawLog) -> Vec<(u32, u32)> {
    let ours = log.passes.iter().filter(|pass| pass.label == "environment/filter/level");
    ours.map(|pass| {
        assert!(pass.submitted);
        let [draw] = pass.draws[..] else {
            panic!("{} draws", pass.draws.len());
        };
        let word = draw.first_instance;
        let target = pass.color_views[0].expect("a texture's view");
        assert_eq!((target.base_layer, target.base_mip), (word & 7, word >> 3 & 15));
        let [x, y, width, rows] = draw.scissor.expect("the rows it draws");
        assert_eq!((x, width), (0, 1 << ((word >> 11) - (word >> 3 & 15))));
        // a face's first rows begin it, the others keep them
        assert_eq!(pass.color_load[0] == ColorLoad::Load, y > 0);
        (word, rows)
    })
    .collect()
}

#[test]
fn with_no_map_and_no_studio_there_is_no_light_and_nothing_is_made() {
    let mut scene = Scene::new();
    let light = scene.frame();
    assert_eq!((light.cube, light.intensity), (None, 0.0));
    assert!(scene.log().made.is_empty());
}

#[test]
fn the_studio_room_lights_at_its_share_of_the_intensity_from_the_first_frame_its_pipelines_are_ready() {
    let mut scene = Scene::new();
    scene.studio();
    scene.settings.environment[0] = 2.0;
    let (light, frames) = scene.until(128);
    assert!(frames <= 3, "{frames} frames");
    assert_eq!(light.intensity, 2.0 * 0.4);
    assert_eq!(light.last_level, 7);
    assert_eq!(scene.side_of(light.cube.unwrap().0), 128);
    // the room by hand: its floor is its dimmest side, its ceiling brighter than its walls, blue at 97 hundredths
    let [up, down] = [1.0f32, -1.0].map(|y| light.harmonics.evaluate([0.0, y, 0.0]));
    assert!(up[0] > 1.5 * down[0], "{up:?} {down:?}");
    assert!((up[2] / up[0] - 0.97).abs() < 1e-4);
    // ... and its key light stands above, in front and to the left, as Babylon shows it
    let key = light.harmonics.evaluate([-0.5, 0.75, 0.43].map(|v: f32| v / 0.998));
    let across = light.harmonics.evaluate([0.5, 0.75, 0.43].map(|v: f32| v / 0.998));
    assert!(key[0] > across[0], "{key:?} {across:?}");
}

#[test]
fn a_first_map_has_the_studio_in_its_place_until_it_is_whole() {
    let mut scene = Scene::new();
    scene.settings.environment_image = scene.panorama([0x4000, 0x3c00, 0x3800]); // 2, 1 and a half
    let (studio, _) = scene.until(128);
    assert_eq!((studio.intensity, studio.of_map), (0.4, false));
    let mut frames = 0;
    let light = loop {
        frames += 1;
        let light = scene.frame();
        if light.side == 256 {
            break light;
        }
        assert_eq!(light, studio, "frame {frames}");
        assert!(frames < 100);
    };
    assert_eq!((light.intensity, light.last_level, light.of_map), (1.0, 8, true));
    assert_eq!(scene.side_of(light.cube.unwrap().0), 256);
    for (got, want) in light.harmonics.evaluate([0.6, 0.0, 0.8]).into_iter().zip([2.0, 1.0, 0.5]) {
        assert!((got - want).abs() < 1e-3 * want, "{got} for {want}");
    }
    assert!((2..=4).contains(&frames), "a load waits for it: {frames} frames");
}

/// What makes a map's cube: every face of every level once, whole, the source before the prefiltered cube; and no
/// draw, nor a frame that shows a map meanwhile, reads more than the most a draw does.
#[test]
fn every_face_of_every_level_is_drawn_once_and_no_frame_draws_more_than_its_share() {
    for first in [true, false] {
        let mut scene = Scene::new();
        scene.studio();
        scene.until(128);
        if !first {
            scene.settings.environment_image = scene.panorama([0x3800; 3]);
            scene.settings.environment_prefilter_version = 1;
            scene.until(256);
        }
        drawn_once(scene, if first { 9 << 24 } else { 1 << 24 });
    }
}

fn drawn_once(mut scene: Scene, share: u64) {
    let before = scene.frame().cube;
    scene.settings.environment_image = scene.panorama([0x3c00; 3]);
    scene.settings.environment_prefilter_version = 2;
    let mut covered = std::collections::BTreeMap::new();
    let mut words = Vec::new();
    let mut source = None;
    scene.log();
    loop {
        let light = scene.frame();
        let log = scene.log();
        let ours = log.passes.iter().find(|pass| pass.label == "environment/filter/level");
        source = source.or(ours.map(|pass| pass.color_views[0].unwrap().texture));
        let drawn = draws(&log);
        let mut reads = 0u64;
        for &(word, rows) in &drawn {
            // the draw's cost by hand: 4,096 reads a texel of a filtered level (the source cube's draws come first)
            let (level, samples) = (word >> 3 & 15, word >> 7 & 15);
            if level > 0 && words.len() >= 54 {
                let draw = u64::from(rows * (256 >> level)) << samples;
                assert!(draw <= 1 << 24, "{draw}");
                reads += draw;
            }
            assert_eq!((samples, word >> 11 & 15), (12, 8));
            *covered.entry(word & 0x7f).or_insert(0) += rows;
            words.push(word & 0x7f);
        }
        assert!(reads <= share, "{reads}");
        if light.cube != before {
            assert_eq!(light.side, 256);
            break;
        }
    }
    // nine levels of six faces, in the source cube and in the filtered one
    for level in 0..9u32 {
        for face in 0..6u32 {
            assert_eq!(covered[&(face | level << 3)], 2 * (256 >> level), "level {level}, face {face}");
        }
    }
    assert_eq!(covered.len(), 54);
    assert_eq!(words[..54].iter().map(|word| word >> 3).collect::<Vec<_>>(), (0..9).flat_map(|l| [l; 6]).collect::<Vec<_>>());
    // the source cube went back to the pool, and is gone a few frames later
    for _ in 0..8 {
        scene.frame();
    }
    assert!(scene.device.texture(source.unwrap()).is_none());
}

#[test]
fn a_change_of_the_intensity_or_the_rotation_changes_the_row_alone() {
    let mut scene = Scene::new();
    scene.settings.environment_image = scene.panorama([0x3c00; 3]);
    let (before, _) = scene.until(256);
    scene.log();
    scene.settings.environment = [3.0, 1.0, 0.5, std::f32::consts::FRAC_PI_2];
    let after = scene.frame();
    assert_eq!((after.cube, after.harmonics), (before.cube, before.harmonics));
    assert_eq!(after.intensity, 3.0);
    assert!(after.turn[0].abs() < 1e-6 && (after.turn[1] - 1.0).abs() < 1e-6);
    let log = scene.log();
    assert!(log.passes.is_empty() && log.made.is_empty());
    // less than nothing is nothing
    scene.settings.environment[0] = -1.0;
    assert_eq!(scene.frame().intensity, 0.0);
}

#[test]
fn a_steady_frame_draws_makes_and_allocates_nothing() {
    for map in [false, true] {
        let mut scene = Scene::new();
        scene.studio();
        if map {
            scene.settings.environment_image = scene.panorama([0x3c00; 3]);
        }
        scene.until(if map { 256 } else { 128 });
        for _ in 0..8 {
            scene.frame();
        }
        scene.log();
        let inputs = EnvironmentInputs::of(&scene.settings);
        let before = ALLOCATIONS.with(Cell::get);
        for _ in 0..4 {
            prepare(&mut scene.environment, &inputs, None, &mut scene.gpu.context, &mut scene.device);
            assert!(scene.environment.sky(&inputs).is_some());
        }
        assert_eq!(ALLOCATIONS.with(Cell::get) - before, 0, "map: {map}");
        let log = scene.log();
        assert!(log.passes.is_empty() && log.made.is_empty() && log.submits == 0);
    }
}

#[test]
fn new_texels_are_filtered_again_and_the_old_light_stays_until_they_are() {
    let mut scene = Scene::new();
    let map = scene.panorama([0x3c00; 3]);
    scene.settings.environment_image = map;
    let (old, _) = scene.until(256);
    let data = flat(64 * 32, [0x4400; 3]); // 4
    let Scene { gpu, device, .. } = &mut scene;
    gpu.context.texture_write(device, map, 0, &data);
    scene.settings.environment_prefilter_version = 1;
    let mut frames = 0;
    let new = loop {
        frames += 1;
        let light = scene.frame();
        if light != old {
            break light;
        }
        assert!(frames < 100);
    };
    assert!(frames > 20);
    assert!((new.harmonics.evaluate([0.0, 1.0, 0.0])[0] - 4.0).abs() < 0.01);
    assert_ne!(new.cube, old.cube);
}

/// The word a load waits for (`Diagnostics.environment_settled`): the version that is shown, not the one asked for;
/// and the image's texture, which nothing reads once its cube is made, goes then.
#[test]
fn an_image_is_settled_once_it_is_shown_and_its_texture_is_let_go() {
    for cube in [false, true] {
        let mut scene = Scene::new();
        scene.studio();
        assert_eq!(scene.environment.settled(), 0);
        scene.settings.environment_prefilter_version = 4;
        scene.until(128);
        scene.frame();
        assert_eq!(scene.environment.settled(), 0, "the studio is no image");
        let map = if cube { scene.cube(32, GENERATE_MIPS) } else { scene.panorama([0x3c00; 3]) };
        scene.settings.environment_image = map;
        scene.settings.environment_prefilter_version = 4;
        let texture = loop {
            // (its levels are made in the first frames)
            assert_eq!(scene.frame().side, 128);
            if let Some(image) = scene.gpu.context.radiance(&scene.device, map) {
                break scene.device.view(image.view).unwrap().texture;
            }
        };
        let light = loop {
            let light = scene.frame();
            if light.side == 256 {
                break light;
            }
            assert_eq!(scene.environment.settled(), 0);
        };
        assert_eq!(scene.frame(), light);
        assert_eq!(scene.environment.settled(), 4);
        assert!(scene.device.texture(texture).is_none(), "cube: {cube}");
        assert!(scene.gpu.context.radiance(&scene.device, map).is_none());
        // the handle is the host's still, and what is shown stays, whatever its numbers do
        assert_eq!(scene.gpu.context.textures_live(), 1);
        scene.settings.environment[3] = 1.0;
        for _ in 0..8 {
            assert_eq!(scene.frame().cube, light.cube);
        }
        assert_eq!(scene.environment.settled(), 4);
        // other texels into the same handle: a texture again, and the old light until it is their turn
        let Scene { gpu, device, .. } = &mut scene;
        if cube {
            for face in 0..6 {
                gpu.context.texture_write_layer(device, map, 0, face, &flat(32 * 32, [0x4400; 3]));
            }
        } else {
            gpu.context.texture_write(device, map, 0, &flat(64 * 32, [0x4400; 3])); // 4
        }
        scene.settings.environment_prefilter_version = 5;
        let mut frames = 0;
        let new = loop {
            frames += 1;
            let new = scene.frame();
            if new.cube != light.cube {
                break new;
            }
            assert_eq!(scene.environment.settled(), 4);
        };
        assert!(frames > 20, "{frames}");
        assert!((new.harmonics.evaluate([0.0, 1.0, 0.0])[0] - 4.0).abs() < 0.01);
        scene.frame();
        assert_eq!(scene.environment.settled(), 5);
        assert!(scene.gpu.context.radiance(&scene.device, map).is_none());
    }
}

#[test]
fn an_image_the_device_has_no_memory_to_filter_is_settled_too_and_not_asked_for_again() {
    let mut scene = Scene::new();
    scene.studio();
    let (studio, _) = scene.until(128);
    scene.settings.environment_image = scene.panorama([0x3c00; 3]);
    scene.settings.environment_prefilter_version = 3;
    scene.frame();
    // (its own texture is made and its chain; its cubes are not)
    scene.device.set_memory(Some(1));
    let mut frames = 0;
    while scene.environment.settled() != 3 {
        frames += 1;
        assert!(frames < 10);
        assert_eq!(scene.frame(), studio);
    }
    scene.log();
    assert_eq!(scene.frame(), studio);
    assert!(scene.log().made.is_empty());
}

#[test]
fn a_filtered_cube_is_bound_as_it_is() {
    let mut scene = Scene::new();
    let map = scene.cube(32, 6);
    scene.settings.environment_image = map;
    scene.settings.environment_prefilter_version = 2;
    let light = scene.frame();
    assert_eq!(scene.environment.settled(), 2);
    for _ in 0..8 {
        assert_eq!(scene.frame(), light, "it is what is bound, and stays");
    }
    assert_eq!((light.side, light.last_level, light.intensity), (32, 5, 1.0));
    let of_table = scene.gpu.context.radiance(&scene.device, map).unwrap();
    assert_eq!(light.cube, Some((of_table.view, of_table.generation)));
    assert!(draws(&scene.log()).is_empty());
    // freed: its view is no one's to bind, and the studio stands in where it is asked for
    scene.studio();
    let Scene { gpu, device, .. } = &mut scene;
    gpu.context.texture_free(Some(device), map);
    assert_eq!(scene.frame().cube, None);
    scene.until(128);
}

#[test]
fn a_cube_that_is_not_filtered_is_its_own_source() {
    let mut scene = Scene::new();
    scene.studio();
    scene.until(128);
    let map = scene.cube(32, GENERATE_MIPS);
    scene.settings.environment_image = map;
    scene.log();
    let (light, _) = scene.until(256);
    assert!((light.harmonics.evaluate([0.0, 0.0, 1.0])[0] - 1.0).abs() < 1e-3);
    let drawn = draws(&scene.log());
    // only the filtered cube's levels: the first draw is its level 0, each of a face's rows drawn once
    let rows: u32 = drawn.iter().filter(|(word, _)| word & 0x7f == 0).map(|(_, rows)| rows).sum();
    assert_eq!(rows, 256);
}

#[test]
fn a_map_taken_away_while_it_is_filtered_leaves_what_was_shown_and_gives_its_cubes_back() {
    let mut scene = Scene::new();
    scene.studio();
    let (studio, _) = scene.until(128);
    let map = scene.panorama([0x3c00; 3]);
    scene.settings.environment_image = map;
    scene.log();
    while draws(&scene.log()).is_empty() {
        assert_eq!(scene.frame(), studio);
    }
    scene.studio();
    let Scene { gpu, device, .. } = &mut scene;
    gpu.context.texture_free(Some(device), map);
    assert_eq!(scene.frame(), studio);
    // no light at all, then: the studio's cube goes too, and nothing of the pool's is left on the device
    scene.settings.environment_flags = 0;
    assert_eq!(scene.frame().cube, None);
    for _ in 0..6 {
        scene.frame();
    }
    let view = studio.cube.unwrap().0;
    assert!(scene.device.view(view).is_none());
}

#[test]
fn on_a_replaced_device_the_studio_comes_back_at_once_and_the_map_with_its_texels() {
    let mut scene = Scene::new();
    scene.studio();
    let map = scene.panorama([0x3c00; 3]);
    scene.settings.environment_image = map;
    scene.settings.environment_prefilter_version = 1;
    let (before, _) = scene.until(256);
    // (its texture is let go: what the host sends again makes one)
    scene.frame();
    assert!(scene.gpu.context.radiance(&scene.device, map).is_none());
    scene.device = render_null::NullDevice::new();
    let (studio, frames) = scene.until(128);
    assert!(frames <= 3 && studio.cube.is_some());
    for _ in 0..4 {
        assert_eq!(scene.frame(), studio);
    }
    assert_eq!(scene.environment.settled(), 0, "what the device before showed is no answer");
    let data = flat(64 * 32, [0x3c00; 3]);
    let Scene { gpu, device, .. } = &mut scene;
    assert_eq!(gpu.context.texture_write(device, map, 0, &data), Status::Ok);
    scene.settings.environment_prefilter_version = 2;
    let (again, _) = scene.until(256);
    assert_eq!(again.harmonics, before.harmonics);
    scene.frame();
    assert_eq!(scene.environment.settled(), 2);
    assert!(scene.cx().take_refused().is_none());
}
