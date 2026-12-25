//! The draw lists' glue (task B6a, the per-view, per-pass draw lists and fade buffers; B6b, the steady state).
//!
//! **No export yet** (seam T3). Section 5.1 names none for the lists: the host reads them where the proof's lists
//! are, the pass range list (table 10) and the instance lists (tables 11 to 13) at `table_column_ptr`, and their counts
//! in the plan summary `plan` returns. A list the host reads that has no table yet (B6a's fade buffers, if they leave
//! the instance streams) needs a layout revision before an export here can name it; the task that adds it lists the
//! export in `render-abi/src/exports.rs` with its class and gives it its body in this file.
