//! What a core frame puts on the device of its lights' shapes (task D9b): the light atlas, which draws only what changed
//! into it, once it can; the lights' records with their cookies and profiles, once those are drawn; and an area light's
//! shape, in the clusters.

mod gbuffer_host;
mod light_shapes_host;

use gbuffer_host::errors;
use light_shapes_host::{put, rect, Lamp, World, LAMP, SIDE};
use render_abi::tables::{area_shape, light_kind};
use render_abi::{CookieRect, IesProfile};
use render_device::{BindingResource, TextureFormat, TextureId};
use render_null::DrawLog;
use render_shader::lighting::{area_tables, bind, flag, table, LIGHT_WORDS};

/// The levels the frame drew into the atlas: each the level, and its draws' `(first vertex, cookie)`.
fn drawn(log: &DrawLog) -> Vec<(u32, Vec<(u32, u32)>)> {
    let passes = log.passes.iter().filter(|pass| pass.label.starts_with("lighting/atlas"));
    passes
        .map(|pass| {
            assert!(pass.submitted);
            let level = pass.color_views[0].expect("a level of the atlas").base_mip;
            (level, pass.draws.iter().map(|draw| (draw.first, draw.first_instance)).collect())
        })
        .collect()
}

fn cookie_of(world: &World, light: usize) -> u32 {
    world.words(bind::LIGHTS)[light * LIGHT_WORDS + LIGHT_WORDS - 1] & 0xffff
}

fn atlas(world: &World) -> TextureId {
    let BindingResource::TextureView(view) = world.bound(bind::LIGHT_ATLAS) else { panic!("a texture") };
    world.device.inner.view(view).unwrap().texture
}

/// The four vectors of a cookie light's record.
fn record(world: &World, at: usize) -> [[f32; 4]; 4] {
    let first = world.row(0).capture_first[3] as usize * 4 + (at - 1) * 16;
    let words = world.words(bind::CAPTURES);
    core::array::from_fn(|k| core::array::from_fn(|c| f32::from_bits(words[first + k * 4 + c])))
}

#[test]
fn a_cookie_is_drawn_once_down_its_levels_and_its_light_has_it_from_the_next_frame() {
    let mut world = World::new(&[Lamp { cookie: 3, ..LAMP }]);
    assert_eq!((cookie_of(&world, 0), world.row(0).counts[0] & flag::COOKIES), (0, 0), "no record: no cookie");
    let image = world.image(false);
    world.carry(&[&rect(2, image, [4, 4], 32)]);
    // (its pipelines compile meanwhile)
    for _ in 0..4 {
        assert_eq!(drawn(&world.frame(|_| {})), [], "the image is not whole");
    }
    world.write(image);
    let quad = |level: u32| (level, vec![(level * 6, 2)]);
    assert_eq!(drawn(&world.frame(|_| {})), (0..4).map(quad).collect::<Vec<_>>());
    assert_eq!(cookie_of(&world, 0), 0, "the frame's records were made before it");
    for _ in 0..3 {
        assert_eq!(drawn(&world.frame(|_| {})), [], "drawn once");
        assert_eq!(cookie_of(&world, 0), 1);
    }
    let row = world.row(1);
    assert_eq!((row.captures[3], row.counts[0] & flag::COOKIES), (1, flag::COOKIES));
    let [place, right, up, lens] = record(&world, 1);
    assert_eq!((place, right, up), ([4.0, 4.0, 32.0, 32.0], [1.0, 0.0, 0.0, 3.0], [0.0, 1.0, 0.0, 0.0]));
    assert!((lens[0] - 0.5 / 0.5f32.tan()).abs() < 1e-6, "{lens:?}");
    let texture = world.device.inner.texture(atlas(&world)).unwrap();
    assert_eq!((texture.format, [texture.width, texture.height], texture.mip_levels), (TextureFormat::Rgba8UnormSrgb, [SIDE, SIDE + 64], 8));

    // records that do not come again change nothing: a frame's may be lost
    world.carry(&[]);
    assert_eq!((drawn(&world.frame(|_| {})), cookie_of(&world, 0)), (vec![], 1));
}

#[test]
fn only_what_changed_is_drawn_again_and_a_cookie_that_takes_anothers_place_ends_it() {
    let mut world = World::new(&[Lamp { cookie: 1, ..LAMP }, Lamp { cookie: 2, ..LAMP }]);
    let (a, b) = (world.image(true), world.image(true));
    let (first, second) = (rect(0, a, [4, 4], 8), rect(1, b, [20, 4], 8));
    world.carry(&[&first, &second]);
    for _ in 0..5 {
        world.frame(|_| {});
    }
    assert_eq!([cookie_of(&world, 0), cookie_of(&world, 1)], [1, 2]);
    // new texels: drawn in the frame that says so, before the frame reads them
    world.carry(&[&first, &CookieRect { version: 2, ..second }]);
    assert_eq!(drawn(&world.frame(|_| {})), [(0, vec![(0, 1)]), (1, vec![(6, 1)])]);
    assert_eq!([cookie_of(&world, 0), cookie_of(&world, 1)], [1, 2]);
    // another place: without it for the frame that draws it
    world.carry(&[&CookieRect { y: 40, ..first }]);
    assert_eq!(drawn(&world.frame(|_| {})), [(0, vec![(0, 0)]), (1, vec![(6, 0)])]);
    assert_eq!([cookie_of(&world, 0), cookie_of(&world, 1)], [0, 1]);
    world.frame(|_| {});
    assert_eq!([cookie_of(&world, 0), cookie_of(&world, 1)], [1, 2]);
    // row 0 comes where row 1 is: row 1 has no picture there any more, and is not drawn over it
    world.carry(&[&CookieRect { x: 16, y: 4, ..rect(0, a, [16, 4], 16) }]);
    assert_eq!(drawn(&world.frame(|_| {})).len(), 3);
    world.frame(|_| {});
    assert_eq!([cookie_of(&world, 0), cookie_of(&world, 1)], [1, 0]);
    // a row that is free, one that had no room, and one that lies off the atlas
    for none in [CookieRect { image: 0, ..first }, CookieRect { width: 0, ..first }, CookieRect { x: SIDE as u16 - 8, ..first }] {
        world.carry(&[&first]);
        world.frame(|_| {});
        world.frame(|_| {});
        assert_eq!(cookie_of(&world, 0), 1);
        world.carry(&[&none]);
        assert_eq!((drawn(&world.frame(|_| {})), cookie_of(&world, 0)), (vec![], 0));
    }
}

#[test]
fn a_lost_device_and_a_tier_of_another_side_have_everything_drawn_again() {
    let mut world = World::new(&[Lamp { cookie: 1, ies: 1, ..LAMP }]);
    let image = world.image(true);
    let profile = IesProfile { row: 0, samples: [128; 180] };
    world.carry(&[&rect(0, image, [4, 4], 16), &profile]);
    let settled = |world: &mut World| {
        let mut draws = 0;
        for _ in 0..8 {
            draws += drawn(&world.frame(|_| {})).len();
        }
        let light = world.words(bind::LIGHTS)[LIGHT_WORDS - 1];
        (draws, light)
    };
    assert_eq!(settled(&mut world), (3, 1 << 16 | 1));
    world.host.settings.cookie_atlas_size = 1024;
    assert_eq!(settled(&mut world), (3, 1 << 16 | 1));
    assert_eq!(world.device.inner.texture(atlas(&world)).unwrap().width, 1024);
    world.lose();
    world.write(image);
    assert_eq!(settled(&mut world), (3, 1 << 16 | 1));
}

#[test]
fn a_profile_is_a_row_of_the_atlas_and_a_spots_alone() {
    let point = Lamp { kind: light_kind::POINT, ..LAMP };
    let mut world = World::new(&[Lamp { ies: 6, ..LAMP }, Lamp { ies: 6, ..point }]);
    // without cookies: the tier has none
    world.host.settings.cookie_atlas_size = 0;
    let mut profile = IesProfile { row: 5, samples: core::array::from_fn(|k| k as u8) };
    world.carry(&[&profile]);
    let rows = |log: &DrawLog| log.texture_writes.iter().map(|write| (write.size, write.mip)).collect::<Vec<_>>();
    assert_eq!(rows(&world.frame(|_| {})), [([180, 1, 1], 0)]);
    let profiles = |world: &World| [0, 1].map(|at| world.words(bind::LIGHTS)[at * LIGHT_WORDS + LIGHT_WORDS - 1] >> 16);
    assert_eq!((profiles(&world), world.row(0).counts[0] & flag::PROFILES), ([0, 0], 0));
    assert_eq!(rows(&world.frame(|_| {})), []);
    assert_eq!((profiles(&world), world.row(0).counts[0] & flag::PROFILES), ([6, 0], flag::PROFILES));
    let texture = world.device.inner.texture(atlas(&world)).unwrap();
    assert_eq!([texture.width, texture.height], [256, 64]);
    // other samples
    profile.samples[7] = 200;
    world.carry(&[&profile]);
    assert_eq!(rows(&world.frame(|_| {})).len(), 1);
}

#[test]
fn an_area_light_is_a_record_of_its_shape_in_the_clusters_and_one_without_a_range_reaches_everything() {
    let area = Lamp {
        kind: light_kind::AREA,
        shape: area_shape::TUBE,
        direction: [0.0, 0.0, 2.0],
        // (not square to the light, nor of length 1)
        tangent: [0.0, 3.0, 1.0],
        size: [2.0, -0.25],
        ..LAMP
    };
    let world = World::new(&[area, Lamp { at: [0.0, 0.0, 10.0, 0.0], shape: area_shape::DISC, size: [1.0, 0.5], ..area }]);
    let row = world.row(0);
    assert_eq!(row.counts[2], 2, "both are local lights");
    assert_eq!(row.cluster_refs[3], 1, "one without end");
    assert_eq!(row.counts[0] & flag::AREA, flag::AREA);
    let words = world.words(bind::LIGHTS);
    let of = |shape: u8| {
        let record = words.chunks(LIGHT_WORDS).find(|record| record[15] & 0xff == u32::from(shape << 4 | light_kind::AREA));
        record.expect("a record of the shape").to_vec()
    };
    let tube = of(area_shape::TUBE);
    assert_eq!(tube[12..15], [0.0f32, 1.0, 0.0].map(f32::to_bits));
    assert_eq!(tube[16..18], [2.0f32, 0.0].map(f32::to_bits));
    assert_eq!(tube[3], 3.0f32.to_bits());
    assert_eq!(of(area_shape::DISC)[16..18], [1.0f32, 0.5].map(f32::to_bits));
}

/// Of a disc and a tube there is no picture; of a rectangle there is.
#[test]
fn a_rectangle_alone_of_the_area_lights_has_a_cookie() {
    let area = |shape| Lamp { kind: light_kind::AREA, shape, size: [1.0, 1.0], cookie: 1, ..LAMP };
    let shapes = [area_shape::DISC, area_shape::RECTANGLE, area_shape::TUBE];
    let mut world = World::new(&shapes.map(area));
    let image = world.image(true);
    world.carry(&[&rect(0, image, [4, 4], 16)]);
    for _ in 0..5 {
        world.frame(|_| {});
    }
    assert_eq!([0, 1, 2].map(|at| cookie_of(&world, at)), [0, 1, 0]);
}

/// A sun's picture lies square to the light, follows its shift, and stays on the world where the render origin moves.
#[test]
fn a_suns_cookie_is_in_its_row_and_its_picture_stays_on_the_world() {
    let sun = Lamp {
        kind: light_kind::DIRECTIONAL,
        direction: [0.0, -1.0, 0.0],
        tangent: [1.0, 0.5, 0.0],
        tiling: [4.0, -2.0, 1.0, 0.5],
        cookie: 1,
        ..LAMP
    };
    let mut world = World::new(&[sun]);
    let image = world.image(true);
    world.carry(&[&rect(0, image, [4, 4], 16)]);
    for _ in 0..5 {
        world.frame(|_| {});
    }
    assert_eq!(world.row(1).suns[0].which[3], 1 << 16);
    let [_, right, up, lens] = record(&world, 1);
    assert_eq!((right[..3].to_vec(), up[..3].to_vec()), (vec![1.0, 0.0, 0.0], vec![0.0, 0.0, 1.0]));
    assert_eq!(lens, [0.25, -0.5, 0.25, 0.75]);
    // a point of the World is at the same place of the picture from any origin, however far
    let place = |world: &World, point: [f64; 3]| {
        let origin = world.host.settings.render_origin;
        let [_, right, up, lens] = record(world, 1);
        let at = |axis: [f32; 4]| (0..3).map(|k| f64::from(axis[k]) * (point[k] - origin[k])).sum::<f64>();
        [at(right) * f64::from(lens[0]) + f64::from(lens[2]), at(up) * f64::from(lens[1]) + f64::from(lens[3])]
    };
    let point = [100_001.3, 7.0, -250_000.9];
    let here = place(&world, point);
    world.host.settings.render_origin = [100_000.0, 0.0, -250_001.0];
    world.frame(|host| put(host, 1, &sun));
    let there = place(&world, point);
    for k in 0..2 {
        let turned = (here[k] - there[k]).rem_euclid(1.0);
        assert!(turned.min(1.0 - turned) < 1e-3, "{here:?} {there:?}");
    }
}

/// The tables are in the texture of the BRDF table, a level of their own that the group's view has.
#[test]
fn the_area_tables_are_a_level_of_the_table_every_pixel_reads() {
    let mut world = World::new(&[LAMP]);
    world.lose();
    let writes: Vec<_> = (0..8).flat_map(|_| world.frame(|_| {}).texture_writes).collect();
    let BindingResource::TextureView(view) = world.bound(bind::LUTS) else { panic!("a texture") };
    let view = world.device.inner.view(view).unwrap();
    let texture = world.device.inner.texture(view.texture).unwrap();
    assert_eq!((texture.width, texture.height, texture.mip_levels), (table::SIDE, table::SIDE, table::LEVELS));
    assert_eq!((view.base_mip, view.mip_count), (0, 0), "every level");
    let of: Vec<_> = writes.iter().filter(|write| write.texture == view.texture).map(|write| (write.mip, write.size)).collect();
    assert_eq!(of, [(table::BRDF, [256, 256, 1]), (area_tables::MIP, [area_tables::WIDTH, area_tables::HEIGHT, 1])]);
}

#[test]
fn a_device_that_cannot_draw_a_cookie_is_said_once_and_its_light_shines_without() {
    let mut world = World::new(&[Lamp { cookie: 1, ..LAMP }]);
    let image = world.image(true);
    world.carry(&[&rect(0, image, [4, 4], 16)]);
    world.device.refuse_group = Some("lighting/atlas/image");
    for _ in 0..8 {
        world.frame(|_| {});
    }
    let results = &mut world.host.core.frame.results;
    let said = errors(results).into_iter().map(|error| results.refused(error.text_id).unwrap_or("").to_owned());
    let said: Vec<String> = said.collect();
    assert_eq!(said.iter().filter(|words| words.contains("light cookies")).count(), 1, "{said:?}");
    assert_eq!(cookie_of(&world, 0), 0);
}
