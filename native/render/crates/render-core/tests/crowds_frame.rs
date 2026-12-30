//! Crowds in the core frame on the null device (task D8c′), through the engine's own table of kinds: the frame's
//! records, the palettes and the culls, one indirect draw a tier in the geometry pass and again in the colour pass,
//! whose arguments and records are the ones the kernels' twin fills; the bake looked up among the host's buffers
//! wherever the registry sits in the table, and a crowd with none given counted and not drawn.
//!
//! The null device runs no kernel: what a kernel computes is `crowds_twin.rs`'s, and that its WGSL is the twin's is
//! `crowds_wgsl.rs`'s and `render-shader`'s `kinds_crowds.rs`'s.

mod crowds_frame_host;
mod crowds_host;
mod gbuffer_host;
mod kinds_host;

use crowds_frame_host::{agent, computes, indirect, written, World, BAKE};
use kinds_host::{COLOUR, GEOMETRY};
use render_abi::tables::{crowd_agent_flags, material_surface};
use render_core::crowds::layout::*;
use render_core::crowds::plan;
use render_core::crowds::twin::{self, Tier};
use render_core::passes::kinds::{BuiltIn, CrowdAnimated, CrowdCards, CrowdShadowCull, Crowds, Registry};
use render_core::Status;

const PALETTES: &str = "crowdPalettes/kernel/joints";
const CULL: &str = "crowdCull/kernel/agents";

fn builtin(kinds: &mut BuiltIn) -> &mut Registry {
    &mut kinds.0
}

/// An agent a tier, 12 m in front of the camera (at z -10): nearer than the archetype's LOD1, 15 m.
fn every_tier() -> Vec<crowds_frame_host::Agent> {
    (1..=4).map(|tier| agent([tier as f32 - 2.5, -1.0, 2.0], tier)).collect()
}

#[test]
fn a_crowd_draws_each_tier_with_one_indirect_draw_the_twins_culls_fill() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, every_tier());
    world.warm(&mut kinds, builtin);
    let log = world.next(&mut kinds, builtin);
    let writes = world.scene.device.take_writes();

    // a thread a joint of both poses of the two skinned agents: eight joints, one workgroup; a thread an agent
    let (palettes, culls) = (computes(&log, PALETTES), computes(&log, CULL));
    assert_eq!((palettes.len(), culls.len()), (1, 1));
    assert_eq!(palettes[0].dispatches[0].groups, [1, 1, 1]);
    assert_eq!(culls[0].dispatches.len(), 1, "one camera");
    assert_eq!(culls[0].dispatches[0].groups, [1, 1, 1]);
    let geometry_at = log.passes.iter().position(|pass| pass.label == GEOMETRY).unwrap();
    assert!(palettes[0].passes <= culls[0].passes && culls[0].passes <= geometry_at);

    // a draw a slot the agents may take: tier 1 has both its LODs
    let draws = indirect(&log, GEOMETRY);
    assert_eq!(draws.len(), 5);
    let lit = indirect(&log, COLOUR);
    assert_eq!(
        lit.iter().map(|draw| draw.indirect).collect::<Vec<_>>(),
        draws.iter().map(|draw| draw.indirect).collect::<Vec<_>>(),
        "the lit draws are the geometry pass's (R104)"
    );

    // the twin over what the frame uploaded: the arguments end as one agent a tier, and each draw's vertices are
    // its agent's
    let groups = &culls[0].dispatches[0].bind_groups;
    let view = written(&writes, world.bound(groups, 0, 0));
    let frame = written(&writes, world.bound(groups, 0, 1));
    let mut args = written(&writes, world.bound(groups, 0, 3));
    assert!(args.chunks_exact(CROWD_ARGS_WORDS).all(|a| a[1] == 0), "nothing draws before the cull");
    let mut list = vec![CROWD_NONE; 256];
    twin::cull(&view[..CROWD_VIEW_WORDS], &frame, &mut list, &mut args);
    let bake = crowds_host::bake();
    let poses = twin::palettes(&frame, &bake);
    let mut seen = Vec::new();
    for draw in &draws {
        let (buffer, offset) = draw.indirect.unwrap();
        assert_eq!(buffer, world.bound(groups, 0, 3), "the arguments the cull wrote");
        assert_eq!(world.bound(&draw.bind_groups, 2, 8), world.bound(groups, 0, 2), "its list");
        assert_eq!(world.bound(&draw.bind_groups, 2, 9), world.bound(groups, 0, 1), "the frame's records");
        assert!(draw.index_format.is_none());
        // every corner is the one zero vertex, whatever the bins (finding K26)
        assert_eq!(world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides[0], 0);
        assert_eq!(world.scene.device.inner.buffer(draw.vertex_buffers[0]).expect("the corners").size, 48);
        let at = (offset / 4) as usize;
        let [count, instances, first, first_instance] = args[at..at + 4] else { unreachable!() };
        assert_eq!(first_instance, 0);
        if instances == 0 {
            continue;
        }
        let entries = world.scene.device.inner.bind_group(draw.bind_groups[2]).unwrap();
        let skinned = entries.iter().any(|entry| entry.binding == 11);
        let bin = frame[CROWD_FRAME_BINS_AT] as usize + (first / CROWD_STEP) as usize * CROWD_BIN_WORDS;
        let slot = frame[bin + CROWD_BIN_PART] & 7;
        assert_eq!(skinned, slot <= CROWD_SLOT_FAR, "the palettes are bound for the skinned tiers alone");
        let tier = match slot {
            CROWD_SLOT_CARD => Tier::Card,
            3 => Tier::Animated,
            _ => Tier::Skinned,
        };
        let pulled = twin::pull(tier, &frame, &bake, &list, &poses, first, 0).expect("a corner");
        assert_eq!(count, crowds_host::CORNERS[slot as usize].min(CROWD_STEP));
        assert_eq!(instances, crowds_host::CORNERS[slot as usize].div_ceil(CROWD_STEP));
        assert!((pulled.world[0] - world.agents[pulled.agent as usize].at[0]).abs() <= 0.5);
        seen.push((pulled.agent, slot));
    }
    seen.sort_unstable();
    assert_eq!(seen, [(0, 0), (1, 2), (2, 3), (3, 4)]);

    // each tier's pipeline has its own kind's chunk
    let texts: Vec<&str> = draws.iter().map(|draw| world.scene.device.module_text(draw.pipeline)).collect();
    for (name, uses) in [("fn crowd_texel(", 1), ("fn crowd_card(", 1), ("crowd_palettes[b]", 3)] {
        assert_eq!(texts.iter().filter(|text| text.contains(name)).count(), uses, "{name}");
    }
}

#[test]
fn the_bake_is_copied_when_it_changes_and_not_on_the_frames_between() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, every_tier());
    world.scene.device.inner.take_log();
    world.warm(&mut kinds, builtin);
    let log = world.scene.device.inner.take_log();
    assert_eq!(log.buffer_copies.len(), 1);
    assert_eq!(log.buffer_copies[0].copy.source, world.given[0].given.buffer);
    assert!(world.next(&mut kinds, builtin).buffer_copies.is_empty());
    // the host writes another bake under the same handle
    let buffer = world.give_bake(2);
    let copies = world.next(&mut kinds, builtin).buffer_copies;
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0].copy.source, buffer);
}

type Last = render_core::kinds![CrowdShadowCull, Crowds, CrowdAnimated, CrowdCards, Registry];

fn last(kinds: &mut Last) -> &mut Registry {
    &mut kinds.1 .1 .1 .1 .0
}

#[test]
fn the_hosts_buffers_reach_a_crowd_kind_before_the_registry_in_the_table() {
    let mut kinds = Last::default();
    let mut world = World::new(&mut kinds, every_tier());
    world.warm(&mut kinds, last);
    let log = world.next(&mut kinds, last);
    assert_eq!(indirect(&log, GEOMETRY).len(), 5);
    assert_eq!(kinds.0.plan().bake, BAKE);
}

#[test]
fn a_crowd_whose_bake_the_host_did_not_give_is_counted_and_never_drawn() {
    let mut kinds = Last::default();
    let mut world = World::new(&mut kinds, every_tier());
    let given = std::mem::take(&mut world.given);
    world.warm(&mut kinds, last);
    let log = world.next(&mut kinds, last);
    assert!(indirect(&log, GEOMETRY).is_empty() && indirect(&log, COLOUR).is_empty());
    assert!(computes(&log, CULL).is_empty());
    assert_eq!(kinds.1 .0.plan().left_out.bakes, 1);
    // given at last, it draws
    world.given = given;
    for _ in 0..crowds_frame_host::WARM {
        world.frame(&mut kinds, last);
    }
    assert_eq!(indirect(&world.next(&mut kinds, last), GEOMETRY).len(), 5);
    assert_eq!(kinds.1 .0.plan().left_out.bakes, 0);
    // taken back: the frame it goes in draws the core's copy, the next none
    world.given.clear();
    let log = world.next(&mut kinds, last);
    assert!(log.buffer_copies.is_empty(), "the buffer may be destroyed: nothing reads it");
    assert_eq!(indirect(&log, GEOMETRY).len(), 5);
    assert!(indirect(&world.next(&mut kinds, last), GEOMETRY).is_empty());
}

#[test]
fn an_archetype_past_the_rows_a_frame_draws_is_counted_and_the_others_draw() {
    assert_eq!(plan::ROWS_MOST, plan::ARCHETYPES_MOST as usize + 1, "row 0 is none");
    let mut kinds = Last::default();
    let mut agents = every_tier();
    for row in [plan::ROWS_MOST, 200] {
        let mut past = agent([0.0, -1.0, 2.0], 1);
        past.archetype = row as u16;
        agents.push(past);
    }
    let mut world = World::new(&mut kinds, agents);
    world.warm(&mut kinds, last);
    let log = world.next(&mut kinds, last);
    assert_eq!(kinds.0.plan().left_out, plan::LeftOut { agents: 2, ..Default::default() });
    assert_eq!(indirect(&log, GEOMETRY).len(), 5);
    let words = records(&mut world, &log);
    for (i, hidden) in [(0, 0), (3, 0), (4, CROWD_HIDDEN), (5, CROWD_HIDDEN)] {
        assert_eq!(record(&words, i)[CROWD_AGENT_ARCHETYPE] >> 16 & CROWD_HIDDEN, hidden, "agent {i}");
    }
    // said once, however many frames; and once more in the host's next World (V7)
    let agents = |world: &mut World| {
        let mut errors = gbuffer_host::errors(&mut world.scene.host.core.frame.results);
        errors.retain(|error| (error.code, error.text_id) == (Status::BadArgument as u16, 1));
        errors.iter().map(|error| error.arg).collect::<Vec<_>>()
    };
    assert_eq!(agents(&mut world), [2]);
    world.scene.host.core.frame.results.forget_said();
    world.frame(&mut kinds, last);
    world.frame(&mut kinds, last);
    assert_eq!(agents(&mut world), [2, 2]);
}

/// The frame's records, as uploaded.
fn records(world: &mut World, log: &render_null::DrawLog) -> Vec<u32> {
    let writes = world.scene.device.take_writes();
    written(&writes, world.bound(&computes(log, CULL)[0].dispatches[0].bind_groups, 0, 1))
}

fn record(words: &[u32], agent: usize) -> &[u32] {
    &words[words[CROWD_FRAME_AGENTS_AT] as usize + agent * CROWD_AGENT_WORDS..][..CROWD_AGENT_WORDS]
}

/// An agent's x now and before, and its phases now and before.
fn poses(words: &[u32], agent: usize) -> (f32, f32, u32, u32) {
    let r = record(words, agent);
    (
        f32::from_bits(r[CROWD_AGENT_POSITION]),
        f32::from_bits(r[CROWD_AGENT_BEFORE]),
        r[CROWD_AGENT_PHASES],
        r[CROWD_AGENT_PHASES_BEFORE],
    )
}

#[test]
fn an_agent_carries_what_it_showed_the_frame_before() {
    let mut kinds = BuiltIn::default();
    // near ones, and two of the far tier, whose poses change every second frame, one on each turn
    let mut world = World::new(&mut kinds, [1, 1, 2, 2].map(|tier| agent([0.0, -1.0, 2.0], tier)).to_vec());
    world.warm(&mut kinds, builtin);
    let step = |world: &mut World, kinds: &mut BuiltIn, to: u32, new: bool, origin: Option<f64>| {
        for (i, a) in world.agents.iter_mut().enumerate() {
            (a.at[0], a.phases) = (to as f32, to);
            a.flags = crowd_agent_flags::CASTS | if new && i == 1 { crowd_agent_flags::NEW } else { 0 };
        }
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        world.begin();
        if let Some(x) = origin {
            world.scene.host.core.frame.settings.render_origin[0] = x;
        }
        assert_eq!(world.end(kinds, builtin), Status::Ok);
        let log = world.scene.device.inner.take_log();
        records(world, &log)
    };
    step(&mut world, &mut kinds, 1, false, None);
    let two = step(&mut world, &mut kinds, 2, true, None);
    assert_eq!(poses(&two, 0), (2.0, 1.0, 2, 1));
    assert_eq!(poses(&two, 1), (2.0, 2.0, 2, 2), "a new one reads still");
    // the far tier: always at its place of now, one of the two with the pose of the frame before
    let held = usize::from(poses(&two, 2).2 == 2);
    let (holds, turns) = (2 + held, 3 - held);
    assert_eq!(poses(&two, holds), (2.0, 1.0, 1, 1));
    assert_eq!(poses(&two, turns).2, 2);
    let three = step(&mut world, &mut kinds, 3, false, None);
    assert_eq!(poses(&three, holds), (3.0, 2.0, 3, 1), "and they take turns");
    assert_eq!(poses(&three, turns), (3.0, 2.0, 2, 2));
    // the origin moves by 1,024 m: before is still in the space of the frame before, and a new agent's too
    let four = step(&mut world, &mut kinds, 4, true, Some(1024.0));
    assert_eq!(poses(&four, 0), (4.0, 3.0, 4, 3));
    assert_eq!(poses(&four, 1), (4.0, 1028.0, 4, 4));
}

/// Finding K14: a mesh's draw carries its material's `geometry_flags` in its instance's tags; a crowd's draws bind one
/// record for every agent, so the word is their bin's (the meshes' slots and the cards', each its own material).
#[test]
fn a_bin_carries_its_materials_geometry_flags() {
    use render_abi::{CrowdArchetype, Material};
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, every_tier());
    let ([receives, planar], log_rows) = ([1u8, 2], world.scene.host.capacities.log_rows);
    for (column, flags) in [(CrowdArchetype::material.index(), receives), (CrowdArchetype::impostor_material.index(), planar)] {
        let material = world.scene.host.material(material_surface::OPAQUE, 0);
        let row = gbuffer_host::common::row(material);
        let groups = gbuffer_host::common::all_groups();
        let (table, flag) = (Material::DESC.id, Material::geometry_flags.index());
        gbuffer_host::common::write(&mut world.scene.host.core, table, flag, row, flags, groups, log_rows);
        world.put(column, material);
    }
    world.warm(&mut kinds, builtin);
    let log = world.next(&mut kinds, builtin);
    let words = records(&mut world, &log);
    // every view's bins, which the agents follow
    let bins = &words[words[CROWD_FRAME_BINS_AT] as usize..words[CROWD_FRAME_AGENTS_AT] as usize];
    assert!(bins.len() >= 5 * CROWD_BIN_WORDS && bins.len().is_multiple_of(CROWD_BIN_WORDS));
    for bin in bins.chunks_exact(CROWD_BIN_WORDS) {
        let card = bin[CROWD_BIN_PART] & 7 == CROWD_SLOT_CARD;
        assert_eq!(bin[CROWD_BIN_FLAGS], u32::from(if card { planar } else { receives }), "{bin:?}");
    }
    // the draws read the words from the records the frame uploaded, and every module of them reads its bin's
    for label in [GEOMETRY, COLOUR] {
        for draw in indirect(&log, label) {
            let text = world.scene.device.module_text(draw.pipeline);
            // (the tier hands them as its instance's tags: `KindVertex.tags.x`, which the template carries)
            assert!(
                text.contains("kind.tags = vec4u(crowd_bin_flags((*in).kind_vertex_index), 0u, LIT_LAYERS_ALL"),
                "{label}"
            );
            assert!(text.contains("let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);"), "{label}");
        }
    }
}

/// Finding K15: a crowd whose material's normal map is in object space read it as a tangent-space one: the kind never
/// asked for the variant, whose varyings its vertex stage could not be composed with.
#[test]
fn a_crowds_object_space_normal_map_is_read_in_the_agents_space() {
    use render_abi::tables::{surface_flags, texture_format};
    use render_abi::CrowdArchetype;
    for (flags, frame) in [(0, "normal = perturb_normal("), (surface_flags::NORMAL_MAP_OBJECT_SPACE, "normal = object_space_normal(")] {
        let mut kinds = BuiltIn::default();
        let mut world = World::new(&mut kinds, every_tier());
        let context = &mut world.scene.host.core.gpu.context;
        let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
        assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), Status::Ok);
        let material = world.scene.host.material(material_surface::OPAQUE, 0);
        world.scene.host.material_texture(material, 1, map);
        world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | flags);
        world.put(CrowdArchetype::material.index(), material);
        world.put(CrowdArchetype::impostor_material.index(), material);
        world.warm(&mut kinds, builtin);
        let log = world.next(&mut kinds, builtin);
        for label in [GEOMETRY, COLOUR] {
            let draws = indirect(&log, label);
            assert_eq!(draws.len(), 5, "{label}");
            for draw in draws {
                assert!(world.scene.device.module_text(draw.pipeline).contains(frame), "{label}: {frame}");
            }
        }
        assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
    }
}

/// The review's K18 for crowds: the skinned tiers read a tangent-space normal map in the model's own frame (the
/// bake's tangents, turned with the joints), and in the derivatives' where a vertex has none; a vertex animation and
/// a card have none, and read it in the derivatives' frame as before. No tier binds a tangent stream.
#[test]
fn a_skinned_tier_reads_a_tangent_space_normal_map_in_the_models_own_frame() {
    use render_abi::tables::texture_format;
    use render_abi::CrowdArchetype;
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, every_tier());
    let context = &mut world.scene.host.core.gpu.context;
    let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
    assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), Status::Ok);
    let material = world.scene.host.material(material_surface::OPAQUE, 0);
    world.scene.host.material_texture(material, 1, map);
    world.put(CrowdArchetype::material.index(), material);
    world.put(CrowdArchetype::impostor_material.index(), material);
    world.warm(&mut kinds, builtin);
    let log = world.next(&mut kinds, builtin);
    for label in [GEOMETRY, COLOUR] {
        let draws = indirect(&log, label);
        assert_eq!(draws.len(), 5, "{label}");
        let mut own = 0;
        for draw in draws {
            let text = world.scene.device.module_text(draw.pipeline);
            assert!(text.contains("normal = perturb_normal(normal, normal_texel"), "{label}: the derivatives' frame");
            assert!(!text.contains("@location(4) tangent"), "{label}: a crowd binds no tangent stream");
            let skinned = text.contains("crowd_palettes");
            assert_eq!(text.contains("normal = perturb_normal_mesh(in.normal, in.tangent"), skinned, "{label}");
            assert_eq!(text.contains("out.tangent = world_tangent(instance.world, kind.tangent);"), skinned, "{label}");
            assert_eq!(text.contains("crowd_bake[corner.part + BAKE_PART_TANGENT]"), skinned, "{label}");
            own += usize::from(skinned);
        }
        assert_eq!(own, 3, "{label}: the three skinned slots");
    }
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn a_device_lost_and_restored_draws_the_crowd_the_same() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, every_tier());
    world.warm(&mut kinds, builtin);
    let before = indirect(&world.next(&mut kinds, builtin), GEOMETRY).len();
    world.scene.restore();
    world.give_bake(1);
    for _ in 0..crowds_frame_host::WARM {
        world.frame(&mut kinds, builtin);
    }
    let log = world.next(&mut kinds, builtin);
    let draws = indirect(&log, GEOMETRY);
    assert_eq!(draws.len(), before);
    for draw in draws {
        assert!(world.scene.device.inner.buffer(draw.indirect.unwrap().0).is_some());
    }
}
