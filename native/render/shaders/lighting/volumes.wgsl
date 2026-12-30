// The volumetric fog in front of a blended surface (task D12a's chunk; as `fog.wgsl`, an opaque variant does not call it).
// Absent: `LIGHTING_FROXELS` is clear.

// rgb: the light scattered up to a depth; a: what is let through.
@group(3) @binding(18) var froxels: texture_3d<f32>;

// `colour` at `p` behind the view's froxels (`lighting.froxels`: how a depth finds its slice).
fn froxel_fog(colour: vec3f, p: LitPoint) -> vec3f {
    return colour;
}
