// Where the slices of a froxel grid stand (CM4, task D12a): the one text of it, for the kernels that fill a grid and the
// surfaces that read it. A chunk without a binding; `render-core/src/passes/froxels/grid.rs` works out its numbers.
//
// Unreal's distribution (`GetVolumetricFogGridZParams`, `ComputeDepthFromZSlice`): the slices' depths double every
// `SLICES_A_DOUBLING` slices, so the first are thin and the last deep. `slicing`: x the depth the first slice begins at,
// y the scale of the logarithm, z the depth the last one ends at, metres along the view's axis.

// Unreal's `r.VolumetricFog.DepthDistributionScale`.
const SLICES_A_DOUBLING: f32 = 32.0;

// The slice the view depth `depth` lies in, with its share of it: 0 where the first begins, their count where the last
// ends; negative before the first.
fn froxel_slice(depth: f32, slicing: vec4f) -> f32 {
    return SLICES_A_DOUBLING * log2(max(1.0 + slicing.y * (depth - slicing.x), 1e-6));
}

// The view depth at slice `slice`: `froxel_slice` undone.
fn froxel_depth(slice: f32, slicing: vec4f) -> f32 {
    return slicing.x + (exp2(slice / SLICES_A_DOUBLING) - 1.0) / slicing.y;
}
