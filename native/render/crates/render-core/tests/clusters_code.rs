//! A cluster mesh whose material brings vertex code of its own (ruling R132 as amended), on the null device through
//! the engine's table of kinds: what a bin's draws compose to in the scene passes, and what casts for the instance.
//!
//! - In a view the vertex slots' code is in the bin's module (it runs, for the varyings it writes, shown the
//!   cluster's own instance's matrix: the kind's statements stand around it), and the kind writes the clip position,
//!   the world position, the motion and the normal after it, from the cluster's own instance: a displacement is not
//!   applied.
//! - The clusters' caster chunk does the same (`render-shader`'s `kinds_clusters.rs` composes it into both caster
//!   templates: the cluster's place is the last statement of the slots), and **a cascade draws the instance by its
//!   bins** (ruling R133, task D8b4; the review's K-b turned round): the cascade's list leaves the plain mesh out,
//!   so surface and shadow are one shape there, the code run and its displacement not applied in either. A local
//!   light's map and face are no cluster views (cascades only): there the instance still casts by its plain mesh,
//!   whose caster is the mesh kind's and takes its position from the code. The second test holds both.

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
/// The template's call of the vertex slots with the kind's vertex, the one place after them where the cluster's
/// own position, normal and motion are taken again (`geometry.wgsl`, "WHICH RESULT WINS"), and what the template
/// then writes of them: the varyings a displacement would have moved.
const SLOTS: &str = "var slots = slots_vertex(in, kind, instance);";
const WINS: [&str; 3] = [
    "slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;",
    "slots.normal = world_normal(kind.world, kind.normal);",
    "slots.prev_world = (kind.prev_world * vec4f(kind.previous, 1.0)).xyz;",
];
const MOTION: &str = "out.previous = view.prev_view_projection * vec4f(slots.prev_world, 1.0);";
const WRITES: [&str; 3] = [
    "let world_position = vec4f(slots.pos_world, 1.0);",
    "out.position = view.view_projection * world_position;",
    "out.normal = slots.normal;",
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
/// other draws' in the shadow passes, the instances those draw in each kind of shadow pass ([`SHADOWS`]' order), and
/// the texts of the bins' modules in the shadow passes. `cascade_lists`: the instances the other draws of one
/// cascade pass draw, each count once (a layer whose clusters were not culled in yet is drawn again, R133, so the
/// frames' sum says how often a layer was drawn, not what is in it).
struct Drawn {
    bins: Vec<(&'static str, String)>,
    casters: Vec<(&'static str, String)>,
    cast: [u32; 3],
    cascade_lists: std::collections::BTreeSet<u32>,
    shadow_bins: Vec<(&'static str, String)>,
}

fn drawn(casts: bool) -> Drawn {
    let mut kinds = BuiltIn::default();
    assert!(kinds.0.register(record::KIND_SHADER, &ember()), "{}", kinds.0.refusals().last());
    let mut world = World::new(&mut kinds);
    let material = common::row(world.scene.made.material_handle);
    world.scene.material_shader(material, EMBER, [0, 0], shading_model::DEFAULT);
    let cast = if casts { drawable_flags::CAST_SHADOW } else { 0 };
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE | cast);
    let mut out = Drawn {
        bins: Vec::new(),
        casters: Vec::new(),
        cast: [0; 3],
        cascade_lists: Default::default(),
        shadow_bins: Vec::new(),
    };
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
        for pass in log.passes.iter().filter(|pass| pass.label == CASCADE) {
            let direct = pass.draws.iter().filter(|draw| draw.indirect.is_none());
            let instances: u32 = direct.map(|draw| draw.instance_count).sum();
            if instances != 0 {
                out.cascade_lists.insert(instances);
            }
        }
        for (at, label) in SHADOWS.into_iter().enumerate() {
            out.shadow_bins.extend(draws(&log, label, true).into_iter().map(|draw| (label, text(draw))));
            for draw in draws(&log, label, false) {
                out.cast[at] += draw.instance_count;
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
            // the code is shown the cluster's own instance's matrix (the kind's vertex, read once), and the
            // cluster's place is what the template draws: the one place after the slots, then the varyings
            // (ruling R132, kept by R134; the review's K-b). No statement of the kind's stands in the slots.
            let at = |line: &str| text.find(line).unwrap_or_else(|| panic!("{label}: no `{line}`"));
            assert!(at("let kind = kind_vertex(&in);") < at(SLOTS), "{label}");
            assert!(text.contains("kind.world = cluster_instances[pulled.instance].world;"), "{label}");
            for wins in WINS {
                assert!(at(SLOTS) < at(wins), "{label}: `{wins}` before the slots");
                // (the colour pass writes no motion)
                assert_eq!(text.find(MOTION).is_some_and(|motion| at(wins) < motion), label == SCENE[0], "{label}");
                for write in WRITES {
                    assert!(at(wins) < at(write), "{label}: `{write}` before `{wins}`");
                }
            }
            assert!(!text.contains("myco_kind") && !text.contains("kind_varyings"), "{label}");
        }
    }
}

/// The caster templates' call of the vertex slots with the kind's vertex, and the one place after it where the
/// cluster's own position is taken again (`caster.wgsl`, "WHICH RESULT WINS").
const CASTER_SLOTS: &str = "var slots = slots_vertex(in, world, kind);";
const CASTER_WINS: &str = "slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;";

#[test]
fn a_cascade_draws_the_instance_by_its_bins_and_a_local_map_by_its_plain_mesh() {
    let (with, without) = (drawn(true), drawn(false));
    let [cascade, spot, point] = [0, 1, 2];

    // The cascades (R133): the instance's clusters are drawn there, bin by bin, through the clusters' caster chunk
    // with the material's code in it, and the cluster's place is what is drawn (R132: surface and shadow agree).
    let bins: Vec<&String> = with.shadow_bins.iter().filter(|(of, _)| *of == CASCADE).map(|(_, text)| text).collect();
    assert!(!bins.is_empty(), "no bin is drawn in a cascade");
    for text in bins {
        let at = |line: &str| text.find(line).unwrap_or_else(|| panic!("a cascade's bin: no `{line}`"));
        assert!(at("let kind = kind_vertex(&in);") < at(CASTER_SLOTS));
        assert!(at(CASTER_SLOTS) < at(CASTER_WINS));
        assert!(text.contains("kind.world = cluster_instances[pulled.instance].world;"));
        // (a shadow has no motion: every vertex slot but the previous position's)
        for (slot, code) in VERTEX.into_iter().filter(|(slot, _)| *slot != "previousPosition") {
            assert!(text.contains(code), "a cascade's bin: `{slot}`'s code is not in its module");
        }
    }
    // and its plain mesh is in no cascade's list: a cascade pass's other draws are the same instances whether the
    // instance casts or not (the world's cubes)
    assert!(!without.cascade_lists.is_empty(), "no cascade draws the cubes");
    assert_eq!(with.cascade_lists, without.cascade_lists, "the plain mesh casts into a cascade beside its clusters");
    // (its layers are drawn again until its clusters were culled in, so the cubes are drawn there more often)
    assert!(with.cast[cascade] >= without.cast[cascade]);

    // Cascades only: a local light's map and a face draw no bin, and the instance casts there by its plain mesh,
    // whose caster is the mesh kind's.
    for (label, _) in with.shadow_bins.iter().chain(&without.shadow_bins) {
        assert_eq!(*label, CASCADE, "a bin is drawn in a local light's pass");
    }
    let local = |seen: &Drawn| seen.cast[spot] + seen.cast[point];
    assert!(local(&with) > local(&without), "no local map: {} against {}", local(&with), local(&without));
    for (label, text) in &with.casters {
        assert!(!text.contains("kind_vertex") && !text.contains("KindVertex"), "{label}: a caster of another kind than the mesh's");
    }
}
