// The terrain's surface (task D17a): the `kind/surface` chunk. Eight layers blended by two splat maps, each layer
// tiled top-down and, past the terrain's slope angle, triplanar; the shading normal from the height map and the
// layers' normal maps. It replaces `babylon/terrain/terrainMaterial.ts`'s fragment code, with these differences, each
// where Babylon's answer is wrong or unstable (ruling R107):
//
// - **The normal is read a pixel, from the height map, filtered.** Babylon makes it a vertex, from heights a patch's
//   own step apart, so the shading of a hillside changes when its patch changes level. Here the height map's blue and
//   alpha hold the normal of the finest heights and its mip chain filters them with distance (Unreal's landscape
//   keeps its normal in the heightmap's blue and alpha the same way): one answer whatever level is drawn.
// - **A layer's colour is decoded before it is filtered and blended.** The albedo array is an sRGB texture, which the
//   hardware decodes by the exact curve a texel; Babylon filters the encoded bytes and decodes with a power of 2.2.
// - **Triplanar reads the terrain's own space**, so its three projections line up with the top-down one (the y
//   projection is the top-down sample, read once) and nothing swims when the render origin moves. Babylon's reads
//   world space, whose origin is neither the terrain's nor fixed.
// - **The whole surface is evaluated in the terrain's own space** (layout revision 13; the review's K34): the maps,
//   the layers' tiling (metres of the terrain a repeat, so a scaled terrain's layers scale with it, as a scaled
//   mesh's texture does), the slope and the normals. Only the two normals handed on are turned to the world, by the
//   terrain's matrix (`terrain_world`, `world_normal`).
// - **The triplanar share** is `1 - smoothstep(c - 0.05, c + 0.05, |n.y|)`: Babylon's `smoothstep` with its edges the
//   wrong way round, which the shading languages leave undefined.
//
// The splat maps are the material row's own textures of slots 6 and 7 (group 1, bindings 14 to 17); the layers'
// albedo and normal arrays are the draw's own textures, slots 10 and 11 (bindings 22 to 25). Every texture is read
// with explicit gradients taken at the top of the function, so no read depends on the control flow around it.

@group(1) @binding(14) var terrain_splat_0: texture_2d<f32>;
@group(1) @binding(15) var terrain_splat_0_sampler: sampler;
@group(1) @binding(16) var terrain_splat_1: texture_2d<f32>;
@group(1) @binding(17) var terrain_splat_1_sampler: sampler;
@group(1) @binding(22) var terrain_albedo: texture_2d_array<f32>;
@group(1) @binding(23) var terrain_albedo_sampler: sampler;
@group(1) @binding(24) var terrain_normals: texture_2d_array<f32>;
@group(1) @binding(25) var terrain_normals_sampler: sampler;

// A splat weight under this draws nothing of its layer (Babylon's 0.004: a byte's worth).
const TERRAIN_WEIGHT_LEAST: f32 = 0.004;

fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    let t = in.terrain_record;
    // The pixel in the terrain's own space: x and z across it (the maps and the top-down projection), y for the
    // triplanar projections.
    let local = in.terrain_at;
    // (the view's bias of the levels, as gradients take it)
    let finer = exp2(view.mip_bias);
    let local_dx = dpdx(local) * finer;
    let local_dy = dpdy(local) * finer;
    let at = local.xz;
    let at_dx = local_dx.xz;
    let at_dy = local_dy.xz;

    let size = vec2f(terrain_f32(t + TERRAIN_SIZE), terrain_f32(t + TERRAIN_SIZE + 1u));
    let samples = f32(terrain_frame[t + TERRAIN_SAMPLES]);
    let flags = terrain_frame[t + TERRAIN_FLAGS];
    let has_albedo = (flags & TERRAIN_HAS_ALBEDO) != 0u;
    let has_normal = (flags & TERRAIN_HAS_NORMAL) != 0u;

    // The surface's normal: the height map's, a texel a sample, its centre on the sample.
    let cell = size / (samples - 1.0);
    let to_height = 1.0 / (cell * samples);
    let height_texel = textureSampleGrad(terrain_height_map, terrain_height_sampler, at * to_height + vec2f(0.5 / samples), at_dx * to_height, at_dy * to_height);
    let n0 = terrain_normal(height_texel.ba);

    let slope = terrain_f32(t + TERRAIN_TRIPLANAR);
    let triplanar = 1.0 - smoothstep(slope - 0.05, slope + 0.05, abs(n0.y));
    var share = pow(abs(n0), vec3f(4.0));
    share = share / max(share.x + share.y + share.z, 1e-4);

    // The layers' weights: the maps span the terrain, corner to corner.
    let uv = at / size;
    let map_0 = textureSampleGrad(terrain_splat_0, terrain_splat_0_sampler, uv, at_dx / size, at_dy / size);
    let map_1 = textureSampleGrad(terrain_splat_1, terrain_splat_1_sampler, uv, at_dx / size, at_dy / size);
    // a map the terrain does not name: the first layer alone, and nothing
    let splat_0 = select(vec4f(1.0, 0.0, 0.0, 0.0), map_0, (flags & TERRAIN_SPLAT_0) != 0u);
    let splat_1 = select(vec4f(0.0), map_1, (flags & TERRAIN_SPLAT_1) != 0u);
    var weights = array<f32, 8>(splat_0.r, splat_0.g, splat_0.b, splat_0.a, splat_1.r, splat_1.g, splat_1.b, splat_1.a);

    var sum = vec3f(0.0);
    var bend = vec2f(0.0);
    var total = 0.0;
    let count = min(terrain_frame[t + TERRAIN_LAYER_COUNT], TERRAIN_LAYERS_MOST);
    for (var i = 0u; i < count; i++) {
        let weight = weights[i];
        if (weight < TERRAIN_WEIGHT_LEAST) {
            continue;
        }
        let layer = t + TERRAIN_LAYERS + i * TERRAIN_LAYER_WORDS;
        let tint = vec3f(terrain_f32(layer), terrain_f32(layer + 1u), terrain_f32(layer + 2u));
        // the tiling is metres a repeat
        let k = 1.0 / max(terrain_f32(layer + 3u), 1e-3);
        let top = textureSampleGrad(terrain_albedo, terrain_albedo_sampler, at * k, i, at_dx * k, at_dy * k);
        var colour = top;
        if (triplanar > 0.0) {
            let along_x = textureSampleGrad(terrain_albedo, terrain_albedo_sampler, local.zy * k, i, local_dx.zy * k, local_dy.zy * k);
            let along_z = textureSampleGrad(terrain_albedo, terrain_albedo_sampler, local.xy * k, i, local_dx.xy * k, local_dy.xy * k);
            colour = mix(top, along_x * share.x + top * share.y + along_z * share.z, triplanar);
        }
        // the array's colour is linear here (an sRGB texture); its alpha is the layer's height mask
        let albedo = select(tint, colour.rgb * tint, has_albedo);
        let mask = select(0.5, colour.a, has_albedo);
        let held = weight * (mask + 0.05);
        sum += albedo * held;
        if (has_normal) {
            let texel = textureSampleGrad(terrain_normals, terrain_normals_sampler, at * k, i, at_dx * k, at_dy * k);
            bend += (texel.xy * 2.0 - vec2f(1.0)) * held * (1.0 - triplanar);
        }
        total += held;
    }

    var base = vec3f(terrain_f32(t + TERRAIN_LAYERS), terrain_f32(t + TERRAIN_LAYERS + 1u), terrain_f32(t + TERRAIN_LAYERS + 2u));
    var normal = n0;
    if (total > 0.0) {
        base = sum / total;
        if (has_normal) {
            let tilt = bend / total;
            normal = normalize(n0 + vec3f(tilt.x, 0.0, tilt.y));
        }
    }
    (*surface).base_colour = base;
    (*surface).albedo = surface_albedo(base, (*surface).metal, material.extra.y);
    (*surface).f0 = surface_f0(base, (*surface).metal, material.extra.y);
    // Both normals are of the terrain's own space; its matrix turns them to the world's by its cofactors (the
    // inverse transpose's direction, as a mesh's normal: a scale that differs by axis leans a slope's normal, and
    // the cofactors lean it the right way).
    let world = terrain_world(t);
    (*surface).normal = world_normal(world, normal);
    (*surface).geometric_normal = world_normal(world, n0);
}
