//! The core frame's exports (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`) and the null build's attach
//! (seam T15), through the exports themselves. Run in both builds: `cargo test -p render-wasm` (the default build)
//! and `cargo test -p render-wasm --features null-device` (the null build).

use render_wasm::Status;

#[test]
fn before_core_init_a_status_says_so_and_a_count_is_zero() {
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::execute_frame(0), not_initialised);
    assert_eq!(
        render_wasm::present_surface_configure(1, 64, 64),
        not_initialised
    );
    assert_eq!(render_wasm::present_surface_release(1), not_initialised);
    assert_eq!(render_wasm::warm_request(0, 0), not_initialised);
    assert_eq!(render_wasm::warm_progress(0), not_initialised);
    assert_eq!(render_wasm::device_attach_null(), not_initialised);
    assert_eq!(render_wasm::draw_log(0, 0), 0);
}

#[test]
fn with_a_core_the_stubs_answer_not_implemented_until_their_tasks_fill_them() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    // C6, F10 (D23's present surfaces: `tests/present_exports.rs`)
    assert_eq!(render_wasm::execute_frame(0), Status::NoDevice.code()); // C6: no device attached
    assert_eq!(render_wasm::draw_log(0, 0), 0);
    render_wasm::core_dispose();
}

#[test]
fn the_warm_up_takes_no_keys_without_a_device_and_refuses_a_null_address() {
    // C4b. A native test cannot hand the exports an address of its own memory (they are the module's 32-bit
    // addresses): what the keys do is `render-core`'s `tests/pipeline_warm.rs`, through the same functions.
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::warm_request(0, 0), Status::Ok.code()); // no keys: a new wait, before any device
    assert_eq!(render_wasm::warm_request(0, 1), Status::BadArgument.code());
    assert_eq!(
        render_wasm::warm_request(4, u32::MAX),
        Status::BadArgument.code()
    ); // the length overflows
    assert_eq!(render_wasm::warm_progress(0), Status::BadArgument.code());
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

#[test]
fn texture_write_says_it_did_not_take_a_level_without_a_core_or_a_device_or_for_a_bad_one() {
    // 0 not taken (the host keeps the level and offers it again), 1 taken; a taken write needs an address of the
    // module's own memory, which a native test cannot hand it: the host's tests take one through the null build
    // (`frame/materialTextures.test.ts`)
    assert_eq!(render_wasm::texture_write(1, 0, 0, 0, 0), 0); // no core
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    let tex = render_wasm::texture_alloc(2, 2, 1, 1, 1);
    assert_ne!(tex, 0, "a handle without a device");
    assert_eq!(render_wasm::texture_write(tex, 0, 0, 16, 0), 0); // no device yet
    render_wasm::core_dispose();
}

#[cfg(feature = "null-device")]
#[test]
fn texture_alloc_takes_a_layer_count_up_to_the_devices() {
    // CM3's seam S0i: `d` is the layer count of a 2D array. (A write names its layer, the export's last parameter:
    // a taken write needs the module's own memory, so the layer's tests are the table's, `gpu_textures.rs`, and the
    // host's over the null build, `worker/workerAssets.test.ts`.)
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
    assert_eq!(render_wasm::texture_alloc(2, 2, 0, 1, 1), 0, "no layer");
    let array = render_wasm::texture_alloc(2, 2, 3, 1, 1);
    assert_ne!(array, 0, "three layers");
    assert_eq!(
        render_wasm::texture_alloc(2, 2, 257, 1, 1),
        0,
        "more layers than the null device's 256"
    );
    assert_eq!(render_wasm::texture_free(array), Status::Ok.code());
    render_wasm::core_dispose();
}

#[cfg(feature = "null-device")]
#[test]
fn with_a_device_texture_write_refuses_a_handle_not_live_a_level_it_has_not_and_a_wrong_length() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
    let tex = render_wasm::texture_alloc(2, 2, 1, 1, 1);
    assert_ne!(tex, 0);
    // 2, refused for good (Q30): the same write is never taken, so the host does not offer it again
    let refused = render_wasm::TEXTURE_REFUSED_FOR_GOOD;
    assert_eq!(refused, 2);
    assert_eq!(render_wasm::texture_write(tex + 1, 0, 0, 0, 0), refused); // a handle not live
    assert_eq!(render_wasm::texture_write(tex, 1, 0, 0, 0), refused); // one level
    assert_eq!(render_wasm::texture_write(tex, 0, 0, 0, 0), refused); // not the level's 16 bytes
    assert_eq!(render_wasm::texture_free(tex), Status::Ok.code());
    assert_eq!(render_wasm::texture_write(tex, 0, 0, 0, 0), refused); // freed
    render_wasm::core_dispose();
}
