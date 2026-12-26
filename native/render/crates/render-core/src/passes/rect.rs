//! Where a view draws (the ruling of wave 2's review, `docs/plans/2026-12-core-frame-wave3.md`; task V1b): the frame's
//! targets are surface-sized and shared by the canvas's views, and each view draws at its `View.rect` in whole pixels,
//! with a viewport and a scissor of the same rectangle. One rounding for every pass that draws a view (the geometry
//! pass, the colour pass, the tone map, present) and for the rule that gives a view targets of its own
//! (`scene::own_sets`).
//!
//! **Babylon's rounding** (the reference picture's). A camera's rectangle reaches the canvas through
//! `Engine.setViewport` (`abstractEngine.pure.js` 608-616: x, y, width and height each times the canvas's size) and
//! WebGPU's `_applyViewport` (`webgpuEngine.pure.js` 1027-1040): **each of the four is floored on its own**, x and the
//! width across, y (from the bottom) and the height down, and the top is the canvas's height less the floored y less
//! the floored height. So the left edge is `floor(x·W)` and the right `floor(x·W) + floor(w·W)`, not `floor((x+w)·W)`:
//! on 1280 × 720 a camera at 0.66, 0.62 of size 0.32 × 0.34 covers x 844 to 1253 and y 30 to 274 (exclusive). WebGL
//! (`gl.viewport` truncating each of the four) gives the same. Views that share an edge never overlap (`floor(a) +
//! floor(b) <= floor(a + b)`); on an odd width split screen's halves leave the last column undrawn, as Babylon's do.
//! [`view_pixels`] is that rectangle.
//!
//! **The texture a camera of its own targets draws into** is Babylon's `viewSize` (`render/babylon/cameraView.ts` 79-82):
//! its rectangle's width and height times the canvas's, **each rounded** (`Math.round`, at least 1), the projection's
//! aspect, and the planner's `View.width` and `height` (`render-plan`'s `views.rs`). Babylon draws the camera's picture
//! over the whole of that texture and its finish pass stretches it over the floored rectangle above (410 × 245 texels
//! into 409 × 244 pixels for the camera above); present does the same with an own set's finish
//! (`shaders/present.wgsl`'s `vs_view`). [`view_target_size`] is that size.

/// Slack added before a floor, in pixels: `View.rect` holds `f32`s, Babylon multiplies the camera's `f64`s, so an edge
/// that is a whole pixel in `f64` (0.7 × 1000 = 700) can land just under it in `f32` (699.99999). The `f32` rectangle's
/// error is below 2⁻²⁴ of the canvas's side, under a 256th of a pixel on any canvas up to 65,536 pixels across; a
/// fractional edge as close to a whole pixel as that is floored one pixel further than Babylon's.
const SNAP: f64 = 1.0 / 256.0;

/// `fraction × size` floored to whole pixels (with [`SNAP`]); `None` for a value that is not a number.
fn floored(fraction: f32, size: u32) -> Option<i64> {
    let pixels = f64::from(fraction) * f64::from(size);
    pixels
        .is_finite()
        .then(|| libm::floor(pixels + SNAP) as i64)
}

/// Where a view of rectangle `rect` (x, y, width, height as fractions of the canvas, from the bottom left: `View.rect`)
/// draws on targets of `size` pixels (width, height): x, y, width, height in pixels from the top left, by Babylon's
/// rounding (the module's notes: x, y, width and height each floored), clamped to the targets. `None` for a rectangle
/// that covers no pixel (or is not a number).
pub(crate) fn view_pixels(rect: [f32; 4], size: [u32; 2]) -> Option<[u32; 4]> {
    let [x, y, w, h] = rect;
    let (width, height) = (i64::from(size[0]), i64::from(size[1]));
    let left = floored(x, size[0])?;
    let right = left + floored(w, size[0])?;
    // from the bottom: y and the height floored, then turned to rows from the top
    let low = floored(y, size[1])?;
    let high = low + floored(h, size[1])?;
    let (left, right) = (left.clamp(0, width), right.clamp(0, width));
    let (top, bottom) = (
        height - high.clamp(0, height),
        height - low.clamp(0, height),
    );
    (right > left && bottom > top).then_some([
        left as u32,
        top as u32,
        (right - left) as u32,
        (bottom - top) as u32,
    ])
}

/// The size in pixels of the targets of their own a view of rectangle `rect` on a canvas of `size` draws into (the
/// module's notes): its width and height times the canvas's, each rounded half up, at least 1, at most 65,535 (the
/// planner's `View.width` and `height`). `None` when [`view_pixels`] has no pixel for it: a view that draws nowhere
/// has no targets.
pub(crate) fn view_target_size(rect: [f32; 4], size: [u32; 2]) -> Option<[u32; 2]> {
    view_pixels(rect, size)?;
    let side = |fraction: f32, size: u32| -> u32 {
        let pixels = libm::floor(f64::from(fraction) * f64::from(size) + 0.5);
        pixels.clamp(1.0, 65_535.0) as u32
    };
    Some([side(rect[2], size[0]), side(rect[3], size[1])])
}

#[cfg(test)]
mod tests {
    use super::{view_pixels, view_target_size};

    #[test]
    fn a_views_rectangle_from_the_bottom_left_is_its_pixels_from_the_top_left_each_part_floored() {
        assert_eq!(
            view_pixels([0.0, 0.0, 1.0, 1.0], [640, 360]),
            Some([0, 0, 640, 360])
        );
        // halves of an odd width: 320.5 floored on both sides, so neither overlaps and the last column is drawn by
        // neither (Babylon's split screen)
        assert_eq!(
            view_pixels([0.0, 0.0, 0.5, 1.0], [641, 360]),
            Some([0, 0, 320, 360])
        );
        assert_eq!(
            view_pixels([0.5, 0.0, 0.5, 1.0], [641, 360]),
            Some([320, 0, 320, 360])
        );
        // the top half of a 101-pixel canvas: y 50.5 floored to 50, the height 50.5 to 50, so rows 1 to 51
        assert_eq!(
            view_pixels([0.0, 0.5, 1.0, 0.5], [10, 101]),
            Some([0, 1, 10, 50])
        );
        assert_eq!(
            view_pixels([0.75, 0.0, 0.25, 0.25], [400, 200]),
            Some([300, 150, 100, 50])
        );
        // past the edge: clamped
        assert_eq!(
            view_pixels([-0.5, -0.5, 2.0, 2.0], [100, 100]),
            Some([0, 0, 100, 100])
        );
        assert_eq!(view_pixels([0.2, 0.2, 0.0, 0.5], [100, 100]), None);
        assert_eq!(view_pixels([f32::NAN, 0.0, 1.0, 1.0], [100, 100]), None);
    }

    #[test]
    fn the_cameras3d_fixtures_rectangles_land_where_babylons_picture_has_them() {
        // the inset: 844.8 + 409.6 across, 446.4 + 244.8 up from the bottom of 1280 × 720; Babylon's picture has it at
        // x 844 to 1252 and y 30 to 273 (inclusive), where rounding each edge put it at 845 to 1253 and 29 to 273
        assert_eq!(
            view_pixels([0.66, 0.62, 0.32, 0.34], [1280, 720]),
            Some([844, 30, 409, 244])
        );
        // and it draws into a texture of 410 × 245 (Babylon's `viewSize`, the capture's size of its targets)
        assert_eq!(
            view_target_size([0.66, 0.62, 0.32, 0.34], [1280, 720]),
            Some([410, 245])
        );
        // the overlay: 25.6 + 384 across, 28.8 + 244.8 up
        assert_eq!(
            view_pixels([0.02, 0.04, 0.3, 0.34], [1280, 720]),
            Some([25, 448, 384, 244])
        );
        assert_eq!(
            view_target_size([0.02, 0.04, 0.3, 0.34], [1280, 720]),
            Some([384, 245])
        );
    }

    #[test]
    fn an_edge_whole_in_doubles_is_whole_from_the_f32_rectangle_too() {
        // 0.7 as f32 is 0.69999999: times 1000, 699.99999, which a bare floor makes 699 where Babylon's doubles give 700
        assert_eq!(
            view_pixels([0.7, 0.0, 0.3, 1.0], [1000, 10]),
            Some([700, 0, 300, 10])
        );
        assert_eq!(
            view_pixels([0.1, 0.1, 0.7, 0.7], [1000, 1000]),
            Some([100, 200, 700, 700])
        );
    }

    #[test]
    fn a_target_size_is_each_side_rounded_half_up_and_at_least_a_pixel() {
        assert_eq!(
            view_target_size([0.0, 0.0, 0.5, 0.5], [641, 361]),
            Some([321, 181])
        );
        assert_eq!(
            view_target_size([0.25, 0.25, 0.25, 0.25], [640, 360]),
            Some([160, 90])
        );
        // a sliver a pixel wide on the canvas still has a texel
        assert_eq!(
            view_target_size([0.0, 0.0, 0.0015, 1.0], [1000, 10]),
            Some([2, 10])
        );
        assert_eq!(view_target_size([0.2, 0.2, 0.0, 0.5], [100, 100]), None);
    }
}
