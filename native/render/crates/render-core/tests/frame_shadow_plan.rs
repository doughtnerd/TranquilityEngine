//! The core frame's shadow plan (task F8) in `frame::plan`: on a frame with `frame_flags::CORE_FRAME` the plan writes
//! the cascade view rows and appends the casters' and shadow pass rows before batching, so the casters stage finds
//! the casters' pass and the cascade passes, and the summary and the latched settings count every row. Off a core
//! frame nothing of it runs.

mod common;

use render_abi::tables::{cascade_flags, light_flags, light_kind, pass_kind, view_flags};
use render_abi::{CascadeView, Light, Pass, View};
use render_core::{frame, frame_flags, Capacities, Core, FrameSettings, Status};

const VIEW: u32 = View::DESC.id;
const PASS: u32 = Pass::DESC.id;
const CASCADE: u32 = CascadeView::DESC.id;
const LIGHT: u32 = Light::DESC.id;

fn capacities() -> Capacities {
    Capacities {
        drawables: 4,
        batches: 2,
        meshes: 2,
        submeshes: 2,
        materials: 2,
        views: 2,
        passes: 16,
        cascades: 8,
        lights: 2,
        instances: 16,
        ranges: 16,
        casters: 16,
        log_rows: 4,
        ..Capacities::default()
    }
}

fn put<T>(core: &mut Core, table: u32, column: usize, row: usize, value: T) {
    // SAFETY: `cell` checked the row; each column is named with its own type.
    unsafe { common::cell::<T>(core, table, column, row).write(value) };
}

/// One frame: `frame_begin` with the tier's shadow values, the host's view row (a main camera along +Z) and a
/// cascaded sun in light row 0, then `plan`.
fn frame(core: &mut Core, number: u32, flags: u32) {
    let settings = FrameSettings {
        frame: number,
        flags,
        view_count: 1,
        shadow_quality: 2,
        shadow_map_log2: 11,
        shadow_cascades: 4,
        cascaded_lights: 1,
        cascade_lambda: 0.8,
        shadow_distance: 150.0,
        ..FrameSettings::default()
    };
    assert_eq!(
        frame::frame_begin(core, &capacities(), &settings),
        Status::Ok
    );
    let view = [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
    ];
    let mut projection = [0.0f32; 16];
    projection[0] = 0.974_278_6;
    projection[5] = 1.732_050_8;
    put(core, VIEW, View::flags.index(), 0, view_flags::MAIN);
    put(core, VIEW, View::view_matrix.index(), 0, view);
    put(core, VIEW, View::projection.index(), 0, projection);
    put(core, VIEW, View::near.index(), 0, 0.1f32);
    put(core, VIEW, View::far.index(), 0, 1000.0f32);
    let casting = light_flags::LIVE
        | light_flags::ENABLED
        | light_flags::CASTS_SHADOWS
        | light_flags::MAIN
        | light_flags::CASCADED;
    put(core, LIGHT, Light::flags.index(), 0, casting);
    put(core, LIGHT, Light::kind.index(), 0, light_kind::DIRECTIONAL);
    put(
        core,
        LIGHT,
        Light::direction.index(),
        0,
        [0.3f32, -1.0, 0.2, 0.0],
    );
    frame::plan(core);
}

#[test]
fn a_core_frame_plans_its_shadow_rows_before_batching_and_counts_them() {
    let mut core = common::core();
    frame(&mut core, 1, frame_flags::CORE_FRAME);
    let summary = core.frame.summary;
    assert_eq!(summary.cascade_count, 4);
    // the casters' row and each cascade's still pass, after the host's none
    assert_eq!(summary.pass_count, 1 + 4);
    assert_eq!(core.frame.settings.pass_count, 5);
    assert_eq!(core.frame.settings.cascade_count, 4);
    let kinds: Vec<u8> = (0..5)
        .map(|r| common::read(&mut core, PASS, Pass::kind.index(), r))
        .collect();
    assert_eq!(kinds, [pass_kind::CASTERS, 2, 2, 2, 2]);
    // the casters stage found the casters' pass and the four cascade passes
    assert_eq!(core.frame.casters.casters_pass, 0);
    assert_eq!(core.frame.casters.cascade_passes, 4);

    // a still frame keeps every cascade: the casters' row alone, the rows flagged cached
    frame(&mut core, 2, frame_flags::CORE_FRAME);
    assert_eq!(core.frame.summary.pass_count, 1);
    assert_eq!(core.frame.summary.cascade_count, 4);
    let flags: u16 = common::read(&mut core, CASCADE, CascadeView::flags.index(), 3);
    assert_ne!(flags & cascade_flags::CACHED, 0);
}

#[test]
fn a_hybrid_frame_runs_none_of_it() {
    let mut core = common::core();
    frame(&mut core, 1, 0);
    assert_eq!(core.frame.summary.cascade_count, 0);
    assert_eq!(core.frame.summary.pass_count, 0);
}
