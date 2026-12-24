//! The caster rows (table 11) and the moved list (table 12), through `casters::reserve` (in `frame_begin`) and
//! `casters::run`, on frames a host fills as batching will (`casters_host`): what a row holds, that an id stays the
//! drawable's, that `version` and `moved` follow the log, the mover rule, a frame read whole, and full tables.

mod casters_host;

use casters_host::cull_host::common::row;
use casters_host::cull_host::{cube, translation, Sequence};
use casters_host::{capacities, Host, Row};
use render_abi::tables::{batch_flags, caster_flags, material_flags, material_surface, mesh_flags};
use render_abi::{drawable_flags, frame_flags};

const MOVED: u16 = caster_flags::MOVED;
const MOVING: u16 = caster_flags::MOVING;

/// A host with room for `drawables` casters of one submesh in up to 8 batches.
fn host(drawables: u32) -> Host {
    Host::new(capacities(drawables, 8, drawables, 16, drawables + 4))
}

/// `count` casters of one plain batch, a unit apart along x; the batch and the casters.
fn line(host: &mut Host, count: usize) -> (u32, Vec<u32>) {
    let batch = host.plain_batch(cube(0.5));
    let casters = (0..count)
        .map(|i| host.caster(batch, translation(i as f32, 0.0, 0.0), 0))
        .collect();
    (batch, casters)
}

fn ids(host: &mut Host, handles: &[u32]) -> Vec<u32> {
    handles
        .iter()
        .map(|&handle| host.row_of(handle, 0).expect("the caster has a row").id)
        .collect()
}

fn flag(row: Option<Row>, bit: u16) -> bool {
    row.expect("the caster has a row").flags & bit != 0
}

#[test]
fn one_row_for_each_casting_instance_and_submesh() {
    let mut host = Host::new(capacities(8, 8, 16, 16, 16));
    host.begin();
    let plain = host.plain_batch(cube(0.5));
    // three submeshes, the second of another material slot; the batch's material is a cutout
    let mesh = host.mesh(cube(1.0), 0);
    let cutout = host.material(material_surface::CUTOUT, material_flags::CASTS);
    let first = host.submeshes(&[0, 1, 0]);
    let parts = host.batch(0, mesh, cutout, first, 3);
    let a = host.caster(plain, translation(1.0, 2.0, 3.0), 0);
    let b = host.caster(parts, translation(-4.0, 0.0, 0.0), 0);
    let c = host.caster(plain, translation(7.0, 0.0, 0.0), 0);
    // the view pass draws one too, so the casters pass starts at entry 1 of the streams
    host.lead(a);
    let out = host.run();

    let rows = host.rows();
    assert_eq!(out.casters, 5);
    assert_eq!(out.casters_pass, 1);
    assert_eq!(out.casters_left_out, 0);
    assert!(!out.truncated);
    assert_eq!(host.summary().caster_count, 5);
    // instance-major, in the casters pass's order: batch row, then drawable row
    let order: Vec<(u32, u16)> = rows.iter().map(|r| (r.drawable, r.submesh)).collect();
    let (a_row, b_row, c_row) = (row(a) as u32, row(b) as u32, row(c) as u32);
    assert_eq!(
        order,
        [(a_row, 0), (c_row, 0), (b_row, 0), (b_row, 1), (b_row, 2)]
    );
    assert_eq!(
        rows.iter().map(|r| r.instance).collect::<Vec<_>>(),
        [1, 2, 3, 3, 3]
    );
    assert_eq!(
        rows.iter().map(|r| r.batch).collect::<Vec<_>>(),
        [
            row(plain) as u32,
            row(plain) as u32,
            row(parts) as u32,
            row(parts) as u32,
            row(parts) as u32
        ]
    );
    for r in &rows {
        // the row names its matrix in the streams and holds its drawable's box
        assert_eq!(host.inst_row(r.instance), r.drawable);
        assert_eq!(r.bounds, host.bounds_at(r.drawable as usize));
        assert!(r.id < 16);
        // a row that was not listed before is in the moved list
        assert_ne!(r.flags & MOVED, 0);
    }
    assert_eq!(
        host.inst_world(rows[0].instance),
        translation(1.0, 2.0, 3.0)
    );
    let a_box = host.bounds(a);
    assert!(a_box[0] <= 0.5 && a_box[3] >= 1.5 && a_box[3] < 1.51);
    let mut distinct: Vec<u32> = rows.iter().map(|r| r.id).collect();
    distinct.sort_unstable();
    distinct.dedup();
    assert_eq!(distinct.len(), 5, "two rows share an id");
    // the batch's material is the one of material slot 0
    let cutouts: Vec<bool> = rows
        .iter()
        .map(|r| r.flags & caster_flags::CUTOUT != 0)
        .collect();
    assert_eq!(cutouts, [false, false, true, false, true]);
    assert_eq!(host.moved(), [0, 1, 2, 3, 4]);
    assert_eq!(host.summary().moved_count, 5);
}

#[test]
fn an_id_stays_the_drawables_while_it_lives() {
    let mut host = host(16);
    host.begin();
    let (batch, casters) = line(&mut host, 6);
    let other = host.plain_batch(cube(2.0));
    host.run();
    let first = ids(&mut host, &casters);
    let versions: Vec<u32> = casters
        .iter()
        .map(|&c| host.row_of(c, 0).unwrap().version)
        .collect();

    // a frame nothing is written in: the same ids and versions, and nothing moved
    host.frame(|_| {});
    assert_eq!(ids(&mut host, &casters), first);
    assert!(host.moved().is_empty());
    let again: Vec<u32> = casters
        .iter()
        .map(|&c| host.row_of(c, 0).unwrap().version)
        .collect();
    assert_eq!(again, versions);

    // another drawable is freed: the rows after it move up a place and keep their ids
    host.frame(|host| host.free(casters[2]));
    let kept: Vec<u32> = [0, 1, 3, 4, 5].iter().map(|&i| casters[i]).collect();
    let kept_ids: Vec<u32> = [0, 1, 3, 4, 5].iter().map(|&i| first[i]).collect();
    assert_eq!(ids(&mut host, &kept), kept_ids);
    assert_eq!(host.rows().len(), 5);
    assert_eq!(host.row_of(casters[3], 0).unwrap().instance, 2);
    // a place in the streams is not what a version counts
    assert_eq!(host.row_of(casters[3], 0).unwrap().version, versions[3]);
    assert!(host.moved().is_empty());

    // it casts with another batch: the same id, a new version
    host.frame(|host| host.recast(casters[4], other));
    let recast = host.row_of(casters[4], 0).unwrap();
    assert_eq!(recast.id, first[4]);
    assert_eq!(recast.batch, row(other) as u32);
    assert_ne!(recast.version, versions[4]);

    // it stops casting for a frame and casts again: still its id
    host.frame(|host| host.stop(casters[0]));
    assert!(host.row_of(casters[0], 0).is_none());
    host.frame(|host| host.resume(casters[0], batch));
    let back = host.row_of(casters[0], 0).unwrap();
    assert_eq!(back.id, first[0]);
    // the feed did not see it for a frame, so it is told to read it again
    assert_ne!(back.flags & MOVED, 0);
    assert_ne!(back.version, versions[0]);
}

#[test]
fn a_freed_drawables_id_waits_a_frame() {
    let mut host = host(16);
    host.begin();
    let (batch, casters) = line(&mut host, 4);
    host.run();
    let first = ids(&mut host, &casters);

    // freed and another made in one frame: the new one does not take the id the frame's feed still knows as the old
    host.begin();
    host.free(casters[1]);
    let made = host.caster(batch, translation(9.0, 0.0, 0.0), 0);
    host.run();
    let made_id = host.row_of(made, 0).unwrap().id;
    assert!(
        !first.contains(&made_id),
        "the freed id was given out in the frame of the free"
    );

    // the frame after, it is in the supply again
    host.begin();
    let later = host.caster(batch, translation(10.0, 0.0, 0.0), 0);
    host.run();
    assert_eq!(host.row_of(later, 0).unwrap().id, first[1]);
}

#[test]
fn with_every_id_out_a_freed_one_is_not_given_until_the_next_frame() {
    // four ids, four casters
    let mut host = Host::new(capacities(16, 8, 4, 16, 16));
    host.begin();
    let (batch, casters) = line(&mut host, 4);
    host.run();
    let first = ids(&mut host, &casters);

    host.begin();
    host.free(casters[1]);
    let made = host.caster(batch, translation(9.0, 0.0, 0.0), 0);
    let out = host.run();
    assert_eq!(out.casters, 3);
    assert_eq!(out.casters_left_out, 1);
    assert!(out.truncated);
    assert!(host.row_of(made, 0).is_none());

    let out = host.frame(|_| {});
    assert_eq!(out.casters, 4);
    assert_eq!(out.casters_left_out, 0);
    assert_eq!(host.row_of(made, 0).unwrap().id, first[1]);
}

#[test]
fn version_and_moved_follow_the_log() {
    let mut host = host(16);
    host.settle = 3;
    host.begin();
    let (batch, casters) = line(&mut host, 5);
    host.run();
    let before = host.rows();
    assert_eq!(host.moved(), [0, 1, 2, 3, 4]);

    // one matrix written: that row alone
    host.frame(|host| host.set_world(casters[3], translation(3.0, 5.0, 0.0)));
    let rows = host.rows();
    assert_eq!(host.moved(), [3]);
    for (i, (now, was)) in rows.iter().zip(&before).enumerate() {
        assert_eq!(now.id, was.id);
        assert_eq!(now.flags & MOVED != 0, i == 3);
        assert_eq!(now.version != was.version, i == 3, "row {i}");
    }
    assert_eq!(
        host.inst_world(rows[3].instance),
        translation(3.0, 5.0, 0.0)
    );
    assert_eq!(rows[3].bounds, host.bounds(casters[3]));
    assert!(
        rows[3].bounds[1] > 4.0,
        "the row holds the box of the frame before"
    );
    let before = rows;

    // the same matrix written again: the log names the row, so it is listed; it did not move, so it is no mover
    host.frame(|_| {});
    for _ in 0..12 {
        host.frame(|_| {});
    }
    assert!(!flag(host.row_of(casters[3], 0), MOVING));
    let settled = host.row_of(casters[3], 0).unwrap().version;
    host.frame(|host| host.set_world(casters[3], translation(3.0, 5.0, 0.0)));
    assert_eq!(host.moved(), [3]);
    assert!(!flag(host.row_of(casters[3], 0), MOVING));
    assert_ne!(host.row_of(casters[3], 0).unwrap().version, settled);

    // the batch's material is written: every row of the batch has a new version, and none moved
    host.begin();
    let material = host.material(material_surface::CUTOUT, material_flags::CASTS);
    let mesh = host.mesh_of(batch);
    let first = host.submeshes(&[0]);
    let cut = host.batch(0, mesh, material, first, 1);
    host.recast(casters[0], cut);
    host.run();
    let listed = host.rows();
    host.frame(|host| host.set_material(material, material_surface::CUTOUT, 0));
    let rows = host.rows();
    assert!(host.moved().is_empty());
    for (now, was) in rows.iter().zip(&listed) {
        let of_batch = now.batch == row(cut) as u32;
        assert_eq!(now.version != was.version, of_batch);
        assert_eq!(now.flags & caster_flags::HIDDEN != 0, of_batch);
        assert_eq!(now.flags & caster_flags::CUTOUT != 0, of_batch);
    }
    assert!(before.iter().all(|r| r.flags & caster_flags::HIDDEN == 0));
}

#[test]
fn a_written_mesh_moves_the_rows_that_draw_it() {
    let mut host = host(16);
    host.begin();
    let (batch, casters) = line(&mut host, 3);
    let other = host.plain_batch(cube(0.5));
    let apart = host.caster(other, translation(0.0, 9.0, 0.0), 0);
    host.run();
    let before = host.rows();

    // the mesh's local box grows: the drawables' rows are not in the log, their boxes are computed again
    let mesh = host.mesh_of(batch);
    host.frame(|host| host.set_local(mesh, cube(2.0)));
    assert!(host.core.frame.cull.bounds_beyond_log);
    let rows = host.rows();
    assert_eq!(host.moved(), [0, 1, 2]);
    for (now, was) in rows.iter().zip(&before) {
        let grown = now.drawable != row(apart) as u32;
        assert_eq!(now.flags & MOVED != 0, grown);
        assert_eq!(now.version != was.version, grown);
        assert_eq!(now.bounds != was.bounds, grown);
        assert_eq!(now.bounds, host.bounds_at(now.drawable as usize));
    }
    assert!(casters.iter().all(|&c| host.bounds(c)[4] >= 2.0));
}

#[test]
fn moving_for_the_settle_frames_after_the_last_move() {
    let mut host = host(16);
    host.settle = 3;
    host.begin();
    let (_, casters) = line(&mut host, 3);
    host.run();
    // a caster first seen counts as settled
    assert!(casters.iter().all(|&c| !flag(host.row_of(c, 0), MOVING)));

    // frame 2: it moves after it had settled, so it is given twice the settle frames: a mover in frames 2 to 7
    let mut x = 10.0;
    let mut step = |host: &mut Host, moves: bool| {
        host.frame(|host| {
            if moves {
                x += 1.0;
                host.set_world(casters[1], translation(x, 0.0, 0.0));
            }
        });
        (
            flag(host.row_of(casters[1], 0), MOVING),
            host.row_of(casters[1], 0).unwrap().version,
        )
    };
    let (moving, mut version) = step(&mut host, true);
    assert!(moving);
    for frame in 3..=7 {
        let (moving, now) = step(&mut host, false);
        assert!(moving, "frame {frame}");
        assert_eq!(now, version, "frame {frame}: nothing of the row changed");
    }
    // frame 8: still again, which is a new version and no move
    let (moving, now) = step(&mut host, false);
    assert!(!moving);
    assert_ne!(now, version);
    assert!(host.moved().is_empty());
    version = now;
    let _ = version;

    // frame 9: it moves again, and is given twice as long again: a mover in frames 9 to 20
    assert!(step(&mut host, true).0);
    for frame in 10..=20 {
        assert!(step(&mut host, false).0, "frame {frame}");
    }
    assert!(!step(&mut host, false).0);

    // moving on while it is a mover counts from the last move and does not double: 24 frames from frame 24
    assert!(step(&mut host, true).0); // 22
    assert!(step(&mut host, false).0); // 23
    assert!(step(&mut host, true).0); // 24
    for frame in 25..=47 {
        assert!(step(&mut host, false).0, "frame {frame}");
    }
    assert!(!step(&mut host, false).0);

    // the others never moved
    assert!(!flag(host.row_of(casters[0], 0), MOVING));
    assert!(!flag(host.row_of(casters[2], 0), MOVING));
}

#[test]
fn the_settle_time_doubles_to_sixteen_times_and_no_further() {
    let mut host = host(4);
    host.settle = 1;
    host.begin();
    let (_, casters) = line(&mut host, 1);
    host.run();
    let mut x = 0.0;
    let mut lengths = Vec::new();
    for _ in 0..7 {
        x += 1.0;
        host.frame(|host| host.set_world(casters[0], translation(x, 0.0, 0.0)));
        let mut frames = 0;
        while flag(host.row_of(casters[0], 0), MOVING) {
            frames += 1;
            host.frame(|_| {});
        }
        lengths.push(frames);
    }
    assert_eq!(lengths, [2, 4, 8, 16, 16, 16, 16]);
}

#[test]
fn without_settle_frames_a_move_makes_no_mover() {
    let mut host = host(4);
    host.begin();
    let (_, casters) = line(&mut host, 2);
    host.run();
    host.frame(|host| host.set_world(casters[0], translation(5.0, 0.0, 0.0)));
    assert!(flag(host.row_of(casters[0], 0), MOVED));
    assert!(!flag(host.row_of(casters[0], 0), MOVING));
}

#[test]
fn what_moves_without_its_matrix_is_always_a_mover() {
    let mut host = Host::new(capacities(16, 8, 16, 16, 16));
    host.settle = 3;
    host.begin();
    let plain = host.plain_batch(cube(0.5));
    let still = host.caster(plain, translation(0.0, 0.0, 0.0), 0);
    let skinned = host.caster(plain, translation(1.0, 0.0, 0.0), drawable_flags::SKINNED);
    // a drawable's `fade` says it can crossfade (the layout's revision 2), which nearly every drawable can: it is a
    // mover only while it draws in a fading batch
    let can_fade = host.caster(plain, translation(2.0, 0.0, 0.0), drawable_flags::FADE);
    let waving = host.caster(
        plain,
        translation(3.0, 0.0, 0.0),
        drawable_flags::SHADOW_MOVES,
    );
    // by the batch: a fading batch, a skinned mesh, a material that moves the silhouette
    let fade_batch = {
        let mesh = host.mesh(cube(0.5), 0);
        let material = host.material(0, material_flags::CASTS);
        let first = host.submeshes(&[0]);
        host.batch(batch_flags::FADE, mesh, material, first, 1)
    };
    let skin_batch = {
        let mesh = host.mesh(cube(0.5), mesh_flags::SKINNED);
        let material = host.material(0, material_flags::CASTS);
        let first = host.submeshes(&[0]);
        host.batch(0, mesh, material, first, 1)
    };
    let wave_batch = {
        let mesh = host.mesh(cube(0.5), 0);
        let material = host.material(0, material_flags::CASTS | material_flags::SHADOW_MOVES);
        let first = host.submeshes(&[0]);
        host.batch(0, mesh, material, first, 1)
    };
    let by_batch: Vec<u32> = [fade_batch, skin_batch, wave_batch]
        .iter()
        .map(|&batch| host.caster(batch, translation(0.0, 4.0, 0.0), 0))
        .collect();
    host.run();
    for frame in 0..5 {
        assert!(!flag(host.row_of(still, 0), MOVING));
        assert!(!flag(host.row_of(can_fade, 0), MOVING), "frame {frame}");
        for &mover in [skinned, waving].iter().chain(&by_batch) {
            assert!(flag(host.row_of(mover, 0), MOVING), "frame {frame}");
        }
        host.frame(|_| {});
    }
    // the flag goes: it is still at once, having never moved
    host.frame(|host| host.set_flags(skinned, casters_host::CASTS));
    assert!(!flag(host.row_of(skinned, 0), MOVING));
    assert!(host.moved().is_empty());
}

#[test]
fn mirrored_is_the_sign_of_the_matrix() {
    let mut host = host(4);
    host.begin();
    let (_, casters) = line(&mut host, 2);
    let mut flipped = translation(4.0, 0.0, 0.0);
    flipped[0] = -1.0;
    host.set_world(casters[1], flipped);
    host.run();
    assert!(!flag(host.row_of(casters[0], 0), caster_flags::MIRRORED));
    assert!(flag(host.row_of(casters[1], 0), caster_flags::MIRRORED));
    // kept on the frames the log does not name it
    host.frame(|_| {});
    assert!(flag(host.row_of(casters[1], 0), caster_flags::MIRRORED));
    host.frame(|host| host.set_world(casters[1], translation(4.0, 0.0, 0.0)));
    assert!(!flag(host.row_of(casters[1], 0), caster_flags::MIRRORED));
}

#[test]
fn the_moved_list_is_the_rows_flagged() {
    let mut host = host(400);
    host.settle = 2;
    host.begin();
    let (batch, mut casters) = line(&mut host, 300);
    host.run();
    let mut r = Sequence::new(11);
    for frame in 0..8 {
        host.begin();
        for &caster in &casters {
            if r.next() < 0.1 {
                let at = translation(r.between(-50.0, 50.0), frame as f32, 0.0);
                host.set_world(caster, at);
            }
        }
        if frame % 3 == 1 {
            let gone = casters.remove((r.next() * 100.0) as usize);
            host.free(gone);
            casters.push(host.caster(batch, translation(0.0, 0.0, frame as f32), 0));
        }
        let out = host.run();
        let rows = host.rows();
        let flagged: Vec<u32> = rows
            .iter()
            .enumerate()
            .filter(|(_, row)| row.flags & MOVED != 0)
            .map(|(at, _)| at as u32)
            .collect();
        assert_eq!(host.moved(), flagged, "frame {frame}");
        assert_eq!(out.moved as usize, flagged.len());
        assert_eq!(host.summary().moved_count, out.moved);
        assert!(
            !flagged.is_empty() && flagged.len() < 100,
            "frame {frame}: {}",
            flagged.len()
        );
    }
}

#[test]
fn a_frame_read_whole_lists_every_row_and_makes_no_mover_of_one_that_stood() {
    let mut host = host(64);
    host.settle = 3;
    host.begin();
    let (_, casters) = line(&mut host, 40);
    host.run();
    let before = host.rows();
    host.frame(|_| {});
    assert!(host.moved().is_empty());

    // the host asks for it: every row is in the moved list, with its id; only the one that moved is a mover
    host.flags |= frame_flags::FULL_RESYNC;
    host.frame(|host| host.set_world(casters[7], translation(7.0, 3.0, 0.0)));
    host.flags &= !frame_flags::FULL_RESYNC;
    let rows = host.rows();
    assert_eq!(host.moved(), (0..40).collect::<Vec<u32>>());
    for (i, (now, was)) in rows.iter().zip(&before).enumerate() {
        assert_eq!(now.id, was.id);
        assert_ne!(now.version, was.version);
        assert_eq!(now.flags & MOVING != 0, i == 7, "row {i}");
    }
    host.frame(|_| {});
    assert!(host.moved().is_empty());
}

#[test]
fn a_log_that_overflowed_lists_every_row() {
    // a log of 8 rows
    let mut capacities = capacities(64, 8, 64, 16, 68);
    capacities.log_rows = 8;
    let mut host = Host::new(capacities);
    host.settle = 3;
    host.begin();
    let (_, casters) = line(&mut host, 40);
    host.run();
    host.frame(|_| {});
    assert!(host.moved().is_empty());
    host.frame(|host| {
        for &caster in &casters[..12] {
            host.set_world(caster, translation(0.0, 6.0, 0.0));
        }
    });
    let rows = host.rows();
    assert_eq!(host.moved().len(), 40);
    let movers = rows.iter().filter(|row| row.flags & MOVING != 0).count();
    assert_eq!(movers, 12);
}

#[test]
fn a_moved_render_origin_moves_every_row_and_makes_no_mover() {
    let mut host = host(16);
    host.settle = 3;
    host.begin();
    let (_, casters) = line(&mut host, 4);
    host.run();
    host.frame(|_| {});

    // the origin moves by 1000.25 along x: every matrix is written again in the new space, one of them elsewhere too
    host.origin = [1000.25, 0.0, 0.0];
    host.frame(|host| {
        for (i, &caster) in casters.iter().enumerate() {
            let y = if i == 2 { 5.0 } else { 0.0 };
            host.set_world(caster, translation(i as f32 - 1000.25, y, 0.0));
        }
    });
    let rows = host.rows();
    assert_eq!(host.moved(), [0, 1, 2, 3]);
    let movers: Vec<bool> = rows.iter().map(|row| row.flags & MOVING != 0).collect();
    assert_eq!(movers, [false, false, true, false]);
}

#[test]
fn full_tables_leave_rows_out_and_count_them() {
    // five caster rows for eight casters
    let mut host = Host::new(capacities(16, 8, 5, 16, 16));
    host.begin();
    let (batch, casters) = line(&mut host, 8);
    let out = host.run();
    assert_eq!(out.casters, 5);
    assert_eq!(out.casters_left_out, 3);
    assert!(out.truncated);
    assert_eq!(host.summary().caster_count, 5);
    assert_eq!(host.rows().len(), 5);
    assert_eq!(host.moved().len(), 5);

    // three stop casting and live on: their ids are taken back only when another caster needs one
    host.frame(|host| {
        for &caster in &casters[..3] {
            host.stop(caster);
        }
    });
    let out = host.frame(|_| {});
    assert_eq!((out.casters, out.casters_left_out), (5, 0));
    let listed = ids(&mut host, &casters[3..]);
    let mut sorted = listed.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, [0, 1, 2, 3, 4]);

    // an instance with more submeshes than there is room for is left out from the first that does not fit
    host.begin();
    let mesh = host.mesh_of(batch);
    let material = host.material(0, material_flags::CASTS);
    let first = host.submeshes(&[0, 0, 0]);
    let three = host.batch(0, mesh, material, first, 3);
    for &caster in &casters[4..] {
        host.stop(caster);
    }
    host.recast(casters[3], three);
    let out = host.run();
    assert_eq!((out.casters, out.casters_left_out), (3, 0));
    // the first drawable casts again with three submeshes, and two ids are left
    let out = host.frame(|host| host.resume(casters[0], three));
    assert_eq!((out.casters, out.casters_left_out), (5, 1));
    let rows = host.rows();
    assert_eq!(
        rows.iter().map(|r| r.submesh).collect::<Vec<_>>(),
        [0, 1, 0, 1, 2]
    );
    let mut distinct: Vec<u32> = rows.iter().map(|r| r.id).collect();
    distinct.sort_unstable();
    distinct.dedup();
    assert_eq!(distinct.len(), 5);
}

#[test]
fn without_a_casters_pass_there_are_no_rows() {
    let mut host = host(8);
    host.passes.truncate(1);
    host.begin();
    line(&mut host, 3);
    let out = host.run();
    assert_eq!(out.casters, 0);
    assert_eq!(out.moved, 0);
    assert_eq!(out.casters_pass, render_core::casters::NO_PASS);
    assert!(!out.truncated);
}

#[test]
fn rows_written_while_the_stage_kept_nothing_are_read_when_it_has_passes() {
    // capacities without a pass row: the stage keeps nothing, and the frame's log is not read into its rows
    let mut host = host(8);
    host.settle = 3;
    let passes = std::mem::take(&mut host.passes);
    let reserved = std::mem::take(&mut host.capacities.passes);
    host.begin();
    let (_, casters) = line(&mut host, 3);
    let mut flipped = translation(4.0, 0.0, 0.0);
    flipped[5] = -1.0;
    host.set_world(casters[1], flipped);
    host.set_flags(casters[2], casters_host::CASTS | drawable_flags::SKINNED);
    assert_eq!(host.run().casters, 0);

    // the first frame with passes writes none of the rows, and still knows them
    host.passes = passes;
    host.capacities.passes = reserved;
    let out = host.frame(|_| {});
    assert_eq!(out.casters, 3);
    assert_eq!(host.moved(), [0, 1, 2]);
    let flags = |host: &mut Host, i: usize| host.row_of(casters[i], 0).unwrap().flags;
    assert_eq!(flags(&mut host, 0), MOVED);
    assert_eq!(flags(&mut host, 1), MOVED | caster_flags::MIRRORED);
    assert_eq!(flags(&mut host, 2), MOVED | MOVING);
}

/// A reading for the build log, not a check: the stage's own timer over frames of 20,000 casters. Printed with
/// `--nocapture`. Other programs run on the machine, so it is a reading under load.
#[test]
fn reading_the_stage_timer_at_20000_casters() {
    const CASTERS: u32 = 20_000;
    let mut host = Host::timed(capacities(CASTERS, 8, CASTERS, 64, CASTERS + 8));
    host.settle = 30;
    host.begin();
    let batches: Vec<u32> = (0..8).map(|_| host.plain_batch(cube(0.5))).collect();
    let mut r = Sequence::new(5);
    let casters: Vec<u32> = (0..CASTERS as usize)
        .map(|i| {
            let at = translation(r.between(-500.0, 500.0), 0.0, r.between(-500.0, 500.0));
            host.caster(batches[i % 8], at, 0)
        })
        .collect();
    let out = host.run();
    assert_eq!(out.casters, CASTERS);
    let first = host.stage_micros();

    let mut steady = Vec::new();
    let mut moved = Vec::new();
    for frame in 0..40 {
        host.begin();
        // one caster in a hundred moves
        for &caster in casters.iter().skip(frame % 100).step_by(100) {
            host.set_world(caster, translation(r.between(-500.0, 500.0), 1.0, 0.0));
        }
        let out = host.run();
        assert_eq!(out.casters, CASTERS);
        steady.push(host.stage_micros());
        moved.push(out.moved);
    }
    steady.sort_unstable();
    println!(
        "casters stage at {CASTERS} casters: first frame {first} us; 40 frames with {} moved rows: median {} us, least {} us, most {} us",
        moved[0],
        steady[steady.len() / 2],
        steady[0],
        steady[steady.len() - 1]
    );
}
