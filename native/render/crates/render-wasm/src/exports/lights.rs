//! The light lists' glue (task B9: light lists, cluster grid, fog values, probe lookup; `render_core::lights`).
//!
//! **No export yet** (seam T3). Section 5.1 names none for the lights: the host writes the light, probe and fog
//! volume tables (14 to 16) through `table_column_ptr`, `table_try_alloc` and `log_ptr` like the first five, and the
//! core's lists (`render_core::lights::LightsOut`) are read by the core's own passes in stage (c), from the view
//! uniform's `lights[]`, `cluster_grid` and `light_indices` (section 7's table). If the host has to read a list
//! (a debug view of the clusters, or the light counts the frame stats show), B9 adds the export here and lists it in
//! `render-abi/src/exports.rs` with its class: an A0 address of the published block, re-read after every `MAY_GROW`
//! call like `table_column_ptr`, is the shape the boundary already uses.
