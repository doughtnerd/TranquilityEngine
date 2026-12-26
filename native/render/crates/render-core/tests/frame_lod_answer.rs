//! Layout revision 9's `LodGroup.level` and `LodGroup.hidden` through `frame`: the LOD stage's answer a group for the
//! host, in the frame's main view, as the visibility service's `levelOf` and `visibilityOf` answer
//! (`visibility/service.ts:282-299`): the level drawn, 255 when LOD-culled, 1 off screen by the group's sphere against
//! the view's planes, 2 when the occlusion stage proved its drawables hidden.
//!
//! The scene, after `frame_lod_occlusion.rs`: a wall in group 1, a box behind it in group 2, and group 3's sphere
//! behind the camera; one view looking down +z.

mod occlusion_host;

use occlusion_host::common;
use occlusion_host::{capacities, cube, looking_z, placed, Host, VIEW};
use render_abi::tables::{hidden, lod_group_flags, view_flags};
use render_abi::{frame_flags, Drawable, LodGroup as Row, View, ViewParams};
use render_core::lod::MAX_LEVELS;
use render_core::occlusion::role;
use render_core::{frame, scene, FrameSettings, Status};

const CUBE: u32 = 1;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const LOD_GROUP: u32 = 19;
const VIEW_PARAMS: u32 = 20;
/// Table 19's one dirty group, `ALL`.
const ALL: u8 = 1;
/// `LEVEL_CULLED`.
const CULLED: u8 = 255;

fn settings(number: u32, flags: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        view_count: 1,
        occlusion_buffer: 1,
        occluder_budget: 4000,
        occlusion_views: 1,
        ..FrameSettings::default()
    }
}

fn write<T>(host: &mut Host, table: u32, column: usize, row: usize, value: T, group: u8) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, table, column, row, value, group, log_rows);
}

/// A group row with `sphere` and one level drawn down to `threshold` of the view's height.
fn group(host: &mut Host, sphere: [f32; 4], threshold: f32) -> usize {
    let g = common::row(scene::try_alloc(&mut host.core.scene, LOD_GROUP));
    let mut heights = [0.0f32; MAX_LEVELS];
    heights[0] = threshold;
    let live = lod_group_flags::LIVE;
    write(host, LOD_GROUP, Row::flags.index(), g, live, ALL);
    write(host, LOD_GROUP, Row::sphere.index(), g, sphere, ALL);
    write(host, LOD_GROUP, Row::size.index(), g, 2.0 * sphere[3], ALL);
    write(host, LOD_GROUP, Row::heights.index(), g, heights, ALL);
    write(host, LOD_GROUP, Row::count.index(), g, 1u8, ALL);
    write(host, LOD_GROUP, Row::force_level.index(), g, -1i16, ALL);
    g
}

/// What one frame answered for the four group rows: `(level, hidden)` each.
type Answer = [(u8, u8); 4];

/// One frame: the wall's group drawn down to `wall_threshold`, the view flagged `view_bits`, the stages of
/// `frame_flags`. Returns the group rows' answer after the plan.
fn answer(wall_threshold: f32, view_bits: u16, flags: u32) -> Answer {
    let mut caps = capacities(4, 1, 8);
    caps.lod_groups = 4;
    let mut host = Host::new(caps, flags & frame_flags::OCCLUSION != 0);
    let (positions, indices, neighbors) = cube();
    host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.occluder(1, &[CUBE], UNIT, true);
    assert_eq!(
        frame::frame_begin(&mut host.core, &host.capacities, &settings(1, flags)),
        Status::Ok
    );

    let wall_group = group(&mut host, [0.0, 0.0, 5.0, 10.0], wall_threshold);
    let box_group = group(&mut host, [0.0, 0.0, 9.0, 0.9], 0.0001);
    let behind_camera = group(&mut host, [0.0, 0.0, -50.0, 1.0], 0.0001);
    assert_eq!((wall_group, box_group, behind_camera), (1, 2, 3));

    let wall = host.drawable(
        UNIT,
        placed([0.0, 0.0, 5.0], [20.0, 20.0, 0.5]),
        0,
        wall_group as u32,
    );
    let behind = host.drawable(
        UNIT,
        placed([0.0, 0.0, 9.0], [1.0, 1.0, 1.0]),
        1,
        box_group as u32,
    );
    let flags_group = common::group("FLAGS");
    for h in [wall, behind] {
        let row = common::row(h);
        write(
            &mut host,
            1,
            Drawable::occluder.index(),
            row,
            1u32,
            flags_group,
        );
    }
    let (row, role) = (common::row(behind), role::OCCLUDEE);
    write(
        &mut host,
        1,
        Drawable::occlusion_role.index(),
        row,
        role,
        flags_group,
    );

    let (matrix, planes, input) = looking_z([0.0, 0.0, 0.0], 1.6);
    let core = &mut host.core;
    // SAFETY (each write): `cell` checked the row.
    unsafe {
        common::cell::<u32>(core, VIEW, View::key_hash.index(), 0).write(21);
        common::cell::<u16>(core, VIEW, View::flags.index(), 0).write(view_bits);
        common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), 0).write(matrix);
        common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), 0).write(planes);
        common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), 0).write(input.eye);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::near.index(), 0).write(input.near);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::far.index(), 0).write(input.far);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sx.index(), 0).write(input.sx);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sy.index(), 0).write(input.sy);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::fov_y.index(), 0)
            .write(core::f64::consts::FRAC_PI_2);
    }
    host.all_drawn(0);
    host.plan();
    let mut out = [(0u8, 0u8); 4];
    for (g, slot) in out.iter_mut().enumerate() {
        // SAFETY: `cell` checked the row; read after the plan, before the next `frame_begin`.
        *slot = unsafe {
            (
                common::cell::<u8>(&mut host.core, LOD_GROUP, Row::level.index(), g).read(),
                common::cell::<u8>(&mut host.core, LOD_GROUP, Row::hidden.index(), g).read(),
            )
        };
    }
    out
}

const BOTH: u32 = frame_flags::LOD_SELECT | frame_flags::OCCLUSION;

#[test]
fn the_main_view_answers_each_group_drawn_off_screen_or_occluded() {
    let main = view_flags::MAIN | view_flags::OCCLUDE;
    assert_eq!(
        answer(0.01, main, BOTH),
        [
            // row 0, no group
            (0, hidden::SEEN),
            // the wall: drawn at level 0, seen
            (0, hidden::SEEN),
            // the box behind it: drawn at level 0, hidden by the wall
            (0, hidden::OCCLUDED),
            // behind the camera: off screen (its level is still chosen: as the service's, by height alone)
            (0, hidden::OFF_SCREEN),
        ]
    );
}

#[test]
fn a_group_the_lod_culls_answers_culled_and_occludes_nothing() {
    let main = view_flags::MAIN | view_flags::OCCLUDE;
    let culled = answer(50.0, main, BOTH);
    assert_eq!(culled[1], (CULLED, hidden::SEEN), "the wall, LOD-culled");
    assert_eq!(
        culled[2],
        (0, hidden::SEEN),
        "the box, with nothing in front of it"
    );
}

#[test]
fn without_occlusion_nothing_is_occluded_and_without_a_main_view_nothing_is_answered() {
    let main = view_flags::MAIN | view_flags::OCCLUDE;
    let no_occlusion = answer(0.01, main, frame_flags::LOD_SELECT);
    assert_eq!(no_occlusion[2], (0, hidden::SEEN));
    assert_eq!(no_occlusion[3], (0, hidden::OFF_SCREEN));
    // the view is not the main one: every row reads 0 and 0, level 0 drawn
    let none = answer(50.0, view_flags::OCCLUDE, BOTH);
    assert_eq!(none, [(0, hidden::SEEN); 4]);
}
