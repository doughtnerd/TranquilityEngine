//! Cluster models through the boundary (CM3, task D8b″): the host hands a model's node, group and cluster records
//! once and each page's bytes when it has them, and the core's kernels read them from then on. What takes them is
//! the store of the engine's cluster kinds (`render_core::clusters::store`, which says what a block holds and what
//! each call changes); `layouts.md` section 15, "The clusters' records", has the block whole. The host's caller is
//! `src/engine/render/core/frame/clusterRows.ts`.
//!
//! **The model row's `data`** (layout revision 11's reserved column) is the token [`cluster_records`] answers: the
//! host writes it in the row, and an instance of the model is walked only while the row's `data` is the store's
//! token for it. A row freed must be released ([`cluster_records`] with no bytes) before its row is used again.
//!
//! **No device is needed**: a page's bytes are copied into the module's memory and written to the pool by the next
//! core frame, before any kernel or draw of it. At most `store::STAGED_BYTES_MOST` wait between two frames; a page
//! past that is refused and handed again after the frame.
//!
//! **A device replaced** takes the pool's bytes with it: the frame that finds them gone takes every page out, and
//! [`cluster_state`]'s first word steps. The host then hands again each page it holds. The records stay.
//!
//! **Refusals** are named and counted, never silent: each refused call answers 0 and [`cluster_refusals`] gives the
//! count and the last one's words.

use render_core::clusters::{store, with_store};
use render_core::scene::handles::index_of;

use crate::{bytes, bytes_mut, with};

/// `cluster_records(model, ptr, len) -> u32` (A1; may grow memory, needs no device): takes in the records of the
/// cluster model whose row `model` is the handle of, from the block at `ptr` (`len` bytes of the module's memory,
/// little-endian `u32` words). Returns the token to write in the row's `data`, never 0; 0 when refused: no core,
/// or what `Store::records` refuses. With `len` 0 the model's records and its pages are forgotten (0 is answered:
/// the row has none).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_records(model: u32, ptr: u32, len: u32) -> u32 {
    let row = index_of(model) as usize;
    // SAFETY: the boundary's contract (see `bytes`).
    let block = unsafe { bytes(ptr, len) };
    with(0, |i| {
        with_store(&mut i.core, |store| {
            if len == 0 {
                store.release(row);
                return 0;
            }
            // SAFETY: any bytes are words; the staging block the host writes in is word-aligned, and bytes that are
            // not are copied below.
            let (before, words, after) = unsafe { block.align_to::<u32>() };
            if before.is_empty() && after.is_empty() {
                return store.records(row, words).unwrap_or(0);
            }
            let mut copy = Vec::new();
            if len % 4 != 0 || copy.try_reserve_exact(block.len() / 4).is_err() {
                // not a block of words, or no memory: the store names the refusal
                return store.records(row, &[]).unwrap_or(0);
            }
            copy.extend(
                block
                    .chunks_exact(4)
                    .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])),
            );
            store.records(row, &copy).unwrap_or(0)
        })
    })
}

/// `cluster_page(model, page, ptr, len) -> u32` (A1; may grow memory, needs no device): puts page `page` (its index
/// in the model) of the model whose row `model` is the handle of in the pool, from the `len` bytes at `ptr` (the
/// page as the model pipeline built it). Returns 1 when it is in, 0 when refused: no core, or what `Store::page`
/// refuses. With `len` 0 the page is taken out: 1 when it was in.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_page(model: u32, page: u32, ptr: u32, len: u32) -> u32 {
    let (row, page) = (index_of(model) as usize, page as usize);
    // SAFETY: the boundary's contract (see `bytes`).
    let data = unsafe { bytes(ptr, len) };
    with(0, |i| {
        with_store(&mut i.core, |store| {
            if len == 0 {
                return u32::from(store.evict(row, page));
            }
            u32::from(store.page(row, page, data).is_ok())
        })
    })
}

/// `cluster_pool_limit(bytes) -> u32` (A0): the size the pool never grows past becomes `bytes` (the device's
/// largest storage binding, or less), kept between `store::POOL_BYTES_FIRST` and `store::POOL_BYTES_EVER`. Returns
/// the limit in effect; with `bytes` 0 nothing changes. 0 without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_pool_limit(bytes: u32) -> u32 {
    with(0, |i| {
        with_store(&mut i.core, |store| {
            let limit = if bytes == 0 {
                store.pool_limit()
            } else {
                store.set_pool_limit(u64::from(bytes))
            };
            limit as u32
        })
    })
}

/// `cluster_pixel_error(pixels) -> f32` (A0): the error, in pixels, under which a cluster is drawn and not refined
/// becomes `pixels` for every cluster view, from the next core frame: the quality tier's `clusterPixelError` over
/// its `lodBias`, which the host hands whenever it changes (`plan::Plan::set_pixel_error`: kept between
/// `plan::PIXEL_ERROR_LEAST` and `plan::PIXEL_ERROR_MOST`; zero, a negative or a value that is not finite changes
/// nothing, which is how the host asks). Returns the threshold in effect (`plan::PIXEL_ERROR` until one is set). 0
/// without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_pixel_error(pixels: f32) -> f32 {
    with(0.0, |i| render_core::clusters::set_pixel_error(&mut i.core, pixels))
}

/// The words [`cluster_state`] writes before the pages the device refused.
pub const STATE_WORDS: usize = 12;

/// `cluster_state(out_ptr, out_len) -> u32` (A0): how many times the pool's bytes were lost (the host hands every
/// page again when the count steps). With `out_len` of 4 or more, writes at `out_ptr` as many of these
/// little-endian `u32` words as fit: that count, the pages in the pool, the models whose records are in, the
/// pool's bytes, the bytes its pages take, a number that steps whenever records or a page come in or leave; then
/// the streaming's (task D8b″): the frame (the core's number) of the latest marks the core read back, which the
/// cluster page table's `wanted` and `drawn` are up to once a core frame has run since (0: none yet), and the
/// pages those marks had drawn and wanted; then (FX12, K3) the pool's limit in effect, in bytes
/// ([`cluster_pool_limit`]), and the last refusal: its `store::Refusal` plus 1 (0: nothing refused yet), by which
/// the host tells a page to hand again after the next frame (`StagingFull`) from one the pool has no room for
/// until a page leaves (`PoolFull`); then (FX24, K28) how many pages are out because the device refused the write
/// of their bytes, though [`cluster_page`] took them, and after it two words for each of those that fits: its
/// model's row (an index, no handle) and its index in the model. A page is no longer among them once
/// [`cluster_page`] took it out or handed it again. 0 without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_state(out_ptr: u32, out_len: u32) -> u32 {
    with(0, |i| {
        with_store(&mut i.core, |store| {
            let ([drawn, wanted], marks) = store.marked();
            let words: [u32; STATE_WORDS] = [
                store.pools_lost(),
                store.pages_in(),
                store.models(),
                store.pool().map_or(0, |pool| pool.bytes as u32),
                store.pool_used() as u32,
                store.version(),
                marks,
                drawn,
                wanted,
                store.pool_limit() as u32,
                store.refusals().1.map_or(0, |last| last as u32 + 1),
                store.pages_refused(),
            ];
            let refused = store
                .refused_pages()
                .flat_map(|(row, page)| [row as u32, page as u32]);
            // SAFETY: the boundary's contract (see `bytes`).
            let out = unsafe { bytes_mut(out_ptr, out_len) };
            for (out, word) in out.chunks_exact_mut(4).zip(words.into_iter().chain(refused)) {
                out.copy_from_slice(&word.to_le_bytes());
            }
            words[0]
        })
    })
}

/// `cluster_refusals(out_ptr, out_len) -> u32` (A0): how many calls the store has refused since the core was made.
/// With `out_len` of 4 or more, writes at `out_ptr` the byte length of the last refusal's words (a little-endian
/// `u32`), then as many of the words (UTF-8) as fit. 0 without a core.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn cluster_refusals(out_ptr: u32, out_len: u32) -> u32 {
    with(0, |i| {
        with_store(&mut i.core, |store| {
            let (count, last) = store.refusals();
            // SAFETY: the boundary's contract (see `bytes`).
            let out = unsafe { bytes_mut(out_ptr, out_len) };
            if out.len() >= 4 {
                let words = last.map_or("", store::Refusal::words).as_bytes();
                let fits = words.len().min(out.len() - 4);
                out[..4].copy_from_slice(&(fits as u32).to_le_bytes());
                out[4..4 + fits].copy_from_slice(&words[..fits]);
            }
            count
        })
    })
}
