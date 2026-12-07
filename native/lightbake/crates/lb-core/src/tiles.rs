//! Running a bake's tiles: in parallel with rayon under the `threads` feature, one after another otherwise. Each tile's
//! result depends only on its index and the bake's seed, so both give the same output.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// Hears `(tiles done, tiles in all)` after each tile. Called from worker threads under `threads`, so tiles may report
/// out of order; `done` still counts up by one per call.
pub type Progress<'a> = &'a (dyn Fn(usize, usize) + Sync);

/// Runs `work` for tiles `0..count`, reporting progress, until done or `cancel` is set. `None` if cancelled.
pub fn run<T: Send>(
    count: usize,
    work: impl Fn(usize) -> T + Sync + Send,
    progress: Progress,
    cancel: &AtomicBool,
) -> Option<Vec<T>> {
    let done = AtomicUsize::new(0);
    let one = |i: usize| -> Option<T> {
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        let r = work(i);
        let d = done.fetch_add(1, Ordering::Relaxed) + 1;
        progress(d, count);
        Some(r)
    };
    #[cfg(feature = "threads")]
    let out: Vec<Option<T>> = {
        use rayon::prelude::*;
        (0..count).into_par_iter().map(one).collect()
    };
    #[cfg(not(feature = "threads"))]
    let out: Vec<Option<T>> = (0..count).map(one).collect();
    if cancel.load(Ordering::Relaxed) {
        return None;
    }
    out.into_iter().collect()
}
