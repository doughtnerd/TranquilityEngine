//! The terrain's WGSL compiles (task D17a of CM3; `native/render/shaders/kinds/terrain_*.wgsl`): its chunks compose
//! into every template that draws a kind's records (geometry, colour, the cascade caster and the local caster) and
//! naga validates each variant a terrain's draw can have. The parts are joined as render-core's
//! `passes/kinds/terrain.rs` joins them (render-core cannot be named from here; its `terrain_wgsl.rs` holds the
//! texts to the layout's constants).
//!
//! Nothing here runs a shader: what the surface looks like is unseen until a GPU draws it.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, ImageClass, ImageDimension, ShaderStage, TypeInner};
use render_shader::frame::{self, Request, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};
use render_shader::Define;

const RECORDS: &str = include_str!("../../../shaders/kinds/terrain_records.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/terrain_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/terrain_caster.wgsl");
const VARYINGS: &str = include_str!("../../../shaders/kinds/terrain_varyings.wgsl");
const SURFACE: &str = include_str!("../../../shaders/kinds/terrain_surface.wgsl");

fn chunk(parts: &[&str]) -> &'static str {
    Box::leak(parts.concat().into_boxed_str())
}

/// The terrain's hooks, as render-core's kind fills them.
fn hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::Vertex, chunk(&[RECORDS, SCENE]))
        .with(Hook::Varyings, VARYINGS)
        .with(Hook::Surface, SURFACE)
        .with(Hook::CasterVertex, chunk(&[RECORDS, CASTER]))
}

fn module(text: &str) -> Result<naga::Module, String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("{e:?}"))?;
    Ok(module)
}

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

/// What `module` binds at `group`, `binding`: `"storage"`, `"uniform"`, `"sampler"`, `"2d"` or `"2d_array"`.
fn bound(module: &naga::Module, group: u32, binding: u32) -> Option<&'static str> {
    module.global_variables.iter().find_map(|(_, global)| {
        let at = global.binding.as_ref()?;
        if (at.group, at.binding) != (group, binding) {
            return None;
        }
        Some(match (&module.types[global.ty].inner, global.space) {
            (_, AddressSpace::Storage { .. }) => "storage",
            (_, AddressSpace::Uniform) => "uniform",
            (TypeInner::Sampler { .. }, _) => "sampler",
            (TypeInner::Image { dim: ImageDimension::D2, arrayed, class: ImageClass::Sampled { .. } }, _) => {
                if *arrayed {
                    "2d_array"
                } else {
                    "2d"
                }
            }
            _ => "other",
        })
    })
}

/// The variants a terrain's view draw has: the kind states `NORMAL`; the passes add nothing a terrain's material
/// row could turn on but the maps of a row someone gave textures, which the surface ignores.
const SCENE_VARIANTS: [u16; 3] = [
    GeometryVariant::NORMAL,
    GeometryVariant::NORMAL | GeometryVariant::FADE,
    GeometryVariant::NORMAL | GeometryVariant::TWO_SIDED,
];

#[test]
fn the_chunks_compose_into_the_scene_templates_and_naga_takes_every_variant() {
    let hooks = hooks();
    for bits in SCENE_VARIANTS {
        let variant = GeometryVariant::new(bits);
        let geometry = variant.compose_with(&hooks).unwrap_or_else(|e| panic!("geometry {variant:?}: {e}")).into_text();
        let colour = render_shader::colour::compose_with(variant, &hooks)
            .unwrap_or_else(|e| panic!("colour {variant:?}: {e}"))
            .into_text();
        for (name, text) in [("geometry", &geometry), ("colour", &colour)] {
            let made = module(text).unwrap_or_else(|error| panic!("{name} {variant:?}: {error}"));
            // the terrain says what its vertex is, writes its two varyings, and its surface is called
            assert!(text.contains("    let kind = kind_vertex(&in);"), "{name} {variant:?}");
            assert!(text.contains("    kind_varyings(in, instance, &out);"), "{name} {variant:?}");
            assert!(text.contains("    kind_surface(in, front, &surface);"), "{name} {variant:?}");
            assert!(text.contains("@location(13) terrain_at: vec2f,"), "{name} {variant:?}");
            assert!(text.contains("@location(14) @interpolate(flat) terrain_record: u32,"), "{name} {variant:?}");
            // a terrain binds no vertex stream but its grid's position and normal
            assert!(!text.contains("@location(2) uv") && !text.contains("@location(4) tangent"), "{name} {variant:?}");
            // where the five maps and the records are bound
            assert_eq!(bound(&made, 2, 8), Some("storage"), "{name}: the frame's records");
            for (binding, shape) in [(12, "2d"), (14, "2d"), (16, "2d"), (22, "2d_array"), (24, "2d_array")] {
                assert_eq!(bound(&made, 1, binding), Some(shape), "{name}: binding {binding}");
                assert_eq!(bound(&made, 1, binding + 1), Some("sampler"), "{name}: binding {}", binding + 1);
            }
            let stages: Vec<_> = made.entry_points.iter().map(|point| point.stage).collect();
            assert!(stages.contains(&ShaderStage::Vertex) && stages.contains(&ShaderStage::Fragment), "{name}");
        }
    }
}

/// The casters' modules: a solid caster of a terrain (`NORMAL`, with the pass's own bits), in the cascades' template
/// and the local maps'.
#[test]
fn the_chunks_compose_into_both_caster_templates_and_naga_takes_every_variant() {
    let hooks = hooks();
    let shaders = Shaders { shaders: &[], features: &[], plugins: &[] };
    let key = ShaderKey::new(0);
    for template in [&frame::CASTER, &frame::LOCAL_CASTER] {
        let template: &Template<'_> = template;
        for names in [&["NORMAL"][..], &["NORMAL", "CLAMP", "FRAGMENT"], &["NORMAL", "FADE", "FRAGMENT"], &[]] {
            let defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
            let text = shaders
                .compose(&Request { template, defines: &defines, hooks: &hooks, key: &key })
                .unwrap_or_else(|e| panic!("{} {names:?}: {e}", template.name))
                .into_text();
            let made = module(&text).unwrap_or_else(|error| panic!("{} {names:?}: {error}", template.name));
            assert!(text.contains("    let kind = kind_vertex(&in);"), "{} {names:?}", template.name);
            // a caster reads the records and the height map, and none of the surface's maps
            assert_eq!(bound(&made, 2, 8), Some("storage"), "{}", template.name);
            assert_eq!(bound(&made, 1, 12), Some("2d"), "{}", template.name);
            for binding in [14, 16, 22, 24] {
                assert_eq!(bound(&made, 1, binding), None, "{}: binding {binding}", template.name);
            }
            assert!(!text.contains("fn kind_surface"), "{}", template.name);
        }
    }
}

/// A shadow is cast by the surface that is lit: both vertex stages make their vertex with the one function, from
/// the same texel of the same map.
#[test]
fn a_view_and_a_shadow_map_place_a_vertex_with_the_same_function() {
    for text in [SCENE, CASTER] {
        let own = function(text, "kind_vertex");
        assert!(own.contains("let vertex = terrain_vertex((*in).position, (*in).instance);"));
        assert!(own.contains("kind.position = vertex.position;") && own.contains("kind.world = vertex.world;"));
        assert!(!text.contains("textureLoad") && !text.contains("textureSample"), "the map is read in one place");
    }
    let vertex = function(RECORDS, "terrain_vertex");
    assert_eq!(vertex.matches("textureLoad(terrain_height_map, at, 0)").count(), 1);
    // a vertex stage has no derivatives: the height is read at a texel, never sampled
    assert!(!RECORDS.contains("textureSample"));
}

/// Every texture read of the surface takes explicit gradients, and the gradients are taken before any branch: a
/// device's uniformity analysis (which naga does not run) refuses an implicit derivative under non-uniform control
/// flow, and a terrain's layers are read in a loop that skips layers by their weight.
#[test]
fn the_surface_takes_its_derivatives_first_and_reads_every_texture_with_them() {
    let surface = function(SURFACE, "kind_surface");
    assert!(!surface.contains("textureSample(") && !surface.contains("textureSampleBias("));
    assert!(surface.matches("textureSampleGrad(").count() >= 6);
    let first_branch = ["if (", "for (", "select("].iter().filter_map(|word| surface.find(word)).min().expect("a branch");
    let last_derivative = ["dpdx(", "dpdy(", "fwidth("].iter().filter_map(|word| surface.rfind(word)).max().expect("a derivative");
    assert!(last_derivative < first_branch, "a derivative is taken after a branch");
    assert!(!RECORDS.contains("dpdx") && !RECORDS.contains("dpdy"));
}
