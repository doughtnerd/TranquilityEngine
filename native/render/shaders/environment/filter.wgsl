// The light around a scene as a cube, and that cube prefiltered by GGX (CM4, task D13a; rulings R158, R164): what
// `render-core/src/passes/environment/` draws, a face and a level at a time, outside the frame's graph.
//
//   fs_panorama   a face of the source cube from a panorama, bilinearly
//   fs_studio     a face of the source cube from the studio room's function (`src/engine/render/studioRoom.ts`)
//   fs_reduce     a face of a level of the source cube from the level above it
//   fs_prefilter  a face of a level of the prefiltered cube from the source cube
//
// THE CUBE. Six layers in the order +X, -X, +Y, -Y, +Z, -Z, each face as WebGPU lays a cube out, looked up by a world
// direction (the world is left-handed, +Y up, +Z forward, as Babylon's scene is) turned by the environment's rotation
// (`light.wgsl`). THE PANORAMA. Its middle is +Z, a quarter of its width right of that +X, its top row +Y: what
// `@babylonjs/core/Misc/HighDynamicRange/panoramaToCubemap.js` makes of one, but blended between texels where it takes
// the nearest, and averaged over the cube's texel where a texel covers several.
//
// THE PREFILTER is Babylon's (`ShadersWGSL/ShadersInclude/hdrFilteringFunctions.js`, `radiance`; what
// `babylon/environmentRig.ts` runs today): the view, the normal and the reflection are one direction, half vectors are
// drawn from GGX (Hammersley's points), each sample reads the level whose texel covers four times the solid angle the
// sample stands for, weighs by its cosine and the sum is divided by the weights, so a room of one colour stays that
// colour at every level. A level's alpha is Babylon's too (`filter_alpha`), so a cube Babylon filtered (a `.env`) is
// read by the same rule (`light.wgsl`'s `radiance_level`).
//
// WHAT A DRAW DRAWS is in its instance index (WebGPU gives it to the shader as `instance_index`, with no buffer):
// bits 0 to 2 the face, 3 to 6 the level, 7 to 10 the exponent of the count of samples, 11 to 14 the exponent of the
// prefiltered cube's side.
//
// The functions with no texture are run by `render-shader/tests/environment_filter.rs` against its CPU twin.

const PI: f32 = 3.14159265358979;

@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var cube: texture_cube<f32>;
@group(0) @binding(2) var linear_sampler: sampler;

struct Varyings {
    @builtin(position) position: vec4f,
    // The face's own coordinates: right and down from its middle, -1 to 1 at its edges.
    @location(0) st: vec2f,
    @location(1) @interpolate(flat) draw: u32,
}

@vertex
fn vs_face(@builtin(vertex_index) index: u32, @builtin(instance_index) draw: u32) -> Varyings {
    let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u)) * 2.0 - 1.0;
    var out: Varyings;
    out.position = vec4f(corner, 0.0, 1.0);
    out.st = vec2f(corner.x, -corner.y);
    out.draw = draw;
    return out;
}

// The direction face `face` shows at `st`: not a unit vector, the face is one away.
fn face_direction(face: u32, st: vec2f) -> vec3f {
    if face == 0u {
        return vec3f(1.0, -st.y, -st.x);
    }
    if face == 1u {
        return vec3f(-1.0, -st.y, st.x);
    }
    if face == 2u {
        return vec3f(st.x, 1.0, st.y);
    }
    if face == 3u {
        return vec3f(st.x, -1.0, -st.y);
    }
    if face == 4u {
        return vec3f(st.x, -st.y, 1.0);
    }
    return vec3f(-st.x, -st.y, -1.0);
}

// Where a panorama shows the unit vector `direction`: 0 to 1 from its left edge and its top.
fn panorama_uv(direction: vec3f) -> vec2f {
    let around = atan2(direction.x, direction.z) / (2.0 * PI);
    return vec2f(0.5 + around, acos(clamp(direction.y, -1.0, 1.0)) / PI);
}

// Rays a texel of the source cube is averaged over, each way.
const RAYS: u32 = 4u;

// The level of a panorama of `height` rows whose rows are as far apart as the rays of a texel `texel` wide (in the
// face's coordinates) at `st`: 0 where they are closer than its own rows.
fn panorama_level(st: vec2f, texel: f32, height: f32) -> f32 {
    let near = 1.0 + dot(st, st);
    let angle = texel / f32(RAYS) * pow(near, -0.75);
    return max(0.0, log2(angle * height / PI));
}

// Ray `ray` of the texel `texel` wide whose middle is `st`.
fn ray_at(st: vec2f, texel: f32, ray: u32) -> vec2f {
    let cell = vec2f(f32(ray % RAYS), f32(ray / RAYS)) + 0.5;
    return st + (cell / f32(RAYS) - 0.5) * texel;
}

@fragment
fn fs_panorama(in: Varyings) -> @location(0) vec4f {
    let texel = abs(dpdx(in.st.x));
    let level = panorama_level(in.st, texel, f32(textureDimensions(image).y));
    var sum = vec3f(0.0);
    for (var ray = 0u; ray < RAYS * RAYS; ray++) {
        let direction = normalize(face_direction(in.draw & 7u, ray_at(in.st, texel, ray)));
        sum += textureSampleLevel(image, linear_sampler, panorama_uv(direction), level).rgb;
    }
    return vec4f(sum / f32(RAYS * RAYS), 1.0);
}

// One of the studio's soft boxes: its light at `direction`, a unit vector.
fn studio_box(direction: vec3f, box: vec3f, power: f32, width: f32) -> f32 {
    return power * exp((dot(direction, box) / length(box) - 1.0) / width);
}

// The studio room's light from `direction`, a unit vector the cube is looked up by: `studioRoom.ts`' `studioRadiance`,
// its x turned about, as `babylon/studioEnvironment.ts` writes it into the picture Babylon reads. So the key light is
// above, in front and to the left. The core has it in Rust too, for its harmonics (`studio.rs`).
fn studio_radiance(direction: vec3f) -> vec3f {
    let to = vec3f(-direction.x, direction.y, direction.z);
    let up = max(0.0, to.y);
    let walls = 0.18 + 0.32 * up * up + 0.06 * max(0.0, -to.y);
    let light = walls + studio_box(to, vec3f(0.5, 0.75, 0.43), 6.0, 0.08)
        + studio_box(to, vec3f(-0.8, 0.35, 0.5), 2.5, 0.12) + studio_box(to, vec3f(0.1, 0.5, -0.86), 3.0, 0.1);
    return vec3f(light, light, light * 0.97);
}

@fragment
fn fs_studio(in: Varyings) -> @location(0) vec4f {
    return vec4f(studio_radiance(normalize(face_direction(in.draw & 7u, in.st))), 1.0);
}

@fragment
fn fs_reduce(in: Varyings) -> @location(0) vec4f {
    return textureSampleLevel(image, linear_sampler, in.st * 0.5 + 0.5, 0.0);
}

// The alpha (roughness squared) level `level` of a prefiltered cube of `side` texels is made for: 0 at level 0, which
// is the light itself. Babylon's: 0.8 levels a doubling, a texel's width at the first.
fn filter_alpha(level: u32, side: f32) -> f32 {
    if level == 0u {
        return 0.0;
    }
    return exp2(f32(level) / 0.8) / side;
}

// Hammersley's point `index` of `count`.
fn hammersley(index: u32, count: u32) -> vec2f {
    return vec2f(f32(index) / f32(count), f32(reverseBits(index)) * 2.3283064365386963e-10);
}

// A half vector drawn from GGX of `alpha` by the point `at`, about +Z.
fn half_vector(at: vec2f, alpha: f32) -> vec3f {
    let around = 2.0 * PI * at.x;
    let square = (1.0 - at.y) / (1.0 + (alpha * alpha - 1.0) * at.y);
    let across = sqrt(max(0.0, 1.0 - square));
    return vec3f(across * cos(around), across * sin(around), sqrt(square));
}

// The level of a source cube of `side` texels whose texel covers four times what one of `count` samples stands for,
// where GGX of `alpha` draws half vectors at the cosine `n_dot_h`. Four times is Babylon's (its `K`), and right: with
// 4,096 samples a sun of half a degree is at most 17 % off its integral, where one time leaves it 100 % off (a smooth
// map is 0.3 % off by the one and 0.1 % by the other).
fn sample_level(n_dot_h: f32, alpha: f32, count: f32, side: f32) -> f32 {
    let square = alpha * alpha;
    let bottom = n_dot_h * n_dot_h * (square - 1.0) + 1.0;
    let density = square / (PI * bottom * bottom) * 0.25;
    let sample_angle = 1.0 / (count * density);
    let texel_angle = 4.0 * PI / (6.0 * side * side);
    return max(0.0, 0.5 * log2(sample_angle / texel_angle) + 1.0);
}

// The alpha is filtered as the light is: 1 of an environment, and in a reflection probe's picture 0 where nothing was drawn
// and the environment shows (`lighting/captures.wgsl`).
@fragment
fn fs_prefilter(in: Varyings) -> @location(0) vec4f {
    let normal = normalize(face_direction(in.draw & 7u, in.st));
    let side = f32(1u << ((in.draw >> 11u) & 15u));
    let source_side = f32(textureDimensions(cube).x);
    let alpha = filter_alpha((in.draw >> 3u) & 15u, side);
    if alpha == 0.0 {
        // the light itself, by the level of the source as fine as this cube
        return textureSampleLevel(cube, linear_sampler, normal, max(0.0, log2(source_side / side)));
    }
    let count = 1u << ((in.draw >> 7u) & 15u);
    let last = f32(textureNumLevels(cube) - 1u);
    let up = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(normal.z) > 0.999);
    let tangent = normalize(cross(up, normal));
    let bitangent = cross(normal, tangent);
    var sum = vec4f(0.0);
    var weights = 0.0;
    for (var index = 0u; index < count; index++) {
        let half_way = half_vector(hammersley(index, count), alpha);
        // the view is the normal: the light is it, mirrored about the half vector
        let light = vec3f(2.0 * half_way.z * half_way.xy, 2.0 * half_way.z * half_way.z - 1.0);
        if light.z > 0.0 {
            let direction = tangent * light.x + bitangent * light.y + normal * light.z;
            let level = min(sample_level(half_way.z, alpha, f32(count), source_side), last);
            sum += textureSampleLevel(cube, linear_sampler, direction, level) * light.z;
            weights += light.z;
        }
    }
    return sum / max(weights, 1e-6);
}
