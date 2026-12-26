//! Task C15's acceptance, the variants' half: every variant of the geometry template composes and validates (naga, as
//! `tests/naga.rs` does: every check, every capability); each declares exactly the bindings `material_bindings` says
//! and the entry points `entry` names; its three records' offsets are the ones `geometry.rs` writes; its clip position
//! is `@invariant`; the library form (`GEOMETRY_LIBRARY`) gives the colour pass the vertex stage and `evaluate_surface`
//! without the geometry fragment stage.

use naga::proc::Layouter;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, BuiltIn, Module, ShaderStage, TypeInner};
use render_shader::geometry::{
    bind, entry, write_instance, GeometryVariant, MaterialValues, ViewValues, INSTANCE_STRIDE,
    LIBRARY_DEFINE, MATERIAL_BYTES, MODULE, SOURCE, TARGETS, VIEW_BYTES,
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
    // 4 variants without UV (NORMAL, CUTOUT, TWO_SIDED: 2^3 = 8 without maps), 2^7 with UV: 8 + 128.
    assert_eq!(count, 8 + 128);
}

#[test]
fn a_variant_is_canonical() {
    // A map without UV is dropped; a bit that is no variant's is dropped.
    let v =
        GeometryVariant::new(GeometryVariant::BASE_COLOUR_MAP | GeometryVariant::NORMAL | 0x8000);
    assert_eq!(v.bits(), GeometryVariant::NORMAL);
    let v = GeometryVariant::new(GeometryVariant::UV | GeometryVariant::NORMAL_MAP);
    assert_eq!(v.bits(), GeometryVariant::UV | GeometryVariant::NORMAL_MAP);
    assert!(GeometryVariant::all().all(|v| GeometryVariant::new(v.bits()) == v));
    assert!(GeometryVariant::all().all(|v| v.bits() <= GeometryVariant::ALL_BITS));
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
            wanted.push(2);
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

    let (view, span) = struct_layout(&module, "View");
    assert_eq!(span as usize, VIEW_BYTES);
    let mut written = [0f32; VIEW_BYTES / 4];
    let mut values = ViewValues::default();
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
    // surface: x metal, y roughness, z normal strength, w cutoff; extra: x reactive, y dielectric F0.
    assert_eq!(
        &written[at("surface")..at("surface") + 4],
        &[8.0, 9.0, 10.0, 11.0]
    );
    assert_eq!(
        &written[at("extra")..at("extra") + 4],
        &[12.0, 13.0, 0.0, 0.0]
    );

    let (instance, span) = struct_layout(&module, "Instance");
    assert_eq!(span as usize, INSTANCE_STRIDE);
    let mut world = [0f32; 16];
    world[0] = 1.5;
    let mut prev = [0f32; 16];
    prev[0] = 2.5;
    let mut written = [0u32; INSTANCE_STRIDE / 4];
    write_instance(&world, &prev, 3, &mut written);
    let at = |name: &str| floats(instance.iter().find(|(n, _)| n == name).unwrap().1) as usize;
    assert_eq!(f32::from_bits(written[at("world")]), 1.5);
    assert_eq!(f32::from_bits(written[at("prev_world")]), 2.5);
    assert_eq!(written[at("tags")], 3);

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
