//! Task D23's exports, `present_surface_configure` and `present_surface_release`, through the exports themselves, in
//! both builds (`cargo test -p render-wasm`, and with `--features null-device`). The attach takes a canvas, a browser
//! object, and exists in the wasm32 build only: what a surface does once attached (configured, drawn, presented, made
//! again on a replacement device, released) is `render-core`'s `tests/present.rs`, through the same bodies.

use render_wasm::Status;

#[test]
fn a_handle_no_attach_gave_is_refused_with_or_without_a_device() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    let bad = Status::BadArgument.code();
    // no device yet: the handle is checked first
    assert_eq!(render_wasm::present_surface_configure(1, 64, 64), bad);
    assert_eq!(render_wasm::present_surface_release(1), bad);
    assert_eq!(render_wasm::present_surface_release(0), bad);
    #[cfg(feature = "null-device")]
    {
        assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
        assert_eq!(render_wasm::present_surface_configure(1, 64, 64), bad);
        assert_eq!(render_wasm::present_surface_configure(0, 64, 64), bad);
        assert_eq!(render_wasm::present_surface_release(1), bad);
    }
    render_wasm::core_dispose();
}
