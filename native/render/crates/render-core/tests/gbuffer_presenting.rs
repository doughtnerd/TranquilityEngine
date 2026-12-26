//! The geometry pass in a frame that presents (where the frame graph culls a pass nothing reads): the colour pass
//! loads the geometry pass's depth, so the geometry pass stays in the frame and draws. On the null device, through
//! the interface `render-wasm` uses.

mod gbuffer_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched};
use render_abi::tables::material_surface;
use render_abi::Status;
use render_core::{frame, passes};

#[test]
fn the_geometry_pass_draws_in_a_frame_that_presents() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
    let surface = passes::present_surface_attach(&mut host.core.passes, &mut device, Box::new(()));
    assert_ne!(surface, 0);
    let configured = passes::present_surface_configure(
        &mut host.core.passes,
        &mut host.core.graph,
        Some(&mut device),
        surface,
        640,
        360,
    );
    assert_eq!(configured, Status::Ok);

    host.begin();
    let mesh = host.cube(&mut device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    assert_eq!(frame::execute_frame(&mut host.core, &mut device, surface), Status::Ok);
    for _ in 0..3 {
        host.begin();
        host.plan();
        assert_eq!(frame::execute_frame(&mut host.core, &mut device, surface), Status::Ok);
    }
    device.take();
    host.begin();
    host.plan();
    assert_eq!(frame::execute_frame(&mut host.core, &mut device, surface), Status::Ok);

    // the frame has a root (present), and the geometry pass is still in it: one pass, the cube drawn once
    let seen = device.take();
    assert_eq!(seen.len(), 1, "the geometry pass ran");
    let views = seen[0].views();
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].draws.len(), 1);
    assert_eq!(host.core.graph.culled_count(), 0, "nothing of the core frame is culled");
}
