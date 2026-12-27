//! The columns layout revision 8 added to the material table (5) and the view table (7), through the interface a host
//! uses, as `scene_revision6.rs` does for revision 6's tables: `frame_begin` sizes them with the rest of their tables,
//! the host writes them at the addresses `table_column_ptr` gives (a material's with its row's `ALL` bit and log
//! entry), and after `plan` the stages read the same values through the scene's accessors (`SceneOut::materials`,
//! `SceneOut::views`), with the material's row among the rows the plan read as written.

mod common;

use common::*;
use render_abi::tables::{geometry_targets, material_sampler, surface_flags};
use render_abi::{Material, View, FAMILY};
use render_core::{frame, scene, Capacities, Status};

const MATERIAL: u32 = 5;
const VIEW: u32 = 7;
const LOG_ROWS: u32 = 8;

fn capacities() -> Capacities {
    Capacities {
        drawables: 4,
        materials: 3,
        views: 2,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

#[test]
fn the_material_surface_columns_are_held_written_and_read_by_the_stages() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    // every column of the table, revision 8's included, is where the layout rule puts it at the table's capacity
    let desc = &FAMILY.tables[MATERIAL as usize - 1];
    assert_eq!(
        desc.columns.len(),
        32,
        "revision 8's 23, revision 9's uv_rotation, revision 11's shading_model and shading_params and revision 12's \
         six (the shader words, the values and the further textures)"
    );
    let rows = scene::capacity(&core.scene, MATERIAL);
    let first = scene::column_ptr(&mut core.scene, MATERIAL, 0) as usize;
    for column in [Material::base_color.index(), Material::reactive.index()] {
        let at = scene::column_ptr(&mut core.scene, MATERIAL, column as u32) as usize;
        assert_eq!(
            (at - first) as u64,
            desc.column_offset(column, rows),
            "column {column}"
        );
    }

    let handle = scene::try_alloc(&mut core.scene, MATERIAL);
    assert_ne!(handle, 0);
    let r = row(handle);
    let all = 1u8;
    let sampler = (material_sampler::NEAREST as u16) << 4 | material_sampler::CLAMP_U as u16;
    let flags = surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR;
    write(
        &mut core,
        MATERIAL,
        Material::base_color.index(),
        r,
        [0.5f32, 0.25, 1.0, 0.75],
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::metallic.index(),
        r,
        0.9f32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::roughness.index(),
        r,
        0.3f32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::normal_scale.index(),
        r,
        1.5f32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::emissive.index(),
        r,
        [2.0f32, 1.0, 0.0, 0.0],
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::base_color_texture.index(),
        r,
        11u32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::normal_texture.index(),
        r,
        12u32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::metal_rough_texture.index(),
        r,
        13u32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::emissive_texture.index(),
        r,
        14u32,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::uv_transform.index(),
        r,
        [2.0f32, 2.0, 0.5, 0.0],
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::sampler.index(),
        r,
        sampler,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::surface_flags.index(),
        r,
        flags,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::geometry_flags.index(),
        r,
        3u8,
        all,
        LOG_ROWS,
    );
    write(
        &mut core,
        MATERIAL,
        Material::reactive.index(),
        r,
        0.625f32,
        all,
        LOG_ROWS,
    );
    frame::plan(&mut core);

    assert!(
        written(&core, MATERIAL)
            .iter()
            .any(|&(row, mask)| row as usize == r && mask & all != 0),
        "the plan read the material's row as written"
    );
    let m = core.frame.scene.materials();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(m.column(Material::base_color)[r], [0.5, 0.25, 1.0, 0.75]);
        assert_eq!(m.column(Material::metallic)[r], 0.9);
        assert_eq!(m.column(Material::roughness)[r], 0.3);
        assert_eq!(m.column(Material::normal_scale)[r], 1.5);
        assert_eq!(m.column(Material::emissive)[r], [2.0, 1.0, 0.0, 0.0]);
        assert_eq!(
            [
                m.column(Material::base_color_texture)[r],
                m.column(Material::normal_texture)[r],
                m.column(Material::metal_rough_texture)[r],
                m.column(Material::emissive_texture)[r],
            ],
            [11, 12, 13, 14]
        );
        assert_eq!(m.column(Material::uv_transform)[r], [2.0, 2.0, 0.5, 0.0]);
        assert_eq!(m.column(Material::sampler)[r], sampler);
        assert_eq!(m.column(Material::surface_flags)[r], flags);
        assert_eq!(m.column(Material::geometry_flags)[r], 3);
        assert_eq!(m.column(Material::reactive)[r], 0.625);
    }
}

#[test]
fn the_view_columns_are_held_written_and_read_by_the_stages() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    let desc = &FAMILY.tables[VIEW as usize - 1];
    assert_eq!(
        desc.columns.len(),
        32,
        "revision 8's 30 and revision 9's tone_curve and exposure"
    );
    let rows = scene::capacity(&core.scene, VIEW);
    let first = scene::column_ptr(&mut core.scene, VIEW, 0) as usize;
    let at =
        scene::column_ptr(&mut core.scene, VIEW, View::present_surface.index() as u32) as usize;
    assert_eq!(
        (at - first) as u64,
        desc.column_offset(View::present_surface.index(), rows)
    );

    // the view table is a list the planner rewrites each frame: written in place, no log
    let targets =
        geometry_targets::VIEW_DEPTH | geometry_targets::NORMAL | geometry_targets::VELOCITY;
    // SAFETY: `cell` checks the row; each column is written with its own row type.
    unsafe {
        cell::<[f32; 16]>(&mut core, VIEW, View::prev_view_projection.index(), 1)
            .write(matrix(0.5));
        cell::<[f32; 4]>(&mut core, VIEW, View::viewport.index(), 1).write([0.0, 0.0, 0.75, 0.75]);
        cell::<[f32; 2]>(&mut core, VIEW, View::prev_jitter.index(), 1).write([0.25, -0.25]);
        cell::<[f32; 4]>(&mut core, VIEW, View::origin_shift.index(), 1)
            .write([1.0, 2.0, 3.0, 0.0]);
        cell::<u16>(&mut core, VIEW, View::geometry_targets.index(), 1).write(targets);
        cell::<u32>(&mut core, VIEW, View::present_surface.index(), 1).write(42);
    }
    frame::plan(&mut core);

    let v = core.frame.scene.views();
    // SAFETY: read between the plan that published the table and the next `frame_begin`.
    unsafe {
        assert_eq!(v.column(View::prev_view_projection)[1], matrix(0.5));
        assert_eq!(v.column(View::viewport)[1], [0.0, 0.0, 0.75, 0.75]);
        assert_eq!(v.column(View::prev_jitter)[1], [0.25, -0.25]);
        assert_eq!(v.column(View::origin_shift)[1], [1.0, 2.0, 3.0, 0.0]);
        assert_eq!(v.column(View::geometry_targets)[1], targets);
        assert_eq!(v.column(View::present_surface)[1], 42);
    }
}
