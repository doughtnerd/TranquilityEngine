//! The LOD stage's own rules (task B4), the ones the TypeScript has no counterpart for: the switch, rows that are not
//! live, a row a new drawable takes, a view key's state following the key across view rows and reserves, and which
//! key loses its slot. What the TypeScript does decide is `lod_vectors.rs`'s.

mod lod_host;

use lod_host::{camera, capacities, group, Host};
use render_core::lod::{self, LevelSource, LodGroup, LodTier, LodView, NO_LEVEL};
use render_core::Status;

/// Heights the 90° camera (`h = size / (2 d)`) crosses for a size-2 group at distances 2, 4 and 20.
const HEIGHTS: [f32; 3] = [0.5, 0.25, 0.05];

/// A group at the origin that crossfades over `duration` seconds.
fn fading(duration: f32) -> LodGroup {
    LodGroup {
        fade_duration: duration,
        ..group([0.0, 0.0, 0.0], 1.0, 2.0, &HEIGHTS)
    }
}

fn tier() -> LodTier {
    LodTier {
        crossfade: true,
        shadow_distance: 100.0,
        ..LodTier::default()
    }
}

/// A camera `d` from the origin.
fn at(d: f64) -> LodView {
    camera([0.0, 0.0, -d])
}

#[test]
fn off_by_default_the_host_levels_stay() {
    let mut host = Host::new(capacities(4, 1), false);
    host.begin(1, 1, 0.0);
    // off, the stage reserves nothing: there is no group row to write
    assert_eq!(
        lod::set_group(&mut host.core.lod, 1, &fading(0.5)),
        Status::BadArgument
    );
    host.drawable(1, true);
    host.view(0, 7, true, at(1.0));
    host.plan();
    let out = &host.core.frame.lod;
    assert_eq!(out.source, LevelSource::Host);
    assert_eq!((out.views, out.rows, out.words), (0, 0, 0));
    assert!(out.levels.is_empty() && out.changed.is_empty());
}

#[test]
fn a_row_that_is_not_live_reads_no_level_and_counts_nowhere() {
    let mut host = Host::new(capacities(4, 1), true);
    host.tier(tier());
    host.begin(1, 1, 0.0);
    host.group(1, group([0.0, 0.0, 0.0], 1.0, 2.0, &HEIGHTS));
    let kept = host.drawable(1, true);
    let gone = host.drawable(1, true);
    host.view(0, 7, true, at(100.0));
    host.plan();
    assert_eq!(host.core.frame.lod.source, LevelSource::Core);
    assert_eq!(
        host.core.frame.lod.lod_culled, 2,
        "both are too small at 100"
    );

    host.begin(2, 1, 0.1);
    host.free(gone);
    host.view(0, 7, true, at(100.0));
    host.plan();
    let seen = host.seen(0, gone);
    assert_eq!(
        (seen.level, seen.fade_level, seen.fade_bits, seen.caster),
        (NO_LEVEL, NO_LEVEL, 0, NO_LEVEL)
    );
    assert!(!seen.fading && !seen.changed);
    assert_eq!(host.seen(0, kept).level, NO_LEVEL);
    assert_eq!(host.core.frame.lod.lod_culled, 1, "only the live row");
    // row 0, the null handle's
    let out = &host.core.frame.lod;
    // SAFETY: read after the plan that published it.
    assert_eq!(unsafe { out.view_block(&out.levels, 0) }[0], NO_LEVEL);
}

#[test]
fn a_row_a_new_drawable_takes_is_new_to_every_view() {
    let mut host = Host::new(capacities(2, 2), true);
    host.tier(tier());
    host.begin(1, 2, 0.0);
    host.group(1, group([0.0, 0.0, 0.0], 1.0, 2.0, &HEIGHTS));
    let first = host.drawable(1, true);
    host.view(0, 7, true, at(1.0));
    host.view(1, 8, false, at(1.0));
    host.plan();
    assert!(host.seen(0, first).changed && host.seen(1, first).changed);

    host.begin(2, 1, 0.1);
    host.view(0, 7, true, at(1.0));
    host.plan();
    assert!(!host.seen(0, first).changed, "the same level again");

    // the drawable goes and another takes its row while view 8 is not drawn
    host.begin(3, 1, 0.2);
    host.free(first);
    host.view(0, 7, true, at(1.0));
    host.plan();
    host.begin(4, 2, 0.3);
    let second = host.drawable(1, true);
    assert_eq!(lod_host::common::row(second), lod_host::common::row(first));
    assert_ne!(second, first);
    host.view(0, 7, true, at(1.0));
    host.view(1, 8, false, at(1.0));
    host.plan();
    assert_eq!(host.seen(0, second).level, 0);
    assert!(host.seen(0, second).changed && host.seen(1, second).changed);
}

/// The review's K68: a crossfade advances by the frame's fade clock (`FrameSettings.fade_time`) and nothing else. The
/// game's clock (`time`, which the shaders and the details' wind read) stands still while a game is paused and runs
/// at the game's time scale, and a fade that followed it never ended in a paused World.
#[test]
fn a_fade_advances_by_the_fade_clock_and_not_by_the_games_clock() {
    // One crossing of a level's switch distance, the fade a second long: the frame it starts in and the one after,
    // each at its own pair of clocks (the game's, the fade's). The fade's value at each.
    let run = |clocks: [(f64, f64); 3]| {
        let mut host = Host::new(capacities(1, 1), true);
        host.tier(tier());
        host.begin_at(1, 1, clocks[0].0, clocks[0].1);
        host.group(1, fading(1.0));
        let d = host.drawable(1, true);
        host.view(0, 7, true, at(1.0));
        host.plan();
        host.begin_at(2, 1, clocks[1].0, clocks[1].1);
        host.view(0, 7, true, at(3.0));
        host.plan();
        let started = host.seen(0, d);
        assert_eq!((started.level, started.fade_level), (1, 0));
        assert!(started.fading);
        host.begin_at(3, 1, clocks[2].0, clocks[2].1);
        host.view(0, 7, true, at(3.0));
        host.plan();
        let on = host.seen(0, d);
        assert_eq!((on.level, on.fade_level), (1, 0));
        (started.fade_bits, on.fade_bits)
    };
    let quarter = (-0.25f32).to_bits();
    // the game's clock stands still (a time scale of 0) and the fade clock runs a quarter of a second
    let (start, paused) = run([(0.0, 0.0), (0.0, 0.1), (0.0, 0.35)]);
    assert_eq!(paused, quarter, "a time scale of 0");
    assert_ne!(start, quarter);
    // the game's clock runs twice as fast: the same quarter
    let (_, doubled) = run([(0.0, 0.0), (0.2, 0.1), (0.7, 0.35)]);
    assert_eq!(doubled, quarter, "a time scale of 2");
    // two frames' settings that differ only in the game's clock fade alike
    let (_, late) = run([(100.0, 0.0), (250.0, 0.1), (1.0e6, 0.35)]);
    assert_eq!(late, quarter, "the game's clock far on");
    // and the game's clock alone moves nothing: the fade stands where it started
    let (start, held) = run([(0.0, 5.0), (0.1, 5.0), (0.35, 5.0)]);
    assert_eq!(held, start, "the fade clock standing still");
}

#[test]
fn a_view_keys_fade_follows_the_key_to_another_row() {
    let mut host = Host::new(capacities(2, 2), true);
    host.tier(tier());
    host.begin(1, 2, 0.0);
    host.group(1, fading(1.0));
    let d = host.drawable(1, true);
    host.view(0, 7, true, at(1.0));
    host.view(1, 8, false, at(1.0));
    host.plan();
    // key 7 moves away: level 1, a fade starts
    host.begin(2, 2, 0.1);
    host.view(0, 7, true, at(3.0));
    host.view(1, 8, false, at(1.0));
    host.plan();
    let started = host.seen(0, d);
    assert_eq!((started.level, started.fade_level), (1, 0));
    assert!(started.fading && started.changed);

    // the keys swap rows; key 7's fade goes on from where it was (a quarter of a second later: t = 0.25)
    host.begin(3, 2, 0.35);
    host.view(0, 8, false, at(1.0));
    host.view(1, 7, true, at(3.0));
    host.plan();
    let on = host.seen(1, d);
    assert_eq!((on.level, on.fade_level), (1, 0));
    assert_eq!(on.fade_bits, (-0.25f32).to_bits());
    assert!(on.fading && !on.changed);
    let other = host.seen(0, d);
    assert_eq!((other.level, other.fade_bits), (0, 0));
    assert!(!other.changed);
}

#[test]
fn a_larger_reserve_keeps_every_keys_state() {
    let mut host = Host::new(capacities(2, 1), true);
    host.tier(tier());
    host.begin(1, 1, 0.0);
    host.group(1, fading(1.0));
    let d = host.drawable(1, true);
    host.view(0, 7, true, at(1.0));
    host.plan();
    host.begin(2, 1, 0.1);
    host.view(0, 7, true, at(3.0));
    host.plan();
    assert!(host.seen(0, d).fading);

    host.capacities = capacities(64, 4);
    host.begin(3, 1, 0.6);
    host.view(0, 7, true, at(3.0));
    host.plan();
    let on = host.seen(0, d);
    assert_eq!((on.level, on.fade_level), (1, 0));
    assert_eq!(on.fade_bits, (-0.5f32).to_bits());
    assert!(!on.changed);
}

#[test]
fn group_rows_are_reserved_from_the_lod_groups_capacity() {
    // more groups than drawables: every group row the table holds is the stage's
    let mut caps = capacities(2, 1);
    caps.lod_groups = 9;
    let mut host = Host::new(caps, true);
    host.begin(1, 1, 0.0);
    let g = fading(1.0);
    assert_eq!(lod::set_group(&mut host.core.lod, 8, &g), Status::Ok);
    assert_eq!(
        lod::set_group(&mut host.core.lod, 9, &g),
        Status::BadArgument
    );
    let d = host.drawable(8, true);
    host.view(0, 7, true, at(1.0));
    host.plan();
    assert_eq!(host.seen(0, d).level, 0);

    // fewer groups than drawables: no group row past the capacity
    let mut caps = capacities(16, 1);
    caps.lod_groups = 3;
    let mut host = Host::new(caps, true);
    host.begin(1, 1, 0.0);
    assert_eq!(lod::set_group(&mut host.core.lod, 2, &g), Status::Ok);
    assert_eq!(
        lod::set_group(&mut host.core.lod, 3, &g),
        Status::BadArgument
    );
}

#[test]
fn a_new_key_takes_the_slot_of_the_key_least_recently_selected() {
    // one view reserved: two slots
    let mut host = Host::new(capacities(1, 1), true);
    host.tier(tier());
    host.begin(1, 1, 0.0);
    host.group(1, group([0.0, 0.0, 0.0], 1.0, 2.0, &HEIGHTS));
    let d = host.drawable(1, true);
    let mut frame = 1;
    let mut draw = |host: &mut Host, key: u32| {
        if frame > 1 {
            host.begin(frame, 1, frame as f64);
        }
        frame += 1;
        host.view(0, key, true, at(1.0));
        host.plan();
        host.seen(0, d).changed
    };
    assert!(draw(&mut host, 1), "1 is new");
    assert!(draw(&mut host, 2), "2 is new");
    assert!(!draw(&mut host, 1), "1 kept its slot");
    assert!(draw(&mut host, 3), "3 takes 2's slot, the older");
    assert!(!draw(&mut host, 1), "1 kept its slot");
    assert!(draw(&mut host, 2), "2 was forgotten");
}

#[test]
fn turned_on_it_selects_from_the_next_frame_begin_and_turned_off_the_host_levels_return() {
    let mut host = Host::new(capacities(4, 1), false);
    host.begin(1, 1, 0.0);
    let d = host.drawable(0, true);
    host.view(0, 7, true, at(1.0));
    lod::set_selecting(&mut host.core.lod, true);
    host.plan();
    assert_eq!(
        host.core.frame.lod.source,
        LevelSource::Host,
        "nothing reserved yet"
    );

    host.begin(2, 1, 0.1);
    host.view(0, 7, true, at(1.0));
    host.plan();
    assert_eq!(host.core.frame.lod.source, LevelSource::Core);
    let seen = host.seen(0, d);
    assert_eq!((seen.level, seen.caster), (0, 0), "no group: level 0");

    lod::set_selecting(&mut host.core.lod, false);
    host.begin(3, 1, 0.2);
    host.plan();
    assert_eq!(host.core.frame.lod.source, LevelSource::Host);
}
