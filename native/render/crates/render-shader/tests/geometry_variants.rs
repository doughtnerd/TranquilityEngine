//! Task C15's acceptance, the variants' half: every variant of the geometry template composes and validates (naga, as
//! `tests/naga.rs` does: every check, every capability); each declares exactly the bindings `material_bindings` says
//! and the entry points `entry` names; its three records' offsets are the ones `geometry.rs` writes; its clip position
//! is `@invariant`; the library form (`GEOMETRY_LIBRARY`) gives the colour pass the vertex stage and `evaluate_surface`
//! without the geometry fragment stage.

use naga::proc::Layouter;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, BuiltIn, Module, ShaderStage, TypeInner};
use render_shader::geometry::{
    bind, entry, location, write_instance, GeometryVariant, MaterialValues, ViewValues,
    INSTANCE_STRIDE, LIBRARY_DEFINE, MATERIAL_BYTES, MATERIAL_TEXTURES, MODULE, SOURCE, TARGETS,
    VIEW_BYTES, VIEW_RECORD_BYTES,
};
use render_shader::{compose, Define};

/// Parse, then validate with every check and every capability on.
fn validated(name: &str, text: &str) -> Module {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
    module
}

fn variant_module(variant: GeometryVariant) -> Module {
    let composed = variant
        .compose()
        .unwrap_or_else(|e| panic!("{variant:?}: {e}"));
    validated(&format!("{variant:?}"), composed.text())
}

/// The bit set of bindings `module` declares in `group`.
fn bindings_in(module: &Module, group: u32) -> u32 {
    module
        .global_variables
        .iter()
        .filter_map(|(_, var)| var.binding.as_ref())
        .filter(|b| b.group == group)
        .fold(0, |set, b| set | (1 << b.binding))
}

/// `(member name, byte offset)` of the struct named `name`, and its span.
fn struct_layout(module: &Module, name: &str) -> (Vec<(String, u32)>, u32) {
    let mut layouter = Layouter::default();
    layouter.update(module.to_ctx()).unwrap();
    let (handle, ty) = module
        .types
        .iter()
        .find(|(_, ty)| ty.name.as_deref() == Some(name))
        .unwrap_or_else(|| panic!("no struct {name}"));
    let TypeInner::Struct { members, span } = &ty.inner else {
        panic!("{name} is not a struct")
    };
    let _ = layouter[handle];
    (
        members
            .iter()
            .map(|m| (m.name.clone().unwrap(), m.offset))
            .collect(),
        *span,
    )
}

#[test]
fn every_variant_composes_and_validates() {
    let mut count = 0;
    for variant in GeometryVariant::all() {
        variant_module(variant);
        count += 1;
    }
    // Without UV: NORMAL, CUTOUT, TWO_SIDED and VERTEX_COLOR, 2^4 = 16 (no maps). With UV: those four and three maps
    // free (2^7 = 128), times the normal map's three states (none, green up, green down): 384. 16 + 384 = 400. Each
    // with the crossfade and without: 800. Each of those with and without the second UV set and the tangents
    // (task D3′): 3,200.
    assert_eq!(count, 4 * 2 * (16 + 384));
}

#[test]
fn a_variant_is_canonical() {
    // A map without UV is dropped; a bit that is no variant's is dropped.
    let v =
        GeometryVariant::new(GeometryVariant::BASE_COLOUR_MAP | GeometryVariant::NORMAL | 0x8000);
    assert_eq!(v.bits(), GeometryVariant::NORMAL);
    let v = GeometryVariant::new(GeometryVariant::UV | GeometryVariant::NORMAL_MAP);
    assert_eq!(v.bits(), GeometryVariant::UV | GeometryVariant::NORMAL_MAP);
    // The green-down convention needs a normal map; vertex colour needs nothing.
    let v = GeometryVariant::new(
        GeometryVariant::UV
            | GeometryVariant::NORMAL_MAP_GREEN_DOWN
            | GeometryVariant::VERTEX_COLOR,
    );
    assert_eq!(
        v.bits(),
        GeometryVariant::UV | GeometryVariant::VERTEX_COLOR
    );
    let v = GeometryVariant::new(
        GeometryVariant::UV | GeometryVariant::NORMAL_MAP | GeometryVariant::NORMAL_MAP_GREEN_DOWN,
    );
    assert!(v.has(GeometryVariant::NORMAL_MAP_GREEN_DOWN));
    // the eleven bits, and the second UV set and the tangents (task D3′, part A)
    assert_eq!(GeometryVariant::ALL_BITS, 0x37ff);
    // the crossfade stands alone: it needs no other bit and no other bit needs it
    assert!(GeometryVariant::new(GeometryVariant::FADE).has(GeometryVariant::FADE));
    assert_eq!(
        GeometryVariant::all().filter(|v| v.has(GeometryVariant::FADE)).count(),
        GeometryVariant::all().filter(|v| !v.has(GeometryVariant::FADE)).count()
    );
    assert!(GeometryVariant::all().all(|v| GeometryVariant::new(v.bits()) == v));
    assert!(GeometryVariant::all().all(|v| v.bits() <= GeometryVariant::ALL_BITS));
}

#[test]
fn the_reserved_bits_have_their_places_and_no_variant_has_one_yet() {
    use GeometryVariant as V;
    // a key keeps sixteen bits for a variant: the eleven it has, four reserved by name, one free (seam S0h)
    assert_eq!(V::BITS, 16);
    assert_eq!(
        [V::NORMAL_MAP_OBJECT_SPACE, V::UV2, V::TANGENT, V::ALPHA_HASHED],
        [1 << 11, 1 << 12, 1 << 13, 1 << 14]
    );
    // UV2 and TANGENT are filled (task D3′, part A): each stands alone, needing no other bit
    assert_eq!(V::RESERVED, 0xc800);
    // reserved, not filled: the variant of a reserved bit is the variant without it, so no text and no key moves
    let plain = V::new(V::NORMAL | V::UV | V::NORMAL_MAP);
    for bit in [V::NORMAL_MAP_OBJECT_SPACE, V::ALPHA_HASHED, 1 << 15] {
        assert_eq!(V::new(plain.bits() | bit), plain);
    }
    for bit in [V::UV2, V::TANGENT] {
        assert!(V::new(bit).has(bit) && V::new(plain.bits() | bit).has(bit));
    }
    assert_eq!(
        V::all().count(),
        4 * 800,
        "the variants there were, each with and without each stream"
    );
    assert_eq!(
        V::all()
            .filter(|v| v.bits() & (V::UV2 | V::TANGENT) == 0)
            .count(),
        800
    );
}

#[test]
fn each_variant_declares_the_bindings_it_says_and_no_others() {
    for variant in GeometryVariant::all() {
        let module = variant_module(variant);
        assert_eq!(
            bindings_in(&module, bind::GROUP_VIEW),
            1 << bind::VIEW,
            "{variant:?}"
        );
        assert_eq!(
            bindings_in(&module, bind::GROUP_MATERIAL),
            variant.material_bindings(),
            "{variant:?}"
        );
        assert_eq!(
            bindings_in(&module, bind::GROUP_INSTANCES),
            1 << bind::INSTANCES,
            "{variant:?}"
        );
        assert_eq!(bindings_in(&module, 3), 0, "{variant:?}");
    }
}

#[test]
fn each_variant_reads_the_vertex_locations_its_mesh_has() {
    for variant in GeometryVariant::all() {
        let module = variant_module(variant);
        let ep = module
            .entry_points
            .iter()
            .find(|ep| ep.name == entry::VERTEX_ALL)
            .unwrap();
        let mut locations = Vec::new();
        for arg in &ep.function.arguments {
            let TypeInner::Struct { members, .. } = &module.types[arg.ty].inner else {
                continue;
            };
            for m in members {
                if let Some(Binding::Location { location, .. }) = m.binding {
                    locations.push(location);
                }
            }
        }
        let mut wanted = vec![0];
        if variant.has(GeometryVariant::NORMAL) {
            wanted.push(1);
        }
        if variant.has(GeometryVariant::UV) {
            wanted.push(location::UV);
        }
        if variant.has(GeometryVariant::VERTEX_COLOR) {
            wanted.push(location::COLOUR);
        }
        if variant.has(GeometryVariant::TANGENT) {
            wanted.push(location::TANGENT);
        }
        if variant.has(GeometryVariant::UV2) {
            wanted.push(location::UV2);
        }
        assert_eq!(locations, wanted, "{variant:?}");
    }
}

#[test]
fn the_entry_points_and_the_outputs_are_the_ones_named() {
    let module = variant_module(GeometryVariant::new(GeometryVariant::ALL_BITS));
    let mut names: Vec<(String, ShaderStage)> = module
        .entry_points
        .iter()
        .map(|ep| (ep.name.clone(), ep.stage))
        .collect();
    names.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        names,
        vec![
            (entry::FRAGMENT.to_owned(), ShaderStage::Fragment),
            (entry::VERTEX_ALL.to_owned(), ShaderStage::Vertex),
            (entry::VERTEX_MIRRORED.to_owned(), ShaderStage::Vertex),
            (entry::VERTEX_PLAIN.to_owned(), ShaderStage::Vertex),
        ]
    );
    // The fragment stage's outputs: one vec4f at each colour target's location.
    let fragment = module
        .entry_points
        .iter()
        .find(|ep| ep.name == entry::FRAGMENT)
        .unwrap();
    let result = fragment.function.result.as_ref().unwrap();
    let TypeInner::Struct { members, .. } = &module.types[result.ty].inner else {
        panic!("the fragment stage returns a struct")
    };
    let locations: Vec<u32> = members
        .iter()
        .map(|m| match m.binding {
            Some(Binding::Location { location, .. }) => location,
            _ => panic!("an output without a location"),
        })
        .collect();
    let wanted: Vec<u32> = TARGETS.iter().filter_map(|t| t.location).collect();
    assert_eq!(locations, wanted);
    // Within the default 32 colour attachment bytes per sample, with the wider of each target's formats.
    let bytes: u32 = TARGETS
        .iter()
        .filter(|t| t.location.is_some())
        .map(|t| {
            t.format
                .bytes()
                .max(t.otherwise.map_or(0, |(f, _)| f.bytes()))
        })
        .sum();
    assert!(bytes <= 32, "{bytes} bytes a sample");
}

#[test]
fn the_clip_position_is_invariant() {
    for variant in GeometryVariant::all() {
        let module = variant_module(variant);
        let vertex_out = module
            .types
            .iter()
            .find(|(_, ty)| ty.name.as_deref() == Some("VertexOut"))
            .unwrap()
            .1;
        let TypeInner::Struct { members, .. } = &vertex_out.inner else {
            unreachable!()
        };
        assert!(
            members.iter().any(|m| m.binding
                == Some(Binding::BuiltIn(BuiltIn::Position { invariant: true }))),
            "{variant:?}"
        );
    }
}

#[test]
fn the_records_lay_out_as_written() {
    let module = variant_module(GeometryVariant::new(GeometryVariant::ALL_BITS));
    let floats = |bytes: u32| bytes / 4;

    // every variant is bound the whole record; one without the crossfade declares it up to the dither's index
    let (view, span) = struct_layout(&module, "View");
    assert_eq!(span as usize, VIEW_RECORD_BYTES);
    let plain = variant_module(GeometryVariant::new(
        GeometryVariant::ALL_BITS & !GeometryVariant::FADE,
    ));
    let (without, span) = struct_layout(&plain, "View");
    assert_eq!(span as usize, VIEW_BYTES);
    assert_eq!(without[..], view[..without.len()], "the same members first");
    assert_eq!(view.len(), without.len() + 1);
    let mut written = [0f32; VIEW_RECORD_BYTES / 4];
    let mut values = ViewValues::default();
    values.dither = 11;
    values.view_projection[0] = 1.0;
    values.prev_view_projection[0] = 2.0;
    values.view[0] = 3.0;
    values.jitter = [4.0, 5.0];
    values.prev_jitter = [6.0, 7.0];
    values.eye = [8.0, 9.0, 10.0];
    values.eye_w = -1.0;
    values.write(&mut written);
    let at = |name: &str| floats(view.iter().find(|(n, _)| n == name).unwrap().1) as usize;
    assert_eq!(written[at("view_projection")], 1.0);
    assert_eq!(written[at("prev_view_projection")], 2.0);
    assert_eq!(written[at("view")], 3.0);
    assert_eq!(
        &written[at("jitter")..at("jitter") + 4],
        &[4.0, 5.0, 6.0, 7.0]
    );
    assert_eq!(&written[at("eye")..at("eye") + 4], &[8.0, 9.0, 10.0, -1.0]);
    assert_eq!(written[at("dither")].to_bits(), 11, "the dither's index, an integer");
    assert_eq!(at("dither") * 4, VIEW_BYTES, "after the members every variant has");

    // with code (SLOTS), a shader's view values follow the dither's index (ruling R120): the time, then the size
    let contexts = render_shader::context::contexts_wgsl();
    let includes: [(&str, &str); 1] = [("composer/contexts", contexts.as_str())];
    let defines = GeometryVariant::new(GeometryVariant::ALL_BITS & !GeometryVariant::FADE)
        .defines()
        .with("SLOTS");
    let composed = compose(MODULE, SOURCE, &defines, &includes[..]).unwrap();
    let coded = validated("with code", composed.text());
    let (with_code, span) = struct_layout(&coded, "View");
    assert_eq!(span as usize, VIEW_RECORD_BYTES);
    assert_eq!(without[..], with_code[..without.len()], "the same members first");
    let offsets: Vec<(&str, u32)> = with_code[without.len()..]
        .iter()
        .map(|(name, offset)| (name.as_str(), *offset))
        .collect();
    assert_eq!(offsets, [("dither", 224), ("time", 228), ("size", 232)]);
    values.time = 12.5;
    values.size = [640.0, 360.0];
    values.write(&mut written);
    assert_eq!(written[228 / 4], 12.5);
    assert_eq!(&written[232 / 4..240 / 4], &[640.0, 360.0]);
    assert_eq!(written[224 / 4].to_bits(), 11);

    let (material, span) = struct_layout(&module, "Material");
    assert_eq!(span as usize, MATERIAL_BYTES);
    let values = MaterialValues {
        base_colour: [1.0, 2.0, 3.0, 4.0],
        emissive: [5.0, 6.0, 7.0],
        metal: 8.0,
        roughness: 9.0,
        normal_scale: 10.0,
        alpha_cutoff: 11.0,
        reactive: 12.0,
        dielectric_f0: 13.0,
        uv_transform: [14.0, 15.0, 16.0, 17.0],
        uv_turn: [18.0, 19.0],
    };
    let mut written = [0f32; MATERIAL_BYTES / 4];
    values.write(&mut written);
    let at = |name: &str| floats(material.iter().find(|(n, _)| n == name).unwrap().1) as usize;
    assert_eq!(
        &written[at("base_colour")..at("base_colour") + 4],
        &[1.0, 2.0, 3.0, 4.0]
    );
    assert_eq!(
        &written[at("emissive")..at("emissive") + 4],
        &[5.0, 6.0, 7.0, 0.0]
    );
    // surface: x metal, y roughness, z normal strength, w cutoff; extra: x reactive, y dielectric F0, zw the UV
    // rotation's cosine and sine.
    assert_eq!(
        &written[at("surface")..at("surface") + 4],
        &[8.0, 9.0, 10.0, 11.0]
    );
    assert_eq!(
        &written[at("extra")..at("extra") + 4],
        &[12.0, 13.0, 18.0, 19.0]
    );
    assert_eq!(
        &written[at("uv_transform")..at("uv_transform") + 4],
        &[14.0, 15.0, 16.0, 17.0]
    );
    let offsets: Vec<u32> = material.iter().map(|(_, o)| *o).collect();
    assert_eq!(offsets, [0, 16, 32, 48, 64]);

    let (instance, span) = struct_layout(&module, "Instance");
    assert_eq!(span as usize, INSTANCE_STRIDE);
    let mut world = [0f32; 16];
    world[0] = 1.5;
    let mut prev = [0f32; 16];
    prev[0] = 2.5;
    let mut written = [0u32; INSTANCE_STRIDE / 4];
    write_instance(&world, &prev, 3, -0.25, &[0.0; 4], &mut written);
    let at = |name: &str| floats(instance.iter().find(|(n, _)| n == name).unwrap().1) as usize;
    assert_eq!(f32::from_bits(written[at("world")]), 1.5);
    assert_eq!(f32::from_bits(written[at("prev_world")]), 2.5);
    // tags: x the geometry flags, y the crossfade as a float's bits, zw the lightmap rectangle (none: 0)
    assert_eq!(
        written[at("tags")..at("tags") + 4],
        [3, (-0.25f32).to_bits(), 0, 0]
    );
    // the rectangle (R121): pack2x16unorm of xy, then of zw, each half rounded to the nearest 65,535th, clamped
    write_instance(&world, &prev, 3, 0.0, &[0.25, 1.0, 0.5, 2.0], &mut written);
    let half = |v: f32| (0.5 + 65_535.0 * v) as u32;
    assert_eq!(
        written[at("tags") + 2..at("tags") + 4],
        [half(0.25) | (65_535 << 16), half(0.5) | (65_535 << 16)]
    );
    write_instance(&world, &prev, 3, 0.0, &[-1.0, f32::NAN, 0.0, 1.0], &mut written);
    assert_eq!(written[at("tags") + 2..at("tags") + 4], [0, 65_535 << 16]);

    // The storage array's stride is the record's.
    let instances = module
        .global_variables
        .iter()
        .find(|(_, v)| v.name.as_deref() == Some("instances"))
        .unwrap()
        .1;
    assert!(matches!(instances.space, AddressSpace::Storage { .. }));
    let TypeInner::Array { stride, .. } = module.types[instances.ty].inner else {
        panic!("instances is an array")
    };
    assert_eq!(stride as usize, INSTANCE_STRIDE);
}

/// The colour pass's use: define the library, include the template, draw with its vertex stage and read its surface.
#[test]
fn the_library_gives_the_vertex_stage_and_the_surface_without_the_geometry_outputs() {
    let colour = "#define GEOMETRY_LIBRARY\n#include <geometry>\n\n@fragment\nfn colour(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {\n    let surface = evaluate_surface(in, front);\n    return vec4f(surface.albedo + surface.emissive, surface.alpha);\n}\n";
    assert!(colour.contains(LIBRARY_DEFINE));
    let includes: [(&str, &str); 1] = [(MODULE, SOURCE)];
    for variant in GeometryVariant::all() {
        let composed = compose("colour", colour, &variant.defines(), &includes[..])
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"));
        let module = validated(&format!("colour {variant:?}"), composed.text());
        let names: Vec<&str> = module
            .entry_points
            .iter()
            .map(|ep| ep.name.as_str())
            .collect();
        assert!(names.contains(&entry::VERTEX_ALL), "{variant:?}");
        assert!(names.contains(&"colour"), "{variant:?}");
        assert!(!names.contains(&entry::FRAGMENT), "{variant:?}");
        assert!(
            module
                .types
                .iter()
                .all(|(_, t)| t.name.as_deref() != Some("GeometryOut")),
            "{variant:?}"
        );
    }
    // The variant's defines with the library's, as a caller that composes the template alone would add it.
    let defines = GeometryVariant::new(GeometryVariant::ALL_BITS)
        .defines()
        .with(LIBRARY_DEFINE);
    assert!(defines.contains(&Define::on(LIBRARY_DEFINE)));
    let composed = compose(MODULE, SOURCE, &defines, &render_shader::NoIncludes).unwrap();
    let module = validated("library", composed.text());
    assert!(module
        .entry_points
        .iter()
        .all(|ep| ep.name != entry::FRAGMENT));
}

#[test]
fn the_targets_are_the_frame_graphs_names() {
    let names: Vec<&str> = TARGETS.iter().map(|t| t.name).collect();
    assert_eq!(
        names,
        [
            "gbuffer.view_depth",
            "gbuffer.normal",
            "gbuffer.velocity",
            "gbuffer.reflectivity",
            "gbuffer.albedo",
            "depth"
        ]
    );
    // The names are render-core's `graph/names.rs` constants: read from the file, as `slots_contract.rs` reads slots.ts.
    let names_rs = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../render-core/src/graph/names.rs"
    ))
    .unwrap();
    for t in TARGETS {
        assert!(
            names_rs.contains(&format!("&str = \"{}\";", t.name)),
            "{}",
            t.name
        );
    }
}

#[test]
fn each_texture_has_its_own_sampler_bound_after_it() {
    use naga::ImageClass;
    // The material's `sampler` column holds one choice a texture (`MATERIAL_SAMPLER_BITS` apart, `MATERIAL_TEXTURE_*`
    // order: base colour, normal, metal-roughness, emissive): each is bound with its texture, and only with it.
    let order = ["base_colour", "normal", "metal_roughness", "emissive"];
    for (t, name) in MATERIAL_TEXTURES.iter().zip(order) {
        assert_eq!(t.name, name);
        assert_eq!(t.sampler, t.binding + 1, "{name}");
    }
    let module = variant_module(GeometryVariant::new(GeometryVariant::ALL_BITS));
    let kind = |binding: u32| {
        let (_, var) = module
            .global_variables
            .iter()
            .find(|(_, v)| {
                v.binding
                    .as_ref()
                    .is_some_and(|b| b.group == bind::GROUP_MATERIAL && b.binding == binding)
            })
            .unwrap_or_else(|| panic!("no binding {binding}"));
        module.types[var.ty].inner.clone()
    };
    for t in MATERIAL_TEXTURES {
        assert!(
            matches!(
                kind(t.binding),
                TypeInner::Image {
                    class: ImageClass::Sampled { .. },
                    ..
                }
            ),
            "{}",
            t.name
        );
        assert!(
            matches!(kind(t.sampler), TypeInner::Sampler { comparison: false }),
            "{}",
            t.name
        );
        // A variant with this map alone declares its texture and its sampler, no other texture's.
        let alone = GeometryVariant::new(GeometryVariant::UV | t.variant);
        assert_eq!(
            alone.material_bindings(),
            (1 << bind::MATERIAL) | (1 << t.binding) | (1 << t.sampler),
            "{}",
            t.name
        );
    }
}

#[test]
fn the_vertex_stage_reads_the_material_for_the_uv_transform() {
    // The UV is transformed where it is made (Babylon's vertex stage, samplerVertexImplementation 3), so the material's
    // uniform is read by the vertex entry points of a variant with UV: its bind group layout entry must be visible to
    // the vertex stage.
    for (variant, reads) in [
        (GeometryVariant::new(GeometryVariant::UV), true),
        (GeometryVariant::new(GeometryVariant::NORMAL), false),
    ] {
        let composed = variant.compose().unwrap();
        let module = naga::front::wgsl::parse_str(composed.text()).unwrap();
        let info = Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(&module)
            .unwrap();
        let (material, _) = module
            .global_variables
            .iter()
            .find(|(_, v)| v.name.as_deref() == Some("material"))
            .unwrap();
        for (index, ep) in module.entry_points.iter().enumerate() {
            if ep.stage != ShaderStage::Vertex {
                continue;
            }
            let used = !info.get_entry_point(index)[material].is_empty();
            assert_eq!(used, reads, "{variant:?} {}", ep.name);
        }
    }
}

#[test]
fn the_default_material_is_dielectric_with_untransformed_uvs() {
    // The engine's default metalness is 0 (`src/engine/models/surfaces.ts` 70 and 186), Babylon's dielectric F0 0.04
    // (IOR 1.5, F0 factor 1).
    let m = MaterialValues::default();
    assert_eq!(m.metal, 0.0);
    assert_eq!(m.dielectric_f0, 0.04);
    assert_eq!(m.uv_transform, [1.0, 1.0, 0.0, 0.0]);
    let mut written = [0f32; MATERIAL_BYTES / 4];
    m.write(&mut written);
    assert_eq!(written[8], 0.0, "surface.x, metal");
    // no rotation: the record's zw of `extra` stay 0, as before the column had a rotation
    assert_eq!(&written[14..16], &[0.0, 0.0]);
    // a rotation's cosine and sine, the caller's; none for 0 and for one that is not a number
    assert_eq!(MaterialValues::uv_turn_of(0.0, 1.0, 0.0), [0.0, 0.0]);
    assert_eq!(MaterialValues::uv_turn_of(f32::NAN, 1.0, 0.0), [0.0, 0.0]);
    let turn = MaterialValues::uv_turn_of(0.5, 0.5f32.cos(), 0.5f32.sin());
    assert_eq!(turn, [0.5f32.cos(), 0.5f32.sin()]);
    let rotated = MaterialValues {
        uv_turn: turn,
        ..MaterialValues::default()
    };
    rotated.write(&mut written);
    assert_eq!(&written[14..16], &turn);
    // The F0 factor (the material's `f0_factor` column; skin's specular intensity 0.7, builtinMaterials.ts 115): F0
    // 0.04 times it; a zero column reads 1.
    assert!((MaterialValues::dielectric_f0_of(0.7) - 0.028).abs() < 1e-7);
    assert_eq!(MaterialValues::dielectric_f0_of(1.0), 0.04);
    assert_eq!(MaterialValues::dielectric_f0_of(0.0), 0.04);
}

#[test]
fn the_flag_variants_call_their_code() {
    // The functions are defined in every variant (the outputs' tests evaluate them); a variant calls one only with its
    // bit: vertex colour multiplies the surface's base colour, green-down turns the normal map's texel round, and every
    // variant with UV transforms it.
    let calls = |text: &str, call: &str| text.matches(call).count();
    for variant in GeometryVariant::all() {
        let text = variant.compose().unwrap().into_text();
        assert_eq!(
            calls(&text, "vertex_coloured(surface.base_colour, in.colour)"),
            usize::from(variant.has(GeometryVariant::VERTEX_COLOR)),
            "{variant:?}"
        );
        assert_eq!(
            calls(&text, "green_up(textureSample(normal_texture"),
            usize::from(variant.has(GeometryVariant::NORMAL_MAP_GREEN_DOWN)),
            "{variant:?}"
        );
        assert_eq!(
            calls(
                &text,
                "transform_uv(in.uv, material.uv_transform, material.extra.zw)"
            ),
            usize::from(variant.has(GeometryVariant::UV)),
            "{variant:?}"
        );
    }
}
