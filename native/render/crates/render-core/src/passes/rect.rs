//! Where a view draws (the ruling of wave 2's review, `docs/plans/2026-12-core-frame-wave3.md`; tasks V1b and FX6): the
//! frame's targets are surface-sized and shared by the canvas's views, and each view draws at its `View.rect` in whole
//! pixels, with a viewport and a scissor of the same rectangle. One rounding for every pass that draws a view (the
//! geometry pass, the colour pass, the tone map, present), for the rule that gives a view targets of its own
//! (`scene::own_sets`) and for the planner's `View.width` and `height`: [`view_pixels`], the planner's crate's
//! ([`render_plan::rect`], whose notes have the rounding and where Babylon's differs).
//!
//! **Targets of a camera's own** are the size of its rectangle's pixels, so its picture is presented a texel a pixel.
//! (Babylon rounds the two apart and stretches one over the other.)

pub(crate) use render_plan::rect::{drawn_size, view_pixels};
