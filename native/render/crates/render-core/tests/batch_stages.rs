//! The batching stage with inputs from the core's stages (task B6a): the levels the level-of-detail stage publishes
//! (`LodOut`, by drawable row) and the rows the occlusion stage hides (`OcclusionOut`), in place of the host's view
//! inputs (table 6, by slot). One test a clause of `batch/mod.rs`' "Inputs from the core's stages"; the seeded
//! scenes against `MeshBatches` are `batch_vectors.rs`'.

mod batch_host;

use batch_host::stages::Stages;
use batch_host::{
    capacities, row, translation, Host, Input, DRAWN, FADES, KIND_CASTERS, KIND_VIEW, NONE,
    SEEN_ONLY,
};
use render_abi::tables::{batch_flags, range_flags};

const ALL_LAYERS: u32 = 0xFFFF_FFFF;

/// A host with room for 16 drawables, 16 batches and 16 slots a view, and the stages' columns for its rows.
fn host(views: u16, passes: u16) -> (Host, Stages) {
    let host = Host::new(
        capacities(16, 16, u32::from(views), u32::from(passes), 16, 64, 32),
        views,
        passes,
    );
    let stages = Stages::new(u32::from(views), host.capacities.drawables);
    (host, stages)
}

/// A drawable with `flags` whose levels 0, 1 and 2 draw (and cast with) `batches`, at slot `slot`.
fn leveled(host: &mut Host, flags: u16, batches: [u32; 3], slot: u32) -> u32 {
    let handle = host.drawable(flags, batches[0], translation(slot as f32, 0.0, 0.0));
    let mut levels = [batches[2]; 8];
    levels[..3].copy_from_slice(&batches);
    host.set_levels(handle, levels);
    host.set_casters(handle, levels);
    host.set_slot(handle, slot);
    handle
}

#[test]
fn the_levels_are_the_level_of_detail_stage_s_by_drawable_row_in_each_view() {
    let (mut host, mut stages) = host(2, 3);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 1, ALL_LAYERS);
    host.pass(2, KIND_CASTERS, 0, 1, ALL_LAYERS);
    let b = [host.batch(0), host.batch(0), host.batch(0)];
    // the slots are not the rows: row 1 has slot 5, row 2 slot 3
    let a = leveled(&mut host, FADES, b, 5);
    let c = leveled(&mut host, FADES, b, 3);
    // the host says level 0 everywhere, the stage something else
    for view in 0..2 {
        host.input(view, 5, Input::at(0));
        host.input(view, 3, Input::at(0));
    }
    stages.set_levels(0, row(a), Input::at(1));
    stages.set_levels(0, row(c), Input::at(2));
    stages.set_levels(1, row(a), Input::at(2).casting(1));
    stages.set_levels(1, row(c), Input::at(NONE).casting(NONE));
    host.plan_with(stages.lod(), stages.occlusion());

    assert_eq!(host.rows_of(0, b[1]), [row(a)]);
    assert_eq!(host.rows_of(0, b[2]), [row(c)]);
    assert!(host.rows_of(0, b[0]).is_empty());
    assert_eq!(host.rows_of(1, b[2]), [row(a)]);
    assert_eq!(host.pass_lists(1).len(), 1);
    // the casters pass reads its view's caster levels: view 1 casts `a` at level 1, `c` not at all
    assert_eq!(host.pass_lists(2), [(row(b[1]), vec![row(a)])]);
}

#[test]
fn a_crossfade_is_read_where_the_row_s_fading_bit_is_set() {
    let (mut host, mut stages) = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let (near, near_twin) = host.fading_batch(0);
    let (far, far_twin) = host.fading_batch(0);
    let a = leveled(&mut host, FADES, [near, far, far], 0);
    let c = leveled(&mut host, FADES, [near, far, far], 1);
    // `a` fades from far to near; `c`'s columns say a fade too but its bit is clear (two equal levels): steady
    stages.set_levels(0, row(a), Input::fading(0, 1, -0.25));
    stages.set_levels(0, row(c), Input::fading(0, 0, -0.25));
    host.plan_with(stages.lod(), stages.occlusion());
    assert_eq!(host.listed(0, near_twin), [(row(a), -0.25)]);
    assert_eq!(host.listed(0, far_twin), [(row(a), 0.25)]);
    assert_eq!(host.rows_of(0, near), [row(c)]);
    assert!(host.rows_of(0, far).is_empty());
}

#[test]
fn a_row_the_occlusion_stage_hides_is_hidden_beside_those_the_host_hides() {
    let (mut host, mut stages) = host(2, 3);
    // view 0's pass lists only what it sees; view 1's keeps the unseen instances of a GPU-culled batch
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, 0, 1, ALL_LAYERS);
    host.pass(2, KIND_CASTERS, 0, 0, ALL_LAYERS);
    let culled = host.batch(batch_flags::GPU_CULLED | batch_flags::CAST_SHADOW);
    let b = [culled; 3];
    let seen = leveled(&mut host, FADES, b, 0);
    let occluded = leveled(&mut host, FADES, b, 1);
    let off_screen = leveled(&mut host, FADES, b, 2);
    for view in 0..2 {
        host.input(view, 0, Input::at(0));
        host.input(view, 1, Input::at(0));
        host.input(view, 2, Input::at(0).hidden(1));
    }
    stages.set_occluded(0, row(occluded), true);
    stages.set_occluded(1, row(occluded), true);
    // the host's levels, the stage's occlusion
    host.plan_with(Default::default(), stages.occlusion());
    assert_eq!(host.rows_of(0, culled), [row(seen)]);
    assert_eq!(
        host.rows_of(1, culled),
        [row(seen), row(occluded), row(off_screen)]
    );
    // the casters do not read `hidden`
    assert_eq!(host.rows_of(2, culled).len(), 3);

    // the stage tested view 0 only: view 1 sees what the host says it sees
    host.begin();
    let mut one = Stages::new(1, host.capacities.drawables);
    one.set_occluded(0, row(occluded), true);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 1, ALL_LAYERS);
    host.plan_with(Default::default(), one.occlusion());
    assert_eq!(host.rows_of(0, culled), [row(seen)]);
    assert_eq!(host.rows_of(1, culled), [row(seen), row(occluded)]);
}

#[test]
fn a_view_the_level_of_detail_stage_has_no_block_for_reads_every_row_as_one_without_a_slot() {
    let (mut host, mut stages) = host(2, 2);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 1, ALL_LAYERS);
    let b = [host.batch(0), host.batch(0), host.batch(0)];
    let a = leveled(&mut host, DRAWN, b, 0);
    host.input(0, 0, Input::at(2));
    host.input(1, 0, Input::at(2));
    stages.set_levels(0, row(a), Input::at(1));
    let mut lod = stages.lod();
    lod.views = 1;
    host.plan_with(lod, stages.occlusion());
    assert_eq!(host.rows_of(0, b[1]), [row(a)]);
    // view 1: level 0, not the host's 2
    assert_eq!(host.rows_of(1, b[0]), [row(a)]);
}

#[test]
fn frames_from_the_stages_flag_only_the_ranges_that_changed_and_the_stubs_list_as_before() {
    let (mut host, mut stages) = host(1, 1);
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    let b = [host.batch(0), host.batch(0), host.batch(0)];
    let a = leveled(&mut host, DRAWN, b, 0);
    let c = leveled(&mut host, DRAWN, b, 1);
    host.input(0, 0, Input::at(0));
    host.input(0, 1, Input::at(0));
    stages.set_levels(0, row(a), Input::at(1));
    stages.set_levels(0, row(c), Input::at(2));
    host.plan_with(stages.lod(), stages.occlusion());
    let first = host.ranges();
    assert!(first.iter().all(|r| r.flags == range_flags::CHANGED));

    // the same levels: the frame walks its rows again, and no range is changed
    host.begin();
    host.plan_with(stages.lod(), stages.occlusion());
    let again = host.ranges();
    assert_eq!(again.len(), first.len());
    assert!(again.iter().all(|r| r.flags == 0), "{again:?}");

    // `c` changes level: only the ranges it leaves and joins are changed
    host.begin();
    stages.set_levels(0, row(c), Input::at(1));
    host.plan_with(stages.lod(), stages.occlusion());
    assert_eq!(host.rows_of(0, b[1]), [row(a), row(c)]);
    assert!(host.range(0, b[2]).is_none());
    assert_eq!(host.range(0, b[1]).unwrap().flags, range_flags::CHANGED);

    // back to the stubs (the host's levels: 0 for both), through `frame::plan`, then a frame with nothing new
    host.begin();
    host.plan();
    assert_eq!(host.rows_of(0, b[0]), [row(a), row(c)]);
    assert_eq!(host.ranges().len(), 1);
    host.begin();
    host.plan();
    assert_eq!(host.ranges()[0].flags, 0);
}
