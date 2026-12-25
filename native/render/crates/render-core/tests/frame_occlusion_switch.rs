//! `frame_flags::OCCLUSION` (layout revision 7) through `frame`: a core given its occlusion inputs in the layout (the
//! tier in `FrameSettings`, the views in tables 7 and 20, each drawable's `occlusion_role`, `occluder` and
//! `BOUNDS_PENDING` in table 1) occludes exactly what a core given the same inputs through the stage's own functions
//! occludes, frame after frame; the latter is what `occlusion_vectors.rs` holds to the TypeScript's output. With the
//! flag clear the layout's inputs change nothing. The occluder geometry goes in through the stage's functions in both
//! cores: its exports (`occlusion_geometry`, `occlusion_occluder`) are declared and not built.

mod occlusion_host;

use occlusion_host::common;
use occlusion_host::{capacities, cube, looking_z, placed, Host, Sequence, VIEW};
use render_abi::tables::view_flags;
use render_abi::{drawable_flags, frame_flags, Drawable, View, ViewParams};
use render_core::occlusion::{role, Buffer, OcclusionRow, OcclusionTier, OcclusionView};
use render_core::{frame, FrameSettings, Status};

const CUBE: u32 = 1;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const VIEW_PARAMS: u32 = 20;
const TIER: OcclusionTier = OcclusionTier {
    buffer: Buffer::Low,
    budget: 4000,
    views: 2,
};

/// A box of the scene: where, how big, its role, whether its bounds are known.
struct Thing {
    at: [f32; 3],
    size: [f32; 3],
    role: u8,
    bounds: bool,
}

fn things() -> Vec<Thing> {
    let mut r = Sequence::new(4242);
    let mut things = Vec::new();
    for _ in 0..3 {
        things.push(Thing {
            at: [
                r.between(-5.0, 5.0),
                r.between(-2.0, 2.0),
                r.between(4.0, 8.0),
            ],
            size: [r.between(5.0, 10.0), r.between(4.0, 7.0), 0.5],
            role: role::OCCLUDER,
            bounds: true,
        });
    }
    for i in 0..24 {
        let s = r.between(0.3, 1.5);
        things.push(Thing {
            at: [
                r.between(-8.0, 8.0),
                r.between(-4.0, 4.0),
                r.between(2.0, 25.0),
            ],
            size: [s, s, s],
            role: [role::AUTO, role::OCCLUDEE, role::NONE, role::AUTO][i % 4],
            bounds: i % 7 != 3,
        });
    }
    things
}

fn settings(number: u32, flags: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        view_count: 2,
        occlusion_buffer: 1,
        occluder_budget: TIER.budget,
        occlusion_views: TIER.views as u8,
        ..FrameSettings::default()
    }
}

/// The views of frame `number`: key, kind, matrix, planes and the stage's input.
fn views(number: u32) -> Vec<(u32, u8, [f32; 16], [f32; 24], OcclusionView)> {
    let step = f64::from(number) * 0.4;
    let (m0, p0, i0) = looking_z([step, 0.0, 0.0], 1.6);
    let (m1, p1, i1) = looking_z([-1.0, 0.5, -2.0 + step], 1.0);
    vec![(21, 0, m0, p0, i0), (22, 0, m1, p1, i1)]
}

/// Writes view row `v` and its parameters, as the layout carries them.
fn layout_view(host: &mut Host, v: usize, view: &(u32, u8, [f32; 16], [f32; 24], OcclusionView)) {
    let (key, kind, matrix, planes, input) = *view;
    let flags = if input.occlude {
        view_flags::OCCLUDE
    } else {
        0
    };
    let core = &mut host.core;
    // SAFETY (each write): `cell` checked the row.
    unsafe {
        common::cell::<u32>(core, VIEW, View::key_hash.index(), v).write(key);
        common::cell::<u8>(core, VIEW, View::kind.index(), v).write(kind);
        common::cell::<u16>(core, VIEW, View::flags.index(), v).write(flags);
        common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), v).write(matrix);
        common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), v).write(planes);
        common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), v).write(input.eye);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::near.index(), v).write(input.near);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::far.index(), v).write(input.far);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sx.index(), v).write(input.sx);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sy.index(), v).write(input.sy);
    }
}

fn write_drawable<T>(host: &mut Host, column: usize, handle: u32, value: T) {
    let log_rows = host.capacities.log_rows;
    common::write(
        &mut host.core,
        1,
        column,
        common::row(handle),
        value,
        common::group("FLAGS"),
        log_rows,
    );
}

fn caps() -> render_core::Capacities {
    let mut caps = capacities(32, 2, 32);
    caps.views = 2;
    caps
}

fn with_geometry(host: &mut Host) {
    let (positions, indices, neighbors) = cube();
    host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.occluder(1, &[CUBE], UNIT, true);
}

/// What the frame's occlusion published, view by view, and its counts.
fn seen(host: &Host) -> (Vec<(Vec<u32>, Vec<u32>)>, [u32; 5]) {
    let out = host.core.frame.occlusion;
    let views = (0..2)
        .map(|v| (host.occluded(v), host.occluders(v)))
        .collect();
    (
        views,
        [
            out.views,
            out.rows,
            out.words,
            out.tested,
            out.occluded_count,
        ],
    )
}

#[test]
fn set_the_core_occludes_what_the_stage_given_the_same_inputs_directly_occludes() {
    let mut direct = Host::new(caps(), true);
    direct.tier(TIER);
    let mut layout = Host::new(caps(), false);
    with_geometry(&mut direct);
    with_geometry(&mut layout);
    let things = things();
    let mut handles = Vec::new();
    let mut hidden = 0;
    for number in 1..=5u32 {
        assert_eq!(
            frame::frame_begin(&mut direct.core, &direct.capacities, &settings(number, 0)),
            Status::Ok
        );
        assert_eq!(
            frame::frame_begin(
                &mut layout.core,
                &layout.capacities,
                &settings(number, frame_flags::OCCLUSION)
            ),
            Status::Ok
        );
        if number == 1 {
            for (i, t) in things.iter().enumerate() {
                let world = placed(t.at, t.size);
                let a = direct.drawable(UNIT, world, i as u32, 0);
                let b = layout.drawable(UNIT, world, i as u32, 0);
                assert_eq!(a, b);
                handles.push(a);
                write_drawable(&mut layout, Drawable::occlusion_role.index(), b, t.role);
                write_drawable(&mut layout, Drawable::occluder.index(), b, 1u32);
                if !t.bounds {
                    let flags = occlusion_host::DRAWN | drawable_flags::BOUNDS_PENDING;
                    layout.set_flags(b, flags);
                }
            }
        }
        if number == 3 {
            // a box moves behind a wall, and one occluder becomes an occludee only
            let world = placed([0.0, 0.0, 18.0], [1.0, 1.0, 1.0]);
            direct.set_world(handles[5], world);
            layout.set_world(handles[5], world);
            write_drawable(
                &mut layout,
                Drawable::occlusion_role.index(),
                handles[1],
                role::OCCLUDEE,
            );
        }
        // the direct core is told every row each frame: what it holds for a row is what the layout's columns say
        for (i, t) in things.iter().enumerate() {
            let role = if number >= 3 && i == 1 {
                role::OCCLUDEE
            } else {
                t.role
            };
            direct.row(
                handles[i],
                OcclusionRow {
                    role,
                    bounds: t.bounds,
                    occluder: 1,
                },
            );
        }
        for (v, view) in views(number).iter().enumerate() {
            let (key, kind, matrix, planes, input) = *view;
            direct.view(v, key, kind, matrix, planes, input);
            layout_view(&mut layout, v, view);
            direct.all_drawn(v);
            layout.all_drawn(v);
        }
        direct.plan();
        layout.plan();
        let want = seen(&direct);
        assert_eq!(seen(&layout), want, "frame {number}");
        hidden += want.1[4];
    }
    assert!(hidden > 5, "the scene hides something ({hidden})");
}

#[test]
fn clear_the_layouts_inputs_change_nothing() {
    let mut layout = Host::new(caps(), false);
    with_geometry(&mut layout);
    assert_eq!(
        frame::frame_begin(&mut layout.core, &layout.capacities, &settings(1, 0)),
        Status::Ok
    );
    let wall = layout.drawable(UNIT, placed([0.0, 0.0, 5.0], [20.0, 20.0, 0.5]), 0, 0);
    let behind = layout.drawable(UNIT, placed([0.0, 0.0, 9.0], [1.0, 1.0, 1.0]), 1, 0);
    for h in [wall, behind] {
        write_drawable(&mut layout, Drawable::occluder.index(), h, 1u32);
    }
    let view = &views(0)[0];
    layout_view(&mut layout, 0, view);
    layout.all_drawn(0);
    layout.plan();
    assert_eq!(seen(&layout).1, [0; 5]);

    // the same frame with the flag: the box behind the wall is hidden; then clear again, nothing
    assert_eq!(
        frame::frame_begin(
            &mut layout.core,
            &layout.capacities,
            &settings(2, frame_flags::OCCLUSION)
        ),
        Status::Ok
    );
    layout_view(&mut layout, 0, view);
    layout.all_drawn(0);
    layout.plan();
    assert_eq!(layout.occluded(0), vec![common::row(behind) as u32]);
    assert_eq!(
        frame::frame_begin(&mut layout.core, &layout.capacities, &settings(3, 0)),
        Status::Ok
    );
    layout.plan();
    assert_eq!(seen(&layout).1, [0; 5]);
}
