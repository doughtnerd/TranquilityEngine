//! A cluster mesh whose material brings vertex code of its own (ruling R132 as amended), on the null device through
//! the engine's table of kinds: what a bin's draws compose to in the scene passes, and what casts for the instance.
//!
//! - In a view the vertex slots' code is in the bin's module (it runs, for the varyings it writes, shown the
//!   cluster's own instance's matrix: the kind's statements stand around it), and the kind writes the clip position,
//!   the world position, the motion and the normal after it, from the cluster's own instance: a displacement is not
//!   applied.
//! - The clusters' caster chunk does the same (`render-shader`'s `kinds_clusters.rs` composes it into both caster
//!   templates: the cluster's place is the last statement of the slots), but no shadow pass draws a bin: until the
//!   clusters' casters are drawn (ruling R133, task D8b4), the instance casts by its plain mesh, whose caster is the
//!   mesh kind's, has the same code and takes its position from it. That is where surface and shadow still differ,
//!   and the second test pins it so that D8b4 turns it round.

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;
mod registry_record;

use clusters_frame_host::{World, WARM};
use gbuffer_host::common;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use registry_record::{Entry, Record};
use render_abi::drawable_flags;
use render_abi::tables::shading_model;
use render_core::passes::kinds::registry::record;
use render_core::passes::kinds::BuiltIn;
use render_core::Status;
use render_null::{DrawLog, DrawRecord};

const EMBER: u32 = 0x656d_6265;
/// A statement in every vertex slot.
const VERTEX: [(&str, &str); 5] = [
    ("vertex.position", "vertex.pos_local.x += 0.125;"),
    ("vertex.world", "vertex.pos_world.y += 0.25;"),
    ("vertex.end", "vertex.normal = -vertex.normal;"),
    ("worldPosition", "vertex.pos_world.z += 0.375;"),
    ("previousPosition", "vertex.prev_world.y += 0.625;"),
];
/// The template's call of the vertex slots, its call of the kind after them, and what the kind writes there.
const SLOTS: &str = "let slots = slots_vertex(";
const AFTER: &str = "kind_varyings(in, instance, &out);";
const WRITES: [&str; 4] = [
    "(*out).position = view.view_projection * world_position;",
    "(*out).world_position = world_position.xyz;",
    "(*out).previous = clip_position(view.prev_view_projection, previous, in.position);",
    "(*out).normal = world_normal(world, in.normal);",
];

fn ember() -> Vec<u8> {
    VERTEX
        .iter()
        .fold(Record::shader(EMBER, "graphs/ember", "ember"), |shader, (slot, text)| {
            shader.entry(Entry::new(slot, text))
        })
        .bytes()
}

const SCENE: [&str; 2] = [GEOMETRY, COLOUR];
const SHADOWS: [&str; 3] = [CASCADE, SPOT, POINT];

/// A frame's draws in the passes labelled `label`: the bins' (indirect), or the others'.
fn draws<'a>(log: &'a DrawLog, label: &str, bins: bool) -> Vec<&'a DrawRecord> {
    let all = log.passes.iter().filter(|pass| pass.label == label).flat_map(|pass| pass.draws.iter());
    all.filter(|draw| draw.indirect.is_some() == bins).collect()
}

/// What the first frames of the cluster world draw (a cascade or a face may be another frame's), its instance a caster
/// or not, its material's row naming the shader: the texts of the bins' modules in each scene pass, those of the
/// other draws' in the shadow passes, the instances those draw, and the bins drawn in a shadow pass.
struct Drawn {
    bins: Vec<(&'static str, String)>,
    casters: Vec<(&'static str, String)>,
    cast: u32,
    shadow_bins: usize,
}

fn drawn(casts: bool) -> Drawn {
    let mut kinds = BuiltIn::default();
    assert!(kinds.0.register(record::KIND_SHADER, &ember()), "{}", kinds.0.refusals().last());
    let mut world = World::new(&mut kinds);
    let material = common::row(world.scene.made.material_handle);
    world.scene.material_shader(material, EMBER, [0, 0], shading_model::DEFAULT);
    let cast = if casts { drawable_flags::CAST_SHADOW } else { 0 };
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE | cast);
    let mut out = Drawn { bins: Vec::new(), casters: Vec::new(), cast: 0, shadow_bins: 0 };
    // from the frame begun on: a caster that stays still is drawn to a map once, in one of its first frames
    for frame in 0..WARM + 4 {
        let log = if frame == 0 {
            world.scene.device.inner.take_log();
            assert_eq!(world.end(&mut kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
            world.scene.device.inner.take_log()
        } else {
            world.next(&mut kinds)
        };
        let text = |draw: &DrawRecord| world.scene.device.module_text(draw.pipeline).to_owned();
        for label in SCENE {
            out.bins.extend(draws(&log, label, true).into_iter().map(|draw| (label, text(draw))));
        }
        for label in SHADOWS {
            out.shadow_bins += draws(&log, label, true).len();
            for draw in draws(&log, label, false) {
                out.cast += draw.instance_count;
                out.casters.push((label, text(draw)));
            }
        }
    }
    assert_eq!(kinds.0.refusals().count(), 0, "{}", kinds.0.refusals().last());
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
    out
}

#[test]
fn a_bins_module_runs_the_materials_vertex_code_and_the_kind_writes_its_position_after_it() {
    let seen = drawn(true);
    for label in SCENE {
        let bins: Vec<&String> = seen.bins.iter().filter(|(of, _)| *of == label).map(|(_, text)| text).collect();
        assert!(!bins.is_empty(), "{label}: no bin drawn");
        for text in bins {
            for (slot, code) in VERTEX {
                assert!(text.contains(code), "{label}: `{slot}`'s code is not in the bin's module");
            }
            let slots = text.find(SLOTS).expect("the template's call of the vertex slots");
            let after = text.rfind(AFTER).expect("the template's call of the kind after them");
            assert!(slots < after, "{label}: the kind writes before the slots");
            for write in WRITES {
                assert!(text.contains(write), "{label}: the kind does not write `{write}`");
            }
            // the code is shown the cluster's own instance's matrix, and the cluster's place is what the slots
            // leave: the kind's statements are the first at `vertex.world` and `previousPosition` and the last at
            // `vertex.end` (ruling R132 as amended; the review's K-b)
            let at = |line: &str| text.find(line).unwrap_or_else(|| panic!("{label}: no `{line}`"));
            assert!(at("myco_kind__vertex_world(&vertex);") < at("ember__vertex_world(&vertex);"), "{label}");
            assert!(at("myco_kind__previousPosition(&vertex);") < at("ember__previousPosition(&vertex);"), "{label}");
            assert!(at("ember__vertex_end(&vertex);") < at("myco_kind__vertex_end(&vertex);"), "{label}");
            assert!(text.contains("(*vertex).pos_world = cluster_slots_place;"), "{label}");
        }
    }
}

#[test]
fn until_the_clusters_casters_are_drawn_the_instance_casts_by_its_plain_mesh_which_moves_by_the_code() {
    let (with, without) = (drawn(true), drawn(false));
    assert_eq!(with.shadow_bins + without.shadow_bins, 0, "a bin is drawn in a shadow pass");
    assert!(with.cast > without.cast, "the instance casts nothing: {} against {}", with.cast, without.cast);
    for (label, text) in &with.casters {
        assert!(!text.contains("kind_caster_vertex"), "{label}: a caster of another kind than the mesh's");
        // (a shadow has no motion: every vertex slot but the previous position's)
        for (slot, code) in VERTEX.into_iter().filter(|(slot, _)| *slot != "previousPosition") {
            assert!(text.contains(code), "{label}: `{slot}`'s code is not in the caster's module");
        }
    }
}
