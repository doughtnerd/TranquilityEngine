//! The geometry pass draws a mesh whose vertices carry a colour (`render_abi`'s `mesh_vertex_layout` 4 to 7,
//! `render-core/src/passes/gbuffer.rs`), on the null device over `gbuffer_host`'s World-less scene: the pipeline is
//! asked with the layout's stride (the colour's bytes counted), with the colour an attribute (location 3, the
//! template's `VERTEX_COLOR`) where the material's `surface_flags::VERTEX_COLOR` says so, and stepped over where not.
//!
//! What the pipeline was asked with is read from the null device's record (`NullDevice::pipeline`: its vertex strides
//! and attribute counts); its variant from its key (`Pipelines::key_of`).

mod gbuffer_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched, PASS_LABEL};
use render_abi::tables::{material_surface, mesh_vertex_layout, surface_flags};
use render_core::pipeline::keys;
use render_null::DrawRecord;
use render_shader::geometry::GeometryVariant;

/// One whole-canvas view, one cube of `layout` drawn with an opaque material whose surface flags are `flags`; the
/// frame's geometry draws once its pipeline is ready.
fn drawn(layout: u16, flags: u16) -> (Host, Watched, Vec<DrawRecord>) {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
    host.begin();
    let mesh = host.cube_with(&mut device, layout);
    let material = host.material(material_surface::OPAQUE, 0);
    host.material_surface_flags(material, flags);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(&mut device);
    for _ in 0..2 {
        host.frame(&mut device);
    }
    device.inner.take_log();
    host.frame(&mut device);
    let draws = device
        .inner
        .take_log()
        .passes
        .into_iter()
        .filter(|pass| pass.label == PASS_LABEL)
        .flat_map(|pass| pass.draws)
        .collect();
    (host, device, draws)
}

fn variant(host: &Host, draw: &DrawRecord) -> GeometryVariant {
    let key = host
        .core
        .pipeline
        .pipelines
        .key_of(draw.pipeline)
        .expect("a pipeline the manager made");
    GeometryVariant::new((keys::local(key) & 0x3ff) as u16)
}

#[test]
fn a_coloured_mesh_whose_material_reads_its_colours_is_drawn_with_the_colour_attribute_at_the_layouts_stride(
) {
    let flags = surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR;
    let (host, device, draws) = drawn(mesh_vertex_layout::POSITION_NORMAL_UV_COLOR, flags);
    assert_eq!(draws.len(), 1, "{draws:?}");
    let pipeline = device.inner.pipeline(draws[0].pipeline).unwrap();
    // position 12, normal 12, UV 8, colour 16
    assert_eq!(pipeline.vertex_strides, [48]);
    assert_eq!(pipeline.vertex_attributes, [4]);
    assert!(variant(&host, &draws[0]).has(GeometryVariant::VERTEX_COLOR));
}

#[test]
fn a_coloured_mesh_whose_material_does_not_read_them_steps_over_the_colour() {
    let (host, device, draws) = drawn(
        mesh_vertex_layout::POSITION_NORMAL_UV_COLOR,
        surface_flags::CORE_COMPOSES,
    );
    assert_eq!(draws.len(), 1);
    let pipeline = device.inner.pipeline(draws[0].pipeline).unwrap();
    assert_eq!(pipeline.vertex_strides, [48]);
    assert_eq!(pipeline.vertex_attributes, [3]);
    assert!(!variant(&host, &draws[0]).has(GeometryVariant::VERTEX_COLOR));
}

#[test]
fn a_mesh_with_position_and_colour_only_is_read_at_its_own_stride() {
    let flags = surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR;
    let (_, device, draws) = drawn(mesh_vertex_layout::POSITION_COLOR, flags);
    assert_eq!(draws.len(), 1);
    let pipeline = device.inner.pipeline(draws[0].pipeline).unwrap();
    assert_eq!(pipeline.vertex_strides, [28]);
    assert_eq!(pipeline.vertex_attributes, [2]);
}

#[test]
fn a_material_that_reads_colours_on_a_mesh_without_them_has_no_colour() {
    let flags = surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR;
    let (host, device, draws) = drawn(mesh_vertex_layout::POSITION_NORMAL_UV, flags);
    assert_eq!(draws.len(), 1);
    let pipeline = device.inner.pipeline(draws[0].pipeline).unwrap();
    assert_eq!(pipeline.vertex_strides, [32]);
    assert_eq!(pipeline.vertex_attributes, [3]);
    assert!(!variant(&host, &draws[0]).has(GeometryVariant::VERTEX_COLOR));
}
