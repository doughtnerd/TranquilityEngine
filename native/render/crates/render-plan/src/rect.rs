//! Where a view's rectangle (`View.rect`: x, y, width and height as fractions of its target, from the bottom left)
//! lies in whole pixels. One rounding for everything that has a view's rectangle or its size: the planner's
//! `View.width` and `height` ([`crate::views`]) and every pass of the core that draws a view (`render-core`'s
//! `passes/rect.rs`).
//!
//! **Each edge is rounded, and the size is what lies between the edges** (task FX6, id P6): left `round(x·W)`, right
//! `round((x + w)·W)`, the same up from the bottom. So two views that share an edge meet at one pixel column whatever
//! the canvas's size: split screen's halves of 1281 pixels are 641 and 640, and every pixel is some view's.
//!
//! Babylon rounds otherwise, and was followed until then (ruling R107: where the reference is wrong, the core is
//! right): `_applyViewport` (`webgpuEngine.pure.js` 1027-1040) floors x, y, the width and the height each on its own,
//! which leaves split screen's last column undrawn on an odd width, and the camera's texture is its width and height
//! each rounded (`babylon/cameraView.ts` 79-82), a size of its own that its finish pass then stretches over the floored
//! rectangle. A fractional rectangle therefore lies up to a pixel from Babylon's: the cameras3d fixture's inset (0.66,
//! 0.62, 0.32 × 0.34 of 1280 × 720) is 409 × 245 at 845, 29 here, 409 × 244 at 844, 30 there, from 410 × 245 texels.

/// Slack added before a floor, in pixels: a rectangle holds `f32`s, so an edge that is half a pixel in the camera's
/// doubles (0.7 × 5 = 3.5) can land just under it (3.4999999), and one view's right edge (`x + w`) can differ in its
/// last bit from its neighbour's left (`x`). The error is below 2⁻²³ of the target's side, under a 256th of a pixel on
/// any target up to 32,768 pixels across: with the slack both sides of a half round up.
const SNAP: f64 = 1.0 / 256.0;

/// The pixel edge nearest to `fraction × size` (a half goes up, with [`SNAP`]), kept on the target; `None` for a value
/// that is not a number.
fn edge(fraction: f64, size: u32) -> Option<u32> {
    let pixels = fraction * f64::from(size) + (0.5 + SNAP);
    // (the cast truncates, which is the floor of what is not negative, and gives 0 for what is)
    pixels.is_finite().then(|| (pixels as u32).min(size))
}

/// Where a view of rectangle `rect` draws on a target of `size` pixels (width, height): x, y, width, height in pixels
/// from the top left, by the module's rounding, kept on the target. `None` for a rectangle that covers no pixel (or is
/// not a number).
pub fn view_pixels(rect: [f32; 4], size: [u32; 2]) -> Option<[u32; 4]> {
    let [x, y, w, h] = rect.map(f64::from);
    let (left, right) = (edge(x, size[0])?, edge(x + w, size[0])?);
    // from the bottom, then turned to rows from the top
    let (low, high) = (edge(y, size[1])?, edge(y + h, size[1])?);
    (right > left && high > low).then(|| [left, size[1] - high, right - left, high - low])
}

/// The size a picture of `size` pixels is drawn at, at `scale` of it each way: to the nearest even number of pixels, so
/// that a half of it is whole, two at least (`internalSize` of the engine's `render/upscaling.ts`). `size` itself at a scale
/// that is not between 0 and 1.
pub fn drawn_size(size: [u32; 2], scale: f32) -> [u32; 2] {
    if !(scale > 0.0 && scale < 1.0) {
        return size;
    }
    size.map(|side| {
        let even = 2 * (f64::from(side) * f64::from(scale) / 2.0 + 0.5) as u32;
        even.max(2).min(side)
    })
}

#[cfg(test)]
mod tests {
    use super::{drawn_size, view_pixels};

    #[test]
    fn a_picture_is_drawn_at_an_even_share_of_its_size() {
        assert_eq!(drawn_size([1920, 1080], 1.0 / 1.5), [1280, 720]);
        assert_eq!(drawn_size([1921, 1081], 0.5), [960, 540]);
        assert_eq!(drawn_size([3, 1], 0.1), [2, 1]);
        for whole in [0.0, 1.0, -1.0, f32::NAN] {
            assert_eq!(drawn_size([641, 361], whole), [641, 361]);
        }
    }

    #[test]
    fn a_views_rectangle_from_the_bottom_left_is_its_pixels_from_the_top_left() {
        assert_eq!(
            view_pixels([0.0, 0.0, 1.0, 1.0], [640, 360]),
            Some([0, 0, 640, 360])
        );
        // the top half of a 101-pixel canvas: its low edge, 50.5 up, rounds to 51, so rows 0 to 49; the bottom half
        // has the 51 below
        assert_eq!(
            view_pixels([0.0, 0.5, 1.0, 0.5], [10, 101]),
            Some([0, 0, 10, 50])
        );
        assert_eq!(
            view_pixels([0.0, 0.0, 1.0, 0.5], [10, 101]),
            Some([0, 50, 10, 51])
        );
        assert_eq!(
            view_pixels([0.75, 0.0, 0.25, 0.25], [400, 200]),
            Some([300, 150, 100, 50])
        );
        // past the edge: kept on the target
        assert_eq!(
            view_pixels([-0.5, -0.5, 2.0, 2.0], [100, 100]),
            Some([0, 0, 100, 100])
        );
        assert_eq!(view_pixels([0.2, 0.2, 0.0, 0.5], [100, 100]), None);
        assert_eq!(view_pixels([1.5, 0.0, 0.5, 1.0], [100, 100]), None);
        assert_eq!(view_pixels([f32::NAN, 0.0, 1.0, 1.0], [100, 100]), None);
    }

    #[test]
    fn split_screens_halves_of_an_odd_width_meet_and_end_at_the_last_column() {
        assert_eq!(
            view_pixels([0.0, 0.0, 0.5, 1.0], [1281, 720]),
            Some([0, 0, 641, 720])
        );
        assert_eq!(
            view_pixels([0.5, 0.0, 0.5, 1.0], [1281, 720]),
            Some([641, 0, 640, 720])
        );
    }

    #[test]
    fn views_that_share_an_edge_leave_no_column_and_share_none_on_any_width() {
        // cuts whose thirds, sevenths and tenths no f32 holds, each view's width the difference as f32
        for parts in [2u32, 3, 5, 7, 10] {
            for width in 1..3000u32 {
                let mut end = 0;
                for at in 0..parts {
                    let x = at as f32 / parts as f32;
                    let w = (at + 1) as f32 / parts as f32 - x;
                    if let Some([left, _, across, _]) = view_pixels([x, 0.0, w, 1.0], [width, 1]) {
                        assert_eq!(left, end, "view {at} of {parts} on {width}");
                        end = left + across;
                    }
                }
                assert_eq!(end, width, "{parts} views on {width}");
            }
        }
    }

    #[test]
    fn the_cameras3d_fixtures_rectangles() {
        // the inset's edges: 844.8 and 1254.4 across, 446.4 and 691.2 up from the bottom of 1280 × 720
        assert_eq!(
            view_pixels([0.66, 0.62, 0.32, 0.34], [1280, 720]),
            Some([845, 29, 409, 245])
        );
        // the overlay's: 25.6 and 409.6, 28.8 and 273.6
        assert_eq!(
            view_pixels([0.02, 0.04, 0.3, 0.34], [1280, 720]),
            Some([26, 446, 384, 245])
        );
    }

    #[test]
    fn an_edge_whole_or_half_in_doubles_rounds_as_there_from_the_f32_rectangle() {
        // 0.7 as f32 is 0.69999999: times 5, just under 3.5
        assert_eq!(
            view_pixels([0.7, 0.0, 0.3, 1.0], [5, 10]),
            Some([4, 0, 1, 10])
        );
        assert_eq!(
            view_pixels([0.1, 0.1, 0.7, 0.7], [1000, 1000]),
            Some([100, 200, 700, 700])
        );
    }
}
