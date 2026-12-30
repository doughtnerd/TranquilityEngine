//! Task C15's acceptance, the variants' half: every variant of the geometry template composes and validates (naga, as
//! `tests/naga.rs` does: every check, every capability); each declares exactly the bindings `material_bindings` says
//! and the entry points `entry` names; its three records' offsets are the ones `geometry.rs` writes; its clip position
//! is `@invariant`; the library form (`GEOMETRY_LIBRARY`) gives the colour pass the vertex stage and `evaluate_surface`
//! without the geometry fragment stage.

use naga::proc::Layouter;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, BuiltIn, Module, ShaderStage, TypeInner};
use render_shader::geometry::{
    bind, entry, lit, location, varying, write_instance, GeometryVariant, InstanceValues, MaterialValues, ViewValues,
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
    // Without UV: NORMAL, TWO_SIDED and VERTEX_COLOR, 2^3, times the cutout's three states (none, tested, hashed): 24
    // (no maps). With UV: those and three maps free (24 * 2^3 = 192), times the normal map's four states (none, green
    // up, green down, object space): 768. 24 + 768 = 792. Each with the crossfade and without, with and without the
    // tangents (task D3′), and with no second UV set, one, or one and a lightmap.
    assert_eq!(count, 2 * 2 * 3 * (24 + 768));
}

#[test]
fn a_variant_is_canonical() {
    // A map without UV is dropped, a lightmap without the second UV set.
    let v =
        GeometryVariant::new(GeometryVariant::BASE_COLOUR_MAP | GeometryVariant::NORMAL | GeometryVariant::LIGHTMAP);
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
    // an object-space map needs a map and has no green convention; a hashed alpha needs a cutout (task D3′, part B)
    use GeometryVariant as V;
    let object = V::new(
        V::UV | V::NORMAL_MAP | V::NORMAL_MAP_OBJECT_SPACE | V::NORMAL_MAP_GREEN_DOWN | V::ALPHA_HASHED,
    );
    assert_eq!(object.bits(), V::UV | V::NORMAL_MAP | V::NORMAL_MAP_OBJECT_SPACE);
    assert_eq!(V::new(V::UV | V::NORMAL_MAP_OBJECT_SPACE).bits(), V::UV);
    assert_eq!(V::new(V::NORMAL_MAP | V::NORMAL_MAP_OBJECT_SPACE).bits(), 0, "no UV set, no map");
    assert!(V::new(V::CUTOUT | V::ALPHA_HASHED).has(V::ALPHA_HASHED));
    assert_eq!(GeometryVariant::ALL_BITS, 0xffff);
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
fn the_bits_once_reserved_have_the_places_kept_for_them() {
    use GeometryVariant as V;
    // a key keeps sixteen bits for a variant, and it has all sixteen (four of them reserved by seam S0h, filled by
    // task D3′; the last by CM4's S3)
    assert_eq!(V::BITS, 16);
    assert_eq!(
        [V::NORMAL_MAP_OBJECT_SPACE, V::UV2, V::TANGENT, V::ALPHA_HASHED, V::LIGHTMAP],
        [1 << 11, 1 << 12, 1 << 13, 1 << 14, 1 << 15]
    );
    assert_eq!(V::RESERVED, 0);
    let plain = V::new(V::NORMAL | V::UV | V::NORMAL_MAP);
    // a lightmap is read at the second UV set, and brings four bindings
    assert_eq!(V::new(plain.bits() | V::LIGHTMAP), plain);
    let lightmapped = V::new(plain.bits() | V::UV2 | V::LIGHTMAP);
    assert!(lightmapped.has(V::LIGHTMAP));
    assert_eq!(lightmapped.material_bindings() ^ plain.material_bindings(), 0b1111 << 22);
    // UV2 and TANGENT stand alone, needing no other bit
    for bit in [V::UV2, V::TANGENT] {
        assert!(V::new(bit).has(bit) && V::new(plain.bits() | bit).has(bit));
    }
    let filled = V::UV2 | V::TANGENT | V::NORMAL_MAP_OBJECT_SPACE | V::ALPHA_HASHED;
    assert_eq!(
        V::all().filter(|v| v.bits() & filled == 0).count(),
        800,
        "the variants there were before them"
    );
}

/// The locations of the fragment stage's inputs in a composed template.
fn varyings(module: &Module) -> Vec<u32> {
    let ep = module.entry_points.iter().find(|ep| ep.stage == ShaderStage::Fragment).unwrap();
    let mut out = Vec::new();
    for arg in &ep.function.arguments {
        if let TypeInner::Struct { members, .. } = &module.types[arg.ty].inner {
            for m in members {
                if let Some(Binding::Location { location, .. }) = m.binding {
                    out.push(location);
                }
            }
        }
    }
    out
}

#[test]
fn the_object_frame_and_the_hashed_position_ride_their_varyings_within_a_devices_count() {
    use GeometryVariant as V;
    let contexts = render_shader::context::contexts_wgsl();
    let includes: [(&str, &str); 1] = [("composer/contexts", contexts.as_str())];
    for variant in V::all() {
        // the worst case: code of its own that writes the own varyings
        let mut defines = variant.defines().to_vec();
        defines.extend(["SLOTS", "SLOTS_VERTEX", "SLOTS_SURFACE", "SLOTS_OWN"].map(Define::on));
        let composed = compose(MODULE, SOURCE, &defines, &includes[..]).unwrap();
        let module = validated(&format!("{variant:?} with code"), composed.text());
        let held = varyings(&module);
        let object = variant.has(V::NORMAL_MAP_OBJECT_SPACE);
        assert_eq!(held.contains(&varying::OBJECT_X), object, "{variant:?}");
        assert_eq!(held.contains(&varying::OBJECT_Y), object, "{variant:?}");
        // the matrix's third column takes the flags' place, so it costs no varying
        assert!(held.contains(&varying::OBJECT_Z), "{variant:?}");
        assert_eq!(composed.text().contains("object_z: vec3f"), object, "{variant:?}");
        assert_eq!(composed.text().contains("flags: u32,\n"), !object, "{variant:?}");
        assert_eq!(held.contains(&varying::HASHED), variant.has(V::ALPHA_HASHED), "{variant:?}");
        assert!(held.len() <= varying::MOST, "{variant:?}: {held:?}");
    }
}

#[test]
fn the_geometry_and_the_colour_pass_run_one_text_for_a_hashed_cutout() {
    // A pixel the colour pass kept or cut otherwise than the geometry pass would be a hole (the colour pass tests the
    // depth Equal): from the struct the vertex stage gives to the surface's last line, both passes' modules hold the
    // same bytes, the hash of the same varying in them. (All but the varyings at locations 2 and 3: the geometry pass
    // writes the motion of the two clip positions, the colour pass what its light reads of the instance.)
    use GeometryVariant as V;
    let colour = "#define GEOMETRY_LIBRARY\n#include <geometry>\n";
    let includes: [(&str, &str); 1] = [(MODULE, SOURCE)];
    let shared = |text: &str| {
        let start = text.find("struct VertexOut {").unwrap();
        let surface = start + text[start..].find("fn evaluate_surface(").unwrap();
        let end = surface + text[surface..].find("\n}\n").unwrap();
        let own = ["current", "previous", "out.lit =", " lit: vec2u"];
        let line = |line: &&str| !line.trim_start().starts_with("//") && !own.iter().any(|own| line.contains(own));
        text[start..end].lines().filter(line).collect::<Vec<_>>().join("\n")
    };
    for bits in [0, V::UV | V::BASE_COLOUR_MAP, V::UV | V::BASE_COLOUR_MAP | V::FADE | V::NORMAL | V::TWO_SIDED] {
        let variant = V::new(bits | V::CUTOUT | V::ALPHA_HASHED);
        let geometry = shared(variant.compose().unwrap().text());
        let lit = compose("colour", colour, &variant.defines(), &includes[..]).unwrap();
        assert_eq!(geometry, shared(lit.text()), "{variant:?}");
        assert_eq!(geometry.matches("out.hashed_position = in.position;").count(), 1);
        assert_eq!(geometry.matches("hashed_cut(hashed, material.surface.w)").count(), 1);
        // and a plain cutout has none of it
        let plain = V::new(bits | V::CUTOUT).compose().unwrap().into_text();
        assert!(!plain.contains("hashed_"), "{variant:?}");
    }
}

#[test]
fn both_casters_cut_a_hashed_surface_as_the_scene_does() {
    use GeometryVariant as V;
    let scene = V::new(V::UV | V::CUTOUT | V::ALPHA_HASHED).compose().unwrap().into_text();
    // a function's lines without their comments
    let function = |text: &str, head: &str| {
        let start = text.find(head).unwrap_or_else(|| panic!("{head}"));
        text[start..start + text[start..].find("\n}\n").unwrap()].to_owned()
    };
    for (name, source, sets) in [
        (
            "caster",
            include_str!("../../../shaders/caster.wgsl"),
            [&["CUTOUT", "FRAGMENT"][..], &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "FRAGMENT"][..]],
        ),
        (
            "local_caster",
            include_str!("../../../shaders/local_caster.wgsl"),
            [&["CUTOUT", "FRAGMENT"][..], &["NORMAL", "CUTOUT", "FADE", "TURN", "FRAGMENT"][..]],
        ),
    ] {
        for set in sets {
            let mut defines: Vec<Define<'_>> = set.iter().map(|n| Define::on(n)).collect();
            let plain = compose(name, source, &defines, &render_shader::NoIncludes).unwrap().into_text();
            assert!(!plain.contains("hashed"), "{name} {set:?}: the plain test's text has none of it");
            defines.push(Define::on("HASHED"));
            let text = compose(name, source, &defines, &render_shader::NoIncludes).unwrap().into_text();
            let module = validated(name, &text);
            assert!(varyings(&module).contains(&varying::HASHED), "{name} {set:?}");
            for head in ["fn hashed_cell(", "fn hashed_threshold(", "fn hashed_cut("] {
                assert_eq!(function(&text, head), function(&scene, head), "{name} {head}");
            }
            for line in ["    let hashed_width = ", "    let hashed_level = "] {
                let of = |text: &str| text.lines().find(|l| l.starts_with(line)).map(str::to_owned);
                assert_eq!(of(&text), of(&scene), "{name}: the same width of a pixel");
            }
            assert!(text.contains(".a < hashed_cut(hashed, material.alpha.x)"), "{name} {set:?}");
        }
    }
}

#[test]
fn both_casters_turn_a_normal_to_the_world_as_the_scene_does() {
    // The cascades' normal bias moves a vertex along its world normal, and both casters hand it to a material's vertex
    // code; `geometry_outputs.rs` holds the scene's function to the moved surface's normal, so the casters' must be the
    // same text and the only way to a world normal there. A local map has no bias of its own: without code, no normal.
    use GeometryVariant as V;
    let scene = V::new(V::NORMAL).compose().unwrap().into_text();
    let function = |name: &str, text: &str| {
        let start = text
            .find("fn world_normal(")
            .unwrap_or_else(|| panic!("{name} has no `world_normal`"));
        text[start..start + text[start..].find("\n}\n").unwrap()].to_owned()
    };
    let contexts = render_shader::context::contexts_wgsl();
    let includes: [(&str, &str); 1] = [("composer/contexts", contexts.as_str())];
    let bias = (&["NORMAL"][..], "let normal = world_normal(world, in.normal);");
    // with vertex code, before `vertex.world`; the cascades' bias then reads what the slots leave
    let code = (&["NORMAL", "SLOTS", "SLOTS_VERTEX"][..], "vertex.normal = world_normal(world, vertex.normal);");
    for (name, source, sets, without) in [
        ("caster", include_str!("../../../shaders/caster.wgsl"), &[bias, code][..], &[][..]),
        ("local_caster", include_str!("../../../shaders/local_caster.wgsl"), &[code], &["NORMAL"]),
    ] {
        for (set, call) in sets {
            let defines: Vec<Define<'_>> = set.iter().map(|n| Define::on(n)).collect();
            let text = compose(name, source, &defines, &includes[..]).unwrap().into_text();
            validated(name, &text);
            assert_eq!(function(name, &text), function("geometry", &scene), "{name} {set:?}");
            assert_eq!(text.matches("world_normal(world").count(), 2, "{name} {set:?}: its definition and one call");
            assert!(text.contains(call), "{name} {set:?}");
        }
        let defines: Vec<Define<'_>> = without.iter().map(|n| Define::on(n)).collect();
        let plain = compose(name, source, &defines, &includes[..]).unwrap().into_text();
        assert!(!plain.contains("world_normal"), "{name}: a caster that uses no normal turns none");
    }
}

#[test]
fn a_normal_map_is_read_in_the_frame_the_variant_has() {
    use GeometryVariant as V;
    let map = V::NORMAL | V::UV | V::NORMAL_MAP;
    for (bits, call) in [
        (map, "normal = perturb_normal(normal, normal_texel"),
        (map | V::TANGENT, "normal = perturb_normal_mesh(in.normal, in.tangent"),
        // a mesh with tangents and no normals has no frame of its own
        (V::UV | V::NORMAL_MAP | V::TANGENT, "normal = perturb_normal(normal, normal_texel"),
        (map | V::NORMAL_MAP_OBJECT_SPACE, "normal = object_space_normal(normal_texel"),
        (map | V::TANGENT | V::NORMAL_MAP_OBJECT_SPACE, "normal = object_space_normal(normal_texel"),
    ] {
        let text = V::new(bits).compose().unwrap().into_text();
        assert_eq!(text.matches(call).count(), 1, "{bits:#x}");
        let frames = ["= perturb_normal(", "= perturb_normal_mesh(", "= object_space_normal("];
        assert_eq!(frames.iter().map(|f| text.matches(f).count()).sum::<usize>(), 1, "{bits:#x}");
        // the UV's derivatives are taken only for the frame made of them
        assert_eq!(text.contains("tbn_uv"), call.contains("perturb_normal(normal"), "{bits:#x}");
    }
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
    let undithered =
        GeometryVariant::ALL_BITS & !(GeometryVariant::FADE | GeometryVariant::ALPHA_HASHED);
    let plain = variant_module(GeometryVariant::new(undithered));
    // a hashed cutout reads the dither's index as its salt
    let hashed = variant_module(GeometryVariant::new(undithered | GeometryVariant::ALPHA_HASHED));
    assert_eq!(struct_layout(&hashed, "View"), struct_layout(&module, "View"));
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
    let defines = GeometryVariant::new(undithered)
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
    let values = InstanceValues {
        world: &world,
        prev_world: &prev,
        flags: 3,
        fade: -0.25,
        layers: 0x8000_0001,
        lit: lit::RECEIVES_SHADOWS | lit::lightmap_scale(8.0),
        lightmap: [0.25, 1.0, 0.5, 2.0],
    };
    write_instance(&values, &mut written);
    let at = |name: &str| floats(instance.iter().find(|(n, _)| n == name).unwrap().1) as usize;
    assert_eq!(f32::from_bits(written[at("world")]), 1.5);
    assert_eq!(f32::from_bits(written[at("prev_world")]), 2.5);
    // tags: x the geometry flags, y the crossfade as a float's bits, z the layers, w how it takes the light
    assert_eq!(
        written[at("tags")..at("tags") + 4],
        [3, (-0.25f32).to_bits(), 0x8000_0001, 1 | 3 << 8]
    );
    assert_eq!(written[at("lightmap")..at("lightmap") + 4], [0.25f32, 1.0, 0.5, 2.0].map(f32::to_bits));
    // a scale is a power of two, at least 1 and at most 2^31
    let powers = [0.0, 1.0, 2.0, 3.0, 1024.0, f32::INFINITY, f32::NAN].map(|scale| lit::lightmap_scale(scale) >> 8);
    assert_eq!(powers, [0, 0, 1, 1, 10, 31, 0]);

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
    // 0.04 times it, down to none at 0 (an authored value: a surface with no highlight and no environment in it).
    assert!((MaterialValues::dielectric_f0_of(0.7) - 0.028).abs() < 1e-7);
    assert_eq!(MaterialValues::dielectric_f0_of(1.0), 0.04);
    assert_eq!(MaterialValues::dielectric_f0_of(0.0), 0.0);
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
