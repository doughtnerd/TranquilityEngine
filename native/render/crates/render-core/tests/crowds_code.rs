//! A crowd whose material brings code of its own (step 2's fix round; rulings R100 and R132), on the null device
//! through the engine's table of kinds: what each tier's draws compose to in the scene passes and the shadow maps.
//!
//! - Its code is in every module of a crowd's; the crowd places the vertex, after the vertex slots, in all of them.
//! - A cutout with code and no base colour texture cuts its shadow, as a mesh of it does; one with neither does not.
//! - A hashed cutout is hashed in every pass, in the agent's own space.
//! - A material whose shadow moves (`SHADOW_MOVES`) casts when its row names the code, and not without.

mod crowds_frame_host;
mod crowds_host;
mod gbuffer_host;
mod kinds_host;
mod registry_record;

use std::collections::HashSet;

use crowds_frame_host::{agent, indirect, World};
use gbuffer_host::common;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use registry_record::{Entry, Record};
use render_abi::tables::{material_flags, material_surface, shading_model};
use render_abi::CrowdArchetype;
use render_core::passes::kinds::registry::record;
use render_core::passes::kinds::{BuiltIn, Registry};

const SCENE: [&str; 2] = [GEOMETRY, COLOUR];
const SHADOWS: [&str; 3] = [CASCADE, SPOT, POINT];
/// In the camera's view, under both local lights and in the first cascade.
const IN: [f32; 3] = [1.0, -0.4, 0.5];

const EMBER: u32 = 0x656d_6265;
/// Module-scope text both stages read, a statement in every vertex slot, and the surface's.
const FADE: &str = "const EMBER_FADE: f32 = 0.5;";
const VERTEX: [(&str, &str); 5] = [
    ("vertex.position", "vertex.pos_local.x += 0.125;"),
    ("vertex.world", "vertex.pos_world.y += 0.25;"),
    ("vertex.end", "vertex.own0 = vec4f(vertex.normal, 0.0);"),
    ("worldPosition", "vertex.pos_world.z += 0.375;"),
    ("previousPosition", "vertex.prev_world.y += 0.625;"),
];
const CUT: &str = "surface.alpha *= EMBER_FADE + surface.own0.x;";

fn builtin(kinds: &mut BuiltIn) -> &mut Registry {
    &mut kinds.0
}

fn ember() -> Vec<u8> {
    let shader = Record::shader(EMBER, "graphs/ember", "ember")
        .entry(Entry::new("vertex.definitions", FADE))
        .entry(Entry::new("albedoBlock", CUT));
    VERTEX
        .iter()
        .fold(shader, |shader, (slot, text)| shader.entry(Entry::new(slot, text)))
        .bytes()
}

/// A frame of a crowd of one agent a tier, drawn (its cards too) with a material of `surface` and `flags` with no
/// texture, whose row names `shader`: the texts of the modules of its draws in each pass, by label.
fn texts(surface: u8, flags: u8, shader: u32) -> impl Fn(&str) -> Vec<String> {
    texts_of(shader, move |world| world.scene.host.material(surface, flags))
}

/// [`texts`] of the material `make` makes.
fn texts_of(shader: u32, make: impl FnOnce(&mut World) -> u32) -> impl Fn(&str) -> Vec<String> {
    let mut kinds = BuiltIn::default();
    assert!(kinds.0.register(record::KIND_SHADER, &ember()), "{}", kinds.0.refusals().last());
    let mut world = World::new(&mut kinds, (1..=4).map(|tier| agent(IN, tier)).collect());
    let material = make(&mut world);
    world.scene.material_shader(common::row(material), shader, [0, 0], shading_model::DEFAULT);
    world.put(CrowdArchetype::material.index(), material);
    world.put(CrowdArchetype::impostor_material.index(), material);
    world.warm(&mut kinds, builtin);
    let mut drawn: Vec<(String, String)> = Vec::new();
    // a cascade or a face may be another frame's: a few
    for _ in 0..4 {
        let log = world.next(&mut kinds, builtin);
        for label in SCENE.into_iter().chain(SHADOWS) {
            for draw in indirect(&log, label) {
                drawn.push((label.to_owned(), world.scene.device.module_text(draw.pipeline).to_owned()));
            }
        }
    }
    assert_eq!(kinds.0.refusals().count(), 0, "{}", kinds.0.refusals().last());
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
    move |label| drawn.iter().filter(|(of, _)| of == label).map(|(_, text)| text.clone()).collect()
}

/// How many of the texts are different modules: one a kind of the crowd's draws (skinned, vertex-animated, cards).
fn modules(texts: &[String]) -> usize {
    texts.iter().collect::<HashSet<_>>().len()
}

/// The vertex code runs, shown the agent's matrix, and hands `own0` to the surface's; the crowd places the vertex after
/// it, in a view (`kind_varyings`) and in every shadow (the last statement of the slots).
#[test]
fn a_crowd_runs_its_materials_code_and_places_the_vertex_itself_in_a_view_and_in_every_shadow() {
    let of = texts(material_surface::CUTOUT, material_flags::CASTS, EMBER);
    for label in SCENE.into_iter().chain(SHADOWS) {
        let texts = of(label);
        assert_eq!(modules(&texts), 3, "{label}: a module a kind");
        for text in &texts {
            for (slot, code) in VERTEX {
                // a caster has no previous position
                let placed = slot != "previousPosition" || SCENE.contains(&label);
                assert_eq!(text.contains(code), placed, "{label}: `{slot}`'s code");
            }
            assert!(text.contains(FADE) && text.contains(CUT), "{label}: the surface's code");
            assert!(text.contains("out.own0 = slots.own0;") && text.contains(".own0 = in.own0;"), "{label}: `own0`");
            // the vertex contract (`render_shader::kind`): the tier says what its vertex is once, the code runs on
            // it, and one place after the slots takes the crowd's position, normal and motion again (ruling R132);
            // no statement of the kind's stands in the slots, and the kind writes no varying
            let at = |line: &str| text.find(line).unwrap_or_else(|| panic!("{label}: no `{line}`"));
            let scene = SCENE.contains(&label);
            let called = if scene { "var slots = slots_vertex(in, kind, instance);" } else { "var slots = slots_vertex(in, world, kind);" };
            assert!(at("let kind = kind_vertex(&in);") < at(called), "{label}");
            assert!(at(called) < at("slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;"), "{label}");
            assert!(at(called) < at("slots.normal = world_normal(kind.world, kind.normal);"), "{label}");
            assert_eq!(text.contains("slots.prev_world = (kind.prev_world * vec4f(kind.previous, 1.0)).xyz;"), scene, "{label}");
            assert!(at("ember__vertex_world(&vertex);") < at("ember__vertex_end(&vertex);"), "{label}");
            assert!(!text.contains("myco_kind") && !text.contains("kind_varyings"), "{label}");
        }
    }
}

#[test]
fn a_coded_cutout_with_no_texture_cuts_a_crowds_shadow_and_one_without_code_does_not() {
    let coded = texts(material_surface::CUTOUT, material_flags::CASTS, EMBER);
    let plain = texts(material_surface::CUTOUT, material_flags::CASTS, 0);
    for label in SHADOWS {
        assert!(coded(label).iter().all(|text| text.contains("alpha_texture") && text.contains(CUT)), "{label}");
        assert_eq!(modules(&plain(label)), 3, "{label}");
        assert!(plain(label).iter().all(|text| !text.contains("alpha_texture")), "{label}: solid");
    }
}

/// Finding K19: the kind never asked for the hashed cutout, so a hashed material's crowd was cut by the plain test.
/// Its threshold is read at the vertex before its pose (`crowd_rest`, FX24's K30), in the agent's own space, in every
/// pass, with vertex code and without, so its texels stay on an agent that walks and on a limb that swings, and its
/// shadow is cut where the agent is.
#[test]
fn a_crowds_hashed_cutout_is_hashed_in_a_view_and_in_every_shadow_in_the_agents_own_space() {
    use render_abi::tables::{surface_flags, texture_format};
    for shader in [0, EMBER] {
        for (flags, hashed) in [(0, false), (surface_flags::HASHED_ALPHA, true)] {
            let of = texts_of(shader, move |world| {
                let context = &mut world.scene.host.core.gpu.context;
                let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
                assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), render_core::Status::Ok);
                let material = world.scene.host.material(material_surface::CUTOUT, material_flags::CASTS);
                world.scene.host.material_texture(material, 0, map);
                world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | flags);
                material
            });
            for label in SCENE.into_iter().chain(SHADOWS) {
                let texts = of(label);
                assert_eq!(modules(&texts), 3, "{label}: a module a kind");
                for text in &texts {
                    assert_eq!(text.contains("let hashed = hashed_threshold("), hashed, "{label}, {shader}");
                    // the tier hands the rest position in every pass, and the templates hash it where they hash at
                    // all: the same line in a view and in a shadow (the vertex seam; K29's half)
                    assert!(text.contains("kind.rest = crowd_rest(corner);"), "{label}, {shader}");
                    assert_eq!(text.contains("out.hashed_position = kind.rest;"), hashed, "{label}, {shader}");
                    assert!(!text.contains("kind_hashed"), "{label}, {shader}");
                }
            }
        }
    }
}

#[test]
fn a_crowd_whose_shadow_moves_casts_with_the_code_its_row_names_and_not_without() {
    let flags = material_flags::CASTS | material_flags::SHADOW_MOVES;
    let coded = texts(material_surface::OPAQUE, flags, EMBER);
    let plain = texts(material_surface::OPAQUE, flags, 0);
    for label in SHADOWS {
        assert_eq!(modules(&coded(label)), 3, "{label}");
        assert_eq!(modules(&plain(label)), 0, "{label}: the host's (R48)");
    }
    assert_eq!(modules(&plain(GEOMETRY)), 3);
}
