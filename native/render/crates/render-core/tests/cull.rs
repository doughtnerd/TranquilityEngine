//! The bounds and the frustum cull (proof task P4a), through what a host calls: `frame_begin`, rows written in place
//! through the scene's column addresses with their dirty bits and the log, `plan`, and the columns read back.

mod cull_host;

use cull_host::{capacities, cube, slab_x, translation, Host, DRAWN};
use render_abi::drawable_flags;
use render_core::{frame_flags, scene, Stage};

/// The box of a cube of half-size `half` at `x, y, z`, as `world_bounds` holds it, less the outward rounding.
fn boxed(x: f32, y: f32, z: f32, half: f32) -> [f32; 6] {
    [x - half, y - half, z - half, x + half, y + half, z + half]
}

/// `bounds` is `expected` rounded outwards: it contains it, by no more than `slack` a face, and its pads are zero.
fn assert_box(bounds: [f32; 8], expected: [f32; 6], slack: f32) {
    for axis in 0..3 {
        let (min, max) = (bounds[axis], bounds[4 + axis]);
        assert!(
            min <= expected[axis] && min >= expected[axis] - slack,
            "axis {axis}: min {min} against {}",
            expected[axis]
        );
        assert!(
            max >= expected[3 + axis] && max <= expected[3 + axis] + slack,
            "axis {axis}: max {max} against {}",
            expected[3 + axis]
        );
    }
    assert_eq!(
        [bounds[3].to_bits(), bounds[7].to_bits()],
        [0, 0],
        "the pad lanes"
    );
}

#[test]
fn world_bounds_are_the_mesh_box_through_the_matrix() {
    let mut host = Host::new(capacities(4, 2, 1));
    host.begin(0);
    let mesh = host.mesh([-1.0, -2.0, -3.0, 1.0, 2.0, 3.0]);
    let moved = host.drawable(mesh, translation(10.0, 20.0, 30.0));
    // a quarter turn about z, scaled by 2: x goes to 2y, y to -2x
    let mut turned = translation(0.0, 0.0, 0.0);
    turned[0] = 0.0;
    turned[1] = 2.0;
    turned[4] = -2.0;
    turned[5] = 0.0;
    let turned = host.drawable(mesh, turned);
    host.plan();
    assert_box(
        host.bounds(moved),
        [9.0, 18.0, 27.0, 11.0, 22.0, 33.0],
        1e-4,
    );
    assert_box(host.bounds(turned), [-4.0, -2.0, -3.0, 4.0, 2.0, 3.0], 1e-4);

    // a frame that moves one of them computes one box
    host.begin(0);
    host.set_world(moved, translation(-10.0, 0.0, 0.0));
    host.plan();
    assert_box(
        host.bounds(moved),
        [-11.0, -2.0, -3.0, -9.0, 2.0, 3.0],
        1e-4,
    );
    assert_eq!(host.core.frame.cull.bounds_written, 1);
}

#[test]
fn a_row_without_a_mesh_is_a_point_at_its_translation() {
    let mut host = Host::new(capacities(4, 2, 1));
    host.begin(0);
    let mesh = host.mesh(cube(1.0));
    let none = host.drawable(0, translation(4.0, 5.0, 6.0));
    // a handle of the right row and another generation: stale
    let stale = host.drawable(
        scene::handles::handle(scene::handles::index_of(mesh), 7),
        translation(-4.0, -5.0, -6.0),
    );
    host.plan();
    assert_box(host.bounds(none), boxed(4.0, 5.0, 6.0, 0.0), 1e-4);
    assert_box(host.bounds(stale), boxed(-4.0, -5.0, -6.0, 0.0), 1e-4);
}

#[test]
fn bounds_are_computed_only_for_the_rows_the_log_names() {
    let mut host = Host::new(capacities(4, 1, 1));
    host.begin(0);
    let mesh = host.mesh(cube(1.0));
    let logged = host.drawable(mesh, translation(0.0, 0.0, 0.0));
    let silent = host.drawable(mesh, translation(0.0, 0.0, 0.0));
    let flagged = host.drawable(mesh, translation(0.0, 0.0, 0.0));
    host.plan();

    // every matrix changes in place; the log names one row for its matrix and one for its flags only
    host.begin(0);
    host.set_world(logged, translation(100.0, 0.0, 0.0));
    host.poke_world(silent, translation(200.0, 0.0, 0.0));
    host.poke_world(flagged, translation(300.0, 0.0, 0.0));
    host.set_flags(flagged, DRAWN | drawable_flags::CAST_SHADOW);
    host.plan();

    assert_box(host.bounds(logged), boxed(100.0, 0.0, 0.0, 1.0), 1e-3);
    assert_box(host.bounds(silent), boxed(0.0, 0.0, 0.0, 1.0), 1e-3);
    assert_box(host.bounds(flagged), boxed(0.0, 0.0, 0.0, 1.0), 1e-3);
    assert_eq!(host.core.frame.cull.bounds_written, 1);
    assert!(!host.core.frame.cull.bounds_beyond_log);
}

#[test]
fn a_frame_read_whole_gives_every_live_row_its_bounds() {
    let mut host = Host::new(capacities(8, 1, 1));
    host.begin(0);
    let mesh = host.mesh(cube(1.0));
    let rows: Vec<u32> = (0..5)
        .map(|_| host.drawable(mesh, translation(0.0, 0.0, 0.0)))
        .collect();
    host.plan();

    // no row is in the log; the frame asks for a full resync
    assert_eq!(
        host.begin_with(0, frame_flags::FULL_RESYNC),
        render_core::Status::Ok
    );
    for (i, &row) in rows.iter().enumerate() {
        host.poke_world(row, translation(10.0 * (i as f32 + 1.0), 0.0, 0.0));
    }
    host.plan();
    for (i, &row) in rows.iter().enumerate() {
        assert_box(
            host.bounds(row),
            boxed(10.0 * (i as f32 + 1.0), 0.0, 0.0, 1.0),
            1e-3,
        );
    }
    assert_eq!(host.core.frame.cull.bounds_written, 5);
}

#[test]
fn a_mesh_written_later_moves_the_bounds_of_the_rows_that_draw_it() {
    let mut host = Host::new(capacities(4, 2, 1));
    host.begin(0);
    let grows = host.mesh(cube(1.0));
    let stays = host.mesh(cube(1.0));
    let a = host.drawable(grows, translation(5.0, 0.0, 0.0));
    let b = host.drawable(stays, translation(-5.0, 0.0, 0.0));
    host.plan();

    // the mesh's geometry changes; no drawable row is written
    host.begin(0);
    host.set_local(grows, cube(3.0));
    host.plan();
    assert_box(host.bounds(a), boxed(5.0, 0.0, 0.0, 3.0), 1e-3);
    assert_box(host.bounds(b), boxed(-5.0, 0.0, 0.0, 1.0), 1e-3);
    assert_eq!(host.core.frame.cull.bounds_written, 1);
    assert!(host.core.frame.cull.bounds_beyond_log);

    // and a frame without a mesh write says so
    host.begin(0);
    host.plan();
    assert!(!host.core.frame.cull.bounds_beyond_log);
}

#[test]
fn vis_mask_has_a_bit_for_each_view_whose_planes_the_row_is_inside() {
    let mut host = Host::new(capacities(8, 1, 3));
    host.begin(3);
    let mesh = host.mesh(cube(0.5));
    // x: far left, in view 0 only, in views 0 and 1, in view 1 only, far right; and one that only view 2 holds
    let rows: Vec<u32> = [-20.0, -6.0, 0.0, 6.0, 20.0, 50.0]
        .into_iter()
        .map(|x| host.drawable(mesh, translation(x, 0.0, 0.0)))
        .collect();
    host.view(0, slab_x(-8.0, 2.0));
    host.view(1, slab_x(-2.0, 8.0));
    host.view(2, slab_x(40.0, 60.0));
    host.plan();
    let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
    assert_eq!(masks, [0b000, 0b001, 0b011, 0b010, 0b000, 0b100]);
    let out = host.core.frame.cull;
    assert_eq!(
        (out.views, out.live, out.rows),
        (3, 6, 7),
        "views, live rows, rows"
    );

    // a box that reaches a plane from outside is in, one that stops short of it is not: the slab's edge is at 2
    host.begin(1);
    host.set_world(rows[0], translation(2.4, 0.0, 0.0));
    host.set_world(rows[1], translation(2.6, 0.0, 0.0));
    host.plan();
    assert_eq!([host.vis(rows[0]), host.vis(rows[1])], [1, 0]);
    // a frame with fewer views leaves no bit of the others behind
    assert_eq!(host.vis(rows[5]), 0);
    assert_eq!(host.core.frame.cull.views, 1);
}

#[test]
fn a_frame_drawn_from_the_lists_does_not_cull_and_the_next_frame_that_does_is_right() {
    let mut host = Host::new(capacities(8, 1, 2));
    host.begin(2);
    let mesh = host.mesh(cube(0.5));
    let rows: Vec<u32> = [-6.0, 0.0, 6.0]
        .into_iter()
        .map(|x| host.drawable(mesh, translation(x, 0.0, 0.0)))
        .collect();
    host.view(0, slab_x(-8.0, 2.0));
    host.view(1, slab_x(-2.0, 8.0));
    host.plan();
    let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
    assert_eq!(masks, [0b01, 0b11, 0b10]);

    // a frame drawn from the core's lists reads no `vis_mask`, with the caster feed and cascades or without: the
    // bounds are made (the casters stage reads them), the cull is not, and the views say so
    let drawn_from_lists = [
        frame_flags::EXTRACTION,
        frame_flags::EXTRACTION | frame_flags::CASTER_FEED | frame_flags::CASCADES,
        // the core draws the cascades alone: the host's lists cull with its own visibility
        frame_flags::CASCADES,
        frame_flags::CASCADES | frame_flags::CASTER_FEED,
    ];
    for (step, x) in [(1, 20.0), (2, -20.0), (3, 20.0), (4, -20.0)] {
        assert_eq!(
            host.begin_with(2, drawn_from_lists[step - 1]),
            render_core::Status::Ok
        );
        host.set_world(rows[0], translation(x, 0.0, 0.0));
        host.set_flags(rows[2], if step % 2 == 1 { 0 } else { DRAWN });
        host.plan();
        assert_box(host.bounds(rows[0]), boxed(x, 0.0, 0.0, 0.5), 1e-4);
        let out = host.core.frame.cull;
        assert_eq!((out.views, out.live, out.rows), (0, 0, 4), "step {step}");
        let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
        assert_eq!(masks, [0b01, 0b11, 0b10], "step {step}: last frame's bits");
    }

    // the first frame not drawn from the lists culls every row as it is now
    for flags in [0, frame_flags::CASTER_FEED, frame_flags::FULL_RESYNC] {
        assert_eq!(
            host.begin_with(2, frame_flags::EXTRACTION),
            render_core::Status::Ok
        );
        host.set_world(rows[1], translation(6.0, 0.0, 0.0));
        host.plan();
        assert_eq!(host.core.frame.cull.views, 0);
        assert_eq!(host.begin_with(2, flags), render_core::Status::Ok);
        host.plan();
        let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
        assert_eq!(masks, [0, 0b10, 0b10], "flags {flags:#b}");
        let out = host.core.frame.cull;
        assert_eq!(
            (out.views, out.live, out.rows),
            (2, 3, 4),
            "flags {flags:#b}"
        );
        // back where it was, for the next
        host.begin(2);
        host.set_world(rows[1], translation(0.0, 0.0, 0.0));
        host.plan();
        assert_eq!(host.vis(rows[1]), 0b11);
    }
}

#[test]
fn a_row_that_is_not_live_is_in_no_view() {
    let mut host = Host::new(capacities(8, 1, 2));
    host.begin(2);
    let mesh = host.mesh(cube(0.5));
    let rows: Vec<u32> = (0..6)
        .map(|_| host.drawable(mesh, translation(0.0, 0.0, 0.0)))
        .collect();
    host.view(0, slab_x(-1.0, 1.0));
    host.view(1, slab_x(-1.0, 1.0));
    host.plan();
    assert!(rows.iter().all(|&row| host.vis(row) == 0b11));

    host.begin(2);
    // freed: the row is gone
    host.free(rows[1]);
    // still a row, and no longer live: its box has not moved
    host.set_flags(rows[4], drawable_flags::VISIBLE);
    host.plan();
    let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
    assert_eq!(masks, [0b11, 0, 0b11, 0b11, 0, 0b11]);
    assert_eq!(host.core.frame.cull.live, 4);

    // `visible` is the lists' rule, not the cull's: an invisible live row keeps its bits
    host.begin(2);
    host.set_flags(rows[0], drawable_flags::LIVE);
    host.plan();
    assert_eq!(host.vis(rows[0]), 0b11);
}

#[test]
fn every_row_count_gets_its_last_rows_culled() {
    // the loop takes four rows a step: 1 to 9 drawables, with the table's end at each place in a step
    for count in 1..=9u32 {
        let mut host = Host::new(capacities(count, 1, 1));
        host.begin(1);
        let mesh = host.mesh(cube(0.5));
        let rows: Vec<u32> = (0..count)
            .map(|i| {
                host.drawable(
                    mesh,
                    translation(if i % 2 == 0 { 0.0 } else { 9.0 }, 0.0, 0.0),
                )
            })
            .collect();
        host.view(0, slab_x(-1.0, 1.0));
        host.plan();
        let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
        let expected: Vec<u32> = (0..count).map(|i| u32::from(i % 2 == 0)).collect();
        assert_eq!(masks, expected, "{count} drawables");
        assert_eq!(host.core.frame.cull.rows, count + 1);
    }
}

#[test]
fn the_bounds_and_the_cull_are_timed_as_their_stages() {
    // a clock that moves a microsecond a read: each timed stage then shows the reads made inside it
    static TICKS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    fn clock() -> u64 {
        TICKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }
    let mut core = render_core::Core::new(&[], clock).unwrap();
    let caps = capacities(4, 1, 1);
    let settings = render_core::FrameSettings {
        frame: 1,
        ..Default::default()
    };
    assert_eq!(
        render_core::frame::frame_begin(&mut core, &caps, &settings),
        render_core::Status::Ok
    );
    let summary = *render_core::frame::plan(&mut core);
    assert_eq!(summary.stage_us[Stage::Bounds as usize], 1);
    assert_eq!(summary.stage_us[Stage::Cull as usize], 1);
}
