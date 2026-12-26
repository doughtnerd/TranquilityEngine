//! The occlusion stage (task B5): off unless the host turns it on; on, the drawables it finds occluded in each view are
//! exactly those `vis-raster`, driven as the TypeScript drives it (the occluders chosen biggest on screen first within
//! the triangle budget, in world space; each group's world box tested), proves hidden; and the cases ADR 0543 names:
//! occluders in front of and behind, partly covered boxes, a box inside its occluder, a box at the near plane, several
//! views, an empty occluder list, more occluder triangles than the budget, the roles and the tier's limits.

mod occlusion_host;

use std::collections::BTreeSet;

use occlusion_host::common;
use occlusion_host::{capacities, cube, looking_z, placed, Host, Sequence};
use render_abi::{Drawable, Status};
use render_core::occlusion::{self, role, Buffer, OcclusionRow, OcclusionTier, OcclusionView};
use vis_raster::{Config, Occluders, Occlusion, View as RasterView};

const CUBE: u32 = 1;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];

fn tier(budget: u32, views: u32) -> OcclusionTier {
    OcclusionTier {
        buffer: Buffer::Low,
        budget,
        views,
    }
}

/// A scene of unit cubes placed and scaled, each its own occluder (`role`) and its own lone renderer (slot = index).
struct Scene {
    host: Host,
    handles: Vec<u32>,
}

impl Scene {
    /// `boxes`: each cube's centre, scale and role; `views` views looking along +z from each eye. Every slot drawn.
    fn new(
        boxes: &[([f32; 3], [f32; 3], u8)],
        eyes: &[[f64; 3]],
        budget: u32,
        views: u32,
    ) -> Scene {
        let mut host = Host::new(
            capacities(boxes.len() as u32, eyes.len() as u32, boxes.len() as u32),
            true,
        );
        host.tier(tier(budget, views));
        let (positions, indices, neighbors) = cube();
        host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
        host.begin(eyes.len() as u16);
        let mut handles = Vec::new();
        for (k, (at, scale, r)) in boxes.iter().enumerate() {
            let handle = host.drawable(UNIT, placed(*at, *scale), k as u32, 0);
            let id = k as u32 + 1;
            host.occluder(id, &[CUBE], UNIT, true);
            host.row(
                handle,
                OcclusionRow {
                    role: *r,
                    bounds: true,
                    occluder: id,
                },
            );
            handles.push(handle);
        }
        for (v, eye) in eyes.iter().enumerate() {
            let (matrix, planes, input) = looking_z(*eye, 16.0 / 9.0);
            host.view(v, v as u32 + 1, 0, matrix, planes, input);
            host.all_drawn(v);
        }
        Scene { host, handles }
    }

    /// The indices of the cubes occluded in view `view`.
    fn occluded(&self, view: u32) -> BTreeSet<usize> {
        let rows = self.host.occluded(view);
        self.handles
            .iter()
            .enumerate()
            .filter(|(_, &h)| rows.contains(&(common::row(h) as u32)))
            .map(|(k, _)| k)
            .collect()
    }

    fn occluders(&self, view: u32) -> Vec<usize> {
        self.host
            .occluders(view)
            .iter()
            .map(|&row| {
                self.handles
                    .iter()
                    .position(|&h| common::row(h) as u32 == row)
                    .unwrap()
            })
            .collect()
    }

    fn plan(&mut self) {
        self.host.plan();
    }

    fn next_frame(&mut self, views: u16) {
        self.host.begin(views);
    }
}

/// What `vis-raster` proves hidden in view `view` of `scene`, driven as the TypeScript drives it: every cube of role
/// `auto` or `occluder` a candidate (the cubes here are wide on screen), biggest (`r / max(d − r, near)`) first, ties
/// by index, each taken while its 12 triangles fit; each cube's own box (the core's `world_bounds`) tested. Returns
/// the indices hidden, of the cubes the cull kept in the view.
fn reference(
    scene: &mut Scene,
    boxes: &[([f32; 3], [f32; 3], u8)],
    eye: [f64; 3],
    view: u32,
    budget: u32,
) -> BTreeSet<usize> {
    let (matrix, _, input) = looking_z(eye, 16.0 / 9.0);
    let (positions, indices, neighbors) = cube();
    // candidates and their size on screen, from the sphere `RendererBounds` makes (f32 storage, f64 arithmetic)
    let mut sizes: Vec<(f64, usize)> = Vec::new();
    for (k, (at, scale, r)) in boxes.iter().enumerate() {
        if *r != role::AUTO && *r != role::OCCLUDER {
            continue;
        }
        let radius = ((3.0f64).sqrt() / 2.0
            * f64::from(scale[0])
                .abs()
                .max(f64::from(scale[1]).abs())
                .max(f64::from(scale[2]).abs())) as f32;
        let c = at.map(f64::from);
        let d =
            ((c[0] - eye[0]).powi(2) + (c[1] - eye[1]).powi(2) + (c[2] - eye[2]).powi(2)).sqrt();
        let d = (d - f64::from(radius)).max(input.near);
        sizes.push((f64::from(radius) / d, k));
    }
    sizes.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut left = budget;
    let (mut triangles, mut errors, mut nbrs) = (Vec::new(), Vec::new(), Vec::new());
    for &(_, k) in &sizes {
        if 12 > left {
            continue;
        }
        left -= 12;
        let base = errors.len() as u32;
        let (at, scale, _) = boxes[k];
        for t in 0..12 {
            for j in 0..3 {
                let v = indices[t * 3 + j] as usize * 3;
                for a in 0..3 {
                    let p = f64::from(scale[a]) * f64::from(positions[v + a]) + f64::from(at[a]);
                    triangles.push(p as f32);
                }
                nbrs.push(base + neighbors[t * 3 + j]);
            }
            errors.push(0.0f32);
        }
    }
    let mut hidden = vec![0u8; boxes.len()];
    let mut boxes6 = Vec::new();
    for &h in &scene.handles {
        let b: [f32; 8] = common::read(
            &mut scene.host.core,
            1,
            Drawable::world_bounds.index(),
            common::row(h),
        );
        boxes6.extend_from_slice(&[b[0], b[1], b[2], b[4], b[5], b[6]]);
    }
    if !errors.is_empty() {
        let mut raster = Occlusion::new(256, 128, Config::default());
        let view_ = RasterView::perspective(
            &matrix,
            eye.map(|x| x as f32),
            input.near as f32,
            input.far as f32,
            input.sx as f32,
            input.sy as f32,
        )
        .unwrap();
        raster
            .occlude(
                &view_,
                &Occluders {
                    triangles: &triangles,
                    errors: &errors,
                    neighbors: &nbrs,
                },
                &boxes6,
                &mut hidden,
            )
            .unwrap();
    }
    let mut out = BTreeSet::new();
    for (k, &h) in scene.handles.iter().enumerate() {
        let vis: u32 = common::read(
            &mut scene.host.core,
            1,
            Drawable::vis_mask.index(),
            common::row(h),
        );
        if hidden[k] != 0 && vis & (1 << view) != 0 {
            out.insert(k);
        }
    }
    out
}

#[test]
fn off_unless_turned_on_it_publishes_nothing() {
    let mut host = Host::new(capacities(4, 1, 4), false);
    host.tier(tier(1000, 1));
    let (positions, indices, neighbors) = cube();
    host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.begin(1);
    let wall = host.drawable(UNIT, placed([0.0, 0.0, 5.0], [20.0, 20.0, 0.5]), 0, 0);
    let behind = host.drawable(UNIT, placed([0.0, 0.0, 9.0], [1.0, 1.0, 1.0]), 1, 0);
    // set_row needs the room a reserve makes, which an off stage never makes
    assert_eq!(
        occlusion::set_row(&mut host.core.occlusion, wall, OcclusionRow::default()),
        Status::BadArgument
    );
    host.occluder(1, &[CUBE], UNIT, true);
    let (matrix, planes, input) = looking_z([0.0; 3], 1.0);
    host.view(0, 1, 0, matrix, planes, input);
    host.all_drawn(0);
    host.plan();
    let out = host.core.frame.occlusion;
    assert_eq!(
        (out.views, out.rows, out.tested, out.occluded_count),
        (0, 0, 0, 0)
    );
    assert!(host.occluded(0).is_empty());

    // turned on, the next frame_begin reserves and the frame occludes; turned off again, nothing
    occlusion::set_occluding(&mut host.core.occlusion, true);
    host.begin(1);
    for h in [wall, behind] {
        host.row(
            h,
            OcclusionRow {
                role: role::AUTO,
                bounds: true,
                occluder: 1,
            },
        );
    }
    host.all_drawn(0);
    host.plan();
    assert_eq!(host.occluded(0), vec![common::row(behind) as u32]);
    occlusion::set_occluding(&mut host.core.occlusion, false);
    host.plan();
    assert_eq!(host.core.frame.occlusion.views, 0);
}

#[test]
fn seeded_scenes_occlude_what_vis_raster_proves_hidden() {
    let mut checked = 0;
    let mut hidden_total = 0;
    for seed in 1..=12u64 {
        let mut r = Sequence::new(seed * 7919);
        let mut boxes = Vec::new();
        // walls near, boxes beyond: some in front of their wall, some behind, some beside, some inside
        for _ in 0..4 {
            boxes.push((
                [
                    r.between(-6.0, 6.0),
                    r.between(-3.0, 3.0),
                    r.between(4.0, 10.0),
                ],
                [
                    r.between(4.0, 12.0),
                    r.between(3.0, 8.0),
                    r.between(0.2, 0.8),
                ],
                role::OCCLUDER,
            ));
        }
        for _ in 0..28 {
            let s = r.between(0.3, 2.0);
            let roles = [role::AUTO, role::OCCLUDER, role::OCCLUDEE, role::AUTO];
            boxes.push((
                [
                    r.between(-10.0, 10.0),
                    r.between(-5.0, 5.0),
                    r.between(2.0, 30.0),
                ],
                [s, s * r.between(0.7, 1.3), s * r.between(0.7, 1.3)],
                roles[(r.next() * 4.0) as usize % 4],
            ));
        }
        let eyes: Vec<[f64; 3]> = (0..3)
            .map(|_| {
                [
                    f64::from(r.between(-2.0, 2.0)),
                    f64::from(r.between(-1.0, 1.0)),
                    f64::from(r.between(-2.0, 1.0)),
                ]
            })
            .collect();
        // a budget of every occluder, and one of a few: more occluder triangles than it holds
        let budget = if seed % 2 == 0 { 10_000 } else { 12 * 3 + 6 };
        let mut scene = Scene::new(&boxes, &eyes, budget, 3);
        scene.plan();
        for (v, eye) in eyes.iter().enumerate() {
            let expected = reference(&mut scene, &boxes, *eye, v as u32, budget);
            assert_eq!(scene.occluded(v as u32), expected, "seed {seed} view {v}");
            let occluders = scene.occluders(v as u32).len() as u32;
            assert!(
                occluders * 12 <= budget,
                "seed {seed} view {v}: {occluders} occluders"
            );
            hidden_total += expected.len();
            checked += 1;
        }
    }
    assert_eq!(checked, 36);
    assert!(hidden_total > 50, "drawables hidden: {hidden_total}");
}

#[test]
fn a_box_behind_a_wall_is_hidden_and_one_in_front_inside_beside_or_at_the_near_plane_is_not() {
    let boxes = [
        ([0.0, 0.0, 6.0], [14.0, 9.0, 0.5], role::AUTO), // 0 the wall
        ([0.5, 0.3, 12.0], [1.0, 1.0, 1.0], role::AUTO), // 1 behind it
        ([0.0, 0.0, 3.0], [0.5, 0.5, 0.5], role::OCCLUDEE), // 2 in front of it
        ([0.0, 0.0, 6.0], [1.0, 1.0, 0.3], role::OCCLUDEE), // 3 inside it
        ([13.5, 0.0, 12.0], [1.0, 1.0, 1.0], role::OCCLUDEE), // 4 behind its edge: partly covered
        ([0.05, 0.0, 0.12], [0.1, 0.1, 0.1], role::OCCLUDEE), // 5 at the near plane
        ([0.0, 0.0, 20.0], [3.0, 3.0, 3.0], role::NONE), // 6 behind it, never hidden
        ([12.0, 0.0, 6.0], [1.0, 1.0, 1.0], role::OCCLUDEE), // 7 beside it
    ];
    let mut scene = Scene::new(&boxes, &[[0.0; 3]], 10_000, 1);
    scene.plan();
    assert_eq!(scene.occluded(0), BTreeSet::from([1]));
    // the wall drew; the cube behind it (wide on screen) too, an occluder that hides nothing
    assert_eq!(scene.occluders(0), vec![0, 1]);
    let out = scene.host.core.frame.occlusion;
    assert_eq!(out.occluded_count, 1);
    assert_eq!(out.tested, 7, "every cube but the one of role none");
}

#[test]
fn an_occluder_behind_what_it_would_hide_hides_nothing_and_an_empty_list_hides_nothing() {
    // the wall behind the box, from the first eye; the second eye beyond both, looking away: no occluder in front
    let boxes = [
        ([0.0, 0.0, 12.0], [14.0, 9.0, 0.5], role::OCCLUDER),
        ([0.0, 0.0, 6.0], [1.0, 1.0, 1.0], role::OCCLUDEE),
    ];
    let mut scene = Scene::new(&boxes, &[[0.0; 3], [0.0, 0.0, 30.0]], 10_000, 2);
    // the selection puts both off screen in the second view
    scene.host.input(1, 0, 0, 1);
    scene.host.input(1, 1, 0, 1);
    scene.plan();
    assert!(scene.occluded(0).is_empty());
    assert!(scene.occluded(1).is_empty());
    assert!(
        scene.occluders(1).is_empty(),
        "nothing in front of the second eye"
    );
}

#[test]
fn the_budget_takes_the_biggest_first_and_skips_what_does_not_fit() {
    // three walls one behind another, each smaller on screen; a budget of two cubes and a half takes the first two
    let boxes = [
        ([0.0, 0.0, 4.0], [6.0, 4.0, 0.2], role::OCCLUDER),
        ([0.0, 0.0, 8.0], [6.0, 4.0, 0.2], role::OCCLUDER),
        ([0.0, 0.0, 12.0], [6.0, 4.0, 0.2], role::OCCLUDER),
    ];
    let mut scene = Scene::new(&boxes, &[[0.0; 3]], 30, 1);
    scene.plan();
    assert_eq!(scene.occluders(0), vec![0, 1]);
    let mut scene = Scene::new(&boxes, &[[0.0; 3]], 11, 1);
    scene.plan();
    assert!(
        scene.occluders(0).is_empty(),
        "no cube fits in 11 triangles"
    );
    assert!(scene.occluded(0).is_empty());
}

#[test]
fn the_tier_runs_its_views_a_frame_and_a_view_that_does_not_ask_runs_none() {
    let boxes = [
        ([0.0, 0.0, 6.0], [14.0, 9.0, 0.5], role::OCCLUDER),
        ([0.0, 0.0, 12.0], [1.0, 1.0, 1.0], role::OCCLUDEE),
    ];
    let eyes = [[0.0; 3], [0.2, 0.0, 0.0], [-0.2, 0.0, 0.0]];
    let mut scene = Scene::new(&boxes, &eyes, 10_000, 2);
    scene.plan();
    let hid: Vec<usize> = (0..3).map(|v| scene.occluded(v).len()).collect();
    assert_eq!(hid, vec![1, 1, 0], "the tier's two views");
    // the second view does not ask: the third runs in its place
    scene.next_frame(3);
    let (matrix, planes, mut input) = looking_z(eyes[1], 16.0 / 9.0);
    input.occlude = false;
    scene.host.view(1, 2, 0, matrix, planes, input);
    scene.plan();
    let hid: Vec<usize> = (0..3).map(|v| scene.occluded(v).len()).collect();
    assert_eq!(hid, vec![1, 0, 1]);
    // a tier without a buffer occludes nothing
    scene.host.tier(OcclusionTier {
        buffer: Buffer::Off,
        budget: 10_000,
        views: 2,
    });
    scene.next_frame(3);
    scene.plan();
    assert_eq!(scene.host.core.frame.occlusion.views, 0);
}

#[test]
fn a_group_is_tested_whole_and_its_drawables_share_the_answer() {
    let mut host = Host::new(capacities(4, 1, 4), true);
    host.tier(tier(10_000, 1));
    let (positions, indices, neighbors) = cube();
    host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.begin(1);
    let wall = host.drawable(UNIT, placed([0.0, 0.0, 6.0], [14.0, 9.0, 0.5]), 0, 0);
    // group row 3: two drawables, one behind the wall, one beside it: the group's box is not hidden
    let a = host.drawable(UNIT, placed([0.0, 0.0, 12.0], [1.0, 1.0, 1.0]), 1, 3);
    let b = host.drawable(UNIT, placed([16.0, 0.0, 12.0], [1.0, 1.0, 1.0]), 2, 3);
    // group row 4: two drawables, both behind it
    let c = host.drawable(UNIT, placed([-1.0, 0.0, 12.0], [1.0, 1.0, 1.0]), 3, 4);
    host.occluder(1, &[CUBE], UNIT, true);
    host.row(
        wall,
        OcclusionRow {
            role: role::OCCLUDER,
            bounds: true,
            occluder: 1,
        },
    );
    for h in [a, b, c] {
        host.row(
            h,
            OcclusionRow {
                role: role::OCCLUDEE,
                bounds: true,
                occluder: 0,
            },
        );
    }
    let (matrix, planes, input) = looking_z([0.0; 3], 16.0 / 9.0);
    host.view(0, 1, 0, matrix, planes, input);
    host.all_drawn(0);
    host.plan();
    assert_eq!(host.occluded(0), vec![common::row(c) as u32]);
    // b moves behind the wall too: the whole group 3 is hidden
    host.begin(1);
    host.set_world(b, placed([1.0, 0.5, 13.0], [1.0, 1.0, 1.0]));
    host.all_drawn(0);
    host.plan();
    let rows: Vec<u32> = [a, b, c].iter().map(|&h| common::row(h) as u32).collect();
    assert_eq!(host.occluded(0), rows);
    // a drawable of role none keeps its whole group drawn
    host.begin(1);
    host.row(
        b,
        OcclusionRow {
            role: role::NONE,
            bounds: true,
            occluder: 0,
        },
    );
    host.all_drawn(0);
    host.plan();
    assert_eq!(host.occluded(0), vec![common::row(c) as u32]);
}

#[test]
fn the_selection_s_answer_keeps_rows_out_and_a_hosts_own_occlusion_does_not() {
    let boxes = [
        ([0.0, 0.0, 6.0], [14.0, 9.0, 0.5], role::OCCLUDER),
        ([0.0, 0.0, 12.0], [1.0, 1.0, 1.0], role::OCCLUDEE),
        ([1.5, 0.0, 12.0], [1.0, 1.0, 1.0], role::OCCLUDEE),
    ];
    let mut scene = Scene::new(&boxes, &[[0.0; 3]], 10_000, 1);
    scene.host.input(0, 1, 0, 2); // the host's own occlusion: tested again
    scene.host.input(0, 2, 255, 0); // culled by LOD: not tested
    scene.plan();
    assert_eq!(scene.occluded(0), BTreeSet::from([1]));
    // the wall off screen by the selection: no occluder
    scene.next_frame(1);
    scene.host.input(0, 0, 0, 1);
    scene.host.input(0, 2, 0, 0);
    scene.plan();
    assert!(scene.occluded(0).is_empty());
}

#[test]
fn a_row_set_for_an_earlier_generation_reads_as_an_occludee() {
    let boxes = [
        ([0.0, 0.0, 6.0], [14.0, 9.0, 0.5], role::OCCLUDER),
        ([0.0, 0.0, 12.0], [1.0, 1.0, 1.0], role::NONE),
    ];
    let mut scene = Scene::new(&boxes, &[[0.0; 3]], 10_000, 1);
    scene.plan();
    assert!(scene.occluded(0).is_empty(), "role none");
    // the row is freed and made again: its input was for the old generation
    let old = scene.handles[1];
    scene.host.free(old);
    scene.next_frame(1); // a row freed goes at the next plan, and is made again after it
    scene.plan();
    scene.next_frame(1);
    let new = scene
        .host
        .drawable(UNIT, placed([0.0, 0.0, 12.0], [1.0, 1.0, 1.0]), 1, 0);
    assert_eq!(common::row(new), common::row(old));
    scene.handles[1] = new;
    scene.host.all_drawn(0);
    scene.plan();
    assert_eq!(scene.occluded(0), BTreeSet::from([1]));
    // and the occluder input of a freed wall goes with it
    let wall = scene.handles[0];
    scene.host.free(wall);
    scene.next_frame(1);
    scene.plan();
    scene.next_frame(1);
    let again = scene
        .host
        .drawable(UNIT, placed([0.0, 0.0, 6.0], [14.0, 9.0, 0.5]), 0, 0);
    scene.handles[0] = again;
    scene.host.all_drawn(0);
    scene.plan();
    assert!(
        scene.occluded(0).is_empty(),
        "no occluder: the new wall has none set"
    );
}

#[test]
fn the_setters_refuse_what_they_cannot_hold() {
    let mut state = occlusion::OcclusionState::default();
    let view = OcclusionView::default();
    assert_eq!(
        occlusion::set_view(&mut state, occlusion::MAX_VIEWS, view),
        Status::BadArgument
    );
    assert_eq!(occlusion::set_view(&mut state, 0, view), Status::Ok);
    assert_eq!(
        occlusion::set_geometry(
            &mut state,
            0,
            &[0.0; 3],
            &[0, 0, 0],
            &[0.0],
            &[u32::MAX; 3],
            0.0
        ),
        Status::BadArgument
    );
    assert_eq!(
        occlusion::set_geometry(
            &mut state,
            1,
            &[0.0; 3],
            &[0, 0, 1],
            &[0.0],
            &[u32::MAX; 3],
            0.0
        ),
        Status::BadArgument,
        "an index past the positions"
    );
    assert_eq!(
        occlusion::set_geometry(
            &mut state,
            1,
            &[0.0; 3],
            &[0, 0, 0],
            &[0.0, 0.0],
            &[u32::MAX; 3],
            0.0
        ),
        Status::BadArgument,
        "lengths that disagree"
    );
    assert_eq!(
        occlusion::set_geometry(
            &mut state,
            1,
            &[0.0; 3],
            &[0, 0, 0],
            &[0.0],
            &[u32::MAX; 3],
            0.0
        ),
        Status::Ok
    );
    assert_eq!(
        occlusion::set_occluder(&mut state, 0, &[1], UNIT, true),
        Status::BadArgument
    );
    assert_eq!(
        occlusion::set_occluder(&mut state, 2, &[1], UNIT, true),
        Status::Ok
    );
    let mut host = Host::new(capacities(2, 1, 2), true);
    host.begin(1);
    let h = host.drawable(UNIT, placed([0.0; 3], [1.0; 3]), 0, 0);
    let bad = OcclusionRow {
        role: 4,
        ..OcclusionRow::default()
    };
    assert_eq!(
        occlusion::set_row(&mut host.core.occlusion, h, bad),
        Status::BadArgument
    );
    assert_eq!(
        occlusion::set_row(&mut host.core.occlusion, 0, OcclusionRow::default()),
        Status::BadArgument
    );
}
