// The height fog in closed form (CM4, task D12b): the one text of it, for the fog over a picture, a blended surface and a
// baked sky. A chunk without a binding.

// The optical depth of the height fog along `metres` of a straight way from the height `from_y` to `to_y`. The fog
// (`fog`: its density, its base, how fast it thins) is of one density up to its base and thins above it,
//
//     density                              up to the base
//     density * exp(-falloff * height)     at `height` above it
//
// so a way that crosses the base is two pieces, each exact: the share of it below, whose metres all count whole, and the
// share above, from `low` to `high` over the base, whose mean is exp(-falloff low) (1 - exp(-x)) / x for the
// x = falloff (high - low) it thins by. (Babylon's path takes the second for the whole way, from the camera's height: a
// camera above a valley then sees the fog below the base ever thicker, and one in the valley sees a hill's ever thinner.)
fn height_optical(fog: vec3f, from_y: f32, to_y: f32, metres: f32) -> f32 {
    let low = max(min(from_y, to_y) - fog.y, 0.0);
    let high = max(max(from_y, to_y) - fog.y, 0.0);
    // the share above the base; all of it where none is below, whatever the rounding of a level way
    let above = select(clamp((high - low) / max(abs(to_y - from_y), 1e-6), 0.0, 1.0), 1.0, low > 0.0);
    let x = fog.z * (high - low);
    let mean = select((1.0 - exp(-x)) / max(x, 1e-6), 1.0 - x * (0.5 - x / 6.0), x < 0.01);
    return fog.x * metres * ((1.0 - above) + above * exp(-fog.z * low) * mean);
}
