//! What the crowds' kernels compute (task D8c′), by their twin (`crowds::twin`), over records written by hand and a
//! bake written by hand (`crowds_host`): the palettes, the cull's tests and bins, and the vertex each tier pulls.

mod crowds_host;

use crowds_host::{bake, bake_with_tangents, CORNERS, JOINTS, ROW, TINTS, TANGENT};
use render_core::crowds::layout::*;
use render_core::crowds::twin::{self, Tier};

const HEIGHT: f32 = 2.0;
const LOD1: f32 = 15.0;
const BLEND_HALF: u32 = 128;

/// An agent of the test's.
#[derive(Clone, Copy)]
struct Agent {
    at: [f32; 3],
    heading: f32,
    tier: u32,
    clips: u32,
    phases: u32,
    blend: u32,
    variant: u32,
    flags: u32,
    before: [f32; 3],
}

fn agent(at: [f32; 3], tier: u32) -> Agent {
    Agent {
        at,
        heading: 0.0,
        tier,
        clips: 0,
        phases: 0,
        blend: 0,
        variant: 0,
        flags: CROWD_AGENT_CASTS,
        before: at,
    }
}

/// The frame's records: one view, a bin a slot, each with room for every agent; every agent has a palette.
fn frame(agents: &[Agent], facing: [f32; 4]) -> Vec<u32> {
    let mut w = vec![0u32; CROWD_FRAME_WORDS];
    w[CROWD_FRAME_ARCHETYPES_AT] = w.len() as u32;
    w.extend([CROWD_NONE; CROWD_ARCHETYPE_WORDS]);
    w.extend([0, 1, 2, 3, 4]);
    w.extend([0.4f32, HEIGHT, LOD1, 60.0].map(f32::to_bits));
    w.push(1 | CROWD_ARCHETYPE_CASTS);
    w[CROWD_FRAME_VIEWS_AT] = w.len() as u32;
    w.extend(facing.map(f32::to_bits));
    w[CROWD_FRAME_BINS_AT] = w.len() as u32;
    for slot in 0..CROWD_SLOTS {
        let first = slot * agents.len() as u32;
        w.extend([first, 0, ROW << 3 | slot, CORNERS[slot as usize].div_ceil(CROWD_STEP), 0]);
    }
    w[CROWD_FRAME_AGENTS_AT] = w.len() as u32;
    for (i, a) in agents.iter().enumerate() {
        w.extend(a.at.map(f32::to_bits));
        w.push(a.heading.to_bits());
        w.extend(a.before.map(f32::to_bits));
        w.push(a.heading.to_bits());
        w.extend([a.clips, a.phases, a.blend | a.variant << 8 | a.tier << 16, ROW | a.flags << 16]);
        w.extend([0, 0, 0, i as u32]);
    }
    w[CROWD_FRAME_SKINNED_AT] = w.len() as u32;
    w.extend(0..agents.len() as u32);
    w[CROWD_FRAME_AGENTS] = agents.len() as u32;
    w[CROWD_FRAME_SKINNED] = agents.len() as u32;
    w[CROWD_FRAME_STRIDE] = JOINTS;
    w
}

/// A view from the origin with `planes`.
fn view(planes: &[[f32; 4]], flags: u32) -> Vec<u32> {
    let mut w = vec![0u32; CROWD_VIEW_WORDS];
    for (p, plane) in planes.iter().enumerate() {
        for k in 0..4 {
            w[CROWD_VIEW_PLANES + p * 4 + k] = plane[k].to_bits();
        }
    }
    w[CROWD_VIEW_PLANE_COUNT] = planes.len() as u32;
    w[CROWD_VIEW_FLAGS] = flags;
    w
}

#[test]
fn a_palette_is_the_clips_at_their_phases_blended_and_the_bind_pose_past_the_bake() {
    let bake = bake();
    let mut a = agent([0.0; 3], 1);
    a.clips = 1 << 16; // A 0, B 1
    a.phases = 0x4000; // a quarter of two frames: half way from frame 0 to frame 1
    a.blend = 255;
    let words = frame(&[a], [0.0; 4]);
    let palettes = twin::palettes(&words, &bake);
    assert_eq!(palettes.len(), (JOINTS * 2) as usize, "now and before");
    // all B: joint 0 at z 4, and none of A's half metre in x
    assert_eq!(palettes[0].map(|row| row[3]), [0.0, 0.0, 4.0]);
    // before: clip 0 at phase 0
    assert_eq!(palettes[2].map(|row| row[3]), [0.0, 0.0, 0.0]);
    assert_eq!(palettes[3].map(|row| row[3]), [0.0, 2.0, 0.0]);

    a.blend = 0;
    let palettes = twin::palettes(&frame(&[a], [0.0; 4]), &bake);
    assert_eq!(palettes[0].map(|row| row[3]), [0.5, 0.0, 0.0], "between the baked frames");
    a.blend = BLEND_HALF;
    let palettes = twin::palettes(&frame(&[a], [0.0; 4]), &bake);
    let share = BLEND_HALF as f32 / 255.0;
    assert!((palettes[0][2][3] - 4.0 * share).abs() < 1e-6);
    // the last quarter of a loop turns back to the first frame
    a.blend = 0;
    a.phases = 0xc000;
    let palettes = twin::palettes(&frame(&[a], [0.0; 4]), &bake);
    assert_eq!(palettes[0].map(|row| row[3]), [0.5, 0.0, 0.0]);

    // a clip the bake has not: the bind pose; as clip B: no blend
    a.clips = 9;
    let palettes = twin::palettes(&frame(&[a], [0.0; 4]), &bake);
    assert_eq!(palettes[1], [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]]);
    a.clips = 9 << 16;
    a.blend = 255;
    let palettes = twin::palettes(&frame(&[a], [0.0; 4]), &bake);
    assert_eq!(palettes[0].map(|row| row[3]), [0.5, 0.0, 0.0]);
}

/// The slot each agent was put in, by the bins of the culled list.
fn slots(view: &[u32], words: &[u32], agents: u32) -> Vec<Option<u32>> {
    let mut list = vec![CROWD_NONE; (agents * CROWD_SLOTS) as usize];
    let mut args = vec![0; CROWD_SLOTS as usize * CROWD_ARGS_WORDS];
    twin::cull(view, words, &mut list, &mut args);
    let mut out = vec![None; agents as usize];
    for slot in 0..CROWD_SLOTS {
        let chunks = CORNERS[slot as usize].div_ceil(CROWD_STEP);
        let count = args[slot as usize * CROWD_ARGS_WORDS + 1];
        assert_eq!(count % chunks, 0, "whole agents");
        for k in 0..count / chunks {
            let row = list[(slot * agents + k) as usize];
            assert_eq!(out[row as usize].replace(slot), None, "an agent draws once a view");
        }
    }
    out
}

#[test]
fn an_agent_draws_by_its_tier_and_its_distance() {
    let mut hidden = agent([0.0, 0.0, 2.0], 1);
    hidden.flags |= CROWD_HIDDEN;
    let agents = [
        agent([0.0, 0.0, 2.0], 0), // promoted: a drawable of its own shows it
        agent([0.0, 0.0, 2.0], 1),
        agent([0.0, 0.0, LOD1 + 1.0], 1),
        agent([0.0, 0.0, 2.0], 2),
        agent([0.0, 0.0, 2.0], 3),
        agent([0.0, 0.0, 2.0], 4),
        agent([0.0, 0.0, 61.0], 4), // past the draw distance
        hidden,
        agent([0.0, 0.0, 2.0], 5), // no such tier
    ];
    let words = frame(&agents, [0.0; 4]);
    let got = slots(&view(&[], 0), &words, agents.len() as u32);
    assert_eq!(got, [None, Some(0), Some(1), Some(2), Some(3), Some(4), None, None, None]);
}

#[test]
fn the_culls_tests_are_the_planes_the_casters_and_the_layers_rules() {
    let mut mute = agent([0.0, 0.0, 5.0], 2);
    mute.flags = 0;
    // x at least 0: the box reaches 1 m either side of the agent
    let plane = [[1.0, 0.0, 0.0, 0.0]];
    let agents = [agent([-0.9, 0.0, 5.0], 2), agent([-1.1, 0.0, 5.0], 2), mute];
    let words = frame(&agents, [0.0; 4]);
    assert_eq!(slots(&view(&plane, 0), &words, 3), [Some(2), None, Some(2)]);
    assert_eq!(slots(&view(&plane, CROWD_CASTERS), &words, 3), [Some(2), None, None]);

    // half diagonal² is 3; a layer's rule is one number for the layer (R113a), a plain map's is by the eye
    let sized = |flags: u32, threshold: f32, near: f32| {
        let mut w = view(&[], CROWD_CASTERS | flags);
        w[CROWD_VIEW_SIZE + 3] = threshold.to_bits();
        w[CROWD_VIEW_NEAR] = near.to_bits();
        w
    };
    let agents = [agent([0.0, 0.0, 5.0], 2), agent([0.0, 0.0, 50.0], 2)];
    let words = frame(&agents, [0.0; 4]);
    assert_eq!(slots(&sized(CROWD_RULE_LAYER, 0.1, 17.0), &words, 2), [Some(2); 2]);
    assert_eq!(slots(&sized(CROWD_RULE_LAYER, 0.1, 18.0), &words, 2), [None; 2]);
    assert_eq!(slots(&sized(CROWD_RULE_EYE, 0.1, 0.0), &words, 2), [Some(2), None]);
}

/// The vertices of agent 0's draw in `slot`, corner by corner.
fn pulled(tier: Tier, words: &[u32], bake: &[u32], slot: u32) -> Vec<Option<twin::Pulled>> {
    let agents = words[CROWD_FRAME_AGENTS];
    let mut list = vec![0; (agents * CROWD_SLOTS) as usize];
    list[(slot * agents) as usize] = 0;
    let palettes = twin::palettes(words, bake);
    let chunks = CORNERS[slot as usize].div_ceil(CROWD_STEP);
    (0..chunks)
        .flat_map(|instance| (0..CROWD_STEP).map(move |vertex| (instance, vertex)))
        .map(|(instance, vertex)| {
            twin::pull(tier, words, bake, &list, &palettes, slot * CROWD_STEP + vertex, instance)
        })
        .collect()
}

#[test]
fn a_skinned_agents_vertices_follow_its_palette_its_heading_and_its_tint() {
    let bake = bake();
    let mut a = agent([10.0, 0.0, 0.0], 1);
    a.heading = core::f32::consts::FRAC_PI_2;
    a.phases = 0x4000;
    a.variant = 1;
    a.before = [9.0, 0.0, 0.0];
    let words = frame(&[a], [0.0; 4]);
    let got = pulled(Tier::Skinned, &words, &bake, 0);
    let drawn = got.iter().flatten().count() as u32;
    assert_eq!(drawn, CORNERS[0], "two instances draw the part's corners, no more");
    let near = |got: [f32; 3], want: [f32; 3]| {
        assert!(got.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-5), "{got:?} is not {want:?}");
    };
    // a quarter turn takes +X to -Z: vertex 0 by joint 0 (x 0.5), vertex 1 (at x 1) by joint 1 (y 2)
    near(got[0].unwrap().world, [10.0, 0.0, -0.5]);
    near(got[1].unwrap().world, [10.0, 2.0, -1.0]);
    near(got[2].unwrap().world, [10.0, 1.0, -2.25]);
    near(got[0].unwrap().normal, [1.0, 0.0, 0.0]);
    // the frame before: its own place and pose (clip 0's first frame)
    near(got[0].unwrap().previous, [9.0, 0.0, 0.0]);
    // the second variant's tints, vertex 2 in the second slot
    assert_eq!(got[0].unwrap().colour, TINTS[2]);
    assert_eq!(got[2].unwrap().colour, TINTS[3]);
    assert_eq!(got[2].unwrap().uv, [0.5, 0.5]);
}

/// The review's K18 for crowds: a skinned agent's tangent is the model's (`BAKE_PART_TANGENT`), turned with its joints
/// and its heading, its sign kept; a part without the stream, a vertex animation and a card hand none (all 0), and
/// everything else a vertex has is what it is without the stream.
#[test]
fn a_skinned_agents_tangent_is_the_models_turned_with_it_and_the_other_tiers_have_none() {
    let (plain, with) = (bake(), bake_with_tangents());
    let mut a = agent([10.0, 0.0, 0.0], 1);
    a.heading = core::f32::consts::FRAC_PI_2;
    a.phases = 0x4000;
    let words = frame(&[a], [0.0; 4]);
    let got = pulled(Tier::Skinned, &words, &with, 0);
    assert_eq!(got.iter().flatten().count() as u32, CORNERS[0]);
    for (corner, vertex) in got.iter().flatten().enumerate() {
        // a quarter turn takes +X to -Z; the joints of the bake only move
        let [x, y, z, w] = vertex.tangent;
        assert!(x.abs() < 1e-6 && y == 0.0 && (z + 1.0).abs() < 1e-6, "corner {corner}: {:?}", vertex.tangent);
        assert_eq!(w, TANGENT[3], "corner {corner}: the bitangent's sign");
    }
    // the stream changes nothing else of a vertex
    let without = pulled(Tier::Skinned, &words, &plain, 0);
    for (a, b) in got.iter().flatten().zip(without.iter().flatten()) {
        assert_eq!(b.tangent, [0.0; 4]);
        assert_eq!(twin::Pulled { tangent: [0.0; 4], ..*a }, *b);
    }
    for (tier, of, slot) in [(Tier::Animated, 3, 3), (Tier::Card, 4, 4)] {
        let got = pulled(tier, &frame(&[agent([0.0, 0.0, 7.0], of)], [0.0, 1.0, 0.0, 1.0]), &with, slot);
        assert!(got.iter().flatten().count() > 0, "{tier:?}");
        assert!(got.iter().flatten().all(|vertex| vertex.tangent == [0.0; 4]), "{tier:?}");
    }
}

#[test]
fn a_vertex_animated_agents_vertices_are_the_bakes_between_its_frames() {
    let bake = bake();
    let mut a = agent([0.0, 0.0, 7.0], 3);
    a.phases = 0x4000;
    let got = pulled(Tier::Animated, &frame(&[a], [0.0; 4]), &bake, 3);
    assert_eq!(got.iter().flatten().count(), 3);
    assert_eq!(got[2].unwrap().world, [2.0, 0.5, 7.0]);
    assert_eq!(got[2].unwrap().previous, [2.0, 0.0, 7.0]);
    assert_eq!(got[2].unwrap().normal, [0.0, 1.0, 0.0]);
    // a clip with no vertex animation: the bind pose
    a.clips = 1;
    let got = pulled(Tier::Animated, &frame(&[a], [0.0; 4]), &bake, 3);
    assert_eq!(got[2].unwrap().world, [2.0, 0.0, 7.0]);
}

/// Read at the posed vertex, a limb's dither would crawl over it as it moves (FX24, K30).
#[test]
fn a_vertexs_hashed_cutout_is_read_at_one_place_whatever_the_agents_pose() {
    let bake = bake();
    for (tier, of, slot) in [(Tier::Skinned, 1, 0), (Tier::Animated, 3, 3), (Tier::Card, 4, 4)] {
        let posed = |phases: u32, heading: f32| {
            let mut a = agent([10.0, 0.0, 0.0], of);
            (a.phases, a.heading) = (phases, heading);
            pulled(tier, &frame(&[a], [0.0; 4]), &bake, slot)
        };
        let (one, other) = (posed(0, 0.0), posed(0x4000, 1.0));
        let drawn = |got: &[Option<twin::Pulled>]| got.iter().flatten().copied().collect::<Vec<_>>();
        let (one, other) = (drawn(&one), drawn(&other));
        assert!(tier == Tier::Card || one.iter().zip(&other).any(|(a, b)| a.world != b.world), "{tier:?}: two poses");
        for (corner, (a, b)) in one.iter().zip(&other).enumerate() {
            assert_eq!(a.hashed, b.hashed, "{tier:?}, corner {corner}");
        }
        assert!(one.iter().any(|a| a.hashed != one[0].hashed), "{tier:?}: a place a vertex");
    }
}

#[test]
fn a_card_turns_to_what_the_view_looks_from_and_shows_the_direction_it_is_seen_from() {
    let bake = bake();
    let mut a = agent([0.0, 0.0, 10.0], 4);
    // seen from the origin: the card's face is toward -Z, so its right corner is at -X
    let got = pulled(Tier::Card, &frame(&[a], [0.0, 1.0, 0.0, 1.0]), &bake, 4);
    let near = |got: [f32; 3], want: [f32; 3]| {
        assert!(got.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-5), "{got:?} is not {want:?}");
    };
    near(got[0].unwrap().world, [0.5, 0.0, 10.0]);
    near(got[5].unwrap().world, [-0.5, 2.0, 10.0]);
    assert_eq!(got.iter().flatten().count(), 6);
    // seen from behind (heading +Z, the eye at -Z): direction 2 of 4, frame 0: tile 4 of a 4 by 2 atlas
    assert_eq!(got[0].unwrap().uv, [0.0, 1.0]);
    assert_eq!(got[5].unwrap().uv, [0.25, 0.5]);
    // turned to face the eye: direction 0; the second half of the clip: frame 1
    a.heading = core::f32::consts::PI;
    a.phases = 0x8000;
    let got = pulled(Tier::Card, &frame(&[a], [0.0, 1.0, 0.0, 1.0]), &bake, 4);
    assert_eq!(got[0].unwrap().uv, [0.25, 0.5]);
    // toward a direction (a sun's) wherever it stands: to +X, the right corner is at -Z
    let got = pulled(Tier::Card, &frame(&[a], [1.0, 1.0, 0.0, 0.0]), &bake, 4);
    near(got[1].unwrap().world, [0.0, 0.0, 9.5]);
}
