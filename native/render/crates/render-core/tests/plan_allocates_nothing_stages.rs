//! `plan` allocates nothing (class A0) with the four stage switches of layout revision 7 set (`LOD_SELECT`,
//! `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`): the stages they turn on reserve in `frame_begin`, and their feeds and
//! runs in `plan` work in what that reserved. `plan_allocates_nothing.rs` holds the same with none set; this frame
//! has rows for each stage to work on (drawables in LOD groups, occluders, lights, a view that occludes and casts).
//!
//! One test in the file, so no other test's allocations are in the count.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_abi::tables::{drawable_flags, light_flags, lod_group_flags, view_flags};
use render_abi::{Drawable, Light, LodGroup, Mesh, Pass, View, ViewInputs, ViewParams, CONSTS};
use render_core::{frame, frame_flags, occlusion, scene, Capacities, Core, FrameSettings, Status};

thread_local! {
    /// Allocations and reallocations made by this thread.
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    // `try_with`: a thread that is ending has no cell, and must still be able to free
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The allocations this thread makes while `body` runs.
fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

const DRAWABLE: u32 = 1;
const MESH: u32 = 3;
const VIEW_INPUTS: u32 = 6;
const VIEW: u32 = 7;
const PASS: u32 = 8;
const LIGHT: u32 = 14;
const LOD_GROUP: u32 = 19;
const VIEW_PARAMS: u32 = 20;
const LOG_ROWS: u32 = 256;
const SLOTS: u32 = 64;
/// The one dirty group (`ALL`) of the mesh, light and LOD group tables.
const ALL: u8 = 1;

const SWITCHES: u32 = frame_flags::LOD_SELECT
    | frame_flags::OCCLUSION
    | frame_flags::LIGHTS
    | frame_flags::LOCAL_CASTERS;

fn capacities() -> Capacities {
    Capacities {
        drawables: 256,
        batches: 64,
        meshes: 256,
        submeshes: 64,
        materials: 16,
        views: 2,
        passes: 8,
        cascades: 4,
        vis_slots: SLOTS,
        instances: 2048,
        ranges: 256,
        casters: 1024,
        arena_bytes: 256 * 1024,
        log_rows: LOG_ROWS,
        lights: 32,
        probes: 8,
        fog_volumes: 8,
        lod_groups: 16,
        ..Capacities::default()
    }
}

fn settings(number: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags: SWITCHES,
        view_count: 1,
        pass_count: 2,
        time: f64::from(number) * 0.1,
        fade_time: f64::from(number) * 0.1,
        occlusion_buffer: 1,
        occluder_budget: 4000,
        occlusion_views: 1,
        shadow_distance: 50.0,
        shadow_quality: render_abi::tables::shadow_quality::HIGH,
        ..FrameSettings::default()
    }
}

fn write<T>(core: &mut Core, table: u32, column: usize, handle: u32, value: T, group: u8) {
    common::write(
        core,
        table,
        column,
        common::row(handle),
        value,
        group,
        LOG_ROWS,
    );
}

/// The column-major matrix of a scale by `s` then a move by `t`.
fn placed(t: [f32; 3], s: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = s;
    m[5] = s;
    m[10] = s;
    m[15] = 1.0;
    m[12..15].copy_from_slice(&t);
    m
}

/// The scene: LOD groups, drawables in them (each its own mesh, an occluder), lights that cast, one view.
fn scene_rows(core: &mut Core) {
    let unit = [-0.5f32, -0.5, -0.5, 0.5, 0.5, 0.5];
    let mut groups = Vec::new();
    for g in 0..8 {
        let handle = scene::try_alloc(&mut core.scene, LOD_GROUP);
        assert_ne!(handle, 0);
        let z = 4.0 + 3.0 * g as f32;
        write(
            core,
            LOD_GROUP,
            LodGroup::flags.index(),
            handle,
            lod_group_flags::LIVE,
            ALL,
        );
        write(
            core,
            LOD_GROUP,
            LodGroup::sphere.index(),
            handle,
            [0.0f32, 0.0, z, 1.0],
            ALL,
        );
        write(core, LOD_GROUP, LodGroup::size.index(), handle, 2.0f32, ALL);
        let heights = [0.5f32, 0.25, 0.1, 0.0, 0.0, 0.0, 0.0, 0.0];
        write(
            core,
            LOD_GROUP,
            LodGroup::heights.index(),
            handle,
            heights,
            ALL,
        );
        write(core, LOD_GROUP, LodGroup::count.index(), handle, 3u8, ALL);
        write(
            core,
            LOD_GROUP,
            LodGroup::force_level.index(),
            handle,
            -1i16,
            ALL,
        );
        write(
            core,
            LOD_GROUP,
            LodGroup::fade_duration.index(),
            handle,
            0.25f32,
            ALL,
        );
        groups.push(common::row(handle) as u32);
    }
    for i in 0..48u32 {
        let mesh = scene::try_alloc(&mut core.scene, MESH);
        assert_ne!(mesh, 0);
        write(core, MESH, Mesh::local_bounds.index(), mesh, unit, ALL);
        let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
        assert_ne!(handle, 0);
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
        write(
            core,
            DRAWABLE,
            Drawable::flags.index(),
            handle,
            flags,
            common::group("FLAGS"),
        );
        write(
            core,
            DRAWABLE,
            Drawable::vis_slot.index(),
            handle,
            i,
            common::group("FLAGS"),
        );
        write(
            core,
            DRAWABLE,
            Drawable::occluder.index(),
            handle,
            1u32,
            common::group("FLAGS"),
        );
        write(
            core,
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        let group = groups[i as usize % groups.len()];
        write(
            core,
            DRAWABLE,
            Drawable::lod_group.index(),
            handle,
            group,
            common::group("MESH"),
        );
        let at = [
            (i % 7) as f32 - 3.0,
            (i % 5) as f32 - 2.0,
            4.0 + (i % 11) as f32 * 2.0,
        ];
        let size = if i % 6 == 0 { 4.0 } else { 0.8 };
        write(
            core,
            DRAWABLE,
            Drawable::world.index(),
            handle,
            placed(at, size),
            common::group("TRANSFORM"),
        );
    }
    for i in 0..6u32 {
        let handle = scene::try_alloc(&mut core.scene, LIGHT);
        assert_ne!(handle, 0);
        // casting, with its own face lists (the local casters)
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::SHADOW_SPLIT;
        write(core, LIGHT, Light::flags.index(), handle, flags, ALL);
        let budget = Light::shadow_caster_budget.index();
        write(core, LIGHT, budget, handle, 64u32, ALL);
        write(core, LIGHT, Light::kind.index(), handle, (i % 3) as u8, ALL);
        let position_range = [i as f32 - 3.0, 1.0, 6.0 + i as f32, 8.0];
        write(
            core,
            LIGHT,
            Light::position_range.index(),
            handle,
            position_range,
            ALL,
        );
        write(
            core,
            LIGHT,
            Light::layer_mask.index(),
            handle,
            u32::MAX,
            ALL,
        );
        write(core, LIGHT, Light::importance.index(), handle, 1.0f32, ALL);
    }
}

/// View row 0, its parameters and its inputs, rewritten each frame as the host does.
fn view_rows(core: &mut Core, number: u32) {
    // a perspective view at the origin looking along +z, 90° vertically, aspect 1, near 0.1, far 100
    let (n, f) = (0.1f64, 100.0f64);
    let (a, b) = (f / (f - n), -f * n / (f - n));
    let ez = -(number as f64) * 0.2;
    let matrix = [
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
        a,
        1.0,
        0.0,
        0.0,
        -a * ez + b,
        -ez,
    ]
    .map(|v| v as f32);
    let s = std::f32::consts::FRAC_1_SQRT_2;
    let planes = [
        0.0,
        0.0,
        1.0,
        -(ez as f32) - 0.1, //
        0.0,
        0.0,
        -1.0,
        ez as f32 + 100.0, //
        s,
        0.0,
        s,
        -(ez as f32) * s, //
        -s,
        0.0,
        s,
        -(ez as f32) * s, //
        0.0,
        s,
        s,
        -(ez as f32) * s, //
        0.0,
        -s,
        s,
        -(ez as f32) * s,
    ];
    let flags = view_flags::OCCLUDE | view_flags::CASTERS;
    // SAFETY (each write): `cell` checked the row.
    unsafe {
        common::cell::<u32>(core, VIEW, View::key_hash.index(), 0).write(31);
        common::cell::<u16>(core, VIEW, View::flags.index(), 0).write(flags);
        common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), 0).write(matrix);
        common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), 0).write(planes);
        common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), 0)
            .write([0.0, 0.0, ez]);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::fov_y.index(), 0)
            .write(std::f64::consts::FRAC_PI_2);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::near.index(), 0).write(n);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::far.index(), 0).write(f);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sx.index(), 0).write(1.0);
        common::cell::<f64>(core, VIEW_PARAMS, ViewParams::sy.index(), 0).write(1.0);
        for slot in 0..SLOTS as usize {
            common::cell::<u8>(core, VIEW_INPUTS, ViewInputs::levels.index(), slot).write(0);
            common::cell::<u8>(core, VIEW_INPUTS, ViewInputs::hidden.index(), slot).write(0);
        }
        // the view's main pass, then its casters pass, every layer
        for (pass, kind) in [(0usize, 0u8), (1, constant("PASS_KIND_CASTERS") as u8)] {
            common::cell::<u8>(core, PASS, Pass::kind.index(), pass).write(kind);
            common::cell::<u16>(core, PASS, Pass::view.index(), pass).write(0);
            common::cell::<u16>(core, PASS, Pass::layer_mask_lo.index(), pass).write(u16::MAX);
            common::cell::<u16>(core, PASS, Pass::layer_mask_hi.index(), pass).write(u16::MAX);
        }
    }
}

/// The family's constant `name`.
fn constant(name: &str) -> u32 {
    CONSTS.iter().find(|c| c.name == name).unwrap().value
}

/// The 12 triangles of a unit cube: positions, indices, and no neighbours (`u32::MAX`).
fn cube() -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for k in 0..8u32 {
        for bit in [1, 2, 4] {
            positions.push(if k & bit != 0 { 0.5 } else { -0.5 });
        }
    }
    let quads: [[u32; 4]; 6] = [
        [0, 2, 3, 1],
        [4, 5, 7, 6],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 4, 6, 2],
        [1, 3, 7, 5],
    ];
    let mut indices = Vec::new();
    for q in quads {
        indices.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    (positions, indices, vec![u32::MAX; 36])
}

#[test]
fn plan_allocates_nothing_with_the_four_stage_switches_set() {
    let mut core = common::core();
    let capacities = capacities();

    // the first frame reserves every stage the switches turn on: the counter sees it
    let first = allocations(|| {
        assert_eq!(
            frame::frame_begin(&mut core, &capacities, &settings(1)),
            Status::Ok
        );
    });
    assert!(first > 0, "frame_begin reserved without allocating");

    // the occluder geometry goes in through the stage's functions (declared exports, not built); they may allocate
    let (positions, indices, neighbors) = cube();
    let status = occlusion::set_geometry(
        &mut core.occlusion,
        1,
        &positions,
        &indices,
        &[0.0; 12],
        &neighbors,
        0.0,
    );
    assert_eq!(status, Status::Ok);
    let unit = [-0.5f32, -0.5, -0.5, 0.5, 0.5, 0.5];
    assert_eq!(
        occlusion::set_occluder(&mut core.occlusion, 1, &[1], unit, true),
        Status::Ok
    );

    scene_rows(&mut core);
    view_rows(&mut core, 1);
    assert_eq!(
        allocations(|| {
            frame::plan(&mut core);
        }),
        0,
        "plan allocated"
    );

    // each stage did work: the core selected levels and occluded, and the scene has lights
    assert_eq!(core.frame.lod.source, render_core::lod::LevelSource::Core);
    assert!(core.frame.occlusion.views > 0, "occlusion ran");
    assert!(core.frame.lights.views > 0, "the lights ran");
    assert!(core.frame.casters.local.lights > 0, "the local casters ran");

    // steady frames at the same capacities grow nothing, and their plans allocate nothing
    for number in 2..=4 {
        assert_eq!(
            allocations(|| {
                assert_eq!(
                    frame::frame_begin(&mut core, &capacities, &settings(number)),
                    Status::Ok
                );
                view_rows(&mut core, number);
                frame::plan(&mut core);
            }),
            0,
            "frame {number} allocated"
        );
    }
}
