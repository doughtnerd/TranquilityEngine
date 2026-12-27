//! F5's shader half, the variants: every variant the colour pass will ask for (each of the geometry template's 400:
//! opaque and cutout, with and without each texture, normals, UV, vertex colour, two-sided, the normal map's green)
//! composes from `colour.wgsl` with the template included as a library, and validates (naga, every check and every
//! capability, as `tests/naga.rs`); each declares the template's bindings in groups 0 to 2 exactly as the geometry
//! variant does, and group 3's lighting bindings; the `Lighting` block has the layout the pass will write; the entry
//! points are the template's vertex stages and `colour`, which writes one `vec4f` at location 0 (`scene_colour`).
//!
//! The WGSL is first run on a GPU by F5's pass (wave 4) and F6's harness: here it is parsed, validated and its pure
//! functions evaluated (`colour_lighting.rs`).

use naga::proc::Layouter;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, BuiltIn, ImageClass, Module, ShaderStage, TypeInner};
use render_shader::geometry::{bind, entry, GeometryVariant, MODULE, SOURCE};
use render_shader::{compose, COLOUR_SOURCE};

/// The colour module's name (the composer's root).
const COLOUR: &str = "colour";
/// The colour fragment's entry point.
const FRAGMENT: &str = "colour";
/// The lighting group and its bindings (the header of `colour.wgsl`).
const GROUP_LIGHTING: u32 = 3;
const LIGHTING: u32 = 0;
const ENVIRONMENT_BRDF: u32 = 1;
const ENVIRONMENT_BRDF_SAMPLER: u32 = 2;
/// The shadow receiver's bindings (seam S0a of milestone CM2): the `Shadows` uniform, the cascades' depth array and its
/// comparison and non-filtering samplers.
const SHADOW_BINDINGS: [u32; 4] = [3, 4, 5, 6];

fn validated(name: &str, text: &str) -> Module {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
    module
}

fn colour_module(variant: GeometryVariant) -> Module {
    let includes: [(&str, &str); 1] = [(MODULE, SOURCE)];
    let composed = compose(COLOUR, COLOUR_SOURCE, &variant.defines(), &includes[..])
        .unwrap_or_else(|e| panic!("{variant:?}: {e}"));
    validated(&format!("colour {variant:?}"), composed.text())
}

fn geometry_module(variant: GeometryVariant) -> Module {
    validated(&format!("{variant:?}"), variant.compose().unwrap().text())
}

fn bindings_in(module: &Module, group: u32) -> u32 {
    module
        .global_variables
        .iter()
        .filter_map(|(_, var)| var.binding.as_ref())
        .filter(|b| b.group == group)
        .fold(0, |set, b| set | (1 << b.binding))
}

fn global_type(module: &Module, group: u32, binding: u32) -> TypeInner {
    let (_, var) = module
        .global_variables
        .iter()
        .find(|(_, v)| {
            v.binding
                .as_ref()
                .is_some_and(|b| b.group == group && b.binding == binding)
        })
        .unwrap_or_else(|| panic!("no binding {group}.{binding}"));
    module.types[var.ty].inner.clone()
}

#[test]
fn every_variant_composes_and_validates_with_the_template_as_a_library() {
    let mut count = 0;
    for variant in GeometryVariant::all() {
        let module = colour_module(variant);
        let names: Vec<&str> = module
            .entry_points
            .iter()
            .map(|ep| ep.name.as_str())
            .collect();
        assert_eq!(
            names.len(),
            4,
            "{variant:?}: the three vertex stages and colour: {names:?}"
        );
        for name in [
            entry::VERTEX_ALL,
            entry::VERTEX_PLAIN,
            entry::VERTEX_MIRRORED,
            FRAGMENT,
        ] {
            assert!(names.contains(&name), "{variant:?}: {name}");
        }
        assert!(!names.contains(&entry::FRAGMENT), "{variant:?}");
        count += 1;
    }
    // Every variant of the template (geometry_variants.rs counts them): opaque and cutout, each map or none, normals,
    // UV, vertex colour, two-sided, the normal map's green and space, the hashed alpha, the crossfade, the second UV
    // set and the tangents.
    assert_eq!(count, 6336);
}

#[test]
fn groups_zero_to_two_are_the_geometry_passes_and_group_three_the_lighting() {
    for variant in GeometryVariant::all() {
        let colour = colour_module(variant);
        let geometry = geometry_module(variant);
        for group in [
            bind::GROUP_VIEW,
            bind::GROUP_MATERIAL,
            bind::GROUP_INSTANCES,
        ] {
            assert_eq!(
                bindings_in(&colour, group),
                bindings_in(&geometry, group),
                "{variant:?} group {group}"
            );
        }
        assert_eq!(
            bindings_in(&colour, bind::GROUP_MATERIAL),
            variant.material_bindings(),
            "{variant:?}"
        );
        assert_eq!(
            bindings_in(&colour, GROUP_LIGHTING),
            (1 << LIGHTING)
                | (1 << ENVIRONMENT_BRDF)
                | (1 << ENVIRONMENT_BRDF_SAMPLER)
                | SHADOW_BINDINGS.iter().fold(0, |m, b| m | (1 << b)),
            "{variant:?}"
        );
        assert_eq!(
            bindings_in(&colour, GROUP_LIGHTING + 1),
            0,
            "{variant:?}: no fifth group"
        );
    }
    let module = colour_module(GeometryVariant::new(0));
    assert!(matches!(
        global_type(&module, GROUP_LIGHTING, ENVIRONMENT_BRDF),
        TypeInner::Image {
            class: ImageClass::Sampled { .. },
            ..
        }
    ));
    assert!(matches!(
        global_type(&module, GROUP_LIGHTING, ENVIRONMENT_BRDF_SAMPLER),
        TypeInner::Sampler { comparison: false }
    ));
    let (_, lighting) = module
        .global_variables
        .iter()
        .find(|(_, v)| v.name.as_deref() == Some("lighting"))
        .unwrap();
    assert_eq!(lighting.space, AddressSpace::Uniform);
    assert_eq!(
        lighting.binding.as_ref().map(|b| (b.group, b.binding)),
        Some((GROUP_LIGHTING, LIGHTING))
    );
}

#[test]
fn the_lighting_block_has_the_layout_the_pass_writes() {
    let module = colour_module(GeometryVariant::new(GeometryVariant::ALL_BITS));
    let mut layouter = Layouter::default();
    layouter.update(module.to_ctx()).unwrap();
    let (handle, ty) = module
        .types
        .iter()
        .find(|(_, ty)| ty.name.as_deref() == Some("Lighting"))
        .unwrap();
    let TypeInner::Struct { members, span } = &ty.inner else {
        panic!("Lighting is a struct")
    };
    let layout: Vec<(&str, u32)> = members
        .iter()
        .map(|m| (m.name.as_deref().unwrap(), m.offset))
        .collect();
    assert_eq!(
        layout,
        [
            ("sun_direction", 0),
            ("sun_radiance", 16),
            ("ambient_direction", 32),
            ("ambient_radiance", 48)
        ]
    );
    for m in members {
        assert!(
            matches!(
                module.types[m.ty].inner,
                TypeInner::Vector {
                    size: naga::VectorSize::Quad,
                    ..
                }
            ),
            "{:?} is a vec4f",
            m.name
        );
    }
    assert_eq!(*span, 64);
    assert_eq!(layouter[handle].size, 64);
}

#[test]
fn colour_writes_one_vec4f_at_location_zero_from_the_templates_vertex_output() {
    for bits in [
        0,
        GeometryVariant::NORMAL | GeometryVariant::UV,
        GeometryVariant::NORMAL | GeometryVariant::CUTOUT,
        GeometryVariant::ALL_BITS,
    ] {
        let variant = GeometryVariant::new(bits);
        let module = colour_module(variant);
        let ep = module
            .entry_points
            .iter()
            .find(|ep| ep.name == FRAGMENT)
            .unwrap();
        assert_eq!(ep.stage, ShaderStage::Fragment);
        let result = ep.function.result.as_ref().expect("a result");
        assert!(
            matches!(
                result.binding,
                Some(Binding::Location {
                    location: 0,
                    blend_src: None,
                    ..
                })
            ),
            "{variant:?}: {:?}",
            result.binding
        );
        assert!(matches!(
            module.types[result.ty].inner,
            TypeInner::Vector {
                size: naga::VectorSize::Quad,
                scalar: naga::Scalar::F32
            }
        ));
        // Its input is the template's `VertexOut`, whose clip position is `@invariant` (the depth test meets it).
        let arg = &ep.function.arguments[0];
        assert_eq!(module.types[arg.ty].name.as_deref(), Some("VertexOut"));
        let TypeInner::Struct { members, .. } = &module.types[arg.ty].inner else {
            panic!("VertexOut is a struct")
        };
        assert!(members.iter().any(|m| matches!(
            m.binding,
            Some(Binding::BuiltIn(BuiltIn::Position { invariant: true }))
        )));
        // No geometry output in the colour module.
        assert!(module
            .types
            .iter()
            .all(|(_, t)| t.name.as_deref() != Some("GeometryOut")));
    }
}

#[test]
fn the_fragment_reads_the_lighting_and_the_brdf_table_and_calls_each_term() {
    // Each term is called by `colour` (a pure function defined and never called would pass the oracle tests while
    // drawing nothing of it).
    let text = compose(
        COLOUR,
        COLOUR_SOURCE,
        &GeometryVariant::new(0).defines(),
        &[(MODULE, SOURCE)][..],
    )
    .unwrap()
    .into_text();
    let body_start = text.find("fn colour(").unwrap();
    let body = &text[body_start..];
    for call in [
        "evaluate_surface(in, front)",
        "view_direction(",
        "normal_dot_view(",
        "specular_aa(dpdx(n), dpdy(n))",
        "textureSampleLevel(environment_brdf, environment_brdf_sampler",
        "directional_light(",
        "directional_n_dot_l(",
        "light_roughness(",
        "diffuse_lighting(",
        "hemispheric_n_dot_l(",
        "hemispheric_diffuse(",
        "energy_conservation(",
        "compose_colour(",
    ] {
        assert!(body.contains(call), "colour calls {call}");
    }
    // The specular term twice: the sun's and the ambient light's.
    assert_eq!(body.matches("specular_lighting(").count(), 2);
    // The specular term is gated by SPECULARTERM, the sun's shadow by its slot.
    assert!(body.contains("* specular_on"));
    assert!(body.contains("sun_diffuse * shadow"));
    let module = validated("colour", &text);
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap();
    let index = module
        .entry_points
        .iter()
        .position(|ep| ep.name == FRAGMENT)
        .unwrap();
    for name in [
        "lighting",
        "environment_brdf",
        "environment_brdf_sampler",
        "view",
        "material",
    ] {
        let (handle, _) = module
            .global_variables
            .iter()
            .find(|(_, v)| v.name.as_deref() == Some(name))
            .unwrap();
        assert!(
            !info.get_entry_point(index)[handle].is_empty(),
            "colour reads {name}"
        );
    }
}
