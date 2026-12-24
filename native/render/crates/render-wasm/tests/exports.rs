//! The exports as the host calls them, on the native build: what they answer before `core_init`, and the core's
//! lifetime. (Addresses mean nothing on a 64-bit host, so calls that read records through one are checked against
//! the built module instead: `native/render/tests/smoke.test.mjs`.)
//!
//! The module's core is one a thread, and each test here runs on its own.

use render_wasm::Status;

#[test]
fn before_core_init_a_status_says_so_and_an_address_or_a_count_is_zero() {
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::scene_reserve(1, 64), not_initialised);
    assert_eq!(render_wasm::execute(), not_initialised);
    assert_eq!(render_wasm::execute_seam(0, 0), not_initialised);

    assert_eq!(render_wasm::plan(), 0);
    assert_eq!(render_wasm::arena_ptr(), 0);
    assert_eq!(render_wasm::table_column_ptr(1, 0), 0);
    assert_eq!(render_wasm::table_try_alloc(1), 0);
    assert_eq!(render_wasm::scene_create(0), 0);
    assert_eq!(render_wasm::results_ptr(), 0);
    assert_eq!(render_wasm::errors_ptr(), 0);
    assert_eq!(render_wasm::packet_pack(0, 0), 0);
    assert_eq!(render_wasm::diagnostics(0, 0), 0);

    // these have no result and must not fault
    render_wasm::table_free(1, 1);
    render_wasm::frame_open();
    render_wasm::results_ack(1);
    render_wasm::errors_ack(1);
    render_wasm::packet_apply(0, 0);
    render_wasm::mesh_commit(1);
    render_wasm::core_dispose();
}

#[test]
fn the_static_blocks_are_there_without_a_core() {
    assert_ne!(render_wasm::panic_ptr(), 0);
    assert_ne!(render_wasm::args_ptr(), 0);
    assert_eq!(render_wasm::abi_version(), render_abi::ABI_VERSION);
}

#[test]
fn a_core_is_made_once_and_can_be_made_again_after_it_is_disposed() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(
        render_wasm::core_init(0, 0),
        Status::AlreadyInitialised.code()
    );

    // with a core, the answers come from the stages: no device is attached, and no records were given
    assert_eq!(render_wasm::execute(), Status::NoDevice.code());
    assert_eq!(render_wasm::frame_begin(0, 0), Status::BadArgument.code());
    // the window opens with a core and without a frame, twice, and does not fault
    render_wasm::frame_open();
    render_wasm::frame_open();

    render_wasm::core_dispose();
    assert_eq!(render_wasm::execute(), Status::NotInitialised.code());
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    render_wasm::core_dispose();
}
