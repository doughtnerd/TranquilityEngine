//! Textures of light in the core's texture table (CM4, task D13a): `rgba16float` panoramas and cubes through the GPU
//! context's own interface over the recording device, and the harmonics the table projects of them as they are written.
//!
//! Which way is which is told by maps that are bright in **one known direction**; how much, by a numeric integral of
//! the same light over the hemisphere.

use render_abi::tables::{texture_format as fmt, texture_kind};
use render_abi::Status;
use render_core::gpu::harmonics::{face_direction, panorama_direction, Harmonics, LIGHT_MOST};
use render_core::gpu::{self, BindEntry, GpuContext, GpuState, Label, Radiance, GENERATE_MIPS};
use render_core::results::Results;
use render_core::{Capacities, FrameContext};
use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindingResource, BindingType, Device, TextureFormat,
    TextureSampleType, TextureViewDimension,
};
use render_null::{MadeKind, NullDevice};

const CUBE: u32 = fmt::RGBA16_FLOAT | texture_kind::CUBE;

fn context() -> GpuState {
    let mut state = GpuState::default();
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    gpu::run(&mut state, &mut FrameContext::new(|| 0));
    state
}

fn frame(cx: &mut GpuContext, device: &mut NullDevice) {
    device.poll();
    cx.texture_answers(device, &mut Results::default());
    cx.collect(device, gpu::KEEP_FRAMES);
}

/// The half float nearest `value` (0 or more, below 65,520).
fn half(value: f64) -> u16 {
    let scaled = value * 2f64.powi(24);
    if scaled < 1024.0 {
        return scaled.round() as u16;
    }
    let exponent = value.log2().floor() as i32;
    let mantissa = (value / 2f64.powi(exponent) * 1024.0).round() as u32;
    (((exponent + 15) as u32) << 10).wrapping_add(mantissa - 1024) as u16
}

fn texels(count: usize, light: impl Fn(usize) -> [f64; 3]) -> Vec<u8> {
    let texel = |at| {
        let [r, g, b] = light(at);
        [half(r), half(g), half(b), half(1.0)].into_iter().flat_map(u16::to_le_bytes)
    };
    (0..count).flat_map(texel).collect()
}

fn panorama(width: u32, height: u32, light: &dyn Fn([f64; 3]) -> [f64; 3]) -> Vec<u8> {
    texels((width * height) as usize, |at| {
        let (x, y) = (at as u32 % width, at as u32 / width);
        light(panorama_direction((f64::from(x) + 0.5) / f64::from(width), (f64::from(y) + 0.5) / f64::from(height)))
    })
}

fn face(face: u32, side: u32, light: &dyn Fn([f64; 3]) -> [f64; 3]) -> Vec<u8> {
    texels((side * side) as usize, |at| {
        let (x, y) = (at as u32 % side, at as u32 / side);
        let edge = |at: u32| (f64::from(at) + 0.5) / f64::from(side) * 2.0 - 1.0;
        light(unit(face_direction(face, edge(x), edge(y))))
    })
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(v: [f64; 3]) -> [f64; 3] {
    v.map(|axis| axis / dot(v, v).sqrt())
}

/// The table's answer for a panorama of `light`.
fn of_panorama(width: u32, light: &dyn Fn([f64; 3]) -> [f64; 3]) -> Radiance {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [width, width / 2, 1], fmt::RGBA16_FLOAT, 1);
    let status = cx.texture_write(&mut device, map, 0, &panorama(width, width / 2, light));
    assert_eq!(status, Status::Ok);
    cx.radiance(&device, map).expect("whole")
}

/// ... and for a cube of it.
fn of_cube(side: u32, light: &dyn Fn([f64; 3]) -> [f64; 3]) -> Radiance {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [side, side, 6], CUBE, 1);
    for layer in 0..6 {
        assert_eq!(cx.radiance(&device, map), None, "not whole before face {layer}");
        let status = cx.texture_write_layer(&mut device, map, 0, layer, &face(layer, side, light));
        assert_eq!(status, Status::Ok);
    }
    cx.radiance(&device, map).expect("whole")
}

const AXES: [[f64; 3]; 6] = [
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
];

fn towards(harmonics: &Harmonics, direction: [f64; 3]) -> [f64; 3] {
    harmonics.evaluate(direction.map(|axis| axis as f32)).map(f64::from)
}

/// The conventions, stated by hand: a cube's layer that is bright lights the surfaces that face that layer's axis, and
/// a panorama's texel those that face where the picture has it: its middle forward (+Z), a quarter of its width right
/// of that +X, a quarter left -X, its edges -Z, its top row up.
#[test]
fn a_map_bright_in_one_direction_lights_what_faces_it() {
    let brightest = |harmonics: &Harmonics| {
        let by = |axis: &&[f64; 3]| towards(harmonics, **axis)[0];
        *AXES.iter().max_by(|a, b| by(a).total_cmp(&by(b))).unwrap()
    };
    for (layer, axis) in AXES.into_iter().enumerate() {
        let mut state = context();
        let cx = &mut state.context;
        let mut device = NullDevice::new();
        let map = cx.texture_alloc(Some(&mut device), [8, 8, 6], CUBE, 1);
        for at in 0..6 {
            let light = f64::from(u8::from(at as usize == layer));
            cx.texture_write_layer(&mut device, map, 0, at, &texels(64, |_| [light; 3]));
        }
        let harmonics = cx.radiance(&device, map).unwrap().harmonics;
        assert_eq!(brightest(&harmonics), axis, "layer {layer}");
    }
    let (width, height) = (64usize, 32usize);
    for (column, row, axis) in [(32, 16, 4), (48, 16, 0), (16, 16, 1), (0, 16, 5), (63, 16, 5), (5, 0, 2), (5, 31, 3)] {
        let mut state = context();
        let cx = &mut state.context;
        let mut device = NullDevice::new();
        let map = cx.texture_alloc(Some(&mut device), [64, 32, 1], fmt::RGBA16_FLOAT, 1);
        let lit = |at: usize| [if at == row * width + column { 100.0 } else { 0.0 }; 3];
        cx.texture_write(&mut device, map, 0, &texels(width * height, lit));
        let harmonics = cx.radiance(&device, map).unwrap().harmonics;
        assert_eq!(brightest(&harmonics), AXES[axis], "texel {column}, {row}");
    }
}

/// Within a face, by hand: the light in the first texel of a face's first row stands in the corner WebGPU looks that
/// texel up in, not in another corner of the face.
#[test]
fn a_faces_first_texel_is_the_corner_webgpu_has_it_in() {
    for (layer, [x, y, z]) in [
        (0, [1.0, 1.0, 1.0]),
        (1, [-1.0, 1.0, -1.0]),
        (2, [-1.0, 1.0, -1.0]),
        (3, [-1.0, -1.0, 1.0]),
        (4, [-1.0, 1.0, 1.0]),
        (5, [1.0, 1.0, -1.0]),
    ] {
        let mut state = context();
        let cx = &mut state.context;
        let mut device = NullDevice::new();
        let map = cx.texture_alloc(Some(&mut device), [8, 8, 6], CUBE, 1);
        for at in 0..6 {
            let lit = |texel: usize| [if at == layer && texel == 0 { 100.0 } else { 0.0 }; 3];
            cx.texture_write_layer(&mut device, map, 0, at, &texels(64, lit));
        }
        let harmonics = cx.radiance(&device, map).unwrap().harmonics;
        let light = |corner: [f64; 3]| towards(&harmonics, unit(corner))[0];
        for other in [[-x, y, z], [x, -y, z], [x, y, -z]] {
            assert!(light([x, y, z]) > light(other), "layer {layer}: {other:?}");
        }
    }
}

/// Irradiance ÷ π by the sum over a fine sphere of what light a surface facing `normal` takes: the oracle.
fn integral(normal: [f64; 3], light: &dyn Fn([f64; 3]) -> [f64; 3]) -> [f64; 3] {
    let (width, height) = (1024, 512);
    let mut sum = [0.0; 3];
    for y in 0..height {
        let v = (f64::from(y) + 0.5) / f64::from(height);
        let area = (v * std::f64::consts::PI).sin() * 2.0 * std::f64::consts::PI.powi(2) / f64::from(width * height);
        for x in 0..width {
            let direction = panorama_direction((f64::from(x) + 0.5) / f64::from(width), v);
            let cosine = dot(direction, normal).max(0.0);
            for (sum, light) in sum.iter_mut().zip(light(direction)) {
                *sum += light * cosine * area / std::f64::consts::PI;
            }
        }
    }
    sum
}

fn normals() -> Vec<[f64; 3]> {
    let more = [[1.0, 1.0, 1.0], [-1.0, 2.0, 0.5], [0.3, -0.8, -1.0], [-1.0, -0.2, 0.9]];
    AXES.into_iter().chain(more.map(unit)).collect()
}

/// Light of the first three bands alone is held whole, so the harmonics must equal the integral; a room of one light
/// answers that light (energy kept, and no factor of π left over).
#[test]
fn the_harmonics_are_the_integral_of_light_they_can_hold() {
    let smooth = |[x, y, z]: [f64; 3]| {
        [
            2.0 + 0.7 * x - 0.4 * y + 0.9 * z,
            1.5 + 0.8 * x * y - 0.6 * y * z + 0.5 * x * z,
            3.0 + 0.9 * (3.0 * z * z - 1.0) + 0.7 * (x * x - y * y),
        ]
    };
    let mut worst: f64 = 0.0;
    for made in [of_panorama(256, &smooth), of_cube(64, &smooth)] {
        for normal in normals() {
            for (got, want) in towards(&made.harmonics, normal).into_iter().zip(integral(normal, &smooth)) {
                worst = worst.max((got - want).abs() / want);
            }
        }
    }
    println!("bands 0 to 2: at most {worst:e} of the integral off");
    assert!(worst < 1e-3, "{worst}");
    for made in [of_panorama(64, &|_| [0.25, 1.0, 4.0]), of_cube(16, &|_| [0.25, 1.0, 4.0])] {
        for normal in normals() {
            for (got, want) in towards(&made.harmonics, normal).into_iter().zip([0.25, 1.0, 4.0]) {
                assert!((got - want).abs() < 1e-3 * want, "{got} for {want}");
            }
        }
    }
}

/// A round lamp in a dim room, the shape of `environment3d`'s: nine numbers hold a cosine lobe to a few hundredths of
/// its peak (what is left out is bands 4 and up: 1/64 of the lamp's and less).
#[test]
fn a_lamps_harmonics_are_near_its_integral_and_a_panorama_and_a_cube_of_one_light_agree() {
    let lamp = unit([0.5, 0.7, 0.6]);
    let light = move |d: [f64; 3]| {
        let v = 0.3 + 40.0 * ((dot(d, lamp) - 1.0) / 0.0123).exp();
        [v, v * 0.9, v * 0.5]
    };
    let (panorama, cube) = (of_panorama(512, &light), of_cube(128, &light));
    let peak = integral(lamp, &light)[0];
    let mut worst: f64 = 0.0;
    for normal in normals().into_iter().chain([lamp]) {
        let [a, b] = [&panorama, &cube].map(|made| towards(&made.harmonics, normal)[0]);
        assert!((a - b).abs() < 2e-3 * peak, "{normal:?}: {a} and {b}");
        worst = worst.max((a - integral(normal, &light)[0]).abs() / peak);
    }
    println!("a lamp: at most {worst} of its peak off the integral");
    assert!(worst < 0.07, "{worst}");
}

/// Babylon's reader holds a texel at 4,096 before it adds it (`MAX_HDRI_VALUE`): a sun does not drown the room.
#[test]
fn a_texel_past_the_most_adds_the_most_and_what_is_no_light_adds_nothing() {
    let sun = |value: f64| {
        move |[x, _, _]: [f64; 3]| if x > 0.99 { [value; 3] } else { [0.0; 3] }
    };
    let held = of_panorama(128, &sun(f64::from(LIGHT_MOST))).harmonics;
    assert_eq!(of_panorama(128, &sun(60000.0)).harmonics, held);
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [4, 2, 1], fmt::RGBA16_FLOAT, 1);
    // red is not a number, green minus one, blue minus infinity
    let halves = [0x7e00u16, 0xbc00, 0xfc00, 0x3c00];
    let data: Vec<u8> = (0..8).flat_map(|_| halves).flat_map(u16::to_le_bytes).collect();
    cx.texture_write(&mut device, map, 0, &data);
    assert_eq!(cx.radiance(&device, map).unwrap().harmonics, Harmonics::default());
}

#[test]
fn a_cube_is_made_as_one_and_its_chain_is_drawn_for_each_face() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [16, 16, 6], CUBE, GENERATE_MIPS);
    assert_ne!(map, 0);
    let made = device.log().made_of(MadeKind::Texture).next().unwrap().clone();
    assert_eq!(made.label, "frame/material/radiance");
    let texture = device.texture(render_device::TextureId(made.id)).unwrap();
    assert_eq!(texture.format, TextureFormat::Rgba16Float);
    assert_eq!((texture.depth_or_layers, texture.mip_levels), (6, 5));
    // a texel is eight bytes
    assert_eq!(cx.texture_write_layer(&mut device, map, 0, 0, &vec![0; 16 * 16 * 4]), Status::BadArgument);
    for layer in 0..6 {
        assert_eq!(cx.texture_write_layer(&mut device, map, 0, layer, &vec![0; 16 * 16 * 8]), Status::Ok);
    }
    assert_eq!(cx.radiance(&device, map), None, "its chain is not made");
    for _ in 0..4 {
        frame(cx, &mut device);
    }
    assert_eq!(device.log().passes.len(), 6 * 4);
    let light = cx.radiance(&device, map).unwrap();
    assert!(light.cube && !light.filtered);
    assert_eq!((light.width, light.height, light.levels), (16, 16, 5));
    let view = device.view(light.view).unwrap();
    assert_eq!(view.dimension, TextureViewDimension::Cube);
    assert_eq!(view.layer_count, 6);
    // a slot stated as a 2D array, or as a plain texture, is not given a cube's view
    assert!(!cx.array_binding(&mut device, map, 0).unwrap().textured);
    assert!(!cx.material_binding(&mut device, 0, map, 0).unwrap().textured);
}

#[test]
fn a_cube_whose_levels_the_host_wrote_is_filtered_and_one_of_a_single_level_is_not() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [2, 2, 6], CUBE, 2);
    for layer in 0..6 {
        cx.texture_write_layer(&mut device, map, 0, layer, &[0; 32]);
        cx.texture_write_layer(&mut device, map, 1, layer, &[0; 8]);
    }
    assert!(cx.radiance(&device, map).unwrap().filtered);
    assert!(!of_cube(2, &|_| [1.0; 3]).filtered);
    // a texture of another format is no light, however it is asked for
    let colour = cx.texture_alloc(Some(&mut device), [2, 2, 1], fmt::RGBA8, 1);
    cx.texture_write(&mut device, colour, 0, &[0; 16]);
    assert_eq!(cx.radiance(&device, colour), None);
    assert_eq!(cx.radiance(&device, 0), None);
}

#[test]
fn a_cube_that_is_none_and_the_formats_the_table_has_not_learnt_are_refused() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    for (size, format) in [
        ([4, 8, 6], CUBE),
        ([4, 4, 5], CUBE),
        ([4, 4, 12], CUBE),
        ([4, 4, 4], fmt::RGBA16_FLOAT | texture_kind::D3),
        ([4, 4, 1], fmt::RGBA32_FLOAT),
        ([4, 4, 1], fmt::RGB9E5_FLOAT),
        ([4, 4, 1], fmt::RG11B10_FLOAT),
    ] {
        assert_eq!(cx.texture_alloc(Some(&mut device), size, format, 1), 0, "{size:?} {format:#x}");
    }
    assert_eq!(device.log().made_of(MadeKind::Texture).count(), 0);
}

/// What its asker has made its own cube of is let go once, whole, and comes back by its handle, whole again only with
/// every face written again.
#[test]
fn an_image_of_light_is_let_go_and_written_again_into_its_handle() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let map = cx.texture_alloc(Some(&mut device), [8, 8, 6], CUBE, 1);
    let write = |cx: &mut GpuContext, device: &mut NullDevice, layer: u32| {
        assert_eq!(cx.texture_write_layer(device, map, 0, layer, &texels(64, |_| [1.0; 3])), Status::Ok);
    };
    let textures = |device: &NullDevice, cx: &mut GpuContext| {
        cx.radiance(device, map).map(|image| device.view(image.view).unwrap().texture)
    };
    write(cx, &mut device, 0);
    frame(cx, &mut device);
    cx.radiance_release(&mut device, map); // (not whole: kept, with the face it has)
    for layer in 1..6 {
        write(cx, &mut device, layer);
    }
    frame(cx, &mut device);
    let texture = textures(&device, cx).expect("whole");
    let layout = &BindGroupLayoutDesc {
        label: "environment/filter/source",
        entries: &[BindGroupLayoutEntry {
            binding: 0,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Texture {
                sample: TextureSampleType::Float { filterable: true },
                dimension: TextureViewDimension::Cube,
                multisampled: false,
            },
        }],
    };
    let layout = device.bind_group_layout_create(layout).unwrap();
    let view = cx.radiance(&device, map).unwrap();
    let bound = [BindEntry {
        binding: 0,
        resource: BindingResource::TextureView(view.view),
        generation: view.generation,
    }];
    let group = cx.bind_group(&mut device, Label::new("environment", "filter", "source"), layout, &bound).unwrap();
    assert!(device.bind_group(group).is_some());
    for _ in 0..3 {
        cx.radiance_release(&mut device, map);
        assert!(device.texture(texture).is_none());
        assert!(device.bind_group(group).is_none(), "what binds it goes with it");
        assert!(cx.radiance(&device, map).is_none());
        frame(cx, &mut device);
    }
    for layer in 0..6 {
        assert!(cx.radiance(&device, map).is_none(), "not whole before face {layer}");
        write(cx, &mut device, layer);
    }
    assert!(device.texture(textures(&device, cx).expect("whole again")).is_some());
    cx.radiance_release(&mut device, map); // (the device has yet to say whether it had the memory: kept)
    assert!(textures(&device, cx).is_some());
    frame(cx, &mut device);
    cx.radiance_release(&mut device, map);
    assert!(textures(&device, cx).is_none());
    cx.radiance_release(&mut device, 0xffff_ffff); // none
    assert!(device.refusals().is_empty(), "{:?}", device.refusals());
}
