//! The crowds' shadows (task D8c′; rulings R107 items 3 and 4, R113, R113a), on the null device through the engine's
//! table of kinds, in a scene whose drawables all stand still: what draws a shadow map again is the crowd alone.
//!
//! - A casting crowd is a mover: a cascade and a point face draw it over the kept still casters, which are not drawn
//!   again; every tier casts.
//! - One that casts nothing leaves every map kept.
//! - One that leaves a light's reach, stops casting, hides or loses its archetype leaves no shadow from the next
//!   frame on: the map is drawn once more without it, then kept.

mod crowds_frame_host;
mod crowds_host;
mod gbuffer_host;
mod kinds_host;

use crowds_frame_host::{agent, computes, indirect, written, Agent, World, WARM};
use gbuffer_host::common;
use kinds_host::{CASCADE, POINT, SPOT};
use render_abi::tables::{crowd_agent_flags, crowd_archetype_flags, shadow_quality};
use render_abi::{CascadeView, Light};
use render_core::crowds::layout::*;
use render_core::crowds::{plan, twin};
use render_core::passes::kinds::{BuiltIn, Registry};
use render_core::{frame, Status};
use render_device::TextureId;
use render_null::DrawLog;

const CULL: &str = "crowdShadowCull/kernel/agents";
/// Under both local lights and in the first cascade.
const IN: [f32; 3] = [1.0, -0.4, 0.5];
/// Past the spot light's range (30 m) and the point light's (20 m).
const OUT: [f32; 3] = [60.0, 0.0, 0.0];

fn builtin(kinds: &mut BuiltIn) -> &mut Registry {
    &mut kinds.0
}

fn start(agents: Vec<Agent>) -> (World, BuiltIn) {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, agents);
    world.warm(&mut kinds, builtin);
    (world, kinds)
}

/// How often the map of `label` was drawn into, and the direct draws (the drawables') in it.
fn drawn(log: &DrawLog, label: &str) -> (usize, usize) {
    let passes: Vec<_> = log.passes.iter().filter(|pass| pass.label == label).collect();
    let direct = passes.iter().flat_map(|pass| &pass.draws).filter(|draw| draw.indirect.is_none()).count();
    (passes.len(), direct)
}

/// The agents the frame's crowd draws in the passes of `label` show, by the twin's cull of its shadow views.
fn shown(world: &mut World, log: &DrawLog, label: &str) -> u32 {
    let writes = world.scene.device.take_writes();
    let Some(pass) = computes(log, CULL).first().copied() else {
        // its pipeline is not ready yet: the draws' arguments are the ones the frame uploaded, no instance
        return 0;
    };
    let groups = &pass.dispatches[0].bind_groups;
    let views = written(&writes, world.bound(groups, 0, 0));
    let words = written(&writes, world.bound(groups, 0, 1));
    let mut args = written(&writes, world.bound(groups, 0, 3));
    let mut list = vec![CROWD_NONE; 1 << 14];
    for view in 0..pass.dispatches.len() {
        let at = view * CROWD_VIEW_STRIDE as usize / 4;
        twin::cull(&views[at..at + CROWD_VIEW_WORDS], &words, &mut list, &mut args);
    }
    indirect(log, label)
        .iter()
        .map(|draw| {
            let at = draw.indirect.unwrap().1 as usize / 4;
            let bin = words[CROWD_FRAME_BINS_AT] + args[at + 2] / CROWD_STEP * CROWD_BIN_WORDS as u32;
            args[at + 1] / words[bin as usize + CROWD_BIN_CHUNKS]
        })
        .sum()
}

#[test]
fn a_casting_crowd_is_drawn_over_the_kept_still_casters_every_frame() {
    // without a crowd every map is kept
    let (mut world, mut kinds) = start(Vec::new());
    let log = world.next(&mut kinds, builtin);
    for label in [CASCADE, SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: a still scene keeps its maps");
    }
    for tier in 1..=4 {
        let (mut world, mut kinds) = start(vec![agent(IN, tier)]);
        for _ in 0..2 {
            let log = world.next(&mut kinds, builtin);
            for label in [CASCADE, POINT] {
                let (passes, direct) = drawn(&log, label);
                assert_ne!(passes, 0, "{label}, tier {tier}: the movers' pass");
                assert_eq!(direct, 0, "{label}, tier {tier}: the still casters are not drawn again");
            }
            // a spot light's map keeps no still casters apart: it is drawn whole
            assert_ne!(drawn(&log, SPOT).1, 0);
            // one cull dispatch a shadow row in one pass (R112)
            assert_eq!(computes(&log, CULL).len(), 1);
            assert_ne!(shown(&mut world, &log, SPOT), 0, "tier {tier} casts");
            // a caster's corners are the one zero vertex too (finding K26)
            for label in [CASCADE, SPOT, POINT] {
                for draw in indirect(&log, label) {
                    let strides = &world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides;
                    assert_eq!(strides[0], 0, "{label}, tier {tier}");
                }
            }
        }
        let log = world.next(&mut kinds, builtin);
        assert_ne!(shown(&mut world, &log, CASCADE), 0, "tier {tier} casts");
        let log = world.next(&mut kinds, builtin);
        assert_ne!(shown(&mut world, &log, POINT), 0, "tier {tier} casts");
    }
}

#[test]
fn a_crowd_that_casts_nothing_leaves_every_map_kept() {
    let mut mute = agent(IN, 2);
    mute.flags = 0;
    let mut hidden = agent(IN, 2);
    hidden.flags |= crowd_agent_flags::HIDDEN;
    let promoted = agent(IN, 0);
    // an archetype past the rows a frame draws: refused and counted, and not told to the shadow plan
    let mut past = agent(IN, 2);
    past.archetype = plan::ROWS_MOST as u16;
    let (mut world, mut kinds) = start(vec![mute, hidden, promoted, past]);
    let log = world.next(&mut kinds, builtin);
    for label in [CASCADE, SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}");
    }
    // and one whose archetype does not cast
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    world.begin();
    world.archetype(crowd_archetype_flags::LIVE);
    assert_eq!(world.end(&mut kinds, builtin), Status::Ok);
    world.frame(&mut kinds, builtin);
    let log = world.next(&mut kinds, builtin);
    for label in [CASCADE, SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}");
    }
    assert_eq!(indirect(&log, kinds_host::GEOMETRY).len(), 1, "it is still drawn");
}

#[test]
fn a_crowd_outside_a_local_lights_reach_leaves_its_map_kept() {
    let (mut world, mut kinds) = start(vec![agent(OUT, 2)]);
    let log = world.next(&mut kinds, builtin);
    assert_eq!(drawn(&log, SPOT), (0, 0));
    assert_eq!(drawn(&log, POINT), (0, 0));
}

/// The shadow maps' layers the frame copied into: the ones it made again from their still casters (nothing is saved in
/// these scenes once they are warm).
fn restored(log: &DrawLog) -> Vec<(TextureId, u32)> {
    log.copies.iter().map(|record| (record.copy.destination, record.copy.destination_layer)).collect()
}

/// What a crowd does that must clear its shadow, in the frame begun.
type Change = fn(&mut World);

#[test]
fn a_crowd_that_goes_leaves_no_shadow_from_the_next_frame_on() {
    let changes: [(&str, Change); 4] = [
        ("walks out", |world| world.agents[0].at = OUT),
        ("stops casting", |world| world.agents[0].flags = 0),
        ("hides", |world| world.agents[0].flags |= crowd_agent_flags::HIDDEN),
        ("is gone", |world| world.agents.clear()),
    ];
    for (what, change) in changes {
        let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
        let log = world.next(&mut kinds, builtin);
        assert_ne!(shown(&mut world, &log, SPOT), 0, "{what}: it stands in the light");
        let before = restored(&log);
        change(&mut world);
        let log = world.next(&mut kinds, builtin);
        assert_ne!(drawn(&log, SPOT).0, 0, "{what}: the map is drawn once more");
        // the cascades and the point faces keep their still casters apart: each layer the crowd was drawn over is
        // copied from them once more, without it
        let cleared = restored(&log);
        assert!(!before.is_empty() && before.iter().all(|layer| cleared.contains(layer)), "{what}");
        assert_eq!(shown(&mut world, &log, SPOT), 0, "{what}: without it");
        let log = world.next(&mut kinds, builtin);
        // (60 m off, it still casts into a cascade)
        let kept: &[&str] = if what == "walks out" { &[SPOT, POINT] } else { &[SPOT, POINT, CASCADE] };
        for label in kept {
            assert_eq!(drawn(&log, label), (0, 0), "{what}: {label} is kept from then on");
        }
        if what != "walks out" {
            assert!(restored(&log).is_empty(), "{what}");
        }
    }
    // its archetype freed
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    world.begin();
    world.archetype(0);
    world.scene.device.inner.take_log();
    world.scene.device.take_writes();
    assert_eq!(world.end(&mut kinds, builtin), Status::Ok);
    let log = world.scene.device.inner.take_log();
    assert_ne!(drawn(&log, SPOT).0, 0);
    assert_eq!(shown(&mut world, &log, SPOT), 0);
    let log = world.next(&mut kinds, builtin);
    for label in [SPOT, POINT, CASCADE] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: a dead archetype's agents leave it kept");
    }
}

#[test]
fn a_crowd_that_went_over_a_refused_frame_leaves_no_shadow() {
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    // a frame the core refuses: the host's number moves on, no stage runs
    let core = &mut world.scene.host.core;
    let mut settings = core.frame.settings;
    settings.frame += 1;
    settings.view_count = 99;
    assert_ne!(frame::frame_begin(core, &world.scene.host.capacities, &settings), Status::Ok);
    frame::plan(core);
    world.agents[0].at = OUT;
    world.skipped = 1;
    let log = world.next(&mut kinds, builtin);
    assert_ne!(drawn(&log, SPOT).0, 0, "the map is drawn once more");
    assert_eq!(shown(&mut world, &log, SPOT), 0);
}

#[test]
fn no_shadow_is_left_after_the_shadows_go_off_and_on_or_the_device_is_lost() {
    // off for a frame, in which the crowd leaves
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    world.agents[0].at = OUT;
    world.begin();
    world.scene.host.core.frame.settings.shadow_quality = shadow_quality::OFF;
    assert_eq!(world.end(&mut kinds, builtin), Status::Ok);
    let log = world.next(&mut kinds, builtin);
    assert_ne!(drawn(&log, SPOT).0, 0, "every map is drawn again");
    assert_eq!(shown(&mut world, &log, SPOT), 0);
    let log = world.next(&mut kinds, builtin);
    assert_eq!(drawn(&log, SPOT), (0, 0), "and no stale box is told after");

    // the device lost while the crowd leaves
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    world.scene.restore();
    world.scene.commit_meshes();
    world.give_bake(1);
    world.agents[0].at = OUT;
    for _ in 0..WARM {
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        world.frame(&mut kinds, builtin);
        let log = world.scene.device.inner.take_log();
        assert_eq!(shown(&mut world, &log, SPOT), 0);
    }
    let log = world.next(&mut kinds, builtin);
    assert_eq!(drawn(&log, SPOT), (0, 0));
}

/// Where the crowd stands in the tests below: above every still caster (their tops are at 0.5 m), inside the first
/// cascade's ball.
const ABOVE: [f32; 3] = [0.0, 5.0, -4.0];
/// Its agents' height (`crowds_frame_host`'s archetype).
const TALL: f32 = 1.8;
/// The still ground's top (`kinds_host`'s floor).
const GROUND: f32 = -1.0;

/// [`start`] under a sun straight down.
fn start_at_noon(agents: Vec<Agent>) -> (World, BuiltIn) {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, agents);
    let core = &mut world.scene.host.core;
    let log_rows = world.scene.host.capacities.log_rows;
    // the scene's sun is its first light
    common::write(core, Light::DESC.id, Light::direction.index(), 1, [0.0f32, -1.0, 0.0, 0.0], 1, log_rows);
    world.warm(&mut kinds, builtin);
    (world, kinds)
}

/// The first cascade's transform as the frame planned it.
fn first_cascade(world: &mut World) -> [f32; 16] {
    common::read(&mut world.scene.host.core, CascadeView::DESC.id, CascadeView::view_projection.index(), 0)
}

/// The depth of height `y` over [`ABOVE`]'s place in the map `m` (0 its near plane, 1 its far).
fn depth(m: &[f32; 16], y: f32) -> f32 {
    ABOVE[0] * m[2] + y * m[6] + ABOVE[2] * m[10] + m[14]
}

/// Task FX4 (finding S6): the crowd is inside the cascade's depth range, nearer the sun than the ground under it by
/// more than the shadow bias, so it shadows the ground, itself and what stands between.
fn shadows_the_ground(world: &mut World, what: &str) {
    let m = first_cascade(world);
    let (top, feet, ground) = (depth(&m, ABOVE[1] + TALL), depth(&m, ABOVE[1]), depth(&m, GROUND));
    assert!(top >= 0.0, "{what}: the crowd's top is before the near plane: {top}");
    assert!(feet > top && ground > feet + 0.05 && ground <= 1.0, "{what}: {top}, {feet}, {ground}");
}

#[test]
fn a_crowd_above_every_still_caster_is_inside_the_cascades_depth_range() {
    let (mut world, _) = start_at_noon(vec![agent(ABOVE, 2)]);
    shadows_the_ground(&mut world, "there from the start");
}

#[test]
fn a_kept_cascade_follows_a_crowd_that_appears_or_rises_above_it_on_that_frame() {
    // what the first cascade is with the crowd there from the start: one scene, one map (R113)
    let (mut fresh, _) = start_at_noon(vec![agent(ABOVE, 2)]);
    let fresh = first_cascade(&mut fresh);
    let low = [ABOVE[0], GROUND, ABOVE[2]];
    for (what, before) in [("appears", Vec::new()), ("rises", vec![agent(low, 2)])] {
        let (mut world, mut kinds) = start_at_noon(before);
        let kept = first_cascade(&mut world);
        world.next(&mut kinds, builtin);
        assert_eq!(first_cascade(&mut world), kept, "{what}: kept");
        assert!(depth(&kept, ABOVE[1] + TALL) < 0.0, "{what}: the kept range ends below");

        world.agents = vec![agent(ABOVE, 2)];
        let log = world.next(&mut kinds, builtin);
        shadows_the_ground(&mut world, what);
        assert_eq!(first_cascade(&mut world), fresh, "{what}");
        assert_ne!(drawn(&log, CASCADE).1, 0, "{what}: the still ground is drawn into the new range");
        // and kept there: the crowd is drawn over the still casters, which are not drawn again
        for _ in 0..4 {
            world.next(&mut kinds, builtin);
        }
        let log = world.next(&mut kinds, builtin);
        assert_eq!(first_cascade(&mut world), fresh, "{what}: kept");
        assert_eq!(drawn(&log, CASCADE).1, 0, "{what}: kept");
        assert_ne!(drawn(&log, CASCADE).0, 0, "{what}: the crowd is drawn");
    }
}

#[test]
fn a_shadow_views_block_has_its_layers_rule_and_the_boxs_planes() {
    let (mut world, mut kinds) = start(vec![agent(IN, 2)]);
    let log = world.next(&mut kinds, builtin);
    let writes = world.scene.device.take_writes();
    let pass = computes(&log, CULL)[0];
    let views = written(&writes, world.bound(&pass.dispatches[0].bind_groups, 0, 0));
    let mut rules = [0; 2];
    for view in 0..pass.dispatches.len() {
        let block = &views[view * CROWD_VIEW_STRIDE as usize / 4..];
        let flags = block[CROWD_VIEW_FLAGS];
        assert_ne!(flags & CROWD_CASTERS, 0);
        assert_eq!(flags & CROWD_RULE_EYE, 0, "no plain map in this scene");
        rules[usize::from(flags & CROWD_RULE_LAYER != 0)] += 1;
        assert!(block[CROWD_VIEW_PLANE_COUNT] <= CROWD_PLANES);
        if flags & CROWD_RULE_LAYER != 0 {
            assert!(f32::from_bits(block[CROWD_VIEW_NEAR]) > 0.0, "the layer's near split");
        }
    }
    assert_ne!(rules[0], 0, "the local maps have no size rule");
}
