//! The cull under the core's own frame (task C7b's lists half; ADR 0834): on a frame with `frame_flags::CORE_FRAME`
//! every view is culled whatever the hybrid switches say (`EXTRACTION` and `CASCADES` stop a hybrid frame's cull),
//! through what a host calls: rows written in place, `plan`, `vis_mask` and `CullOut` read back.

mod cull_host;

use cull_host::{capacities, cube, slab_x, translation, Host};
use render_core::{frame_flags, Status};

const CORE: u32 = frame_flags::CORE_FRAME;

#[test]
fn a_core_frame_culls_every_view_whatever_the_hybrid_switches_say() {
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

    // each core frame culls the rows as they are now, with each hybrid switch that stops a hybrid frame's cull
    let switches = [
        0,
        frame_flags::EXTRACTION,
        frame_flags::CASCADES,
        frame_flags::CASCADES | frame_flags::CASTER_FEED,
        frame_flags::EXTRACTION | frame_flags::CASTER_FEED | frame_flags::CASCADES,
    ];
    for (step, &switch) in switches.iter().enumerate() {
        let flags = CORE | switch;
        assert_eq!(host.begin_with(2, flags), Status::Ok);
        // the first row goes from view 0 to view 1 and back, a step at a time
        let x = if step % 2 == 0 { 6.0 } else { -6.0 };
        host.set_world(rows[0], translation(x, 0.0, 0.0));
        host.plan();
        let out = host.core.frame.cull;
        assert_eq!(
            (out.views, out.live, out.rows),
            (2, 3, 4),
            "flags {flags:#x}: views, live rows, rows"
        );
        let first = if step % 2 == 0 { 0b10 } else { 0b01 };
        let masks: Vec<u32> = rows.iter().map(|&row| host.vis(row)).collect();
        assert_eq!(masks, [first, 0b11, 0b10], "flags {flags:#x}");
    }

    // a hybrid frame with the same switches does not cull, as before
    assert_eq!(host.begin_with(2, frame_flags::CASCADES), Status::Ok);
    host.set_world(rows[0], translation(-6.0, 0.0, 0.0));
    host.plan();
    assert_eq!(host.core.frame.cull.views, 0);
    assert_eq!(host.vis(rows[0]), 0b10, "last frame's bits");
}
