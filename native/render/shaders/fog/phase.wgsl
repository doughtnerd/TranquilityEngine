// How the fog turns light (CM4, tasks D12a and D12b): the one text of it, for the froxels and for the analytic fog. A
// chunk without a binding.

// The share of the light going one way that is turned to another, whose cosine is `cosine`, by a medium of g `forward`
// (Henyey and Greenstein 1941): 1 in sum over all directions.
fn phase(forward: f32, cosine: f32) -> f32 {
    let spread = max(1.0 + forward * forward - 2.0 * forward * cosine, 1e-4);
    return (1.0 - forward * forward) / (12.566370614 * spread * sqrt(spread));
}
