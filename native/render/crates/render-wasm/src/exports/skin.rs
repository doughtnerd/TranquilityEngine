//! The skin palettes' glue (task B8; `render_core::skin`).
//!
//! **No export yet** (seam T3). The host copies each frame's palettes from the animation module's memory into the
//! core's palette arena (contract A25, R13), so it needs the arena's address and size; neither has a declaration yet:
//! `Capacities` has no field to size the arena and section 5.1 no export to find it. B8 declares both (a layout
//! revision, and the export listed in `render-abi/src/exports.rs`, A0 like `table_column_ptr`), or makes the arena a
//! table, so `table_column_ptr` answers for it with no new export, and writes the glue here.
