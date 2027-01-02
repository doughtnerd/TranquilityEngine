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

/// What a material's textures are read by past their level in a view drawn at `scale` of the size it is shown at, whose
/// pixels are then put together: as fine as those shown, and a little more, which the frames average (Unreal's automatic
/// view mip bias: the scale's power of two, less 0.3 and never under -2: `r.ViewTextureMipBias.Offset` and `.Min`). None of
/// its own size (ADR 0780). `offset`: the project's (`FrameSettings.texture_mip_bias`).
pub(crate) fn mip_bias(scale: f32, offset: f32) -> f32 {
    let own = if scale > 0.0 && scale < 1.0 { (libm::log2f(scale) - 0.3).max(-2.0) } else { 0.0 };
    own + offset
}

#[cfg(test)]
mod tests {
    use super::mip_bias;

    #[test]
    fn a_picture_drawn_smaller_reads_finer_levels() {
        assert_eq!([1.0, 0.0, 0.5, 0.25].map(|scale| mip_bias(scale, 0.0)), [0.0, 0.0, -1.3, -2.0]);
        assert_eq!((mip_bias(1.0, 0.5), mip_bias(0.5, 0.25)), (0.5, -1.3 + 0.25));
    }
}
