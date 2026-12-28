//! The streaming's answers on their way to the host (task D8b″): what a frame's culls marked, as the cluster page
//! table's two core columns.
//!
//! A cull marks each group it drew a cluster of and each finer group it would have drawn had its page been in the
//! pool (`MARK_DRAWN`, `MARK_WANTED`; `clusters_cut.wgsl`). The early kind reads the marks back after the frame's
//! last cut and hands them to the store ([`Store::marks`]), which knows each model's pages by group. [`publish`]
//! then writes, for every live row of the cluster page table, the last frame its page was wanted and the last frame
//! it was drawn (`ClusterPage.wanted`, `ClusterPage.drawn`: the core's frame numbers, 0 for never).
//!
//! The host does the rest (`src/engine/render/core/frame/clusterRows.ts`): it fetches a page wanted, hands its bytes
//! with `cluster_page`, and takes out the least recently drawn when the tier's `clusterMemory` is full. The core
//! keeps no budget and fetches nothing.
//!
//! The answers are **late by the readback** (a frame at least, more on a slow device; an answer the device held
//! longer than `render_device::readback::READBACK_KEEP_FRAMES` frames is dropped and the next one asked for), and
//! **of the groups the store held when they were asked for**: marks asked for before a model's records came in or
//! left are dropped by the kind (`Store::layout`), since a group of the scene is another model's by then.

use render_abi::tables::cluster_page_flags;
use render_abi::{ClusterModel, ClusterPage};

use super::store::Store;
use crate::scene::handles::index_of;
use crate::FrameContext;

/// Writes `ClusterPage.wanted` and `ClusterPage.drawn` of every live page row whose model's records are the
/// store's (the model row's `data` is the store's token): the frames [`Store::page_frames`] answers. A row of a
/// model the store does not hold keeps what it had. Returns the rows written. Allocates nothing.
pub fn publish(frame: &FrameContext, store: &Store) -> u32 {
    let scene = &frame.scene;
    if scene.rows(ClusterPage::DESC.id) == 0 || scene.rows(ClusterModel::DESC.id) == 0 {
        return 0;
    }
    let (pages, models) = (scene.cluster_pages(), scene.cluster_models());
    let rows = (scene.rows(ClusterPage::DESC.id) as usize).min(pages.capacity() as usize);
    // SAFETY: inside the frame's passes, after the plan that published the tables: nothing writes the host's columns
    // read here, and `wanted` and `drawn` are the core's, written through these two slices alone.
    let (flags, model, index, data, wanted, drawn) = unsafe {
        (
            pages.column(ClusterPage::flags),
            pages.column(ClusterPage::model),
            pages.column(ClusterPage::index),
            models.column(ClusterModel::data),
            pages.column_mut(ClusterPage::wanted),
            pages.column_mut(ClusterPage::drawn),
        )
    };
    let mut written = 0;
    for row in 0..rows {
        if flags[row] & cluster_page_flags::LIVE == 0 {
            continue;
        }
        let of = index_of(model[row]) as usize;
        let token = data.get(of).copied().unwrap_or(0);
        if let Some([page_wanted, page_drawn]) = store.page_frames(of, token, index[row] as usize) {
            wanted[row] = page_wanted;
            drawn[row] = page_drawn;
            written += 1;
        }
    }
    written
}
