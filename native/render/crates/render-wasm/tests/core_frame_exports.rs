//! The core frame's exports (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`) and the null build's attach
//! (seam T15), through the exports themselves. Run in both builds: `cargo test -p render-wasm` (the default build)
//! and `cargo test -p render-wasm --features null-device` (the null build).

use render_wasm::Status;

#[test]
fn before_core_init_a_status_says_so_and_a_count_is_zero() {
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::execute_frame(0), not_initialised);
    assert_eq!(render_wasm::present_surface_configure(1, 64, 64), not_initialised);
    assert_eq!(render_wasm::present_surface_release(1), not_initialised);
    assert_eq!(render_wasm::warm_request(0, 0), not_initialised);
    assert_eq!(render_wasm::warm_progress(0), not_initialised);
    assert_eq!(render_wasm::device_attach_null(), not_initialised);
    assert_eq!(render_wasm::draw_log(0, 0), 0);
}

#[test]
fn with_a_core_the_stubs_answer_not_implemented_until_their_tasks_fill_them() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    let not_implemented = Status::NotImplemented.code();
    // C6, D23, C4b, F10
    assert_eq!(render_wasm::execute_frame(0), Status::NoDevice.code()); // C6: no device attached
    assert_eq!(render_wasm::present_surface_configure(1, 64, 64), not_implemented);
    assert_eq!(render_wasm::present_surface_release(1), not_implemented);
    assert_eq!(render_wasm::warm_request(0, 0), not_implemented);
    assert_eq!(render_wasm::warm_progress(0), not_implemented);
    assert_eq!(render_wasm::draw_log(0, 0), 0);
    render_wasm::core_dispose();
}

#[cfg(not(feature = "null-device"))]
#[test]
fn the_default_build_has_no_null_device_and_draws_on_none_until_a_web_attach() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(
        render_wasm::device_attach_null(),
        Status::NotImplemented.code()
    );
    assert_eq!(render_wasm::execute(), Status::NoDevice.code());
    render_wasm::core_dispose();
}

#[cfg(feature = "null-device")]
#[test]
fn the_null_build_attaches_a_null_device_without_a_gpu_device() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::execute(), Status::NoDevice.code());
    assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
    // the exports that draw now have a device: the hybrid frame's execute runs (nothing planned, nothing drawn)
    assert_eq!(render_wasm::execute(), Status::Ok.code());
    // attaching again replaces the device, as an attach after a loss does
    assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
    assert_eq!(render_wasm::execute(), Status::Ok.code());
    render_wasm::core_dispose();
}
