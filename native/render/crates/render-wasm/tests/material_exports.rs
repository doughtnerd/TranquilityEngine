//! The registry's exports (seam S0h; `src/exports/materials.rs`), through the exports themselves, in both builds.
//!
//! A native test cannot hand an export an address of its own memory (they are the module's 32-bit addresses), so a
//! record that registers a shader, and the frames that draw with it, are the built module's tests' through its null
//! build (`src/engine/render/core/frame/shaderRegistry.test.ts`); the registry itself is `render-core`'s
//! (`tests/registry.rs`, `tests/slots_drawn.rs`). Here: what the exports answer without a core and for no record.

use render_wasm::Status;

#[test]
fn before_core_init_nothing_is_registered_and_nothing_is_counted() {
    assert_eq!(render_wasm::material_shader_register(0, 0), 0);
    assert_eq!(render_wasm::material_plugin_register(0, 0), 0);
    assert_eq!(render_wasm::material_feature(0, 0), 0);
    assert_eq!(render_wasm::material_refusals(0, 0), 0);
}

#[test]
fn no_record_registers_nothing_and_each_refusal_is_counted() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::material_refusals(0, 0), 0);
    // no bytes are not a record: refused, counted
    assert_eq!(render_wasm::material_shader_register(0, 0), 0);
    assert_eq!(render_wasm::material_refusals(0, 0), 1);
    assert_eq!(render_wasm::material_plugin_register(0, 64), 0);
    assert_eq!(render_wasm::material_refusals(0, 0), 2);
    // no name is no feature
    assert_eq!(render_wasm::material_feature(0, 0), 0);
    assert_eq!(render_wasm::material_refusals(0, 0), 3);
    render_wasm::core_dispose();
}
