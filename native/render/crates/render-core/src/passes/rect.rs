//! Where a view draws (the ruling of wave 2's review, `docs/plans/2026-12-core-frame-wave3.md`): the frame's targets
//! are surface-sized and shared by the canvas's views, and each view draws at its `View.rect` in whole pixels, with a
//! viewport and a scissor of the same rectangle. One rounding for every pass that draws a view (the geometry pass, the
//! tone map, present), so views that share an edge share it exactly in every target.

/// Where a view of rectangle `rect` (x, y, width, height as fractions of the canvas, from the bottom left: `View.rect`)
/// draws on targets of `size` pixels (width, height): x, y, width, height in pixels from the top left, each edge
/// rounded to the nearest whole pixel (so views that share an edge share it exactly: no column is drawn twice or left
/// out) and clamped to the targets. `None` for a rectangle that covers no pixel (or is not a number).
pub(crate) fn view_pixels(rect: [f32; 4], size: [u32; 2]) -> Option<[u32; 4]> {
    let edge = |fraction: f32, size: u32| -> u32 {
        let pixels = fraction * size as f32;
        if pixels.is_nan() || pixels <= 0.0 {
            0
        } else {
            (libm::roundf(pixels) as u32).min(size)
        }
    };
    let [x, y, w, h] = rect;
    let (left, right) = (edge(x, size[0]), edge(x + w, size[0]));
    // from the bottom left to the top left: the rectangle's top edge is 1 - (y + h) of the way down
    let (top, bottom) = (edge(1.0 - (y + h), size[1]), edge(1.0 - y, size[1]));
    (right > left && bottom > top).then_some([left, top, right - left, bottom - top])
}

#[cfg(test)]
mod tests {
    use super::view_pixels;

    #[test]
    fn a_views_rectangle_from_the_bottom_left_is_its_pixels_from_the_top_left_rounded() {
        assert_eq!(
            view_pixels([0.0, 0.0, 1.0, 1.0], [640, 360]),
            Some([0, 0, 640, 360])
        );
        // halves of an odd width meet at one edge: no column twice, none left out
        assert_eq!(
            view_pixels([0.0, 0.0, 0.5, 1.0], [641, 360]),
            Some([0, 0, 321, 360])
        );
        assert_eq!(
            view_pixels([0.5, 0.0, 0.5, 1.0], [641, 360]),
            Some([321, 0, 320, 360])
        );
        // the top half of a 101-pixel canvas
        assert_eq!(
            view_pixels([0.0, 0.5, 1.0, 0.5], [10, 101]),
            Some([0, 0, 10, 51])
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
}
