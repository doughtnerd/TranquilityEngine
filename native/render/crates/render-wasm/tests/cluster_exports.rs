//! The cluster store's exports (CM3 task D8b″; `src/exports/clusters.rs`), through the exports themselves, in both
//! builds.
//!
//! A native test cannot hand an export an address of its own memory (they are the module's 32-bit addresses), so a
//! block of records and a page's bytes, and the frames that draw them, are the built module's tests' through its
//! null build (`src/engine/render/core/frame/clusterRows.test.ts`); the store itself is `render-core`'s
//! (`tests/clusters_store.rs`, `tests/clusters_frame.rs`). Here: what the exports answer without a core, for no
//! bytes, and for the pool's limit.

use render_core::clusters::store::{POOL_BYTES_EVER, POOL_BYTES_FIRST, POOL_BYTES_MOST};
use render_wasm::Status;

/// A handle of a row as the tables hand them out: generation 1.
fn handle(row: u32) -> u32 {
    render_core::scene::handles::handle(row, 1)
}

#[test]
fn before_core_init_nothing_is_taken_and_nothing_is_counted() {
    assert_eq!(render_wasm::cluster_records(handle(1), 0, 64), 0);
    assert_eq!(render_wasm::cluster_page(handle(1), 0, 0, 64), 0);
    assert_eq!(render_wasm::cluster_pool_limit(1 << 24), 0);
    assert_eq!(render_wasm::cluster_pixel_error(2.0), 0.0);
    assert_eq!(render_wasm::cluster_state(0, 0), 0);
    assert_eq!(render_wasm::cluster_refusals(0, 0), 0);
}

#[test]
fn the_views_error_threshold_is_the_one_set_kept_in_its_bounds_and_zero_asks() {
    use render_core::clusters::plan::{PIXEL_ERROR, PIXEL_ERROR_LEAST, PIXEL_ERROR_MOST};
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    // 0 asks, and changes nothing: a pixel until the host says another
    assert_eq!(render_wasm::cluster_pixel_error(0.0), PIXEL_ERROR);
    // the Medium tier's 1.5 pixels over a LOD bias of 0.75
    assert_eq!(render_wasm::cluster_pixel_error(2.0), 2.0);
    assert_eq!(render_wasm::cluster_pixel_error(0.0), 2.0);
    assert_eq!(render_wasm::cluster_pixel_error(f32::NAN), 2.0);
    assert_eq!(render_wasm::cluster_pixel_error(-3.0), 2.0);
    assert_eq!(render_wasm::cluster_pixel_error(1.0e-9), PIXEL_ERROR_LEAST);
    assert_eq!(render_wasm::cluster_pixel_error(1.0e9), PIXEL_ERROR_MOST);
    render_wasm::core_dispose();
}

#[test]
fn no_bytes_are_no_records_and_no_page_and_each_refusal_is_counted() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::cluster_refusals(0, 0), 0);
    // bytes that are not there are not records: refused, counted
    assert_eq!(render_wasm::cluster_records(handle(1), 0, 64), 0);
    assert_eq!(render_wasm::cluster_refusals(0, 0), 1);
    // a page of a model whose records are not in: refused, counted
    assert_eq!(render_wasm::cluster_page(handle(1), 0, 0, 64), 0);
    assert_eq!(render_wasm::cluster_refusals(0, 4), 2);
    // forgetting a model that is not in and taking out a page that is not in refuse nothing
    assert_eq!(render_wasm::cluster_records(handle(1), 0, 0), 0);
    assert_eq!(render_wasm::cluster_page(handle(1), 0, 0, 0), 0);
    assert_eq!(render_wasm::cluster_refusals(0, 0), 2);
    assert_eq!(render_wasm::cluster_state(0, 0), 0);
    render_wasm::core_dispose();
}

#[test]
fn the_pool_s_limit_is_kept_between_its_first_size_and_the_most_a_binding_may_be() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    // 0 asks, and changes nothing
    assert_eq!(u64::from(render_wasm::cluster_pool_limit(0)), POOL_BYTES_MOST);
    assert_eq!(render_wasm::cluster_pool_limit(1 << 24), 1 << 24);
    assert_eq!(render_wasm::cluster_pool_limit(0), 1 << 24);
    assert_eq!(u64::from(render_wasm::cluster_pool_limit(1)), POOL_BYTES_FIRST);
    assert_eq!(u64::from(render_wasm::cluster_pool_limit(u32::MAX)), POOL_BYTES_EVER);
    // whole words
    assert_eq!(render_wasm::cluster_pool_limit((1 << 24) + 3), 1 << 24);
    render_wasm::core_dispose();
}
