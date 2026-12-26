//! The columns layout revision 9 added, one test a column, through the interface a host uses, as
//! `scene_revision8.rs` does for revision 8's: `frame_begin` sizes them with the rest of their tables at the offsets the
//! layout gives, the host writes its own at the addresses `table_column_ptr` gives (a material's with its row's `ALL`
//! bit and log entry), and after `plan` the stages read the same values through the scene's accessors; the LOD group's
//! two core columns are written by the plan (their values: `frame_lod_answer.rs`).

mod common;

use common::*;
use render_abi::tables::{hidden, tone_curve};
use render_abi::{frame_flags, LodGroup, Material, View, FAMILY};
use render_core::{frame, scene, Capacities, FrameSettings, Status};

const MATERIAL: u32 = 5;
const VIEW: u32 = 7;
const LOD_GROUP: u32 = 19;
const LOG_ROWS: u32 = 8;

fn capacities() -> Capacities {
    Capacities {
        drawables: 4,
        materials: 3,
        views: 2,
        lod_groups: 3,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

/// Column `column` of `table` is where the layout puts it at the table's capacity.
fn at_its_offset(core: &mut render_core::Core, table: u32, column: usize) {
    let desc = &FAMILY.tables[table as usize - 1];
    let rows = scene::capacity(&core.scene, table);
    let first = scene::column_ptr(&mut core.scene, table, 0) as usize;
    let at = scene::column_ptr(&mut core.scene, table, column as u32) as usize;
    assert_eq!(
        (at - first) as u64,
        desc.column_offset(column, rows),
        "table {table} column {column}"
    );
}

#[test]
fn the_materials_uv_rotation_is_held_written_and_read_by_the_stages() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    at_its_offset(&mut core, MATERIAL, Material::uv_rotation.index());
    let r = row(scene::try_alloc(&mut core.scene, MATERIAL));
    let all = 1u8;
    let quarter = core::f32::consts::FRAC_PI_4;
    write(
        &mut core,
        MATERIAL,
        Material::uv_rotation.index(),
        r,
        quarter,
        all,
        LOG_ROWS,
    );
    frame::plan(&mut core);
    assert!(
        written(&core, MATERIAL)
            .iter()
            .any(|&(at, mask)| at as usize == r && mask & all != 0),
        "the plan read the material's row as written"
    );
    let m = core.frame.scene.materials();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(m.column(Material::uv_rotation)[r], quarter);
        assert_eq!(
            m.column(Material::uv_rotation)[0],
            0.0,
            "a row not written: none"
        );
    }
}

#[test]
fn the_views_tone_curve_is_held_written_and_read_by_the_stages() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    at_its_offset(&mut core, VIEW, View::tone_curve.index());
    // SAFETY: `cell` checks the row.
    unsafe {
        cell::<u8>(&mut core, VIEW, View::tone_curve.index(), 0).write(tone_curve::NEUTRAL);
        cell::<u8>(&mut core, VIEW, View::tone_curve.index(), 1).write(tone_curve::ACES);
    }
    frame::plan(&mut core);
    let v = core.frame.scene.views();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(
            v.column(View::tone_curve)[..2],
            [tone_curve::NEUTRAL, tone_curve::ACES]
        );
    }
}

#[test]
fn the_views_exposure_is_held_written_and_read_by_the_stages() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    at_its_offset(&mut core, VIEW, View::exposure.index());
    // SAFETY: `cell` checks the row.
    unsafe {
        cell::<f32>(&mut core, VIEW, View::exposure.index(), 1).write(1.75);
    }
    frame::plan(&mut core);
    let v = core.frame.scene.views();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(v.column(View::exposure)[..2], [0.0, 1.75]);
    }
}

/// One frame with the LOD stage on and one live group in row 1, no view flagged main: the plan answers every group
/// row it holds 0 and 0. Returns the core after the plan, with row 1's two columns written 7 and 7 by the host first.
fn lod_frame() -> render_core::Core {
    let mut core = core();
    let settings = FrameSettings {
        frame: 1,
        flags: frame_flags::LOD_SELECT,
        view_count: 1,
        ..FrameSettings::default()
    };
    assert_eq!(
        frame::frame_begin(&mut core, &capacities(), &settings),
        Status::Ok
    );
    let g = row(scene::try_alloc(&mut core.scene, LOD_GROUP));
    write(
        &mut core,
        LOD_GROUP,
        LodGroup::flags.index(),
        g,
        render_abi::tables::lod_group_flags::LIVE,
        1,
        LOG_ROWS,
    );
    write(
        &mut core,
        LOD_GROUP,
        LodGroup::count.index(),
        g,
        1u8,
        1,
        LOG_ROWS,
    );
    // SAFETY: `cell` checks the row; the host has no business writing a core column but may leave anything there.
    unsafe {
        cell::<u8>(&mut core, LOD_GROUP, LodGroup::level.index(), g).write(7);
        cell::<u8>(&mut core, LOD_GROUP, LodGroup::hidden.index(), g).write(7);
    }
    frame::plan(&mut core);
    core
}

#[test]
fn the_lod_groups_level_is_held_and_written_by_the_plan() {
    let mut core = lod_frame();
    at_its_offset(&mut core, LOD_GROUP, LodGroup::level.index());
    let groups = core.frame.scene.lod_groups();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(
            groups.column(LodGroup::level)[1],
            0,
            "no main view: level 0"
        );
    }
}

#[test]
fn the_lod_groups_hidden_is_held_and_written_by_the_plan() {
    let mut core = lod_frame();
    at_its_offset(&mut core, LOD_GROUP, LodGroup::hidden.index());
    let groups = core.frame.scene.lod_groups();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(
            groups.column(LodGroup::hidden)[1],
            hidden::SEEN,
            "no main view: seen"
        );
    }
}
