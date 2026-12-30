//! F5's constants (`render_shader::colour`): what the colour pass draws `colour.wgsl` by, checked against naga's
//! reflection of the composed module (validated as `tests/naga.rs` does: every check, every capability); the
//! `Lighting` block's bytes for one hand-computed input; the shadow receiver's `Shadows` block (seam S0a of milestone
//! CM2) by its offsets and a packed input; Babylon's BRDF table's length and a few texels decoded by hand from the PNG's
//! bytes.

use naga::proc::Layouter;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{
    AddressSpace, Binding, ImageClass, ImageDimension, Module, ScalarKind, ShaderStage, TypeInner,
};
use render_shader::colour::{compose, entry, MODULE, SOURCE};
use render_shader::geometry::{self, GeometryVariant, TargetFormat};
use render_shader::lighting::{
    bind, brdf, lighting_offset, pack_lighting, pack_shadows, shadows_offset, stage, sun_shadow_of,
    BindingKind, Dimension, LightingInputs, ShadowLightInputs, ShadowsInputs, Texel, FRAME_TEXTURES,
    GROUP_LIGHTING_BINDINGS, GROUP_LIGHTING_ENTRIES, LIGHTING_BYTES, SHADOWS_BYTES, SHADOW_CASCADES,
    SHADOW_LIGHTS, SHADOW_LIGHT_BYTES,
};
use render_shader::COLOUR_SOURCE;

/// A few variants: none, opaque with every map, a cutout, two-sided with vertex colours, every bit.
const VARIANTS: [u16; 5] = [
    0,
    GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::MAPS,
    GeometryVariant::NORMAL | GeometryVariant::CUTOUT,
    GeometryVariant::TWO_SIDED | GeometryVariant::VERTEX_COLOR,
    GeometryVariant::ALL_BITS,
];

fn validated(variant: GeometryVariant) -> (Module, naga::valid::ModuleInfo) {
    let composed = compose(variant).unwrap_or_else(|e| panic!("{variant:?}: {e}"));
    let text = composed.text();
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{variant:?}: {}", e.emit_to_string(text)));
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{variant:?}: {e:?}"));
    (module, info)
}

#[test]
fn the_module_is_the_colour_source_composed_with_the_template() {
    assert_eq!(MODULE, "colour");
    assert_eq!(SOURCE, COLOUR_SOURCE);
    for bits in VARIANTS {
        let variant = GeometryVariant::new(bits);
        // The same text the wave 4 page's call gives.
        let by_hand = render_shader::compose(
            "colour",
            COLOUR_SOURCE,
            &variant.defines(),
            &[(geometry::MODULE, geometry::SOURCE)][..],
        )
        .unwrap();
        assert_eq!(
            compose(variant).unwrap().text(),
            by_hand.text(),
            "{variant:?}"
        );
    }
}

#[test]
fn the_fragment_entry_writes_location_zero() {
    for bits in VARIANTS {
        let (module, _) = validated(GeometryVariant::new(bits));
        let ep = module
            .entry_points
            .iter()
            .find(|ep| ep.name == entry::FRAGMENT)
            .unwrap_or_else(|| panic!("{bits:#x}: no {}", entry::FRAGMENT));
        assert_eq!(ep.stage, ShaderStage::Fragment);
        assert!(matches!(
            ep.function.result.as_ref().unwrap().binding,
            Some(Binding::Location { location: 0, .. })
        ));
    }
}

#[test]
fn group_three_reflects_as_the_constants_say() {
    for bits in VARIANTS {
        let variant = GeometryVariant::new(bits);
        let (module, info) = validated(variant);
        let mut layouter = Layouter::default();
        layouter.update(module.to_ctx()).unwrap();
        let globals: Vec<_> = module
            .global_variables
            .iter()
            .filter(|(_, v)| {
                v.binding
                    .as_ref()
                    .is_some_and(|b| b.group == bind::GROUP_LIGHTING)
            })
            .collect();
        assert_eq!(
            globals.len(),
            GROUP_LIGHTING_ENTRIES.len(),
            "{variant:?}: group 3 has exactly the constants' bindings"
        );
        for constant in GROUP_LIGHTING_ENTRIES {
            let (handle, var) = globals
                .iter()
                .find(|(_, v)| v.binding.as_ref().unwrap().binding == constant.binding)
                .unwrap_or_else(|| panic!("{variant:?}: no binding {}", constant.binding));
            let ty = &module.types[var.ty].inner;
            match constant.kind {
                BindingKind::Uniform { min_size, .. } => {
                    assert_eq!(var.space, AddressSpace::Uniform, "{variant:?}");
                    assert_eq!(
                        layouter[var.ty].size as u64, min_size,
                        "{variant:?}: the uniform's size"
                    );
                }
                BindingKind::Records => {
                    let read = AddressSpace::Storage {
                        access: naga::StorageAccess::LOAD,
                    };
                    assert_eq!(var.space, read, "{variant:?}: {}", constant.binding);
                }
                BindingKind::Texture { texel, dimension } => {
                    let sampled = |kind| ImageClass::Sampled { kind, multi: false };
                    let class = match texel {
                        Texel::Float => sampled(ScalarKind::Float),
                        Texel::Depth => ImageClass::Depth { multi: false },
                        Texel::Uint => sampled(ScalarKind::Uint),
                    };
                    let (dim, arrayed) = match dimension {
                        Dimension::D2 => (ImageDimension::D2, false),
                        Dimension::D2Array => (ImageDimension::D2, true),
                        Dimension::Cube => (ImageDimension::Cube, false),
                        Dimension::CubeArray => (ImageDimension::Cube, true),
                        Dimension::D3 => (ImageDimension::D3, false),
                    };
                    let image = TypeInner::Image { dim, arrayed, class };
                    assert_eq!(*ty, image, "{variant:?}: {}", constant.binding);
                }
                BindingKind::FilteringSampler | BindingKind::NonFilteringSampler => assert!(
                    matches!(ty, TypeInner::Sampler { comparison: false }),
                    "{variant:?}: {ty:?}"
                ),
                BindingKind::ComparisonSampler => assert!(
                    matches!(ty, TypeInner::Sampler { comparison: true }),
                    "{variant:?}: {ty:?}"
                ),
            }
            // Visibility: the stages whose entry points read it are within the constant's.
            for (index, ep) in module.entry_points.iter().enumerate() {
                let reads = !info.get_entry_point(index)[*handle].is_empty();
                let bit = match ep.stage {
                    ShaderStage::Vertex => stage::VERTEX,
                    ShaderStage::Fragment => stage::FRAGMENT,
                    _ => unreachable!(),
                };
                if reads {
                    assert_ne!(
                        constant.visibility & bit,
                        0,
                        "{variant:?}: {} reads binding {}",
                        ep.name,
                        constant.binding
                    );
                }
            }
        }
    }
}

#[test]
fn the_lighting_block_reflects_as_the_offsets_say() {
    for bits in VARIANTS {
        let (module, _) = validated(GeometryVariant::new(bits));
        let mut layouter = Layouter::default();
        layouter.update(module.to_ctx()).unwrap();
        let (handle, ty) = module
            .types
            .iter()
            .find(|(_, t)| t.name.as_deref() == Some("Lighting"))
            .unwrap();
        let TypeInner::Struct { members, span } = &ty.inner else {
            panic!("Lighting is a struct")
        };
        assert_eq!(*span as usize, LIGHTING_BYTES);
        assert_eq!(layouter[handle].size as usize, LIGHTING_BYTES);
        let offset = |name: &str| {
            members
                .iter()
                .find(|m| m.name.as_deref() == Some(name))
                .unwrap_or_else(|| panic!("no member {name}"))
                .offset as usize
        };
        // Each vec4f member, and the scalars in its w (12 bytes in).
        assert_eq!(offset("sun_direction"), lighting_offset::SUN_DIRECTION);
        assert_eq!(offset("sun_direction") + 12, lighting_offset::SUN_RADIUS);
        assert_eq!(offset("sun_radiance"), lighting_offset::SUN_RADIANCE);
        assert_eq!(offset("sun_radiance") + 12, lighting_offset::SUN_SPECULAR);
        assert_eq!(
            offset("ambient_direction"),
            lighting_offset::AMBIENT_DIRECTION
        );
        assert_eq!(
            offset("ambient_radiance"),
            lighting_offset::AMBIENT_RADIANCE
        );
        assert_eq!(members.len(), 4);
        for m in members {
            assert!(matches!(
                module.types[m.ty].inner,
                TypeInner::Vector {
                    size: naga::VectorSize::Quad,
                    scalar: naga::Scalar::F32
                }
            ));
        }
    }
}

#[test]
fn pack_lighting_writes_the_hand_computed_bytes() {
    let inputs = LightingInputs {
        sun_direction: [0.5, -1.0, 0.25],
        sun_radius: LightingInputs::BABYLON_SUN_RADIUS,
        sun_radiance: [3.0, 2.5, 2.0],
        sun_specular: true,
        ambient_direction: [0.0, 1.0, 0.0],
        ambient_radiance: [0.2, 0.3, 0.4],
        sun_shadow: 0,
    };
    // Every byte is written: start from a pattern no float below has.
    let mut out = [0xAA_u8; LIGHTING_BYTES];
    pack_lighting(&inputs, &mut out);
    // IEEE single bits, little-endian: 0.5 = 0x3F000000, -1 = 0xBF800000, 0.25 = 0x3E800000, 0.00001 = 0x3727C5AC
    // (1.31072 × 2^-17: exponent 110 = 0x6E, so 0 01101110 0100111110001011010110 0), 3 = 0x40400000, 2.5 = 0x40200000,
    // 2 = 0x40000000, 1 = 0x3F800000, 0 = 0, 0.2 = 0x3E4CCCCD, 0.3 = 0x3E99999A, 0.4 = 0x3ECCCCCD.
    #[rustfmt::skip]
    let expected: [u8; 64] = [
        0x00, 0x00, 0x00, 0x3F,  0x00, 0x00, 0x80, 0xBF,  0x00, 0x00, 0x80, 0x3E,  0xAC, 0xC5, 0x27, 0x37,
        0x00, 0x00, 0x40, 0x40,  0x00, 0x00, 0x20, 0x40,  0x00, 0x00, 0x00, 0x40,  0x00, 0x00, 0x80, 0x3F,
        0x00, 0x00, 0x00, 0x00,  0x00, 0x00, 0x80, 0x3F,  0x00, 0x00, 0x00, 0x00,  0x00, 0x00, 0x00, 0x00,
        0xCD, 0xCC, 0x4C, 0x3E,  0x9A, 0x99, 0x99, 0x3E,  0xCD, 0xCC, 0xCC, 0x3E,  0x00, 0x00, 0x00, 0x00,
    ];
    assert_eq!(out, expected);

    // Without the specular term, w of sun_radiance is 0 and nothing else changes.
    let mut off = [0xAA_u8; LIGHTING_BYTES];
    pack_lighting(
        &LightingInputs {
            sun_specular: false,
            ..inputs
        },
        &mut off,
    );
    assert_eq!(&off[28..32], &[0, 0, 0, 0]);
    assert_eq!(&off[..28], &expected[..28]);
    assert_eq!(&off[32..], &expected[32..]);

    // The sun's shadow slot plus one in w of ambient_direction, as an f32 (2 = 0x40000000), at most the block's four
    // lights; nothing else changes.
    let mut shadowed = [0xAA_u8; LIGHTING_BYTES];
    pack_lighting(
        &LightingInputs {
            sun_shadow: 2,
            ..inputs
        },
        &mut shadowed,
    );
    assert_eq!(lighting_offset::SUN_SHADOW, 44);
    assert_eq!(&shadowed[44..48], &[0x00, 0x00, 0x00, 0x40]);
    assert_eq!(&shadowed[..44], &expected[..44]);
    assert_eq!(&shadowed[48..], &expected[48..]);
    pack_lighting(
        &LightingInputs {
            sun_shadow: 9,
            ..inputs
        },
        &mut shadowed,
    );
    assert_eq!(
        f32::from_le_bytes(shadowed[44..48].try_into().unwrap()),
        4.0
    );
}

#[test]
fn the_suns_shadow_is_the_slot_of_its_row_among_the_lights_in_use() {
    let mut inputs = ShadowsInputs {
        count: 3,
        ..ShadowsInputs::default()
    };
    for (slot, row) in [4u32, 7, 9].into_iter().enumerate() {
        inputs.lights[slot].light = row;
        inputs.lights[slot].cascade_count = 2;
    }
    // a light past the count is not in use
    inputs.lights[3].light = 11;
    inputs.lights[3].cascade_count = 2;
    assert_eq!(sun_shadow_of(&inputs, Some(4)), 1);
    assert_eq!(sun_shadow_of(&inputs, Some(9)), 3);
    assert_eq!(sun_shadow_of(&inputs, Some(11)), 0, "past the count");
    assert_eq!(sun_shadow_of(&inputs, Some(5)), 0, "a sun without cascades");
    assert_eq!(sun_shadow_of(&inputs, None), 0, "the default rig's sun");
    inputs.lights[1].cascade_count = 0;
    assert_eq!(sun_shadow_of(&inputs, Some(7)), 0, "no cascade drawn");
}

#[test]
fn the_group_is_twenty_bindings_in_order_all_the_fragments_within_a_stages_floor() {
    assert_eq!(GROUP_LIGHTING_ENTRIES.len(), GROUP_LIGHTING_BINDINGS);
    let mut samplers = 0;
    let mut records = 0;
    for (at, entry) in GROUP_LIGHTING_ENTRIES.iter().enumerate() {
        assert_eq!(entry.binding as usize, at, "an entry's place is its binding");
        assert_eq!(entry.visibility, stage::FRAGMENT);
        match entry.kind {
            BindingKind::Uniform { per_view, .. } => {
                assert_eq!(per_view, entry.binding == bind::LIGHTING, "a row a view");
            }
            BindingKind::Records => records += 1,
            BindingKind::Texture { .. } => {}
            _ => samplers += 1,
        }
    }
    // The device floor a stage (WebGPU's default limits): 16 sampled textures, 16 samplers, 8 storage buffers. The
    // surface's four maps and one texture more, a sampler each of the twelve a material may have, and a kind's four
    // buffers with the instances fit beside the frame's.
    assert_eq!(FRAME_TEXTURES + 5, 16);
    assert_eq!(samplers + 12, 15);
    assert_eq!(records + 4, 8);
    // Four lights of four cascades: the layout's `CASCADED_LIGHTS_MOST` and `CASCADES_MOST` (`render-core`'s
    // `passes/shadows.rs` holds the two to each other: this crate has no layout dependency).
    assert_eq!((SHADOW_LIGHTS, SHADOW_CASCADES), (4, 4));
}

#[test]
fn the_shadows_block_reflects_as_the_offsets_say() {
    for bits in VARIANTS {
        let (module, _) = validated(GeometryVariant::new(bits));
        let mut layouter = Layouter::default();
        layouter.update(module.to_ctx()).unwrap();
        let find = |name: &str| {
            let (handle, ty) = module
                .types
                .iter()
                .find(|(_, t)| t.name.as_deref() == Some(name))
                .unwrap_or_else(|| panic!("no struct {name}"));
            let TypeInner::Struct { members, span } = &ty.inner else {
                panic!("{name} is a struct")
            };
            (handle, members.clone(), *span as usize)
        };
        let (shadows, members, span) = find("Shadows");
        assert_eq!(span, SHADOWS_BYTES);
        assert_eq!(layouter[shadows].size as usize, SHADOWS_BYTES);
        let at = |members: &[naga::StructMember], name: &str| {
            members
                .iter()
                .find(|m| m.name.as_deref() == Some(name))
                .unwrap_or_else(|| panic!("no member {name}"))
                .offset as usize
        };
        assert_eq!(at(&members, "counts"), shadows_offset::COUNT);
        assert_eq!(at(&members, "lights"), shadows_offset::LIGHTS);
        let lights = members
            .iter()
            .find(|m| m.name.as_deref() == Some("lights"))
            .unwrap();
        let TypeInner::Array { size, stride, .. } = module.types[lights.ty].inner else {
            panic!("lights is an array")
        };
        assert_eq!(
            size,
            naga::ArraySize::Constant(core::num::NonZeroU32::new(SHADOW_LIGHTS as u32).unwrap())
        );
        assert_eq!(stride as usize, SHADOW_LIGHT_BYTES);
        let (light, members, span) = find("ShadowLight");
        assert_eq!(span, SHADOW_LIGHT_BYTES);
        assert_eq!(layouter[light].size as usize, SHADOW_LIGHT_BYTES);
        for (name, offset) in [
            ("matrices", shadows_offset::MATRICES),
            ("view_frustum_z", shadows_offset::VIEW_FRUSTUM_Z),
            ("frustum_lengths", shadows_offset::FRUSTUM_LENGTHS),
            (
                "light_size_uv_correction",
                shadows_offset::LIGHT_SIZE_UV_CORRECTION,
            ),
            ("depth_correction", shadows_offset::DEPTH_CORRECTION),
            ("info", shadows_offset::INFO),
            ("depth_values", shadows_offset::DEPTH_VALUES),
            ("params", shadows_offset::PARAMS),
            ("light", shadows_offset::LIGHT),
        ] {
            assert_eq!(at(&members, name), offset, "ShadowLight.{name}");
        }
        assert_eq!(members.len(), 9);
    }
}

#[test]
fn pack_shadows_writes_every_byte_where_the_offsets_say() {
    // No light: every byte zero, from a pattern none of them has.
    let mut out = [0xAA_u8; SHADOWS_BYTES];
    pack_shadows(&ShadowsInputs::default(), &mut out);
    assert!(out.iter().all(|&b| b == 0));

    // Two lights, the second in slot 1: each value at its offset, little-endian.
    let mut second = ShadowLightInputs {
        view_frustum_z: [10.0, 30.0, 70.0, 150.0],
        frustum_lengths: [9.0, 20.0, 40.0, 80.0],
        light_size_uv_correction: [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]],
        depth_correction: [0.5, 0.25, 0.125, 0.0625],
        info: [0.0, 2048.0, 1.0 / 2048.0, 0.1],
        depth_values: [-10.0, 190.0],
        cascade_blend_factor: 10.0,
        penumbra_darkness: 1.0,
        cascade_count: 4,
        first_layer: 4,
        filter: 1,
        kernel: 2,
        light: 7,
        ..ShadowLightInputs::default()
    };
    second.matrices[3][15] = 1.0;
    second.matrices[0][0] = -2.0;
    let inputs = ShadowsInputs {
        count: 2,
        lights: [
            ShadowLightInputs::default(),
            second,
            ShadowLightInputs::default(),
            ShadowLightInputs::default(),
        ],
    };
    let mut out = [0xAA_u8; SHADOWS_BYTES];
    pack_shadows(&inputs, &mut out);
    let f = |at: usize| f32::from_le_bytes(out[at..at + 4].try_into().unwrap());
    let u = |at: usize| u32::from_le_bytes(out[at..at + 4].try_into().unwrap());
    assert_eq!([u(0), u(4), u(8), u(12)], [2, 0, 0, 0]);
    let base = shadows_offset::LIGHTS + SHADOW_LIGHT_BYTES;
    assert_eq!(f(base + shadows_offset::MATRICES), -2.0);
    assert_eq!(f(base + shadows_offset::MATRICES + 3 * 64 + 60), 1.0);
    assert_eq!(f(base + shadows_offset::VIEW_FRUSTUM_Z + 12), 150.0);
    assert_eq!(f(base + shadows_offset::FRUSTUM_LENGTHS + 4), 20.0);
    // cascade 2's correction is the second vec4f's x and y
    assert_eq!(f(base + shadows_offset::LIGHT_SIZE_UV_CORRECTION + 16), 5.0);
    assert_eq!(f(base + shadows_offset::LIGHT_SIZE_UV_CORRECTION + 28), 8.0);
    assert_eq!(f(base + shadows_offset::DEPTH_CORRECTION + 8), 0.125);
    assert_eq!(f(base + shadows_offset::INFO + 4), 2048.0);
    assert_eq!(
        [0, 4, 8, 12].map(|k| f(base + shadows_offset::DEPTH_VALUES + k)),
        [-10.0, 190.0, 10.0, 1.0]
    );
    assert_eq!(
        [0, 4, 8, 12].map(|k| u(base + shadows_offset::PARAMS + k)),
        [4, 4, 1, 2]
    );
    assert_eq!(
        [0, 4, 8, 12].map(|k| u(base + shadows_offset::LIGHT + k)),
        [7, 0, 0, 0]
    );
    // the slots it was not given are zero, every byte
    assert!(out[shadows_offset::LIGHTS..base].iter().all(|&b| b == 0));
    assert!(out[base + SHADOW_LIGHT_BYTES..].iter().all(|&b| b == 0));

    // a plain map's slot (task C18): `light.y` 1
    let mut plain = inputs;
    plain.lights[1].plain = 1;
    let mut out = [0xAA_u8; SHADOWS_BYTES];
    pack_shadows(&plain, &mut out);
    let u = |at: usize| u32::from_le_bytes(out[at..at + 4].try_into().unwrap());
    assert_eq!(
        [0, 4, 8, 12].map(|k| u(base + shadows_offset::LIGHT + k)),
        [7, 1, 0, 0]
    );
}

#[test]
fn the_brdf_table_has_the_shape_the_constants_say() {
    assert_eq!(brdf::FORMAT, TargetFormat::Rgba16Float);
    assert_eq!(brdf::BYTES_PER_TEXEL, brdf::FORMAT.bytes());
    assert_eq!(brdf::MIP_LEVELS, 1);
    // 256 × 256 texels × 4 channels × 2 bytes.
    assert_eq!(
        brdf::DATA.len(),
        (brdf::WIDTH * brdf::HEIGHT * brdf::CHANNELS * 2) as usize
    );
    assert_eq!(brdf::DATA.len(), 524_288);
    assert_eq!(
        brdf::BYTES_PER_ROW % 256,
        0,
        "WebGPU's bytesPerRow alignment"
    );
    assert_eq!(brdf::SAMPLER.address, [brdf::Address::ClampToEdge; 3]);
    assert_eq!(
        (brdf::SAMPLER.mag, brdf::SAMPLER.min),
        (brdf::Filter::Linear, brdf::Filter::Linear)
    );
}

/// The half bits of texel (u, v) of the table, r g b a.
fn texel(u: u32, v: u32) -> [u16; 4] {
    let at = (v * brdf::BYTES_PER_ROW + u * brdf::BYTES_PER_TEXEL) as usize;
    let mut out = [0; 4];
    for (c, half) in out.iter_mut().enumerate() {
        *half = u16::from_le_bytes([brdf::DATA[at + 2 * c], brdf::DATA[at + 2 * c + 1]]);
    }
    out
}

fn half_value(h: u16) -> f64 {
    let e = ((h >> 10) & 0x1f) as i32;
    let m = (h & 0x3ff) as f64;
    if e == 0 {
        m * 2f64.powi(-24)
    } else {
        (1.0 + m / 1024.0) * 2f64.powi(e - 15)
    }
}

#[test]
fn texels_equal_the_values_decoded_by_hand_from_the_png() {
    // Each texel: its RGBD bytes in Babylon's PNG (`_environmentBRDFBase64Texture`, row v from the top, as Babylon
    // loads it with invertY false), then Babylon's decode, `rgb = (byte / 255)^2.2 / (D / 255)`, a = 1, rounded to the
    // nearest half (ties to even).
    //
    // Worked: the centre (128, 128) has bytes (45, 237, 131, 255), so D = 1.
    //   g: 237 / 255 = 0.929412; ln 0.929412 = -0.073203; × 2.2 = -0.161047; e^-0.161047 = 0.851252.
    //      As a half: 0.851252 is in [0.5, 1), exponent -1 (biased 14); mantissa (0.851252 × 2 - 1) × 1024 = 719.36,
    //      rounds to 719 = 0x2CF; bits (14 << 10) | 0x2CF = 0x3ACF (value 0.851074).
    //   r: (45 / 255)^2.2 = 0.176471^2.2 = e^(2.2 × -1.734601) = e^-3.816122 = 0.022013 → 0x25A3.
    //   b: (131 / 255)^2.2 = 0.513725^2.2 = e^(2.2 × -0.666066) = e^-1.465346 = 0.230998 → 0x3364.
    // The corner (0, 0) has bytes (46, 46, 238, 6): D = 6 / 255 = 0.023529, and r = g = (46 / 255)^2.2 / D =
    // 0.023104 / 0.023529 = 0.981901 → 0x3BDB; b = (238 / 255)^2.2 / D = 0.859174 / 0.023529 = 36.5149 → 0x5090.
    let cases: [((u32, u32), [u8; 4], [u16; 4]); 6] = [
        ((0, 0), [46, 46, 238, 6], [0x3BDB, 0x3BDB, 0x5090, 0x3C00]),
        // NdotV 1, roughness 0: no Fresnel rise (r 0), all of F0 (g 1).
        ((255, 0), [0, 255, 3, 255], [0x0000, 0x3C00, 0x03BB, 0x3C00]),
        (
            (0, 255),
            [63, 254, 207, 255],
            [0x29E8, 0x3BEE, 0x390E, 0x3C00],
        ),
        (
            (255, 255),
            [2, 149, 105, 255],
            [0x0187, 0x34E8, 0x308B, 0x3C00],
        ),
        (
            (128, 128),
            [45, 237, 131, 255],
            [0x25A3, 0x3ACF, 0x3364, 0x3C00],
        ),
        (
            (64, 192),
            [49, 222, 170, 255],
            [0x26CC, 0x39E6, 0x368F, 0x3C00],
        ),
    ];
    for ((u, v), rgbd, expected) in cases {
        let got = texel(u, v);
        assert_eq!(got, expected, "texel ({u}, {v})");
        // And the bits are the decode of those bytes, to within half a half's step (the arithmetic above).
        let d = rgbd[3] as f64 / 255.0;
        for c in 0..3 {
            let exact = (rgbd[c] as f64 / 255.0).powf(2.2) / d;
            let value = half_value(got[c]);
            let step = if value < 2f64.powi(-14) {
                2f64.powi(-24)
            } else {
                2f64.powi(value.log2().floor() as i32 - 10)
            };
            assert!(
                (value - exact).abs() <= step * 0.5 + 1e-9,
                "texel ({u}, {v}) channel {c}: {value} for {exact}"
            );
        }
    }
}
