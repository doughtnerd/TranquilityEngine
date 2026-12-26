//! The cascade passes (pass rows of kind 2, ruling R46) through `casters::run`: which of the casters pass's instances
//! a cascade keeps (the rule of ADR 0739, `visibility/casterCulling.ts` and `vis-cull`), the split by `which` and by
//! the `clusters` flag, where the ranges and the instances go in the two lists, and full lists.
//!
//! The rule's oracle is `casters_host::kept`, the rule written out for one box in 32-bit arithmetic as
//! `casterCulling.ts`'s `ScriptCasterCore` writes it. `casterCulling.test.ts` checks that script against `vis-cull`
//! on 2,000 boxes from a fixed sequence; the first test here makes the same boxes, planes and size.

mod casters_host;

use casters_host::cull_host::common::row;
use casters_host::cull_host::{cube, translation, vectors, Sequence};
use casters_host::{capacities, kept, Cascade, Host};
use render_abi::tables::{batch_flags, pass_flags, pass_which, range_flags};
use render_abi::{drawable_flags, frame_flags};

/// A cascade view that keeps everything.
fn everything() -> Cascade {
    Cascade {
        planes: Vec::new(),
        size: [0.0; 4],
    }
}

/// A cascade view that keeps the boxes reaching `x <= most`.
fn left_of(most: f32) -> Cascade {
    Cascade {
        planes: vec![-1.0, 0.0, 0.0, most],
        size: [0.0; 4],
    }
}

/// The sequence of `casterCulling.test.ts`, in doubles as JavaScript computes it.
struct Doubles(u64);

impl Doubles {
    fn next(&mut self) -> f64 {
        self.0 = self.0 * 16807 % 2147483647;
        self.0 as f64 / 2147483647.0
    }
}

#[test]
fn the_cascades_keep_what_the_rule_keeps_of_adr_0739s_boxes() {
    // the 2,000 boxes, the 9 planes and the size of `casterCulling.test.ts` ("gives one answer in both")
    const N: usize = 2000;
    let mut r = Doubles(7);
    let cubes: Vec<[f64; 4]> = (0..N)
        .map(|_| {
            let (x, y, z) = (
                r.next() * 80.0 - 40.0,
                r.next() * 80.0 - 40.0,
                r.next() * 80.0 - 40.0,
            );
            [x, y, z, 0.2 + r.next() * 3.0]
        })
        .collect();
    let mut planes = Vec::new();
    for _ in 0..9 {
        let (a, b, c) = (r.next() - 0.5, r.next() - 0.5, r.next() - 0.5);
        let l = (a * a + b * b + c * c).sqrt();
        planes.extend([
            (a / l) as f32,
            (b / l) as f32,
            (c / l) as f32,
            (8.0 + r.next() * 20.0) as f32,
        ]);
    }
    let size = [3.0, 4.0, 5.0, 0.05];
    // the boxes as the script and `vis-cull` hold them: 32-bit columns
    let exact: Vec<[f32; 6]> = cubes
        .iter()
        .map(|&[x, y, z, h]| {
            [
                (x - h) as f32,
                (y - h) as f32,
                (z - h) as f32,
                (x + h) as f32,
                (y + h) as f32,
                (z + h) as f32,
            ]
        })
        .collect();

    let mut host = Host::new(capacities(N as u32, 2, N as u32, 16, 3 * N as u32));
    host.cascades = vec![
        Cascade {
            planes: planes.clone(),
            size: [0.0; 4],
        },
        Cascade {
            planes: planes.clone(),
            size,
        },
    ];
    // moving passes over moving casters: the one pass that tests every plane a view holds (R113: a pass whose layer
    // may be kept tests the box's six alone)
    let by_planes = host.cascade_pass(0, pass_which::MOVING, 0);
    let by_size = host.cascade_pass(1, pass_which::MOVING, 0);
    host.begin();
    // each box is a drawable: a mesh of half-size 1, scaled and placed
    let batch = host.plain_batch(cube(1.0));
    let handles: Vec<u32> = cubes
        .iter()
        .map(|&[x, y, z, h]| {
            let mut world = translation(x as f32, y as f32, z as f32);
            world[0] = h as f32;
            world[5] = h as f32;
            world[10] = h as f32;
            host.caster(batch, world, drawable_flags::SKINNED)
        })
        .collect();
    let out = host.run();
    assert_eq!(out.cascade_passes, 2);
    assert!(!out.truncated);

    for (pass, size) in [(by_planes, [0.0; 4]), (by_size, size)] {
        let drawn = host.drawn(pass);
        // one answer with the rule on the boxes the core holds (`world_bounds`, rounded outwards, R47)
        let core: Vec<u32> = handles
            .iter()
            .filter(|&&handle| kept(&host.bounds(handle), &planes, size))
            .map(|&handle| row(handle) as u32)
            .collect();
        assert_eq!(drawn, core);
        // and with the oracle on the boxes TypeScript holds
        let oracle: Vec<u32> = handles
            .iter()
            .zip(&exact)
            .filter(|(_, exact)| kept(exact, &planes, size))
            .map(|(&handle, _)| row(handle) as u32)
            .collect();
        let only_core = drawn.iter().filter(|row| !oracle.contains(row)).count();
        let only_oracle = oracle.iter().filter(|row| !drawn.contains(row)).count();
        println!(
            "ADR 0739's 2,000 boxes, pass {pass}: the core keeps {}, the oracle {}; only the core {only_core}, only the oracle {only_oracle}",
            drawn.len(),
            oracle.len()
        );
        assert!(oracle.len() > 100 && N - oracle.len() > 100);
        // never one fewer than TypeScript keeps
        assert_eq!(only_oracle, 0);
        assert_eq!(only_core, 0);
    }
}

#[test]
fn one_answer_with_the_rule_at_100000_casters() {
    const N: usize = 100_000;
    const MESHES: usize = 40;
    let v = vectors(23, N, MESHES, 0, 300.0);
    let mut r = Sequence::new(101);
    // 16, 6 and 9 planes; the last two leave small casters out
    let mut cascade = |count: usize, reach: (f32, f32), threshold: f32| {
        let mut planes = Vec::new();
        for _ in 0..count {
            let (a, b, c) = (
                r.between(-0.5, 0.5),
                r.between(-0.5, 0.5),
                r.between(-0.5, 0.5),
            );
            let length = (a * a + b * b + c * c).sqrt().max(1e-3);
            planes.extend([
                a / length,
                b / length,
                c / length,
                300.0 * r.between(reach.0, reach.1),
            ]);
        }
        let eye = [
            r.between(-100.0, 100.0),
            r.between(-100.0, 100.0),
            r.between(-100.0, 100.0),
        ];
        Cascade {
            planes,
            size: [eye[0], eye[1], eye[2], threshold],
        }
    };
    let cascades = vec![
        cascade(16, (0.6, 1.4), 0.0),
        cascade(6, (0.1, 0.6), 0.02),
        cascade(9, (0.3, 0.9), 0.03),
    ];

    let mut host = Host::new(capacities(
        N as u32,
        MESHES as u32,
        N as u32,
        256,
        4 * N as u32,
    ));
    host.cascades = cascades.clone();
    // moving passes over moving casters, which test every plane a view holds (R113)
    let passes: Vec<usize> = (0..3)
        .map(|view| host.cascade_pass(view, pass_which::MOVING, 0))
        .collect();
    host.begin();
    let batches: Vec<u32> = v
        .locals
        .iter()
        .map(|&local| host.plain_batch(local))
        .collect();
    let handles: Vec<u32> = v
        .worlds
        .iter()
        .zip(&v.mesh_of)
        .map(|(&world, &mesh)| {
            host.caster(batches[mesh], world, drawable_flags::SKINNED)
        })
        .collect();
    let out = host.run();
    assert_eq!(out.casters as usize, N);
    assert!(!out.truncated);

    // the casters pass's order: batch row, then drawable row
    let mut order: Vec<(u32, u32)> = handles
        .iter()
        .zip(&v.mesh_of)
        .map(|(&handle, &mesh)| (row(batches[mesh]) as u32, row(handle) as u32))
        .collect();
    order.sort_unstable();
    let mut total = 0;
    for (&pass, cascade) in passes.iter().zip(&cascades) {
        let expected: Vec<u32> = order
            .iter()
            .filter(|&&(_, drawable)| {
                kept(
                    &host.bounds_at(drawable as usize),
                    &cascade.planes,
                    cascade.size,
                )
            })
            .map(|&(_, drawable)| drawable)
            .collect();
        let drawn = host.drawn(pass);
        println!("100,000 casters, pass {pass}: {} kept", drawn.len());
        assert!(
            expected.len() > 1000 && N - expected.len() > 1000,
            "{}",
            expected.len()
        );
        assert!(drawn == expected, "pass {pass} differs from the rule");
        total += drawn.len();
    }
    assert_eq!(out.instances as usize, N + total);
    assert_eq!(host.summary().instance_count, out.instances);
}

#[test]
fn a_pass_takes_the_still_casters_or_the_moving_ones() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.settle = 3;
    host.cascades = vec![left_of(4.6)];
    let all = host.cascade_pass(0, pass_which::ALL, 0);
    let still = host.cascade_pass(0, pass_which::STILL, 0);
    let moving = host.cascade_pass(0, pass_which::MOVING, 0);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    // at x = 0 to 6: the last is outside the cascade, the one before reaches it
    let casters: Vec<u32> = (0..7)
        .map(|i| host.caster(batch, translation(i as f32, 0.0, 0.0), 0))
        .collect();
    let skinned = host.caster(batch, translation(1.0, 3.0, 0.0), drawable_flags::SKINNED);
    host.run();
    let rows = |handles: &[u32]| handles.iter().map(|&h| row(h) as u32).collect::<Vec<_>>();
    let inside = rows(&[
        casters[0], casters[1], casters[2], casters[3], casters[4], casters[5], skinned,
    ]);
    assert_eq!(host.drawn(all), inside);
    assert_eq!(host.drawn(still), rows(&casters[..6]));
    assert_eq!(host.drawn(moving), rows(&[skinned]));

    // two move, one of them out of the cascade
    host.frame(|host| {
        host.set_world(casters[2], translation(2.0, 1.0, 0.0));
        host.set_world(casters[4], translation(40.0, 0.0, 0.0));
    });
    assert_eq!(
        host.drawn(all),
        rows(&[casters[0], casters[1], casters[2], casters[3], casters[5], skinned])
    );
    assert_eq!(
        host.drawn(still),
        rows(&[casters[0], casters[1], casters[3], casters[5]])
    );
    assert_eq!(host.drawn(moving), rows(&[casters[2], skinned]));
    // the two parts are the whole
    let out = host.core.frame.casters;
    let spans = out.spans();
    assert_eq!(
        spans[still].instances + spans[moving].instances,
        spans[all].instances
    );

    // settled again (twice three frames after the move): back among the still
    for _ in 0..6 {
        host.frame(|_| {});
    }
    assert_eq!(host.drawn(moving), rows(&[skinned]));
    assert_eq!(
        host.drawn(still),
        rows(&[casters[0], casters[1], casters[2], casters[3], casters[5]])
    );
}

#[test]
fn the_passes_a_layer_may_be_kept_from_test_the_box_planes_alone_and_the_moving_one_the_shadowed_sides_too() {
    // task C18: the plan writes the camera's shadowed sides after a cascade's six box planes. R113: a still pass and a
    // pass of every caster (whose layers the cache keeps) test the six alone; the moving pass the sides too. Babylon's
    // `cascadeCasterList` tests them unless `which` is "still" (`shadowCulling.ts`): two maps by cache history
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.settle = 3;
    let mut planes = Vec::new();
    for _ in 0..6 {
        // six box planes that keep everything here
        planes.extend_from_slice(&[1.0, 0.0, 0.0, 1000.0]);
    }
    // a side: the boxes reaching x <= 4.6
    planes.extend_from_slice(&[-1.0, 0.0, 0.0, 4.6]);
    host.cascades = vec![Cascade {
        planes,
        size: [0.0; 4],
    }];
    let all = host.cascade_pass(0, pass_which::ALL, 0);
    let still = host.cascade_pass(0, pass_which::STILL, 0);
    let moving = host.cascade_pass(0, pass_which::MOVING, 0);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    let casters: Vec<u32> = (0..7)
        .map(|i| host.caster(batch, translation(i as f32, 0.0, 0.0), 0))
        .collect();
    let near = host.caster(batch, translation(1.0, 3.0, 0.0), drawable_flags::SKINNED);
    let far = host.caster(batch, translation(6.0, 3.0, 0.0), drawable_flags::SKINNED);
    host.run();
    let rows = |handles: &[u32]| handles.iter().map(|&h| row(h) as u32).collect::<Vec<_>>();
    // the still pass and the pass of every caster keep the casters past the side; the moving pass leaves them out
    assert_eq!(host.drawn(still), rows(&casters));
    assert_eq!(host.drawn(moving), rows(&[near]));
    let mut every = casters.clone();
    every.extend([near, far]);
    every.sort_unstable_by_key(|&h| row(h));
    assert_eq!(host.drawn(all), rows(&every));
    // one scene, one map: the layer drawn whole holds the same still casters as the layer its still pass draws
    let whole_still: Vec<u32> = host
        .drawn(all)
        .into_iter()
        .filter(|r| *r != row(near) as u32 && *r != row(far) as u32)
        .collect();
    assert_eq!(whole_still, host.drawn(still));
}

#[test]
fn the_clusters_flag_leaves_out_the_drawables_drawn_through_clusters() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.cascades = vec![everything()];
    let plain_pass = host.cascade_pass(0, pass_which::ALL, 0);
    let clusters_pass = host.cascade_pass(0, pass_which::ALL, pass_flags::CLUSTERS);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    let impostor = host.plain_batch(cube(0.5));
    host.set_batch_flags(impostor, batch_flags::IMPOSTOR);
    let clustered = drawable_flags::CLUSTERED;
    let a = host.caster(batch, translation(0.0, 0.0, 0.0), 0);
    let b = host.caster(batch, translation(1.0, 0.0, 0.0), clustered);
    let c = host.caster(batch, translation(2.0, 0.0, 0.0), clustered);
    // a clustered drawable that casts with an impostor card is still an instance
    let d = host.caster(impostor, translation(3.0, 0.0, 0.0), clustered);
    host.run();
    assert_eq!(
        host.drawn(plain_pass),
        [row(a) as u32, row(b) as u32, row(c) as u32, row(d) as u32]
    );
    assert_eq!(host.drawn(clusters_pass), [row(a) as u32, row(d) as u32]);
    let out = host.core.frame.casters;
    assert_eq!(out.spans()[clusters_pass].ranges, 2);

    // a batch row's own `clustered` bit says nothing: nothing writes it (layout revision 2)
    host.begin();
    host.set_batch_flags(batch, batch_flags::CLUSTERED);
    host.run();
    assert_eq!(host.drawn(clusters_pass), [row(a) as u32, row(d) as u32]);
}

#[test]
fn a_batch_the_host_casts_gives_a_cascade_none_of_its_instances() {
    // R58: the cascade feed marks a batch Babylon's shadow pass keeps; the core's cascades leave it out, the casters
    // pass lists it as ever, and the mark taken off gives it back
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.cascades = vec![everything()];
    let all = host.cascade_pass(0, pass_which::ALL, 0);
    let still = host.cascade_pass(0, pass_which::STILL, 0);
    host.begin();
    let kept = host.plain_batch(cube(0.5));
    let given = host.plain_batch(cube(0.5));
    host.set_batch_flags(given, batch_flags::HOST_CASTS);
    let a = host.caster(kept, translation(0.0, 0.0, 0.0), 0);
    let b = host.caster(given, translation(1.0, 0.0, 0.0), 0);
    let c = host.caster(kept, translation(2.0, 0.0, 0.0), 0);
    host.run();
    assert_eq!(host.drawn(all), [row(a) as u32, row(c) as u32]);
    assert_eq!(host.drawn(still), [row(a) as u32, row(c) as u32]);
    let spans = host.core.frame.casters.spans().to_vec();
    assert_eq!((spans[all].ranges, spans[all].instances), (1, 2));
    // the casters pass still lists the marked batch's caster
    let batch = host.core.frame.batch;
    assert_eq!(batch.instances, 3);

    host.begin();
    host.set_batch_flags(given, 0);
    host.run();
    assert_eq!(
        host.drawn(all),
        [row(a) as u32, row(c) as u32, row(b) as u32]
    );
}

#[test]
fn the_ranges_and_the_instances_follow_batchings() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.cascades = vec![left_of(2.6), everything()];
    let near = host.cascade_pass(0, pass_which::ALL, 0);
    let far = host.cascade_pass(1, pass_which::ALL, 0);
    host.begin();
    let plain = host.plain_batch(cube(0.5));
    let other = host.plain_batch(cube(0.5));
    let marked = host.plain_batch(cube(0.5));
    host.set_batch_flags(marked, batch_flags::FADE | batch_flags::LIGHTMAP);
    // x = 0 to 5 over three batches: 0 and 3 plain, 1 and 4 other, 2 and 5 marked
    let casters: Vec<u32> = (0..6)
        .map(|i| {
            host.caster(
                [plain, other, marked][i % 3],
                translation(i as f32, 0.0, 0.0),
                0,
            )
        })
        .collect();
    host.lead(casters[5]);
    host.run();
    host.frame(|host| host.set_world(casters[2], translation(2.0, 0.0, 7.0)));

    let out = host.core.frame.casters;
    let batch = host.core.frame.batch;
    let spans = out.spans().to_vec();
    assert_eq!(spans.len(), 4);
    // batching's spans are passed on as they were
    assert_eq!(spans[0], batch.spans()[0]);
    assert_eq!(spans[1], batch.spans()[1]);
    assert_eq!((batch.ranges, batch.instances), (4, 7));
    // near: 0 (plain), 1 (other), 2 (marked), in batch order; 3 reaches it too (2.5 to 3.5 against 2.6)
    assert_eq!(
        (spans[near].first_range, spans[near].first_instance),
        (4, 7)
    );
    assert_eq!((spans[near].ranges, spans[near].instances), (3, 4));
    assert_eq!((spans[far].first_range, spans[far].first_instance), (7, 11));
    assert_eq!((spans[far].ranges, spans[far].instances), (3, 6));
    assert_eq!((out.ranges, out.instances), (10, 17));
    assert_eq!(host.summary().range_count, 10);
    assert_eq!(host.summary().instance_count, 17);
    assert_eq!(out.cascade_passes, 2);
    assert_eq!((out.ranges_left_out, out.instances_left_out), (0, 0));

    let rows = |handles: &[u32]| handles.iter().map(|&h| row(h) as u32).collect::<Vec<_>>();
    assert_eq!(
        host.drawn(near),
        rows(&[casters[0], casters[3], casters[1], casters[2]])
    );
    assert_eq!(
        host.drawn(far),
        rows(&[casters[0], casters[3], casters[1], casters[4], casters[2], casters[5]])
    );
    let ranges = host.ranges(spans[near]);
    assert_eq!(
        ranges
            .iter()
            .map(|r| (r.pass as usize, r.batch, r.first, r.count))
            .collect::<Vec<_>>(),
        [
            (near, row(plain) as u32, 7, 2),
            (near, row(other) as u32, 9, 1),
            (near, row(marked) as u32, 10, 1)
        ]
    );
    assert!(ranges.iter().all(|r| r.flags & range_flags::CHANGED != 0));

    // an entry is the casters pass's entry: the matrix, the one before, and what the batch's flags say it has
    let moved = row(casters[2]);
    assert_eq!(host.inst_row(10), moved as u32);
    assert_eq!(host.inst_world(10), translation(2.0, 0.0, 7.0));
    assert_eq!(host.inst_prev(10), translation(2.0, 0.0, 0.0));
    assert_eq!(host.inst_fade(10), 0.25 + moved as f32);
    assert_eq!(host.inst_st(10), [moved as f32, 1.0, 2.0, 3.0]);
    assert_eq!(host.inst_world(7), host.world(casters[0]));
}

#[test]
fn a_full_range_list_leaves_ranges_out_and_counts_them() {
    // six range rows: batching's four, and two of the six the cascades have
    let mut host = Host::new(capacities(16, 4, 16, 6, 64));
    host.cascades = vec![everything()];
    let first = host.cascade_pass(0, pass_which::ALL, 0);
    let second = host.cascade_pass(0, pass_which::ALL, 0);
    host.begin();
    let batches: Vec<u32> = (0..3).map(|_| host.plain_batch(cube(0.5))).collect();
    let casters: Vec<u32> = (0..6)
        .map(|i| host.caster(batches[i / 2], translation(i as f32, 0.0, 0.0), 0))
        .collect();
    host.lead(casters[0]);
    let out = host.run();
    assert!(out.truncated);
    assert_eq!((out.ranges, out.instances), (6, 11));
    assert_eq!((out.ranges_left_out, out.instances_left_out), (4, 8));
    assert_eq!(host.summary().range_count, 6);
    assert_eq!(host.drawn(first).len(), 4);
    assert!(host.drawn(second).is_empty());
    let spans = out.spans();
    assert_eq!((spans[second].first_range, spans[second].ranges), (6, 0));
}

#[test]
fn full_streams_leave_instances_out_and_count_them() {
    // sixteen entries: batching's seven, the first cascade's six, and three of the second's
    let mut host = Host::new(capacities(16, 4, 16, 64, 16));
    host.cascades = vec![everything()];
    let first = host.cascade_pass(0, pass_which::ALL, 0);
    let second = host.cascade_pass(0, pass_which::ALL, 0);
    host.begin();
    let batches: Vec<u32> = (0..3).map(|_| host.plain_batch(cube(0.5))).collect();
    let casters: Vec<u32> = (0..6)
        .map(|i| host.caster(batches[i / 2], translation(i as f32, 0.0, 0.0), 0))
        .collect();
    host.lead(casters[0]);
    let out = host.run();
    assert!(out.truncated);
    assert_eq!((out.ranges, out.instances), (9, 16));
    assert_eq!((out.ranges_left_out, out.instances_left_out), (1, 3));
    assert_eq!(host.summary().instance_count, 16);
    assert_eq!(host.drawn(first).len(), 6);
    // the second pass's ranges: two, one, and none
    let rows = |handles: &[u32]| handles.iter().map(|&h| row(h) as u32).collect::<Vec<_>>();
    assert_eq!(host.drawn(second), rows(&casters[..3]));
    // the caster rows are not the streams': all of them are there
    assert_eq!(out.casters, 6);
    assert_eq!(out.casters_left_out, 0);
}

#[test]
fn what_batching_left_out_is_passed_on() {
    let mut host = Host::new(capacities(4, 2, 4, 8, 8));
    host.batch_truncated = true;
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    host.caster(batch, translation(0.0, 0.0, 0.0), 0);
    let out = host.run();
    assert!(out.truncated);
    assert_eq!(
        out.casters_left_out + out.ranges_left_out + out.instances_left_out,
        0
    );
}

#[test]
fn without_the_feed_switch_the_cascades_are_built_and_no_rows() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.flags &= !frame_flags::CASTER_FEED;
    host.settle = 3;
    host.cascades = vec![left_of(1.6)];
    let all = host.cascade_pass(0, pass_which::ALL, 0);
    let moving = host.cascade_pass(0, pass_which::MOVING, 0);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    let casters: Vec<u32> = (0..4)
        .map(|i| host.caster(batch, translation(i as f32, 0.0, 0.0), 0))
        .collect();
    let out = host.run();
    assert_eq!((out.casters, out.moved), (0, 0));
    assert_eq!(host.summary().caster_count, 0);
    let rows = |handles: &[u32]| handles.iter().map(|&h| row(h) as u32).collect::<Vec<_>>();
    assert_eq!(host.drawn(all), rows(&casters[..3]));
    // the mover rule runs from the log all the same
    host.frame(|host| host.set_world(casters[1], translation(1.0, 2.0, 0.0)));
    assert_eq!(host.drawn(moving), rows(&[casters[1]]));
    assert_eq!(host.core.frame.casters.casters, 0);
}

#[test]
fn a_pass_of_a_cascade_view_that_was_not_written_draws_nothing() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.cascades = vec![everything()];
    let written = host.cascade_pass(0, pass_which::ALL, 0);
    let missing = host.cascade_pass(5, pass_which::ALL, 0);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    host.caster(batch, translation(0.0, 0.0, 0.0), 0);
    let out = host.run();
    assert_eq!(host.drawn(written).len(), 1);
    assert!(host.drawn(missing).is_empty());
    assert_eq!(out.cascade_passes, 2);
    assert!(!out.truncated);
}

#[test]
fn without_a_casters_pass_the_cascades_draw_nothing() {
    let mut host = Host::new(capacities(16, 4, 16, 32, 64));
    host.passes.truncate(1);
    host.cascades = vec![everything()];
    let pass = host.cascade_pass(0, pass_which::ALL, 0);
    host.begin();
    let batch = host.plain_batch(cube(0.5));
    host.caster(batch, translation(0.0, 0.0, 0.0), 0);
    let out = host.run();
    assert!(host.drawn(pass).is_empty());
    assert_eq!((out.ranges, out.instances), (0, 0));
}
