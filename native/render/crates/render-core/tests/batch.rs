//! The batching stage through `Core` (ADR 0827; `proof-layouts.md` section 3.2, the proof's task P4b): a host writes
//! batch, drawable and pass rows and the view inputs through the scene's column addresses, runs `plan`, and reads
//! the pass ranges and the instance streams as the adapter will. One test a clause of the list rules, then the
//! order, `changed` over frames, the capacities, the spans, a frame read whole, and a seeded scene against the rules
//! written the slow way.
//!
//! The last test's recorded bits are the same for the SIMD and the scalar backend:
//!
//! ```text
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test batch
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test batch --features myco-simd/scalar
//! ```

mod batch_host;

use batch_host::seeded::{assert_model, Seeded};
use batch_host::{
    capacities, row, translation, Host, Input, CLUSTERS, DRAWN, FADES, KIND_CASCADE, KIND_CASTERS,
    KIND_VIEW, NONE, SEEN_ONLY,
};
use render_abi::tables::{batch_flags, drawable_flags, pass_kind, range_flags};
use render_core::{frame_flags, Status};

const ALL_LAYERS: u32 = 0xFFFF_FFFF;
const CHANGED: u16 = range_flags::CHANGED;

/// A host with room for 16 drawables, 16 batches and 16 slots a view.
fn host(views: u16, passes: u16) -> Host {
    Host::new(
        capacities(16, 16, u32::from(views), u32::from(passes), 16, 64, 32),
        views,
        passes,
    )
}

fn at(x: f32) -> [f32; 16] {
    translation(x, 0.0, 0.0)
}

/// The rows of `handles`.
fn rows(handles: &[u32]) -> Vec<u32> {
    handles.iter().map(|&handle| row(handle)).collect()
}

/// A drawable with `flags` whose levels 0 and 1 draw (and cast with) `near` and `far`, at slot `slot`.
fn leveled(host: &mut Host, flags: u16, near: u32, far: u32, slot: u32) -> u32 {
    let handle = host.drawable(flags, near, at(slot as f32));
    let mut levels = [far; 8];
    levels[0] = near;
    host.set_levels(handle, levels);
    host.set_casters(handle, levels);
    host.set_slot(handle, slot);
    handle
}

#[test]
fn a_view_pass_lists_a_live_visible_row_of_its_layers_in_the_batch_of_its_level() {
    let mut host = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, 0b01);
    let near = host.batch(0);
    let far = host.batch(0);

    let seen = leveled(&mut host, DRAWN, near, far, 0);
    host.input(0, 0, Input::at(1));
    let not_visible = leveled(&mut host, drawable_flags::LIVE, near, far, 1);
    host.input(0, 1, Input::at(0));
    let other_layer = leveled(&mut host, DRAWN, near, far, 2);
    host.set_layers(other_layer, 0b10);
    host.input(0, 2, Input::at(0));
    let culled = leveled(&mut host, DRAWN, near, far, 3);
    host.input(0, 3, Input::at(NONE));
    // no slot, and a slot past the view's block: level 0, seen, steady
    let no_slot = host.drawable(DRAWN, near, at(4.0));
    let past = leveled(&mut host, DRAWN, near, far, 99);
    // a level with no batch lists nothing
    let no_batch = host.drawable(DRAWN, 0, at(6.0));
    let not_live = host.drawable(0, near, at(7.0));
    // a level past the row's eight is its last
    let deep = leveled(&mut host, DRAWN, near, far, 4);
    host.input(0, 4, Input::at(11));

    let summary = host.frame();
    assert_eq!(host.rows_of(0, near), rows(&[no_slot, past]));
    assert_eq!(host.rows_of(0, far), rows(&[seen, deep]));
    assert_eq!((summary.range_count, summary.instance_count), (2, 4));
    let _ = (not_visible, culled, no_batch, not_live);

    // the streams are the rows' columns: the matrix, and the previous one, which a new row has none of yet
    let range = host.range(0, far).unwrap();
    assert_eq!(range.flags, CHANGED);
    assert_eq!(host.inst_world(range.first), at(0.0));
    assert_eq!(host.inst_prev(range.first), at(0.0));
    assert_eq!(host.inst_world(range.first + 1), at(4.0));
}

#[test]
fn a_crossfade_lists_each_copy_in_its_batchs_fading_twin_with_its_own_value() {
    let mut host = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let (near, near_twin) = host.fading_batch(0);
    let (far, far_twin) = host.fading_batch(0);
    let plain_near = host.batch(0);
    let plain_far = host.batch(0);

    // between two levels: both copies, the incoming one with the view's value and the outgoing with max(-f, 0)
    let both = leveled(&mut host, FADES, near, far, 0);
    host.input(0, 0, Input::fading(1, 0, -0.25));
    // from a culled level: the incoming copy alone, fading in
    let fades_in = leveled(&mut host, FADES, near, far, 1);
    host.input(0, 1, Input::fading(1, NONE, -0.4));
    // to a culled level: the outgoing copy alone, fading out
    let fades_out = leveled(&mut host, FADES, near, far, 2);
    host.input(0, 2, Input::fading(NONE, 0, -0.7));
    // a row that cannot fade shows the level that shows more: the outgoing one before the midpoint
    let early = leveled(&mut host, DRAWN, near, far, 3);
    host.input(0, 3, Input::fading(1, 0, -0.25));
    let late = leveled(&mut host, DRAWN, near, far, 4);
    host.input(0, 4, Input::fading(1, 0, -0.75));
    // batches without a twin cannot fade either
    let no_twin = leveled(&mut host, FADES, plain_near, plain_far, 5);
    host.input(0, 5, Input::fading(1, 0, -0.25));
    // the same batch both ways draws whole
    let same = leveled(&mut host, FADES, near, near, 6);
    host.input(0, 6, Input::fading(1, 0, -0.3));
    // an outgoing level without a fade value is not a fade
    let steady = leveled(&mut host, FADES, near, far, 7);
    host.input(
        0,
        7,
        Input {
            fade_levels: 0,
            ..Input::at(1)
        },
    );
    // culled both ways lists nothing
    let nothing = leveled(&mut host, FADES, near, far, 8);
    host.input(0, 8, Input::fading(NONE, NONE, -0.5));

    let summary = host.frame();
    assert_eq!(host.rows_of(0, near), rows(&[early, same]));
    assert_eq!(host.rows_of(0, far), rows(&[late, steady]));
    assert_eq!(host.rows_of(0, plain_near), rows(&[no_twin]));
    assert_eq!(host.rows_of(0, plain_far), rows(&[]));
    assert_eq!(
        host.listed(0, near_twin),
        [(row(both), 0.25), (row(fades_out), 0.7)]
    );
    assert_eq!(
        host.listed(0, far_twin),
        [(row(both), -0.25), (row(fades_in), -0.4)]
    );
    assert_eq!(summary.instance_count, 9);
    let _ = nothing;
}

#[test]
fn two_views_that_fade_the_same_row_each_list_it_with_their_own_value() {
    let mut host = host(2, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 1, ALL_LAYERS);
    let (near, near_twin) = host.fading_batch(0);
    let (far, far_twin) = host.fading_batch(0);
    let fading = leveled(&mut host, FADES, near, far, 0);
    let one_view = leveled(&mut host, FADES, near, far, 1);
    host.input(0, 0, Input::fading(1, 0, -0.2));
    host.input(1, 0, Input::fading(0, 1, -0.6));
    host.input(0, 1, Input::at(0));
    host.input(1, 1, Input::fading(1, 0, -0.5));

    host.frame();
    assert_eq!(host.listed(0, far_twin), [(row(fading), -0.2)]);
    assert_eq!(host.listed(0, near_twin), [(row(fading), 0.2)]);
    assert_eq!(host.rows_of(0, near), rows(&[one_view]));
    assert_eq!(
        host.listed(1, near_twin),
        [(row(fading), -0.6), (row(one_view), 0.5)]
    );
    assert_eq!(
        host.listed(1, far_twin),
        [(row(fading), 0.6), (row(one_view), -0.5)]
    );
    assert_eq!(host.rows_of(1, near), rows(&[]));
}

#[test]
fn a_row_the_view_did_not_see_is_listed_only_where_the_gpu_culls_its_batch() {
    let mut host = host(1, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, 0, 0, ALL_LAYERS);
    let gpu = host.batch(batch_flags::GPU_CULLED);
    let cpu = host.batch(0);
    let (near, _) = host.fading_batch(batch_flags::GPU_CULLED);
    let (far, _) = host.fading_batch(batch_flags::GPU_CULLED);

    let off_screen = leveled(&mut host, DRAWN, gpu, gpu, 0);
    host.input(0, 0, Input::at(0).hidden(1));
    let occluded_cpu = leveled(&mut host, DRAWN, cpu, cpu, 1);
    host.input(0, 1, Input::at(0).hidden(2));
    let seen = leveled(&mut host, DRAWN, gpu, gpu, 2);
    host.input(0, 2, Input::at(0));
    let culled = leveled(&mut host, DRAWN, gpu, gpu, 3);
    host.input(0, 3, Input::at(NONE).hidden(1));
    // not seen while its view fades it: its level's batch, whole
    let fading = leveled(&mut host, FADES, near, far, 4);
    host.input(0, 4, Input::fading(1, 0, -0.3).hidden(1));

    let summary = host.frame();
    assert_eq!(host.pass_lists(0), [(row(gpu), rows(&[seen]))]);
    assert_eq!(
        host.pass_lists(1),
        [
            (row(gpu), rows(&[off_screen, seen])),
            (row(far), rows(&[fading]))
        ]
    );
    assert_eq!(summary.instance_count, 4);
    let _ = (occluded_cpu, culled);
}

#[test]
fn a_geometry_pass_lists_no_row_its_view_did_not_see_and_a_view_pass_the_host_culls_still_does() {
    // Ruling R147, on the core's frame. Pass 0: the geometry pass of a view no GPU culls. Pass 1: the geometry pass
    // of a view the core's GPU cull takes (no `SEEN_ONLY`). Pass 2: a view pass without `SEEN_ONLY`, the hybrid
    // frame's (its host's own GPU cull tests every instance, so it is given the unseen ones as before).
    let mut host = host(1, 3);
    host.pass(0, pass_kind::GEOMETRY, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, pass_kind::GEOMETRY, 0, 0, ALL_LAYERS);
    host.pass(2, KIND_VIEW, 0, 0, ALL_LAYERS);
    let gpu = host.batch(batch_flags::GPU_CULLED);
    let cpu = host.batch(0);
    let (near, _) = host.fading_batch(batch_flags::GPU_CULLED);
    let (far, _) = host.fading_batch(batch_flags::GPU_CULLED);

    let seen = leveled(&mut host, DRAWN, gpu, gpu, 0);
    host.input(0, 0, Input::at(0));
    let occluded = leveled(&mut host, DRAWN, gpu, gpu, 1);
    host.input(0, 1, Input::at(0).hidden(2));
    let off_screen = leveled(&mut host, DRAWN, gpu, gpu, 2);
    host.input(0, 2, Input::at(0).hidden(1));
    let occluded_cpu = leveled(&mut host, DRAWN, cpu, cpu, 3);
    host.input(0, 3, Input::at(0).hidden(2));
    // not seen while its view fades it
    let fading = leveled(&mut host, FADES, near, far, 4);
    host.input(0, 4, Input::fading(1, 0, -0.3).hidden(2));

    // (the host's first frame is a hybrid one: its geometry passes list nothing)
    host.plan();
    assert_eq!(host.begin_with(frame_flags::CORE_FRAME), Status::Ok);
    host.plan();
    let unseen_too = [
        (row(gpu), rows(&[seen, occluded, off_screen])),
        (row(far), rows(&[fading])),
    ];
    assert_eq!(host.pass_lists(0), [(row(gpu), rows(&[seen]))]);
    assert_eq!(host.pass_lists(1), [(row(gpu), rows(&[seen]))], "the view the core's GPU cull takes");
    assert_eq!(host.pass_lists(2), unseen_too);

    // and in lists made from last frame's: the row seen is hidden now, the occluded one is seen
    assert_eq!(host.begin_with(frame_flags::CORE_FRAME), Status::Ok);
    host.input(0, 0, Input::at(0).hidden(2));
    host.input(0, 1, Input::at(0));
    host.plan();
    assert_eq!(host.pass_lists(0), [(row(gpu), rows(&[occluded]))]);
    assert_eq!(host.pass_lists(1), [(row(gpu), rows(&[occluded]))], "the view the core's GPU cull takes");
    assert_eq!(host.pass_lists(2), unseen_too);
    let _ = occluded_cpu;
}

#[test]
fn a_clusters_pass_leaves_a_clustered_row_out_unless_it_shows_its_impostor() {
    let mut host = host(1, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY | CLUSTERS, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let (mesh, mesh_twin) = host.fading_batch(0);
    let (card, card_twin) = host.fading_batch(batch_flags::IMPOSTOR);
    let clustered = FADES | drawable_flags::CLUSTERED;

    let as_mesh = leveled(&mut host, clustered, mesh, card, 0);
    host.input(0, 0, Input::at(0));
    let as_card = leveled(&mut host, clustered, mesh, card, 1);
    host.input(0, 1, Input::at(1));
    // fading to its impostor: an instance, both copies; fading to a mesh level: its clusters, neither copy
    let to_card = leveled(&mut host, clustered, mesh, card, 2);
    host.input(0, 2, Input::fading(1, 0, -0.3));
    let to_mesh = leveled(&mut host, clustered, mesh, card, 3);
    host.input(0, 3, Input::fading(0, 1, -0.3));
    // fading out to a culled level shows the outgoing one
    let mesh_out = leveled(&mut host, clustered, mesh, card, 4);
    host.input(0, 4, Input::fading(NONE, 0, -0.3));
    let card_out = leveled(&mut host, clustered, mesh, card, 5);
    host.input(0, 5, Input::fading(NONE, 1, -0.6));
    let plain = leveled(&mut host, FADES, mesh, card, 6);
    host.input(0, 6, Input::at(0));

    host.frame();
    // the pass that draws clusters
    assert_eq!(host.rows_of(0, mesh), rows(&[plain]));
    assert_eq!(host.rows_of(0, card), rows(&[as_card]));
    assert_eq!(host.listed(0, mesh_twin), [(row(to_card), 0.3)]);
    assert_eq!(
        host.listed(0, card_twin),
        [(row(to_card), -0.3), (row(card_out), 0.6)]
    );
    // the pass that does not
    assert_eq!(host.rows_of(1, mesh), rows(&[as_mesh, plain]));
    assert_eq!(host.rows_of(1, card), rows(&[as_card]));
    assert_eq!(
        host.listed(1, mesh_twin),
        [
            (row(to_card), 0.3),
            (row(to_mesh), -0.3),
            (row(mesh_out), 0.3)
        ]
    );
    assert_eq!(
        host.listed(1, card_twin),
        [
            (row(to_card), -0.3),
            (row(to_mesh), 0.3),
            (row(card_out), 0.6)
        ]
    );
}

#[test]
fn the_casters_pass_lists_every_caster_at_its_caster_level_and_both_copies_of_a_fade() {
    let mut host = host(1, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, 0b01);
    host.pass(1, KIND_CASTERS, 0, 0, ALL_LAYERS);
    let (near, near_twin) = host.fading_batch(batch_flags::CAST_SHADOW);
    let (far, far_twin) = host.fading_batch(batch_flags::CAST_SHADOW);
    let plain_near = host.batch(batch_flags::CAST_SHADOW);
    let plain_far = host.batch(batch_flags::CAST_SHADOW);

    let steady = leveled(&mut host, FADES, near, far, 0);
    host.input(0, 0, Input::at(0).casting(1));
    let no_cast = leveled(&mut host, DRAWN | drawable_flags::FADE, near, far, 1);
    host.input(0, 1, Input::at(0).casting(0));
    let not_casting = leveled(&mut host, FADES, near, far, 2);
    host.input(0, 2, Input::at(0).casting(NONE));
    // neither `hidden` nor the layers are read
    let unseen = leveled(&mut host, FADES, near, far, 3);
    host.set_layers(unseen, 0b10);
    host.input(0, 3, Input::at(1).hidden(1).casting(0));
    let fading = leveled(&mut host, FADES, near, far, 4);
    host.input(0, 4, Input::fading(1, 0, -0.25).casting(1));
    let no_twin = leveled(&mut host, FADES, plain_near, plain_far, 5);
    host.input(0, 5, Input::fading(1, 0, -0.25).casting(1));
    // a fade to or from a culled level casts whole at the caster level
    let to_culled = leveled(&mut host, FADES, near, far, 6);
    host.input(0, 6, Input::fading(NONE, 0, -0.25).casting(0));
    let from_culled = leveled(&mut host, FADES, near, far, 7);
    host.input(0, 7, Input::fading(1, NONE, -0.25).casting(1));
    let no_slot = host.drawable(FADES, near, at(8.0));
    let cannot_fade = leveled(&mut host, DRAWN | drawable_flags::CAST_SHADOW, near, far, 9);
    host.input(0, 9, Input::fading(1, 0, -0.25).casting(1));
    let not_visible = leveled(
        &mut host,
        drawable_flags::LIVE | drawable_flags::CAST_SHADOW,
        near,
        far,
        10,
    );
    host.input(0, 10, Input::at(0).casting(0));

    host.frame();
    assert_eq!(host.rows_of(1, near), rows(&[unseen, to_culled, no_slot]));
    assert_eq!(
        host.rows_of(1, far),
        rows(&[steady, from_culled, cannot_fade])
    );
    assert_eq!(host.listed(1, near_twin), [(row(fading), 0.25)]);
    assert_eq!(host.listed(1, far_twin), [(row(fading), -0.25)]);
    assert_eq!(host.rows_of(1, plain_far), rows(&[no_twin]));
    assert_eq!(host.rows_of(1, plain_near), rows(&[]));
    // the view pass, for the same rows: the layer and `hidden` count there
    assert_eq!(
        host.rows_of(0, near),
        rows(&[steady, no_cast, not_casting, no_slot, cannot_fade])
    );
    let _ = not_visible;
}

#[test]
fn a_frame_whose_cascades_alone_the_core_draws_lists_no_view_pass_and_the_casters_pass_as_ever() {
    let mut host = host(1, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_CASTERS, 0, 0, ALL_LAYERS);
    let near = host.batch(batch_flags::CAST_SHADOW);
    let far = host.batch(batch_flags::CAST_SHADOW);
    let a = leveled(&mut host, DRAWN | drawable_flags::CAST_SHADOW, near, far, 0);
    host.input(0, 0, Input::at(0).casting(1));
    let b = leveled(&mut host, DRAWN | drawable_flags::CAST_SHADOW, near, far, 1);
    host.input(0, 1, Input::at(1).casting(0));
    let both = |host: &mut Host| {
        (
            (host.rows_of(0, near), host.rows_of(0, far)),
            (host.rows_of(1, near), host.rows_of(1, far)),
        )
    };
    let views = (rows(&[a]), rows(&[b]));
    let casters = (rows(&[b]), rows(&[a]));

    // a frame with no switch (the tools' and tests') lists both
    host.plan();
    assert_eq!(both(&mut host), (views.clone(), casters.clone()));
    // the core draws the cascades and the host its views: the view pass draws nothing, twice (the second frame has
    // nothing new, and keeps what the first listed)
    for flags in [frame_flags::CASCADES, frame_flags::CASCADES, frame_flags::CASCADES | frame_flags::CASTER_FEED] {
        assert_eq!(host.begin_with(flags), render_core::Status::Ok);
        let summary = host.plan();
        assert_eq!(both(&mut host), ((rows(&[]), rows(&[])), casters.clone()), "flags {flags:#b}");
        assert_eq!((summary.range_count, summary.instance_count), (2, 2), "flags {flags:#b}");
    }
    // the frame the views are drawn from the core's lists again lists them, though no row changed
    for flags in [frame_flags::EXTRACTION | frame_flags::CASCADES, frame_flags::EXTRACTION, 0] {
        assert_eq!(host.begin_with(flags), render_core::Status::Ok);
        host.plan();
        assert_eq!(both(&mut host), (views.clone(), casters.clone()), "flags {flags:#b}");
    }
}

#[test]
fn ranges_are_by_pass_then_batch_and_instances_by_sort_id_then_row_then_copy() {
    let mut host = host(1, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let first = host.batch(0);
    let second = host.batch(0);
    // two levels that share one fading twin: both copies of a fade are in one range
    let near = host.batch(0);
    let far = host.batch(0);
    let twin = host.batch(batch_flags::FADE);
    host.set_fade_batch(near, twin);
    host.set_fade_batch(far, twin);

    // made in the order a, b, c, d, e; the batches interleave
    let a = host.drawable(DRAWN, second, at(0.0));
    let b = host.drawable(DRAWN, first, at(1.0));
    let c = host.drawable(DRAWN, second, at(2.0));
    let d = host.drawable(DRAWN, first, at(3.0));
    let e = host.drawable(DRAWN, second, at(4.0));
    // `sort_id` is the order, not the row: c before a; d and b the same, so by row
    host.set_sort_id(a, 50);
    host.set_sort_id(c, 10);
    host.set_sort_id(e, 30);
    host.set_sort_id(b, 7);
    host.set_sort_id(d, 7);
    let fading = leveled(&mut host, FADES, near, far, 0);
    let fading_too = leveled(&mut host, FADES, near, far, 1);
    host.set_sort_id(fading, 9);
    host.set_sort_id(fading_too, 9);
    host.input(0, 0, Input::fading(1, 0, -0.3));
    host.input(0, 1, Input::fading(0, 1, -0.8));

    host.frame();
    let ranges = host.ranges();
    let order: Vec<(u16, u32)> = ranges.iter().map(|r| (r.pass, r.batch)).collect();
    let batches = [row(first), row(second), row(twin)];
    let expected: Vec<(u16, u32)> = [0u16, 1]
        .iter()
        .flat_map(|&pass| batches.iter().map(move |&batch| (pass, batch)))
        .collect();
    assert_eq!(order, expected);
    // back to back, in that order
    let mut next = 0;
    for range in &ranges {
        assert_eq!(range.first, next);
        next += range.count;
    }
    for pass in 0..2 {
        assert_eq!(host.rows_of(pass, first), rows(&[b, d]));
        assert_eq!(host.rows_of(pass, second), rows(&[c, e, a]));
        assert_eq!(
            host.listed(pass, twin),
            [
                (row(fading), -0.3),
                (row(fading), 0.3),
                (row(fading_too), -0.8),
                (row(fading_too), 0.8)
            ]
        );
    }
}

/// Each range's `changed`, by batch handle, for pass 0.
fn changed(host: &mut Host, batches: &[u32]) -> Vec<Option<bool>> {
    batches
        .iter()
        .map(|&batch| host.range(0, batch).map(|range| range.flags & CHANGED != 0))
        .collect()
}

#[test]
fn a_range_is_changed_only_when_its_instances_or_their_values_differ_from_last_frame() {
    let mut host = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let x = host.batch(0);
    let y = host.batch(0);
    let z = host.batch(batch_flags::LIGHTMAP);
    let (near, near_twin) = host.fading_batch(0);
    let (far, far_twin) = host.fading_batch(0);
    let all = [x, y, z, near, near_twin, far_twin];

    let a = host.drawable(DRAWN, x, at(1.0));
    let b = host.drawable(DRAWN, x, at(2.0));
    let c = host.drawable(DRAWN, y, at(3.0));
    let d = host.drawable(DRAWN, z, at(4.0));
    let mut params = [0.0; 16];
    params[..4].copy_from_slice(&[0.5, 0.5, 0.25, 0.75]);
    host.set_params(d, params);
    let e = leveled(&mut host, FADES, near, far, 0);
    host.input(0, 0, Input::at(0));

    // the first frame: every range is new
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [Some(true), Some(true), Some(true), Some(true), None, None]
    );
    let lightmapped = host.range(0, z).unwrap();
    assert_eq!(host.inst_st(lightmapped.first), [0.5, 0.5, 0.25, 0.75]);

    // nothing written: nothing changed, and the lists and the streams are still there
    let quiet = host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(false),
            Some(false),
            None,
            None
        ]
    );
    assert_eq!((quiet.range_count, quiet.instance_count), (4, 5));
    assert_eq!(host.rows_of(0, x), rows(&[a, b]));
    let still = host.range(0, y).unwrap();
    assert_eq!(host.inst_world(still.first), at(3.0));

    // a row moved: its range, and no other
    host.set_world(a, at(10.0));
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(true),
            Some(false),
            Some(false),
            Some(false),
            None,
            None
        ]
    );
    let moved = host.range(0, x).unwrap();
    assert_eq!(host.inst_world(moved.first), at(10.0));
    assert_eq!(host.inst_prev(moved.first), at(1.0));
    assert_eq!(host.inst_prev(moved.first + 1), at(2.0));

    // the frame after: its previous matrix caught up, so its range changed once more, then no more
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(true),
            Some(false),
            Some(false),
            Some(false),
            None,
            None
        ]
    );
    let moved = host.range(0, x).unwrap();
    assert_eq!(host.inst_prev(moved.first), at(10.0));
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(false),
            Some(false),
            None,
            None
        ]
    );

    // a row leaves its list: its range changed; the ranges after it moved in the streams and did not change
    host.set_flags(b, drawable_flags::LIVE);
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(true),
            Some(false),
            Some(false),
            Some(false),
            None,
            None
        ]
    );
    assert_eq!(host.rows_of(0, x), rows(&[a]));
    let after = host.range(0, y).unwrap();
    assert_eq!(after.first, 1);
    assert_eq!(host.inst_row(after.first), row(c));
    assert_eq!(host.inst_world(after.first), at(3.0));
    let lightmapped = host.range(0, z).unwrap();
    assert_eq!(host.inst_row(lightmapped.first), row(d));
    assert_eq!(host.inst_st(lightmapped.first), [0.5, 0.5, 0.25, 0.75]);

    // a lightmap rectangle written: its range
    params[..4].copy_from_slice(&[0.25, 0.25, 0.5, 0.5]);
    host.set_params(d, params);
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(true),
            Some(false),
            None,
            None
        ]
    );
    let lightmapped = host.range(0, z).unwrap();
    assert_eq!(host.inst_st(lightmapped.first), [0.25, 0.25, 0.5, 0.5]);

    // only the view's inputs differ: a crossfade starts, and its value moves each frame
    host.input(0, 0, Input::fading(1, 0, -0.25));
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(false),
            None,
            Some(true),
            Some(true)
        ]
    );
    host.input(0, 0, Input::fading(1, 0, -0.5));
    host.frame();
    assert_eq!(host.listed(0, far_twin), [(row(e), -0.5)]);
    assert_eq!(host.listed(0, near_twin), [(row(e), 0.5)]);
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(false),
            None,
            Some(true),
            Some(true)
        ]
    );
    // the same inputs again: nothing changed
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(false),
            Some(false),
            None,
            Some(false),
            Some(false)
        ]
    );

    // a batch row written: its range, whose streams its flags choose
    host.set_batch_flags(y, batch_host::THIN | batch_flags::LIGHTMAP);
    host.set_params(c, params);
    host.frame();
    assert_eq!(
        changed(&mut host, &all),
        [
            Some(false),
            Some(true),
            Some(false),
            None,
            Some(false),
            Some(false)
        ]
    );
    let lightmapped = host.range(0, y).unwrap();
    assert_eq!(host.inst_st(lightmapped.first), [0.25, 0.25, 0.5, 0.5]);
}

#[test]
fn a_range_whose_rows_only_moved_has_those_rows_entries_written_and_no_other() {
    let mut host = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let x = host.batch(batch_flags::LIGHTMAP);
    let a = host.drawable(DRAWN, x, at(1.0));
    let b = host.drawable(DRAWN, x, at(2.0));
    let c = host.drawable(DRAWN, x, at(3.0));
    host.frame();
    assert_eq!(host.rows_of(0, x), rows(&[a, b, c]));
    let first = host.range(0, x).unwrap().first;

    // A mark in an entry shows whether a later frame wrote the entry again.
    let mark = at(-99.0);
    for entry in 0..3 {
        host.mark_world(first + entry, mark);
    }
    // nothing written: no entry is written again
    host.frame();
    assert_eq!(changed(&mut host, &[x]), [Some(false)]);
    for entry in 0..3 {
        assert_eq!(host.inst_world(first + entry), mark);
    }

    // one row moved, and its rectangle with it: its entry, and no other
    host.set_world(b, at(20.0));
    let mut params = [0.0; 16];
    params[..4].copy_from_slice(&[0.5, 0.5, 0.25, 0.75]);
    host.set_params(b, params);
    host.frame();
    assert_eq!(changed(&mut host, &[x]), [Some(true)]);
    assert_eq!(host.range(0, x).unwrap().first, first);
    assert_eq!(host.inst_world(first), mark);
    assert_eq!(host.inst_world(first + 1), at(20.0));
    assert_eq!(host.inst_prev(first + 1), at(2.0));
    assert_eq!(host.inst_st(first + 1), [0.5, 0.5, 0.25, 0.75]);
    assert_eq!(host.inst_world(first + 2), mark);

    // the frame after: its previous matrix caught up, and still only its entry is written
    host.mark_world(first + 1, mark);
    host.frame();
    assert_eq!(changed(&mut host, &[x]), [Some(true)]);
    assert_eq!(host.inst_world(first), mark);
    assert_eq!(host.inst_world(first + 1), at(20.0));
    assert_eq!(host.inst_prev(first + 1), at(20.0));
    assert_eq!(host.inst_world(first + 2), mark);

    // a row joins the range (task B6b): its entry is written, and the others hold what they held
    let d = host.drawable(DRAWN, x, at(4.0));
    host.frame();
    assert_eq!(host.rows_of(0, x), rows(&[a, b, c, d]));
    assert_eq!(host.inst_world(first), mark);
    assert_eq!(host.inst_world(first + 1), at(20.0));
    assert_eq!(host.inst_world(first + 2), mark);
    assert_eq!(host.inst_world(first + 3), at(4.0));
    assert_eq!(host.inst_st(first + 3), [0.0; 4]);

    // a row leaves it: the entries after it move up, and none is written from the rows
    host.free(b);
    host.frame();
    assert_eq!(host.rows_of(0, x), rows(&[a, c, d]));
    assert_eq!(host.inst_world(first), mark);
    assert_eq!(host.inst_world(first + 1), mark);
    assert_eq!(host.inst_world(first + 2), at(4.0));
}

#[test]
fn what_does_not_fit_is_left_out_and_counted() {
    // room for five instances in two ranges
    let mut host = Host::new(capacities(16, 16, 1, 1, 16, 5, 2), 1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let batches = [host.batch(0), host.batch(0), host.batch(0)];
    let handles: Vec<u32> = (0..8)
        .map(|at| host.drawable(DRAWN, batches[at % 3], translation(at as f32, 0.0, 0.0)))
        .collect();

    let summary = host.plan();
    // the pass reaches rows 6, 7 and 8 last: the streams had no entry for them; the third batch had no range
    let out = host.core.frame.batch;
    assert!(out.truncated);
    assert_eq!((out.instances_left_out, out.ranges_left_out), (4, 1));
    assert_eq!((out.ranges, out.instances), (2, 4));
    assert_eq!((summary.range_count, summary.instance_count), (2, 4));
    assert_eq!(host.rows_of(0, batches[0]), rows(&[handles[0], handles[3]]));
    assert_eq!(host.rows_of(0, batches[1]), rows(&[handles[1], handles[4]]));
    assert_eq!(host.rows_of(0, batches[2]), rows(&[]));

    // with the room, the next frame lists everything, and every range is the adapter's to upload
    host.capacities.instances = 16;
    host.capacities.ranges = 8;
    host.begin();
    let summary = host.plan();
    let out = host.core.frame.batch;
    assert!(!out.truncated);
    assert_eq!((out.instances_left_out, out.ranges_left_out), (0, 0));
    assert_eq!((summary.range_count, summary.instance_count), (3, 8));
    assert_eq!(host.rows_of(0, batches[2]), rows(&[handles[2], handles[5]]));
    assert_eq!(
        host.rows_of(0, batches[0]),
        rows(&[handles[0], handles[3], handles[6]])
    );
    assert!(host.ranges().iter().all(|range| range.flags == CHANGED));
}

#[test]
fn each_pass_row_has_its_span_and_a_cascade_pass_an_empty_one() {
    let mut host = host(2, 4);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_CASTERS, 0, 0, ALL_LAYERS);
    host.pass(2, KIND_CASCADE, 0, 0, ALL_LAYERS);
    host.pass(3, KIND_VIEW, SEEN_ONLY, 1, 0);
    let x = host.batch(batch_flags::CAST_SHADOW);
    let y = host.batch(0);
    host.drawable(FADES, x, at(0.0));
    host.drawable(FADES, x, at(1.0));
    host.drawable(DRAWN, y, at(2.0));

    let summary = host.plan();
    let out = host.core.frame.batch;
    let spans: Vec<(u32, u32, u32, u32)> = out
        .spans()
        .iter()
        .map(|span| {
            (
                span.first_range,
                span.ranges,
                span.first_instance,
                span.instances,
            )
        })
        .collect();
    // the view pass: two batches, three instances; the casters: one batch of two; the cascade pass: batching
    // builds none of it, and it starts where the casters stage will append; the last view draws no layer
    assert_eq!(
        spans,
        [(0, 2, 0, 3), (2, 1, 3, 2), (3, 0, 5, 0), (3, 0, 5, 0)]
    );
    assert_eq!((out.ranges, out.instances), (3, 5));
    assert_eq!((summary.range_count, summary.instance_count), (3, 5));
    assert_eq!((summary.pass_count, summary.view_count), (4, 2));
    for (pass, span) in out.spans().iter().enumerate() {
        for range in &host.ranges()[span.first_range as usize..][..span.ranges as usize] {
            assert_eq!(range.pass, pass as u16);
        }
    }
}

#[test]
fn a_seeded_scene_equals_the_rules_written_the_slow_way_frame_after_frame() {
    let mut seeded = Seeded::new(21, 3000, 9, 3);
    let mut compared = 0;
    seeded.host.plan();
    compared += assert_model(&mut seeded, "the first frame");
    // new inputs and some rows moved
    seeded.host.begin();
    seeded.new_inputs(0.3);
    seeded.move_rows(0, 5);
    seeded.host.plan();
    compared += assert_model(&mut seeded, "moved rows and new inputs");
    // the frame after a move: nothing written, the previous matrices caught up
    seeded.host.begin();
    seeded.host.plan();
    compared += assert_model(&mut seeded, "the frame after");
    // nothing new at all
    seeded.host.begin();
    seeded.host.plan();
    compared += assert_model(&mut seeded, "a frame with nothing new");
    assert!(seeded.host.ranges().iter().all(|range| range.flags == 0));
    // only rows moved, with the same inputs: the ranges hold the same instances, and some of their entries are new
    seeded.host.begin();
    seeded.move_rows(1, 3);
    seeded.host.plan();
    compared += assert_model(&mut seeded, "rows moved and nothing else");
    seeded.host.begin();
    seeded.move_rows(2, 11);
    seeded.host.plan();
    compared += assert_model(&mut seeded, "other rows moved, the frame after");
    // rows freed and rows hidden
    seeded.host.begin();
    for at in (0..seeded.specs.len()).step_by(7) {
        let spec = &mut seeded.specs[at];
        if at % 2 == 0 {
            seeded.host.free(spec.handle);
            spec.flags = 0;
        } else {
            spec.flags &= !drawable_flags::VISIBLE;
            seeded.host.set_flags(spec.handle, spec.flags);
        }
    }
    seeded.host.plan();
    compared += assert_model(&mut seeded, "rows freed and hidden");
    // read whole
    assert_eq!(
        seeded.host.begin_with(frame_flags::FULL_RESYNC),
        render_core::Status::Ok
    );
    seeded.new_inputs(0.5);
    seeded.host.plan();
    compared += assert_model(&mut seeded, "a frame read whole");
    assert!(seeded
        .host
        .ranges()
        .iter()
        .all(|range| range.flags == CHANGED));
    assert!(compared > 30_000, "{compared} instances compared");
}

#[test]
fn a_frame_read_whole_lists_the_same_and_every_range_is_changed() {
    let mut seeded = Seeded::new(5, 500, 4, 2);
    seeded.host.plan();
    let before = seeded.host.ranges();
    let rows_before: Vec<u32> = (0..seeded.host.core.frame.summary.instance_count)
        .map(|at| seeded.host.inst_row(at))
        .collect();
    assert_eq!(
        seeded.host.begin_with(frame_flags::FULL_RESYNC),
        render_core::Status::Ok
    );
    seeded.host.plan();
    let after = seeded.host.ranges();
    let rows_after: Vec<u32> = (0..seeded.host.core.frame.summary.instance_count)
        .map(|at| seeded.host.inst_row(at))
        .collect();
    assert_eq!(before, after);
    assert_eq!(rows_before, rows_after);
    assert!(after.iter().all(|range| range.flags == CHANGED));
    // and the frame after it, with nothing written, changes nothing
    seeded.host.begin();
    seeded.host.plan();
    assert!(seeded.host.ranges().iter().all(|range| range.flags == 0));
    assert_eq!(seeded.host.ranges().len(), after.len());
}

/// Every bit the stage wrote for one seeded scene over three frames, hashed (FNV-1a over table 10, then each
/// stream's entries where the range's batch has that stream).
const BITS: u64 = 0xdfbc_a9f2_3860_0ccb;

#[test]
fn the_scalar_and_the_simd_backend_write_the_same_bits() {
    let mut seeded = Seeded::new(7, 4099, 12, 3);
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    let mut mix = |word: u32| {
        for byte in word.to_le_bytes() {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    for frame in 0..3 {
        if frame > 0 {
            seeded.host.begin();
            seeded.new_inputs(0.4);
            seeded.move_rows(frame, 3);
        }
        seeded.host.plan();
        for range in seeded.host.ranges() {
            mix(u32::from(range.pass));
            mix(u32::from(range.flags));
            mix(range.batch);
            mix(range.first);
            mix(range.count);
            let flags = seeded.batch_flags[range.batch as usize];
            for at in range.first..range.first + range.count {
                mix(seeded.host.inst_row(at));
                for lane in seeded.host.inst_world(at) {
                    mix(lane.to_bits());
                }
                for lane in seeded.host.inst_prev(at) {
                    mix(lane.to_bits());
                }
                if flags & batch_flags::FADE != 0 {
                    mix(seeded.host.inst_fade(at).to_bits());
                }
                if flags & batch_flags::LIGHTMAP != 0 {
                    for lane in seeded.host.inst_st(at) {
                        mix(lane.to_bits());
                    }
                }
            }
        }
    }
    println!("backend {}: {hash:#018x}", myco_simd::BACKEND);
    assert_eq!(
        hash,
        BITS,
        "backend {}: the bits differ from the recorded ones ({hash:#018x})",
        myco_simd::BACKEND
    );
}
