//! Host passes (task D8a; `src/exports/passes.rs`), through the exports themselves, in both builds.
//!
//! A native test cannot hand an export an address of its own memory (they are the module's 32-bit addresses), so a
//! record that declares a pass, and the frames that run it, are the module's own tests' through its null build
//! (`native/render/tests/host_passes.test.mjs`); the passes themselves are `render-core`'s
//! (`tests/pass_spec_hosted.rs`). Here: what the exports answer without a core, and for no record and no pass.

use render_wasm::Status;

#[test]
fn before_core_init_a_handle_is_zero_and_a_status_says_so() {
    assert_eq!(render_wasm::pass_declare(0, 0), 0);
    assert_eq!(render_wasm::pass_free(1), Status::NotInitialised.code());
    assert_eq!(render_wasm::pass_ran(1), 0);
}

#[test]
fn no_record_declares_nothing_and_a_handle_that_names_no_pass_is_refused() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    // no bytes are not a record
    assert_eq!(render_wasm::pass_declare(0, 0), 0);
    assert_eq!(render_wasm::pass_declare(0, 64), 0);
    for handle in [0, 1, 9, 0x0001_0001, u32::MAX] {
        assert_eq!(render_wasm::pass_free(handle), Status::BadArgument.code());
        assert_eq!(render_wasm::pass_ran(handle), 0);
    }
    assert_eq!(render_wasm::PASS_RECORD_VERSION, 1);
    render_wasm::core_dispose();
}
