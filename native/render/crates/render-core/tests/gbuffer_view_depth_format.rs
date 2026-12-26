//! Task C-f (`docs/plans/2026-12-core-frame-cm2.md`): the geometry pass's view depth target (`gbuffer.view_depth`,
//! `R32Float`, which later passes sample with a filtering sampler) is `R16Float` on a device without
//! `float32-filterable` (`Caps::float32_filterable`), chosen once a device, its pipelines keyed by it; on a device with
//! the feature it stays `R32Float`. Through the interface `render-wasm` uses, on null devices made with and without the
//! capability.

mod gbuffer_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched};
use render_abi::tables::material_surface;
use render_device::TextureFormat;
use render_null::{MadeKind, NullDevice, DEFAULT_CAPS};

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const INSET: [f32; 4] = [0.75, 0.75, 0.25, 0.25];

/// A watched null device with `float32_filterable` as given.
fn device(float32_filterable: bool) -> Watched {
    Watched {
        inner: NullDevice::with_caps(render_device::Caps {
            float32_filterable,
            ..DEFAULT_CAPS
        }),
        passes: Vec::new(),
        writes: Vec::new(),
        shaders: Vec::new(),
    }
}

/// Settled frames of a cube seen by a whole view and an inset over it (an own set, V1b), then one more frame: the
/// formats of every view depth texture made, and of the colour target 0 of each pipeline the geometry pass drew with.
fn formats(device: &mut Watched) -> (Vec<TextureFormat>, Vec<TextureFormat>) {
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE), ViewRow::camera(INSET)];
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(device);
    for _ in 0..3 {
        host.frame(device);
    }
    device.take();
    let from = device.inner.log().passes.len();
    host.frame(device);
    let seen = device.take();
    // the view depth each geometry pass of the frame drew into (location 0)
    let textures = device.inner.log().passes[from..]
        .iter()
        .filter(|pass| pass.label == "gbuffer/draw/scene")
        .filter_map(|pass| pass.color_views[0])
        .filter_map(|view| device.inner.texture(view.texture).map(|t| t.format))
        .collect::<Vec<_>>();
    assert_eq!(seen.len(), 2, "the shared pass and the inset's");
    let mut drawn = Vec::new();
    for pass in &seen {
        for view in pass.views() {
            for draw in &view.draws {
                let pipeline = device.inner.pipeline(draw.0).expect("a live pipeline");
                drawn.push(pipeline.color_formats[0]);
            }
        }
    }
    assert!(!drawn.is_empty(), "the cube is drawn in both views");
    // and the targets are labelled as the shared one and the inset's own
    let labels = device
        .inner
        .log()
        .made_of(MadeKind::Texture)
        .filter(|made| made.label.ends_with("/gbuffer.view_depth"))
        .map(|made| made.label.clone())
        .collect::<Vec<_>>();
    assert!(labels
        .iter()
        .any(|label| label == "gbuffer/target/gbuffer.view_depth"));
    assert!(labels
        .iter()
        .any(|label| label == "gbuffer/target.1/gbuffer.view_depth"));
    (textures, drawn)
}

#[test]
fn the_view_depth_is_a_half_float_on_a_device_that_cannot_filter_32_bit_floats() {
    let mut without = device(false);
    let (textures, drawn) = formats(&mut without);
    // the shared target and the inset's own
    assert_eq!(
        textures,
        [TextureFormat::R16Float, TextureFormat::R16Float],
        "{textures:?}"
    );
    assert!(
        drawn
            .iter()
            .all(|&format| format == TextureFormat::R16Float),
        "{drawn:?}"
    );
}

#[test]
fn the_view_depth_stays_a_32_bit_float_where_the_device_filters_it() {
    let mut with = device(true);
    let (textures, drawn) = formats(&mut with);
    assert_eq!(textures, [TextureFormat::R32Float, TextureFormat::R32Float]);
    assert!(drawn
        .iter()
        .all(|&format| format == TextureFormat::R32Float));
}
