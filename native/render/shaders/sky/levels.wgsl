// The baked sky's levels, and its texels for the harmonics (CM4, task D12b; `sky/bake.wgsl`).

@group(0) @binding(2) var above: texture_2d_array<f32>;
@group(0) @binding(8) var faces: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(9) var<storage, read_write> texels: array<vec2u>;

// A level from the one above it: the mean of four texels.
@compute @workgroup_size(8, 8)
fn cs_reduce(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(faces).x;
    if (id.x >= side || id.y >= side) {
        return;
    }
    let first = id.xy * 2u;
    let sum = textureLoad(above, first, id.z, 0) + textureLoad(above, first + vec2u(1u, 0u), id.z, 0)
        + textureLoad(above, first + vec2u(0u, 1u), id.z, 0) + textureLoad(above, first + vec2u(1u, 1u), id.z, 0);
    textureStore(faces, id.xy, id.z, sum * 0.25);
}

// The level `above` as an `rgba16float` image holds it, a face after another.
@compute @workgroup_size(8, 8)
fn cs_texels(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(above).x;
    if (id.x >= side || id.y >= side) {
        return;
    }
    let light = textureLoad(above, id.xy, id.z, 0);
    texels[(id.z * side + id.y) * side + id.x] = vec2u(pack2x16float(light.xy), pack2x16float(light.zw));
}
