//! What ties a cascade of the plan to Babylon's `CascadedShadowGenerator`'s for the same camera, sun and casters, shared
//! by `cascade_bits.rs` and `shadow_plan.rs`. They were equal to the bit until fix round 2 of CM3 (ruling R107: Babylon
//! is not the reference where it is wrong or unstable). Three stated differences, each held to its bound here:
//!
//! - **The ball around the slice (S4)** is worked out from the lens and the splits. Babylon measures the slice's corners
//!   through the inverse of an `f32` view-projection, up to a fifth of a percent off and another error at each turn of
//!   the camera. So the half-widths agree within that error and one step of the radius's rounding (1/16 m), and the
//!   middles within that error of the cascade's far end and a texel's snap.
//! - **The depth range (S3)** is a tenth of the radius deeper at each end than Babylon's, which ends at the casters,
//!   except where Babylon's ends at the ball (a clamped cascade's) or needs no more room (PCSS's far end).
//! - The light's view turns as Babylon's: the axes agree to an `f32`'s rounding.

/// How far off Babylon's frustum corners are, as a share of their distance.
const CORNER_ERROR: f64 = 0.002;
/// The step the radius is rounded up to, metres.
const STEP: f64 = 1.0 / 16.0;
/// The guard on a cascade's box and on its depth range.
const GUARD: f64 = 0.1;

/// An orthographic light view's box, read from its matrix: along each of the light's axes, that axis and the box's two
/// ends in metres from the world's origin.
fn ends(m: &[f32; 16]) -> [([f64; 3], [f64; 2]); 3] {
    let m = m.map(f64::from);
    core::array::from_fn(|a| {
        let row = [m[a], m[4 + a], m[8 + a]];
        let scale = (row[0] * row[0] + row[1] * row[1] + row[2] * row[2]).sqrt();
        // x and y run from -1 to 1 across the box, z from 0 to 1
        let first = if a < 2 { -1.0 } else { 0.0 };
        (
            row.map(|v| v / scale),
            [(first - m[12 + a]) / scale, (1.0 - m[12 + a]) / scale],
        )
    })
}

/// What of the plan's cascade `got` is further from Babylon's `want` than the differences above allow, or nothing. `far`:
/// the cascade's far split in metres; `size`: its map's texels.
pub fn off_babylon(got: &[f32; 16], want: &[f32; 16], far: f32, size: u32) -> Option<String> {
    let (g, w) = (ends(got), ends(want));
    let far = f64::from(far);
    for a in 0..3 {
        for k in 0..3 {
            if (g[a].0[k] - w[a].0[k]).abs() > 1e-6 {
                return Some(format!("axis {a}: {:?} against {:?}", g[a].0, w[a].0));
            }
        }
    }
    let half = |e: &[f64; 2]| (e[1] - e[0]) / 2.0;
    let middle = |e: &[f64; 2]| (e[1] + e[0]) / 2.0;
    let (error, radius) = (CORNER_ERROR * far, half(&w[0].1) / (1.0 + GUARD));
    let texel = 2.0 * half(&w[0].1) / f64::from(size);
    for a in 0..2 {
        let (wide, moved) = (
            half(&g[a].1) - half(&w[a].1),
            middle(&g[a].1) - middle(&w[a].1),
        );
        if wide.abs() > (1.0 + GUARD) * (STEP + CORNER_ERROR * radius) {
            return Some(format!("half-width {a}: {wide} m wider than {}", half(&w[a].1)));
        }
        if moved.abs() > error + texel {
            return Some(format!("middle {a}: {moved} m off (a texel is {texel} m)"));
        }
    }
    // how much further out each end of the depth range is than Babylon's: from nothing to the margin
    let (near, far) = (w[2].1[0] - g[2].1[0], g[2].1[1] - w[2].1[1]);
    let slack = error + (1.0 + GUARD) * (STEP + CORNER_ERROR * radius);
    for out in [near, far] {
        if out < -slack || out > GUARD * radius + slack {
            return Some(format!(
                "depth range {:?} against {:?}, a radius of {radius}",
                g[2].1, w[2].1
            ));
        }
    }
    None
}
