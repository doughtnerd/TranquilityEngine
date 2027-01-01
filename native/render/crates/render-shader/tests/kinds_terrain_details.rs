//! A terrain's details' WGSL compiles (task D17a part 2 of CM3; `native/render/shaders/kinds/terrain_detail_*.wgsl`):
//! its chunks compose into every template that draws a kind's records (geometry, colour, the cascade caster and the
//! local caster) and naga validates each variant a detail's draw can have. The parts are joined as render-core's
//! `terrain::details::chunks` joins them (render-core cannot be named from here; its `terrain_details_wgsl.rs` holds
//! the texts to the layout's constants).
//!
//! Nothing here runs a shader: what the grass looks like, how it sways and where it fades is unseen until a GPU
//! draws it. What is held here is the text: one place function for a view and a shadow map and for this frame and
//! the frame before, the rest position handed for a hashed cutout, and where the two buffers are bound.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, ShaderStage};
use render_shader::frame::{self, Request, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};
use render_shader::Define;

const BUFFERS: &str = include_str!("../../../shaders/kinds/terrain_detail_buffers.wgsl");
const RECORDS: &str = include_str!("../../../shaders/kinds/terrain_detail_records.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/terrain_detail_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/terrain_detail_caster.wgsl");
const VARYINGS: &str = include_str!("../../../shaders/kinds/terrain_detail_varyings.wgsl");
const SURFACE: &str = include_str!("../../../shaders/kinds/terrain_detail_surface.wgsl");

fn chunk(parts: &[&str]) -> &'static str {
    Box::leak(parts.concat().into_boxed_str())
}

/// The details' hooks, as render-core's kind fills them.
fn hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::Vertex, chunk(&[BUFFERS, RECORDS, SCENE]))
        .with(Hook::Varyings, VARYINGS)
        .with(Hook::Surface, SURFACE)
        .with(Hook::CasterVertex, chunk(&[BUFFERS, RECORDS, CASTER]))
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

/// Whether `module` binds a storage buffer at `group`, `binding`.
fn storage(module: &naga::Module, group: u32, binding: u32) -> bool {
    module.global_variables.iter().any(|(_, global)| {
        global.binding.as_ref().is_some_and(|at| (at.group, at.binding) == (group, binding))
            && matches!(global.space, AddressSpace::Storage { .. })
    })
}

const N: u16 = GeometryVariant::NORMAL;
const UV: u16 = GeometryVariant::UV;

/// The variants a detail's view draw has: the built-in grass (normals, vertex colours from a stream, two-sided), a
/// model's mesh with a UV set, cut out (hashed or not: the hashed position's varying is 15, the tint's 13), with
/// tangents, a second UV set and a normal map; the passes add the maps. (Never `NORMAL_MAP_OBJECT_SPACE`, whose
/// varyings are 13 and 14: render-core's kind does not ask for it.)
const SCENE_VARIANTS: [u16; 8] = [
    N,
    N | GeometryVariant::VERTEX_COLOR | GeometryVariant::TWO_SIDED,
    N | UV,
    N | UV | GeometryVariant::CUTOUT | GeometryVariant::TWO_SIDED,
    N | UV | GeometryVariant::CUTOUT | GeometryVariant::ALPHA_HASHED,
    N | UV | GeometryVariant::TANGENT | GeometryVariant::NORMAL_MAP,
    N | UV | GeometryVariant::TANGENT | GeometryVariant::UV2 | GeometryVariant::VERTEX_COLOR,
    N | UV | GeometryVariant::BASE_COLOUR_MAP | GeometryVariant::CUTOUT,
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
            // the details say what their vertex is, write their varying, and their surface is called
            assert!(text.contains("    let kind = kind_vertex(&in);"), "{name} {variant:?}");
            assert!(text.contains("    kind_varyings(in, instance, &out);"), "{name} {variant:?}");
            assert!(text.contains("    kind_surface(in, front, &surface);"), "{name} {variant:?}");
            assert!(text.contains("@location(13) @interpolate(flat) detail_tint: vec4f,"), "{name} {variant:?}");
            // the frame's records and the instances, in the vertex stage
            assert!(storage(&made, 2, 8) && storage(&made, 2, 9), "{name} {variant:?}: the two buffers");
            // a detail draws a mesh of the mesh table: its tangents are the mesh's stream
            if bits & GeometryVariant::TANGENT != 0 {
                assert!(text.contains("@location(4) tangent: vec4f,"), "{name} {variant:?}");
            }
            let stages: Vec<_> = made.entry_points.iter().map(|point| point.stage).collect();
            assert!(stages.contains(&ShaderStage::Vertex) && stages.contains(&ShaderStage::Fragment), "{name}");
        }
    }
}

/// The casters' modules: solid, cut out, hashed, with and without normals, in the cascades' template and the local
/// maps'.
#[test]
fn the_chunks_compose_into_both_caster_templates_and_naga_takes_every_variant() {
    let hooks = hooks();
    let shaders = Shaders { shaders: &[], features: &[], plugins: &[] };
    let key = ShaderKey::new(0);
    for template in [&frame::CASTER, &frame::LOCAL_CASTER] {
        let template: &Template<'_> = template;
        for names in [
            &["NORMAL"][..],
            &["NORMAL", "CLAMP", "FRAGMENT"],
            &["NORMAL", "CUTOUT", "FRAGMENT"],
            &["NORMAL", "CUTOUT", "HASHED", "FRAGMENT"],
            &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
            &[],
        ] {
            let defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
            let text = shaders
                .compose(&Request { template, defines: &defines, hooks: &hooks, key: &key })
                .unwrap_or_else(|e| panic!("{} {names:?}: {e}", template.name))
                .into_text();
            let made = module(&text).unwrap_or_else(|error| panic!("{} {names:?}: {error}", template.name));
            assert!(text.contains("    let kind = kind_vertex(&in);"), "{} {names:?}", template.name);
            assert!(storage(&made, 2, 8) && storage(&made, 2, 9), "{} {names:?}", template.name);
            assert!(!text.contains("fn kind_surface") && !text.contains("detail_tint"), "{}", template.name);
        }
    }
}

/// The plugin's clump has normals bent towards up, so that a blade is lit alike from both its sides (K77): the
/// template turns a two-sided material's normal round on a back face, and the details turn it back for a row that
/// keeps its mesh's normals, after the template made it and before anything is lit by it.
#[test]
fn a_row_that_keeps_its_normals_has_a_back_faces_turned_back() {
    let hooks = hooks();
    let turned_back = "    if (!front && in.detail_tint.w > 0.5) {
        (*surface).normal = -(*surface).normal;
        (*surface).geometric_normal = -(*surface).geometric_normal;
    }
";
    for bits in SCENE_VARIANTS {
        let text = render_shader::colour::compose_with(GeometryVariant::new(bits), &hooks).unwrap().into_text();
        let two_sided = bits & GeometryVariant::TWO_SIDED != 0;
        assert_eq!(text.matches(turned_back).count(), usize::from(two_sided), "{bits:#x}");
        if two_sided {
            let made = text.rfind("two_sided_normal(normal, front)").expect("the template's turn");
            let called = text.rfind("kind_surface(in, front, &surface)").expect("the details' call");
            assert!(made < called, "{bits:#x}: turned back after it was turned");
        }
    }
    // the flag is the row's, handed whole with the tint
    assert!(function(SCENE, "kind_varyings").contains("f32(detail_frame[detail.record + DETAIL_ROW_KEEPS_NORMALS])"));
}

/// A shadow is cast by the grass that is seen, and the frame before's position is this frame's function with the
/// frame before's values: both vertex stages place a vertex with `detail_now`, the scene's previous position with
/// `detail_before`, and the two are one function of the header's two halves.
#[test]
fn a_view_and_a_shadow_map_and_both_frames_place_a_vertex_with_one_function() {
    for text in [SCENE, CASTER] {
        let own = function(text, "kind_vertex");
        assert!(own.contains("let placed = detail_now((*in).position, instance);"));
        assert!(own.contains("kind.position = placed.xyz;") && own.contains("kind.world = detail_world(instance);"));
        assert!(!text.contains("fn detail_place"), "the place function is the records' alone");
    }
    let scene = function(SCENE, "kind_vertex");
    assert!(scene.contains("kind.previous = detail_before((*in).position, instance).xyz;"));
    assert!(scene.contains("kind.prev_world = kind.world;"));
    let now = function(RECORDS, "detail_now");
    let before = function(RECORDS, "detail_before");
    assert!(now.contains("detail_place(p, instance, detail_vec4(DETAIL_FRAME_EYE), detail_vec4(DETAIL_FRAME_WIND), detail_f32(DETAIL_FRAME_PULSE), origin)"));
    assert!(before.contains(
        "detail_place(p, instance, detail_vec4(DETAIL_FRAME_PREV_EYE), detail_vec4(DETAIL_FRAME_PREV_WIND), detail_f32(DETAIL_FRAME_PREV_PULSE), origin)"
    ));
    assert_eq!(RECORDS.matches("fn detail_place(").count(), 1);
}

/// A hashed cutout hashes the rest position (the review's K30): the mesh's own vertex, before the wind bends it and
/// the fade shrinks it, in a view and in a shadow map.
#[test]
fn the_rest_position_is_the_meshs_own_vertex() {
    for text in [SCENE, CASTER] {
        let own = function(text, "kind_vertex");
        assert!(own.contains("kind.rest = (*in).position;"));
        // and it is handed before anything writes the position through the pointer: nothing does
        assert!(!own.contains("(*in).position ="));
    }
}

/// An instance the fade or the thinning shrinks to nothing is left out, in both stages, before anything else is
/// read of it.
#[test]
fn an_instance_shrunk_to_nothing_is_left_out() {
    for text in [SCENE, CASTER] {
        let own = function(text, "kind_vertex");
        let left = own.find("kind.left_out = true;").expect("left out");
        let position = own.find("kind.position = placed.xyz;").expect("placed");
        assert!(own.contains("if (placed.w <= 0.0) {") && left < position);
    }
    let place = function(RECORDS, "detail_place");
    assert!(place.contains("let share = detail_share(instance, eye_time.xyz);") && place.contains("return vec4f(q * share, share);"));
    assert!(function(RECORDS, "detail_share").contains("return fade * thin;"));
}

/// A slot past the instances' end, or one whose row is past the frame's records, is read as an instance of density
/// 0 before anything is read at it: a row whose range the host did not write draws nothing on any device. (What the
/// function answers then is run in `kernels_terrain_details.rs`; here, that the bounds come before the reads.)
#[test]
fn a_slot_or_a_record_outside_its_buffer_is_an_instance_left_out() {
    let instance = function(RECORDS, "detail_instance");
    let slot = instance.find("if (at + DETAIL_SLOT_WORDS > arrayLength(&detail_slots)) {").expect("the slot's bound");
    let record = instance.find("if (record + DETAIL_ROW_WORDS > arrayLength(&detail_frame)) {").expect("the record's");
    let first_read = instance.find("out.world = ").expect("the matrix");
    assert!(slot < record && record < first_read);
    assert_eq!(instance.matches("return out;").count(), 3, "two early, one whole");
    // density 0 thins an instance away whatever its random is
    let share = function(RECORDS, "detail_share");
    assert!(share.contains("let thin = 1.0 - smoothstep(keep - 0.04, keep, instance.random);"));
}

/// The gusts' noise hashes whole numbers: no `sin` of a large argument, whose bits a device's `sin` decides (ruling
/// R107: the plugin's Babylon shader's hash is not the reference).
#[test]
fn the_noise_hashes_integers() {
    let hash = function(RECORDS, "detail_hash");
    assert!(hash.starts_with("fn detail_hash(p: vec2i) -> f32"));
    assert!(!hash.contains("sin(") && !hash.contains("fract("));
    assert!(!RECORDS.contains("43758"));
}
