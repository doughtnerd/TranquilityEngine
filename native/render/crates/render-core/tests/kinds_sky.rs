//! What stands behind the World (CM4, task D12b), on the null device through the engine's own frame (`passes/sky`): the
//! procedural sky, its clouds and their shadow, the cube it lights the World by, and the environment's image. The
//! shaders are `render-shader/tests/sky.rs`'.

mod fog_host;
mod gbuffer_host;
mod kinds_host;

use std::cell::Cell;
use std::mem::offset_of;

use fog_host::{groups, Frame, World, ALLOCATIONS, INSET, LEFT, PROBE_VIEW, RIGHT, WHOLE};
use gbuffer_host::{common, PASSES, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR};
use render_abi::tables::{cloud_layer_flags, environment_flags, fog_flags, fog_mode, pass_name, probe_flags, sky_flags, texture_format};
use render_abi::{CloudValues, Light, Pass, Probe, SkyValues, View, WireRecord};
use render_core::gpu::GENERATE_MIPS;
use render_core::Status;
use render_device::{BindGroupId, BindingResource, TextureId};
use render_null::{ComputeRecord, MadeKind};
use render_shader::lighting::{bind, flag, LightingRow};
use render_shader::sky::{LOOK_BYTES, VIEW_BYTES};

const SKY: &str = "sky/draw/scene";
const FOG: &str = "fogOver/draw/scene";
const MARCH: &str = "clouds/compute/march";
const RESOLVE: &str = "clouds/compute/resolve";
/// A kernel outside the graph.
const KERNEL: &str = "sky/kernel/run";
/// The most frames until a sky with everything is there: its kernels, the clouds' noises, its bake and its pipelines.
const FRAMES: usize = 60;
const SETTLED: u32 = 7;

/// Toward the scene's sun, a light of intensity 1.
fn sun() -> [f32; 3] {
    [-0.3, 1.0, -0.2].map(|v: f32| v / 1.13f32.sqrt())
}

fn sky() -> SkyValues {
    SkyValues {
        sun_direction: sun(),
        sun_radiance: 30.0,
        moon_direction: [0.0, -1.0, 0.0],
        unit_scale: 1.0,
        horizon_color: [0.5, 0.6, 0.7],
        horizon_height: 5.0,
        flags: sky_flags::LIVE | sky_flags::BAKE,
        bake_version: SETTLED,
        bake_size: 64,
        rayleigh: 1.0,
        mie: 1.0,
        ..SkyValues::default()
    }
}

fn clouds() -> CloudValues {
    let layer = cloud_layer_flags::ENABLED | cloud_layer_flags::VOLUMETRIC;
    CloudValues {
        layer_flags: [layer, 0],
        view_steps: 64,
        light: [1.0; 3],
        coverage: [0.5, 0.0],
        density: [1.0, 0.0],
        scale: [1.0, 1.0],
        bottom: [1500.0, 0.0],
        top: [3000.0, 0.0],
        ..CloudValues::default()
    }
}

fn tell(world: &mut World, sky: Option<SkyValues>, clouds: Option<CloudValues>) {
    fn add<R: WireRecord>(out: &mut Vec<u8>, record: &R) {
        out.resize(out.len().next_multiple_of(8), 0);
        out.extend(record.encode());
    }
    let out = &mut world.scene.host.records;
    out.clear();
    if let Some(sky) = sky {
        add(out, &sky);
    }
    if let Some(clouds) = clouds {
        add(out, &clouds);
    }
}

/// A World seen by `rects` behind which `sky` stands.
fn under(rects: &[[f32; 4]], sky: Option<SkyValues>, clouds: Option<CloudValues>) -> World {
    let mut world = World::foggy(rects);
    let settings = &mut world.scene.host.settings;
    settings.fog_flags = 0;
    settings.environment_flags = environment_flags::SKYBOX;
    settings.environment = [1.0, 0.5, 0.0, 0.7];
    tell(&mut world, sky, clouds);
    // (the first frame was begun before it had them)
    world.end();
    world
}

/// The frame begun has its views clear to a colour of their own.
fn cleared(scene: &mut Scene) {
    for row in 0..scene.host.views.len() {
        clear(scene, row, [0.2, 0.3, 0.4, 1.0]);
    }
}
fn clear(scene: &mut Scene, row: usize, colour: [f32; 4]) {
    // SAFETY: `cell` checks the row; the column is written with its own cell type.
    unsafe { common::cell::<[f32; 4]>(&mut scene.host.core, VIEW_ROWS, View::clear.index(), row).write(colour) };
}

fn frame(world: &mut World) -> Frame {
    world.frame_with(cleared)
}

/// Frames until one is as `wanted`.
fn until(world: &mut World, what: &str, wanted: impl Fn(&World, &Frame) -> bool) -> Frame {
    for _ in 0..FRAMES {
        let frame = frame(world);
        if wanted(world, &frame) {
            return frame;
        }
    }
    panic!("{FRAMES} frames, and no {what}");
}

fn settled(world: &World) -> u32 {
    world.scene.host.core.passes.environment_settled()
}

/// The frame after everything of `world`'s sky is made.
fn warm(world: &mut World, clouds: bool) -> Frame {
    until(world, "sky", |world, frame| {
        settled(world) == SETTLED
            && !frame.passes(SKY).is_empty()
            && (!clouds || !frame.computes(RESOLVE).is_empty())
            && !frame.passes(COLOUR)[0].draws.is_empty()
    });
    for _ in 0..4 {
        frame(world);
    }
    frame(world)
}

/// The kernels a frame ran, by their entries.
fn kernels<'a>(world: &'a World, frame: &'a Frame) -> Vec<(String, &'a ComputeRecord)> {
    let entry = |pass: &ComputeRecord| world.scene.device.inner.compute_pipeline(pass.dispatches[0].pipeline).unwrap().entry.to_string();
    frame.computes(KERNEL).into_iter().map(|pass| (entry(pass), pass)).collect()
}

fn row(world: &World, frame: &Frame, group: BindGroupId, at: usize) -> LightingRow {
    let words = world.words(frame, group, bind::LIGHTING);
    let from = at * size_of::<LightingRow>().next_multiple_of(256) / 4;
    let bytes: Vec<u8> = words[from..from + size_of::<LightingRow>() / 4].iter().flat_map(|word| word.to_le_bytes()).collect();
    gbuffer_host::lighting_row(&bytes)
}

fn block(world: &World, frame: &Frame, group: BindGroupId, at: usize) -> Vec<f32> {
    let words = world.words(frame, group, 0);
    let from = at * VIEW_BYTES.next_multiple_of(256) / 4;
    words[from..from + VIEW_BYTES / 4].iter().map(|word| f32::from_bits(*word)).collect()
}

#[test]
fn a_world_without_a_sky_has_no_pass_of_one_and_makes_nothing_of_it() {
    let mut world = under(&[WHOLE], None, None);
    for _ in 0..20 {
        let frame = frame(&mut world);
        assert!(frame.passes(SKY).is_empty() && frame.computes(KERNEL).is_empty());
        let ours = |label: &str| label.starts_with("sky/") || label.starts_with("clouds/");
        assert!(frame.log.made.iter().all(|made| !ours(&made.label)), "{:?}", frame.log.made);
    }
}

/// What the frame's fog is told of what is behind the World: whether it covers it, and what its light is multiplied by.
/// (The passes' blocks of a frame may share a buffer: the fog's are the last written.)
fn covers(world: &World, frame: &Frame) -> [f32; 2] {
    let group = frame.passes(FOG)[0].draws[0].bind_groups[0];
    let BindingResource::Buffer { buffer, .. } = world.entry(group, 0) else {
        panic!("a block");
    };
    let (_, _, bytes) = frame.writes.iter().rev().find(|(id, ..)| *id == buffer).expect("written this frame");
    [42, 43].map(|at| f32::from_le_bytes(bytes[4 * at..][..4].try_into().unwrap()))
}

#[test]
fn the_sky_is_behind_what_the_colour_pass_drew_and_under_the_fog() {
    let mut world = under(&[LEFT, RIGHT], Some(sky()), None);
    world.scene.host.settings.fog_mode = fog_mode::LINEAR;
    world.scene.host.settings.fog_distance = [10.0, 60.0, 0.02, 0.5];
    let frame = warm(&mut world, false);
    assert_eq!(frame.order(&[COLOUR, SKY, FOG]), [COLOUR, SKY, FOG]);
    let (drawn, colour) = (frame.passes(SKY)[0], frame.passes(COLOUR)[0]);
    assert_eq!(drawn.color, colour.color, "into the picture the colour pass lit");
    assert_eq!(drawn.depth, colour.depth, "and behind it by its depth");
    assert_eq!(drawn.draws.len(), 2, "one a view");
    assert_eq!(drawn.timestamp.map(|tag| tag & 0xFF), Some(pass_name::SKY));
    // the fog covers it by its own share
    assert_eq!(covers(&world, &frame), [1.0, 1.0]);

    // a sky in physical units has an unlit fog in them over it, and one that is lit has them of its lights
    tell(&mut world, Some(SkyValues { unit_scale: 40.0, ..sky() }), None);
    for (flags, scale) in [(0, 40.0), (fog_flags::LIT, 1.0)] {
        world.scene.host.settings.fog_flags = flags;
        let frame = self::frame(&mut world);
        assert_eq!(covers(&world, &frame), [1.0, scale]);
    }
}

/// A view over another's picture keeps it; a camera in a corner that clears has the sky in targets of its own; a probe's
/// face, which clears to nothing, has it with neither disc nor stars. The asked flag alone brings it.
#[test]
fn the_views_that_have_a_background_have_the_sky_in_its_place() {
    let mut world = under(&[WHOLE, INSET], Some(sky()), None);
    let own = warm(&mut world, false);
    let (skies, colours) = (own.passes(SKY), own.passes(COLOUR));
    assert_eq!([skies.len(), colours.len()], [2, 2]);
    assert!(skies.iter().zip(&colours).all(|(sky, colour)| sky.color == colour.color));
    let lights = |frame: &Frame, pass: usize, at| block(&world, frame, frame.passes(SKY)[pass].draws[0].bind_groups[0], at)[63];
    assert_eq!([lights(&own, 0, 0), lights(&own, 1, 1)], [0.0; 2]);

    let over = world.frame_with(|scene| {
        cleared(scene);
        clear(scene, 1, [0.0; 4]);
    });
    assert_eq!(over.passes(SKY).iter().map(|pass| pass.draws.len()).sum::<usize>(), 1, "over the first camera's picture");

    // the inset's view a face of a live probe's picture
    world.scene.host.capacities.probes = 4;
    let mut probe = 0;
    world.frame_with(|scene| {
        cleared(scene);
        probe = common::row(render_core::scene::try_alloc(&mut scene.host.core.scene, Probe::DESC.id));
        let core = &mut scene.host.core;
        let on = probe_flags::LIVE | probe_flags::ENABLED;
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            common::cell::<u16>(core, Probe::DESC.id, Probe::flags.index(), probe).write(on);
            common::cell::<[f32; 4]>(core, Probe::DESC.id, Probe::extent.index(), probe).write([2.0, 2.0, 2.0, 0.0]);
            common::cell::<[f32; 4]>(core, Probe::DESC.id, Probe::rotation.index(), probe).write([0.0, 0.0, 0.0, 1.0]);
            common::cell::<f32>(core, Probe::DESC.id, Probe::intensity.index(), probe).write(1.0);
            common::cell::<u32>(core, Probe::DESC.id, Probe::version.index(), probe).write(1);
            common::cell::<u16>(core, Probe::DESC.id, Probe::resolution.index(), probe).write(64);
            common::cell::<u16>(core, Probe::DESC.id, Probe::capture_slot.index(), probe).write(1);
        }
    });
    let taken = world.frame_with(|scene| {
        cleared(scene);
        clear(scene, 1, [0.0; 4]);
        let core = &mut scene.host.core;
        // SAFETY: as above.
        unsafe {
            common::cell::<u8>(core, VIEW_ROWS, View::kind.index(), 1).write(PROBE_VIEW);
            common::cell::<u16>(core, VIEW_ROWS, View::width.index(), 1).write(64);
            common::cell::<u16>(core, VIEW_ROWS, View::height.index(), 1).write(64);
            let pass = (0..).find(|&row| common::cell::<u16>(core, PASSES, Pass::view.index(), row).read() == 1).unwrap();
            common::cell::<u16>(core, PASSES, Pass::target_slot.index(), pass).write(probe as u16);
        }
    });
    let skies = taken.passes(SKY);
    assert_eq!([skies.len(), taken.passes(COLOUR).len()], [2, 2]);
    assert_eq!(block(&world, &taken, skies[1].draws[0].bind_groups[0], 1)[63], 1.0, "a face lights the World");

    world.scene.host.settings.environment_flags = 0;
    assert!(frame(&mut world).passes(SKY).is_empty(), "a sky nobody asked to see");
}

#[test]
fn the_tables_are_made_once_and_again_for_another_air_or_sun() {
    let mut world = under(&[WHOLE], Some(SkyValues { flags: sky_flags::LIVE, ..sky() }), None);
    let first = until(&mut world, "tables", |world, frame| !kernels(world, frame).is_empty());
    let entries = |world: &World, frame: &Frame| kernels(world, frame).iter().map(|(entry, _)| entry.clone()).collect::<Vec<_>>();
    let step = |world: &mut World| {
        let frame = frame(world);
        entries(world, &frame)
    };
    assert_eq!(entries(&world, &first), ["cs_transmittance", "cs_scattering", "cs_around"]);
    assert_eq!(groups(kernels(&world, &first)[2].1), [[24, 13, 1]], "192 x 104 in eights");
    for _ in 0..12 {
        assert!(step(&mut world).is_empty());
    }
    let live = SkyValues { flags: sky_flags::LIVE, ..sky() };
    // a clock moves the sun, and the stars; the air stays
    tell(&mut world, Some(SkyValues { sun_direction: [0.0, 0.6, 0.8], ..live }), None);
    assert_eq!(step(&mut world), ["cs_around"]);
    tell(&mut world, Some(SkyValues { sun_direction: [0.8, 0.6, 0.0], seconds: 5.0, ..live }), None);
    let turned = frame(&mut world);
    assert!(entries(&world, &turned).is_empty(), "as high as before");
    assert!(turned.writes.iter().any(|(_, _, bytes)| bytes.len() == LOOK_BYTES));
    tell(&mut world, Some(SkyValues { mie: 2.0, sun_direction: [0.8, 0.6, 0.0], ..live }), None);
    assert_eq!(step(&mut world).len(), 3);
}

/// What the lit World reads as its environment's light.
fn lit_by(world: &World, frame: &Frame) -> (Option<[f32; 4]>, TextureId) {
    let group = frame.passes(COLOUR)[0].draws[0].bind_groups[3];
    let row = row(world, frame, group, 0);
    ((row.counts[0] & flag::ENVIRONMENT != 0).then_some(row.environment.turn), world.bound(group, bind::SKY_CUBE))
}

#[test]
fn a_sky_lights_the_world_by_a_cube_baked_when_it_is_asked_for() {
    let mut world = under(&[WHOLE], Some(sky()), None);
    let faces = |world: &World, frame: &Frame| {
        let of = kernels(world, frame).into_iter().filter(|(entry, _)| entry == "cs_face");
        of.flat_map(|(_, pass)| groups(pass)).collect::<Vec<_>>()
    };
    let first = until(&mut world, "bake", |world, frame| !faces(world, frame).is_empty());
    assert_eq!(faces(&world, &first), [[8, 8, 6]], "a load waits for it: every face at once");
    assert_eq!(settled(&world), 0);
    assert_eq!(first.log.readbacks.len(), 1, "the texels its harmonics are of");
    let lit = until(&mut world, "light", |world, frame| {
        !frame.passes(COLOUR)[0].draws.is_empty() && lit_by(world, frame).0.is_some()
    });
    // the sky's directions hold the Environment's rotation: the cube is not turned by it again
    let (turn, cube) = lit_by(&world, &lit);
    assert_eq!(turn, Some([1.0, 0.0, 1.0, 64.0]));
    until(&mut world, "end", |world, _| settled(world) == SETTLED);
    for _ in 0..8 {
        let frame = frame(&mut world);
        assert!(faces(&world, &frame).is_empty() && lit_by(&world, &frame).1 == cube);
    }

    // another: a face a frame, and the one before stays until it is whole
    tell(&mut world, Some(SkyValues { bake_version: 8, ..sky() }), None);
    for face in 0..6 {
        let frame = frame(&mut world);
        let drawn: Vec<_> = kernels(&world, &frame).into_iter().filter(|(entry, _)| entry == "cs_face").collect();
        assert_eq!(drawn.len(), 1, "face {face}");
        assert_eq!(groups(drawn[0].1), [[8, 8, 1]]);
        assert_eq!(drawn[0].1.dispatches[0].offsets[0], (16 + face) * 256);
        assert_eq!((lit_by(&world, &frame).1, settled(&world)), (cube, SETTLED));
    }
    let next = until(&mut world, "another light", |world, frame| lit_by(world, frame).1 != cube);
    assert!(lit_by(&world, &next).0.is_some());
    until(&mut world, "end", |world, _| settled(world) == 8);

    // a sky that lights nothing, and then none
    tell(&mut world, Some(SkyValues { flags: sky_flags::LIVE, ..sky() }), None);
    let unlit = frame(&mut world);
    assert_eq!(lit_by(&world, &unlit).0, None);
    assert!(!unlit.passes(SKY).is_empty() && settled(&world) == 0);
}

/// The cube of a sky under a fog that the frame's lights light is made again with the light that the first gave.
#[test]
fn a_lit_fog_is_in_the_cube_as_the_world_lights_it() {
    let mut world = under(&[WHOLE], Some(sky()), None);
    let settings = &mut world.scene.host.settings;
    settings.fog_mode = fog_mode::LINEAR;
    settings.fog_distance = [10.0, 60.0, 0.02, 0.5];
    settings.fog_color = [1.0, 1.0, 1.0, 0.0];
    settings.fog_flags = fog_flags::LIT | fog_flags::AFFECTS_SKYBOX;
    // the block's place of the fog's colour in a sky's cube, and how much of the sky it covers
    let fog = |frame: &Frame| {
        let of = frame.writes.iter().filter(|(_, _, bytes)| bytes.len() == LOOK_BYTES);
        of.map(|(_, _, bytes)| core::array::from_fn::<f32, 4, _>(|c| {
            f32::from_le_bytes(bytes[38 * 16 + 4 * c..][..4].try_into().unwrap())
        })).find(|fog| fog[3] != 0.0)
    };
    let first = until(&mut world, "bake", |_, frame| fog(frame).is_some());
    let [red, .., covers] = fog(&first).unwrap();
    // the scene's sun of 1, over every direction alike
    let light = 1.0 / (4.0 * std::f32::consts::PI);
    assert!((red - light).abs() < 1e-3 && covers == 0.5, "{red} {covers}, not {light}");
    until(&mut world, "end", |world, _| settled(world) == SETTLED);

    // for a sun of another strength too, but not again and again for one that never rests
    let mut again = Vec::new();
    for strength in 2..=6u32 {
        for _ in 0..20 {
            let next = world.frame_with(|scene| {
                cleared(scene);
                let (core, intensity) = (&mut scene.host.core, Light::intensity.index());
                let of_the_sun = (0..4).find(|&row| common::read::<f32>(core, Light::DESC.id, intensity, row) > 0.0).unwrap();
                // SAFETY: as in `clear`.
                unsafe { common::cell::<f32>(core, Light::DESC.id, intensity, of_the_sun).write(strength as f32) };
            });
            again.extend(fog(&next).map(|[red, ..]| (red / light).round()));
        }
        assert_eq!(settled(&world), SETTLED);
    }
    assert_eq!(again, [2.0, 3.0, 4.0]);
}

#[test]
fn the_clouds_are_marched_at_half_the_size_and_kept_from_frame_to_frame() {
    let mut world = under(&[WHOLE], Some(sky()), Some(clouds()));
    let goes_on = |world: &World, frame: &Frame| block(world, frame, frame.compute(RESOLVE).dispatches[0].bind_groups[0], 0)[61];
    let first = until(&mut world, "clouds", |_, frame| !frame.computes(RESOLVE).is_empty());
    assert_eq!(goes_on(&world, &first), 0.0, "the first");
    let warm = warm(&mut world, true);
    let (march, resolve, drawn) = (warm.compute(MARCH), warm.compute(RESOLVE), warm.passes(SKY)[0]);
    assert_eq!(warm.order(&[COLOUR, MARCH, RESOLVE, SKY]).iter().filter(|label| **label != COLOUR).collect::<Vec<_>>(), [&MARCH, &RESOLVE, &SKY]);
    assert_eq!([groups(march), groups(resolve)], [[[40, 23, 1]], [[40, 23, 1]]]);
    assert_eq!(march.timestamp.map(|tag| tag & 0xFF), Some(pass_name::CLOUDS));
    let [marched, kept] = [(march, 8), (resolve, 8)].map(|(pass, at)| world.bound(pass.dispatches[0].bind_groups[0], at));
    assert_eq!(world.texture(marched).0, [320, 180, 1]);
    let resolving = resolve.dispatches[0].bind_groups[0];
    assert_eq!(world.bound(resolving, 2), marched);
    assert_eq!(world.bound(drawn.draws[0].bind_groups[0], 5), kept);
    assert_eq!(goes_on(&world, &warm), 1.0);
    let next = frame(&mut world);
    assert_eq!(world.bound(next.compute(RESOLVE).dispatches[0].bind_groups[0], 4), kept, "the frame before's");

    // a camera that turns round in one frame shows another sky
    let turned = world.frame_with(|scene| {
        cleared(scene);
        // (the scene's camera, at (0, 2, -10) along +Z)
        let mut view = [1.0f32, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0];
        for at in [0, 4, 8, 12, 2, 6, 10, 14] {
            view[at] = -view[at];
        }
        // SAFETY: as in `clear`.
        unsafe { common::cell::<[f32; 16]>(&mut scene.host.core, VIEW_ROWS, View::view_matrix.index(), 0).write(view) };
    });
    assert_eq!(goes_on(&world, &turned), 0.0);
    // (and back is another)
    let back = frame(&mut world);
    assert_eq!(goes_on(&world, &back), 0.0);
    let on = frame(&mut world);
    assert_eq!(goes_on(&world, &on), 1.0);
    world.resize(320, 180);
    let resized = frame(&mut world);
    assert_eq!(goes_on(&world, &resized), 0.0);

    // a tier that marches none
    tell(&mut world, Some(sky()), Some(CloudValues { view_steps: 0, ..clouds() }));
    let flat = frame(&mut world);
    assert!(flat.computes(MARCH).is_empty() && !flat.passes(SKY).is_empty());
    // and one that does again: the camera stood still, but there is no frame before's
    tell(&mut world, Some(sky()), Some(clouds()));
    let anew = frame(&mut world);
    assert_eq!(goes_on(&world, &anew), 0.0);
}

#[test]
fn the_clouds_shade_the_sun_that_shines_through_them() {
    let mut world = under(&[WHOLE], Some(sky()), Some(clouds()));
    world.scene.host.settings.render_origin = [1010.0, 50.0, 3000.0];
    warm(&mut world, true);
    let shaded = |world: &World, frame: &Frame| kernels(world, frame).into_iter().find(|(entry, _)| entry == "cs_shade").map(|(_, pass)| pass.dispatches[0].bind_groups[0]);
    let due = until(&mut world, "shadow", |world, frame| shaded(world, frame).is_some());
    let colour = due.passes(COLOUR)[0].draws[0].bind_groups[3];
    let map = shaded(&world, &due).unwrap();
    assert_eq!(world.bound(map, 8), world.bound(colour, bind::LUTS), "into the texture the lights read");
    assert_eq!(groups(kernels(&world, &due).last().unwrap().1), [[64, 64, 1]]);
    let row = row(&world, &due, colour, 0);
    let told = world.words(&due, map, 10).iter().map(|word| f32::from_bits(*word)).collect::<Vec<_>>();
    assert_eq!([row.clouds[0], row.clouds[1]], [told[0], told[1]]);
    assert!((row.clouds[2] * 16_000.0 - 1.0).abs() < 1e-6);
    // about the camera, on texels of the World's
    let texel = 16_000.0 / 512.0;
    assert!(told[0].abs() < 16.0 + texel && ((f64::from(told[0]) + 1010.0) / f64::from(texel)).fract().abs() < 1e-3);
    let [x, y, z] = sun();
    assert_eq!(row.clouds[3], 0.0, "the first sun");
    for (got, want) in row.cloud_sun.into_iter().zip([x / y, z / y, 50.0, 0.0]) {
        assert!((got - want).abs() < 1e-4, "{:?}", row.cloud_sun);
    }
    // it is made every eighth frame, and at once for a camera that has gone away
    let casts: Vec<bool> = (0..16).map(|_| { let frame = frame(&mut world); shaded(&world, &frame).is_some() }).collect();
    assert_eq!(casts.iter().filter(|cast| **cast).count(), 2, "{casts:?}");
    until(&mut world, "shadow", |world, frame| shaded(world, frame).is_some());
    world.scene.host.settings.render_origin[0] += 2000.0;
    let gone = frame(&mut world);
    assert!(shaded(&world, &gone).is_some());

    // another sun than the World's: its clouds shade nothing
    tell(&mut world, Some(SkyValues { sun_direction: [0.0, 1.0, 0.0], ..sky() }), Some(clouds()));
    let other = frame(&mut world);
    let row = self::row(&world, &other, other.passes(COLOUR)[0].draws[0].bind_groups[3], 0);
    assert_eq!(row.clouds, [0.0; 4]);
}

#[test]
fn a_steady_frame_of_a_sky_makes_nothing_and_allocates_nothing() {
    let mut world = under(&[LEFT, RIGHT, INSET], Some(sky()), Some(clouds()));
    warm(&mut world, true);
    // (the clouds' shadow is made every eighth frame: eight on end have one)
    for _ in 0..8 {
        frame(&mut world);
    }
    let mut casts = 0;
    for _ in 0..8 {
        let steady = frame(&mut world);
        casts += kernels(&world, &steady).len();
        for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
            let made: Vec<_> = steady.log.made_of(kind).collect();
            assert!(made.is_empty(), "{made:?}");
        }
    }
    assert_eq!(casts, 1);
    for _ in 0..8 {
        world.scene.begin();
        cleared(&mut world.scene);
        world.scene.host.plan();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut world.kinds);
        let counted = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!((status, counted), (Status::Ok, 0));
    }
}

/// The environment's image is what the camera sees behind the World where the component says so, by its own strength and
/// blur; the studio room, which nobody chose, is not, and there the camera keeps its background.
#[test]
fn the_environments_image_is_behind_the_world_blurred_and_as_strong_as_it_is_asked_to_be() {
    let mut world = under(&[WHOLE], None, None);
    let settings = &mut world.scene.host.settings;
    settings.environment_flags = environment_flags::SKYBOX | environment_flags::STUDIO;
    settings.fog_mode = fog_mode::LINEAR;
    settings.fog_distance = [10.0, 60.0, 0.02, 0.5];
    let mut studio = until(&mut world, "room", |world, frame| {
        !frame.passes(COLOUR)[0].draws.is_empty() && !frame.passes(FOG).is_empty() && lit_by(world, frame).0.is_some()
    });
    for _ in 0..20 {
        studio = frame(&mut world);
        assert!(studio.passes(SKY).is_empty());
    }
    // (a plain background has the fog that a skybox has, at its own light)
    let plain = covers(&world, &studio);

    let device = &mut world.scene.device;
    let gpu = &mut world.scene.host.core.gpu.context;
    let map = gpu.texture_alloc(Some(device), [64, 32, 1], texture_format::RGBA16_FLOAT, GENERATE_MIPS);
    let texels: Vec<u8> = (0..64 * 32 * 4).flat_map(|_| 0x3c00u16.to_le_bytes()).collect();
    assert_eq!(gpu.texture_write(device, map, 0, &texels), Status::Ok);
    let settings = &mut world.scene.host.settings;
    settings.environment_flags = environment_flags::SKYBOX;
    settings.environment = [1.0, 3.0, 0.5, 0.7];
    settings.environment_image = map;
    settings.environment_prefilter_version = SETTLED;
    let shown = {
        let mut frames = 0;
        loop {
            let shown = frame(&mut world);
            if settled(&world) == SETTLED && !shown.passes(SKY).is_empty() {
                break shown;
            }
            frames += 1;
            assert!(frames < 300, "no skybox");
        }
    };
    let drawn = shown.passes(SKY)[0];
    assert_eq!(shown.order(&[COLOUR, SKY, FOG]), [COLOUR, SKY, FOG]);
    let pipeline = world.scene.device.inner.pipeline(drawn.draws[0].pipeline).unwrap();
    assert_eq!(pipeline.label, "sky/pipeline/skybox");
    let groups = drawn.draws[0].bind_groups;
    let side = world.texture(world.bound(groups[3], bind::SKY_CUBE)).0[0];
    let BindingResource::Buffer { buffer: held, .. } = world.entry(groups[0], 1) else {
        panic!("the skybox's block");
    };
    assert!(covers(&world, &shown)[0] == 1.0 && covers(&world, &shown) == plain);

    // another strength, sharp; and then none
    world.scene.host.settings.environment[1..3].copy_from_slice(&[0.25, 0.0]);
    let sharp = frame(&mut world);
    let wrote = |frame: &Frame| {
        let of = frame.writes.iter().filter(|(id, ..)| *id == held);
        of.map(|(_, _, bytes)| bytes.chunks(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect::<Vec<_>>()).collect::<Vec<_>>()
    };
    assert_eq!(wrote(&sharp), [[0.25, 0.0, 0.0, 0.0]]);
    world.scene.host.settings.environment[1..3].copy_from_slice(&[3.0, 0.5]);
    let soft = frame(&mut world);
    assert_eq!(wrote(&soft), [[3.0, 0.8 * (side as f32 * 0.25).log2(), 0.0, 0.0]]);
    let next = frame(&mut world);
    assert!(wrote(&next).is_empty() && !next.passes(SKY).is_empty());
    world.scene.host.settings.environment_flags = 0;
    let gone = frame(&mut world);
    assert!(gone.passes(SKY).is_empty() && lit_by(&world, &gone).0.is_some(), "its light stays");
}
