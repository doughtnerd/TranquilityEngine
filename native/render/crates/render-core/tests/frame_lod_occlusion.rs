//! `frame_flags::LOD_SELECT` with `frame_flags::OCCLUSION` (layout revision 7) through `frame`: the LOD stage runs
//! first, and occlusion reads the core's levels (`LodOut`, by drawable row), not the host's view inputs (table 6). A
//! wall the core's LOD culls occludes nothing, though the host's levels still draw it; the same wall drawn by the
//! core's LOD hides the box behind it.

mod occlusion_host;

use occlusion_host::common;
use occlusion_host::{capacities, cube, looking_z, placed, Host, VIEW};
use render_abi::tables::{lod_group_flags, tier_flags, view_flags};
use render_abi::{frame_flags, Drawable, LodGroup as Row, View, ViewParams};
use render_core::lod::{LevelSource, MAX_LEVELS, NO_LEVEL};
use render_core::occlusion::role;
use render_core::{frame, scene, FrameSettings, Status};

const CUBE: u32 = 1;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const LOD_GROUP: u32 = 19;
const VIEW_PARAMS: u32 = 20;
/// Table 19's one dirty group, `ALL`.
const ALL: u8 = 1;

fn settings(number: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags: frame_flags::LOD_SELECT | frame_flags::OCCLUSION,
        view_count: 1,
        occlusion_buffer: 1,
        occluder_budget: 4000,
        occlusion_views: 1,
        // the crossfades' clock (layout revision 14: `time`, the game's, is not read by the LOD stage)
        fade_time: f64::from(number) * 0.1,
        tier_flags: tier_flags::LOD_CROSSFADE,
        ..FrameSettings::default()
    }
}

fn write<T>(host: &mut Host, table: u32, column: usize, row: usize, value: T, group: u8) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, table, column, row, value, group, log_rows);
}

/// One frame of a wall in LOD group row 1 whose only level is drawn down to the share of the view's height
/// `threshold`, and a box behind it in no group, an occludee only; every slot of the host's view inputs drawn at level
/// 0. Returns the host after its plan, the wall's handle and the box's.
fn frame_with_wall_threshold(threshold: f32) -> (Host, u32, u32) {
    let mut caps = capacities(4, 1, 8);
    caps.lod_groups = 4;
    // the layout's host: no stage is fed through its own functions but the occluder geometry (declared, not built)
    let mut host = Host::new(caps, false);
    let (positions, indices, neighbors) = cube();
    host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.occluder(1, &[CUBE], UNIT, true);
    assert_eq!(
        frame::frame_begin(&mut host.core, &host.capacities, &settings(1)),
        Status::Ok
    );

    // the group: a sphere at the wall, one level
    let group = scene::try_alloc(&mut host.core.scene, LOD_GROUP);
    let g = common::row(group);
    assert_eq!(g, 1);
    let mut heights = [0.0f32; MAX_LEVELS];
    heights[0] = threshold;
    write(
        &mut host,
        LOD_GROUP,
        Row::flags.index(),
        g,
        lod_group_flags::LIVE,
        ALL,
    );
    write(
        &mut host,
        LOD_GROUP,
        Row::sphere.index(),
        g,
        [0.0f32, 0.0, 5.0, 10.0],
        ALL,
    );
    write(&mut host, LOD_GROUP, Row::size.index(), g, 20.0f32, ALL);
    write(&mut host, LOD_GROUP, Row::heights.index(), g, heights, ALL);
    write(&mut host, LOD_GROUP, Row::count.index(), g, 1u8, ALL);
    write(
        &mut host,
        LOD_GROUP,
        Row::force_level.index(),
        g,
        -1i16,
        ALL,
    );

    let wall = host.drawable(
        UNIT,
        placed([0.0, 0.0, 5.0], [20.0, 20.0, 0.5]),
        0,
        g as u32,
    );
    let behind = host.drawable(UNIT, placed([0.0, 0.0, 9.0], [1.0, 1.0, 1.0]), 1, 0);
    let flags = common::group("FLAGS");
    for h in [wall, behind] {
        write(
            &mut host,
            1,
            Drawable::occluder.index(),
            common::row(h),
            1u32,
            flags,
        );
    }
    let (row, role) = (common::row(behind), role::OCCLUDEE);
    write(
        &mut host,
        1,
        Drawable::occlusion_role.index(),
        row,
        role,
        flags,
    );

    // the view, in the view table and its parameters (occlusion's and LOD's)
    let (matrix, planes, input) = looking_z([0.0, 0.0, 0.0], 1.6);
    let core = &mut host.core;
    // SAFETY (each write): `cell` checked the row.
    unsafe {
        common::cell::<u32>(core, VIEW, View::key_hash.index(), 0).write(21);
        common::cell::<u16>(core, VIEW, View::flags.index(), 0).write(view_flags::OCCLUDE);
        common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), 0).write(matrix);
        common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), 0).write(planes);
        common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), 0).write(input.eye);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::near.index(), 0).write(input.near);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::far.index(), 0).write(input.far);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sx.index(), 0).write(input.sx);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sy.index(), 0).write(input.sy);
        // a vertical field of view of 90°
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::fov_y.index(), 0)
            .write(core::f64::consts::FRAC_PI_2);
    }
    // the host's levels draw every slot: what occlusion read before the core selected
    host.all_drawn(0);
    host.plan();
    (host, wall, behind)
}

/// The next frame, `number`, of `frame_with_wall_threshold`'s scene, with the wall's group drawn down to `threshold`
/// and its level changes crossfading over `duration` seconds (a frame is 0.1 s).
fn next_frame(host: &mut Host, number: u32, threshold: f32, duration: f32) {
    assert_eq!(
        frame::frame_begin(&mut host.core, &host.capacities, &settings(number)),
        Status::Ok
    );
    let mut heights = [0.0f32; MAX_LEVELS];
    heights[0] = threshold;
    write(host, LOD_GROUP, Row::heights.index(), 1, heights, ALL);
    write(host, LOD_GROUP, Row::fade_duration.index(), 1, duration, ALL);
    host.all_drawn(0);
    host.plan();
}

/// The core's level for drawable `handle` in view 0.
fn core_level(host: &Host, handle: u32) -> u8 {
    let out = &host.core.frame.lod;
    assert_eq!(out.source, LevelSource::Core);
    // SAFETY: read after the plan that published it, before the next frame_begin.
    unsafe { out.view_block(&out.levels, 0)[common::row(handle)] }
}

#[test]
fn a_group_the_cores_lod_culls_does_not_occlude() {
    // the wall covers about 0.67 of the view's height: drawn down to 0.01, culled below 50
    let (drawn, wall, behind) = frame_with_wall_threshold(0.01);
    assert_eq!(core_level(&drawn, wall), 0);
    assert_eq!(drawn.occluders(0), vec![common::row(wall) as u32]);
    assert_eq!(drawn.occluded(0), vec![common::row(behind) as u32]);

    let (culled, wall, behind) = frame_with_wall_threshold(50.0);
    assert_eq!(core_level(&culled, wall), NO_LEVEL);
    assert_eq!(core_level(&culled, behind), 0);
    // the host's levels still draw the wall; occlusion reads the core's
    assert_eq!(culled.occluders(0), Vec::<u32>::new());
    assert_eq!(culled.occluded(0), Vec::<u32>::new());
}

#[test]
fn a_group_dissolving_in_from_nothing_occludes_only_once_it_is_whole() {
    // the reviews' finding C4: a wall fading in from a culled level has holes in it, and nothing drawn behind them
    let (mut host, wall, behind) = frame_with_wall_threshold(50.0);
    assert_eq!(core_level(&host, wall), NO_LEVEL);
    let (w, b) = (common::row(wall) as u32, common::row(behind) as u32);
    for number in 2..=4 {
        next_frame(&mut host, number, 0.01, 0.35);
        assert_eq!(core_level(&host, wall), 0, "frame {number}: drawn");
        // SAFETY: read after the plan that published it, before the next frame_begin.
        assert!(unsafe { host.core.frame.lod.fades_in(0, w) }, "frame {number}: dissolving in");
        assert_eq!(host.occluders(0), Vec::<u32>::new(), "frame {number}");
        assert_eq!(host.occluded(0), Vec::<u32>::new(), "frame {number}");
    }
    next_frame(&mut host, 8, 0.01, 0.35);
    // SAFETY: as above.
    assert!(!unsafe { host.core.frame.lod.fades_in(0, w) }, "whole");
    assert_eq!(host.occluders(0), vec![w]);
    assert_eq!(host.occluded(0), vec![b]);
}
