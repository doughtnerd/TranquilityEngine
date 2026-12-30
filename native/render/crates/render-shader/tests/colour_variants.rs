//! F5's shader half, the variants: every variant the colour pass will ask for (each of the geometry template's 400:
//! opaque and cutout, with and without each texture, normals, UV, vertex colour, two-sided, the normal map's green)
//! composes from `colour.wgsl` with the template included as a library, and validates (naga, every check and every
//! capability, as `tests/naga.rs`); each declares the template's bindings in groups 0 to 2 exactly as the geometry
//! variant does, and group 3's lighting bindings (their layouts: `colour_constants.rs`); the entry
//! points are the template's vertex stages and `colour`, which writes one `vec4f` at location 0 (`scene_colour`).
//!
//! The WGSL is first run on a GPU by F5's pass (wave 4) and F6's harness: here it is parsed, validated and its pure
//! functions evaluated (`colour_lighting.rs`).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, BuiltIn, ImageClass, Module, ShaderStage, TypeInner};
use render_shader::geometry::{bind, entry, GeometryVariant};
use render_shader::lighting::GROUP_LIGHTING_ENTRIES;
use render_shader::colour::{self, LIBRARY};
use render_shader::{compose, Define, COLOUR_SOURCE};

/// The colour module's name (the composer's root).
const COLOUR: &str = "colour";
/// The colour fragment's entry point.
const FRAGMENT: &str = "colour";
/// The lighting group and its bindings (the header of `colour.wgsl`).
const GROUP_LIGHTING: u32 = 3;
const LIGHTING: u32 = 0;
const ENVIRONMENT_BRDF: u32 = 1;
const ENVIRONMENT_BRDF_SAMPLER: u32 = 2;

fn validated(name: &str, text: &str) -> Module {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
    module
}

fn colour_module(variant: GeometryVariant) -> Module {
    let composed = colour::compose(variant)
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
    assert_eq!(count, 9504);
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
            GROUP_LIGHTING_ENTRIES.iter().fold(0, |held, entry| held | (1 << entry.binding)),
            "{variant:?}: the whole frame group, whatever the variant"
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

/// The body of the function `name` of `text`.
fn body<'t>(text: &'t str, name: &str) -> &'t str {
    let from = &text[text.find(&format!("\nfn {name}(")).unwrap_or_else(|| panic!("no {name}"))..];
    &from[..from.find("\n}\n").unwrap()]
}

/// The contract at the head of `colour.wgsl`: what each step calls, in its order.
#[test]
fn the_chunks_are_called_in_the_order_of_the_terms() {
    let variant = GeometryVariant::new(0);
    let blended = [&variant.defines()[..], &[Define::on("BLENDED")]].concat();
    let text = compose(COLOUR, COLOUR_SOURCE, &blended, &LIBRARY[..]).unwrap().into_text();
    validated("a blended surface", &text);
    // an opaque surface takes the decals first and is fogged by a pass of its own (ruling R165); a blended one takes none
    let opaque = colour::compose(variant).unwrap().into_text();
    let in_order_of = |text: &str, function: &str, calls: &[&str]| {
        let body = body(text, function);
        let mut from = 0;
        for call in calls {
            let at = body[from..].find(call).unwrap_or_else(|| panic!("{function}: {call} is not after what comes before it"));
            from += at + call.len();
        }
    };
    let in_order = |function: &str, calls: &[&str]| in_order_of(&text, function, calls);
    in_order_of(&opaque, "colour", &["evaluate_surface(in, front)", "decal_surface(&surface,", "p.normal = surface.normal", "direct_light(p)"]);
    assert!(!text.contains("decal_surface("));
    in_order(
        "colour",
        &[
            "evaluate_surface(in, front)",
            "direct_light(p)",
            "many_lights(p)",
            "sky_irradiance(p.normal)",
            "volume_irradiance(p,",
            "lightmap_irradiance(p,",
            "screen_irradiance(p,",
            "ambient_irradiance(p)",
            "probe_radiance(p, reflected, mirrored, sky_radiance(reflected, mirrored))",
            "planar_reflection(p, screen_radiance(p, radiance))",
            "final_diffuse(",
            "final_specular(",
            "irradiance *= p.albedo",
            "radiance *= environment_reflectance(",
            "screen_occlusion(p)",
            "irradiance *= bounced_occlusion",
            "radiance *= specular_occlusion(p, occlusion)",
            "compose_colour(irradiance, specular, radiance, diffuse, p.emissive)",
            "froxel_fog(height_fog(distance_fog(lit, p), p), p)",
        ],
    );
    in_order(
        "add_light",
        &[
            "if ((source.layers & p.layers) == 0u)",
            "toward_light(p, source)",
            "light_profile(source, toward)",
            "area_form(p, source)",
            "area_lobes(p, form, colour)",
            "diffuse_lighting(",
            "specular_lighting(",
            "light_cookie(p, source, toward)",
            "light_shadow(p, source, toward)",
            "(*sum).diffuse += lobes.diffuse * cookie * shadow",
        ],
    );
    in_order("light_shadow", &["virtual_shadow(p, light)", "sun_shadow(", "local_shadow(", "contact_shadow(p, light)"]);
    assert!(!body(&opaque, "colour").contains("_fog("));
}
