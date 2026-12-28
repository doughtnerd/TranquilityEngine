//! A caster feed for any kind (CM3 seam S0i; `casters::sources`' contract): casters no drawable row holds are told
//! to the core frame's shadow plan by a source, and the crowds are the first. Here a second source, a type of this
//! test's handed to the frame beside the engine's (`frame::plan_with`), shows the seam whole: its changes reach the
//! plan's feed (a kept map is drawn again in the frame the source tells a change in it, and only then), its boxes
//! reach the casters' box (the cascades' depth range grows to hold a box above every drawable), and the feed is sized
//! for what it says it tells (`frame::frame_begin_with`: past that the plan draws every layer again).
//!
//! The crowds' own behaviour through the same seam is `crowds_shadows.rs`' and `render-plan`'s `shadow_plan.rs`'.

mod gbuffer_host;
mod kinds_host;

use gbuffer_host::common;
use kinds_host::{Scene, CASCADE, POINT, SPOT};
use render_abi::{Capacities, CascadeView, FrameSettings, Light};
use render_core::casters::sources::{CasterSource, Sources};
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::scene::SceneOut;
use render_core::{frame, Status};
use render_null::DrawLog;
use render_plan::shadows::CasterFeed;

/// The test's source: the boxes it holds casters in, and what it tells the feed in the next frame.
#[derive(Default)]
struct Told {
    boxes: Vec<[f32; 6]>,
    changed: Vec<[f32; 6]>,
    /// What it says it tells a frame at most.
    room: usize,
    /// The ticks it was fed at.
    ticks: Vec<u32>,
}

impl CasterSource for Told {
    fn reserve(&self, _capacities: &Capacities) -> usize {
        self.room
    }

    fn feed(&mut self, tick: u32, _scene: SceneOut, _settings: &FrameSettings, feed: &mut CasterFeed) {
        self.ticks.push(tick);
        for &b in &self.changed {
            feed.changed(b);
            feed.local_changed(b);
            feed.touched(b);
        }
    }

    fn boxes(&self) -> impl Iterator<Item = &[f32; 6]> {
        self.boxes.iter()
    }
}

/// A table of the caller's with the one source.
type Table = (Told, ());

/// The scene of `kinds_host` (a cascaded sun, a spot light and a point light over a floor and a cube that cast),
/// drawn until every map is kept; its frames from here on are [`next`]'s.
fn start() -> (Scene, BuiltIn, Table) {
    let mut kinds = BuiltIn::default();
    let mut scene = Scene::new();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let mut table = Table::default();
    for _ in 0..24 {
        next(&mut scene, &mut kinds, &mut table);
    }
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [CASCADE, SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: a still scene keeps its maps");
    }
    (scene, kinds, table)
}

/// One frame planned with the test's table beside the engine's sources; what the device recorded in it.
fn next<X: Sources>(scene: &mut Scene, kinds: &mut BuiltIn, sources: &mut X) -> DrawLog {
    scene.device.inner.take_log();
    scene.begin();
    frame::plan_with(&mut scene.host.core, sources);
    assert_eq!(scene.execute(kinds), Status::Ok, "{:?}", scene.host.core.graph.error());
    scene.device.inner.take_log()
}

/// How often the map of `label` was drawn into, and the draws in it.
fn drawn(log: &DrawLog, label: &str) -> (usize, usize) {
    let passes: Vec<_> = log.passes.iter().filter(|pass| pass.label == label).collect();
    (passes.len(), passes.iter().map(|pass| pass.draws.len()).sum())
}

/// The first cascade's transform as the frame planned it.
fn first_cascade(scene: &mut Scene) -> [f32; 16] {
    common::read(&mut scene.host.core, CascadeView::DESC.id, CascadeView::view_projection.index(), 0)
}

/// The depth of `at` in the map `m` (0 its near plane, 1 its far).
fn depth(m: &[f32; 16], at: [f32; 3]) -> f32 {
    at[0] * m[2] + at[1] * m[6] + at[2] * m[10] + m[14]
}

/// Around the cube under the point light, inside the spot's cone and the first cascade.
const AT_THE_CUBE: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];

#[test]
fn a_second_sources_changes_reach_the_planners_feed_in_the_frame_it_tells_them() {
    let (mut scene, mut kinds, mut table) = start();
    // fed once a frame, at the stage's frame count
    let ticks = table.0.ticks.clone();
    assert!(ticks.len() >= 25 && ticks.windows(2).all(|pair| pair[1] == pair[0] + 1), "{ticks:?}");

    // a change where every map looks: the cascade's still casters, the spot's map and the point's faces are drawn
    // again in that frame
    table.0.changed = vec![AT_THE_CUBE];
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [CASCADE, SPOT, POINT] {
        assert_ne!(drawn(&log, label).1, 0, "{label}: drawn again where the source told a change");
    }
    // and kept again from the frame it tells nothing
    table.0.changed.clear();
    next(&mut scene, &mut kinds, &mut table);
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [CASCADE, SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: kept");
    }

    // a change no map reaches leaves every map kept
    table.0.changed = vec![[9000.0, 0.0, 9000.0, 9001.0, 1.0, 9001.0]];
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: out of its reach");
    }
}

#[test]
fn a_second_sources_boxes_reach_the_casters_box_and_the_cascades_depth_range_holds_them() {
    let (mut scene, mut kinds, mut table) = start();
    // the sun straight down (the scene's first light), and the maps kept again under it
    let log_rows = scene.host.capacities.log_rows;
    let down = [0.0f32, -1.0, 0.0, 0.0];
    common::write(&mut scene.host.core, Light::DESC.id, Light::direction.index(), 1, down, 1, log_rows);
    for _ in 0..24 {
        next(&mut scene, &mut kinds, &mut table);
    }
    let kept = first_cascade(&mut scene);
    // above every drawable (their tops are at 0.5 m), inside the first cascade's ball: before the kept range's near
    // plane
    let above = [0.0, 6.8, -4.0];
    assert!(depth(&kept, above) < 0.0, "the kept range ends below: {}", depth(&kept, above));

    // a caster that comes there is told as a change (the source's `feed`): alone, that draws the cascade again in
    // the range it had, since no box says the casters reach higher
    let high = [-0.3, 5.0, -4.3, 0.3, 6.8, -3.7];
    table.0.changed = vec![high];
    next(&mut scene, &mut kinds, &mut table);
    assert_eq!(first_cascade(&mut scene), kept, "told, and in no box");

    // with the source's box the range holds it, from that frame
    table.0.boxes = vec![high];
    let log = next(&mut scene, &mut kinds, &mut table);
    let grown = first_cascade(&mut scene);
    assert_ne!(grown, kept);
    let top = depth(&grown, above);
    assert!((0.0..=1.0).contains(&top), "the source's box is inside the range: {top}");
    assert_ne!(drawn(&log, CASCADE).1, 0, "the still casters are drawn into the new range");

    // and kept there while the source holds the box and tells nothing
    table.0.changed.clear();
    next(&mut scene, &mut kinds, &mut table);
    let log = next(&mut scene, &mut kinds, &mut table);
    assert_eq!(first_cascade(&mut scene), grown);
    assert_eq!(drawn(&log, CASCADE), (0, 0), "kept");
}

#[test]
fn the_feed_has_room_for_what_a_callers_source_says_it_tells_and_draws_every_layer_again_past_it() {
    let (mut scene, mut kinds, mut table) = start();
    let capacities = scene.host.capacities;
    // more boxes than the feed holds for the caster rows and the engine's sources, where no local map reaches
    let many = capacities.casters as usize + 2 * capacities.crowd_archetypes as usize + 8;
    let far = |i: usize| {
        let x = 9000.0 + 4.0 * i as f32;
        [x, 0.0, 9000.0, x + 1.0, 1.0, 9001.0]
    };
    table.0.changed = (0..many).map(far).collect();

    // not reserved for: the feed overflows, and nothing is known about the boxes left out, so every map is drawn again
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [SPOT, POINT] {
        assert_ne!(drawn(&log, label).1, 0, "{label}: past the feed's room every layer is drawn again");
    }

    // reserved for (`frame_begin_with`, with the table the plan is given): every box is told, none reaches a local map
    table.0.room = many;
    let settings = scene.host.core.frame.settings;
    let status = frame::frame_begin_with(&mut scene.host.core, &capacities, &settings, &table);
    assert_eq!(status, Status::Ok);
    next(&mut scene, &mut kinds, &mut table);
    let log = next(&mut scene, &mut kinds, &mut table);
    for label in [SPOT, POINT] {
        assert_eq!(drawn(&log, label), (0, 0), "{label}: kept, the feed held every box");
    }
}
