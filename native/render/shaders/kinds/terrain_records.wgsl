// The terrain's records and maps (task D17a): `render-core/src/terrain/layout.rs` in WGSL, name for name
// (`tests/terrain_wgsl.rs`), then what both vertex stages read: a patch's record, a heightmap sample, and the vertex
// they make. The first part of the terrain's `kind/vertex` and `kind/caster_vertex` chunks.
//
// The frame's buffer holds a record a drawn terrain and a record a patch; a draw's instance `i` is patch record `i`
// (the draw's first instance is its run's first record). The height map is the terrain's material row's own texture
// of slot 5 (group 1, binding 12), bound for both stages in every template: red and green are a sample's high and low
// bytes, blue and alpha the x and z of the surface's unit normal there, which the host half makes from the finest
// heights. A vertex reads its texel exactly (`textureLoad`); the fragment stage reads the normal filtered
// (`terrain_surface.wgsl`), so the shading does not change when a patch changes its level.

const TERRAIN_FRAME_PATCHES_AT: u32 = 0u;
const TERRAIN_WORLD: u32 = 0u;
const TERRAIN_WORLD_WORDS: u32 = 12u;
const TERRAIN_FLAGS: u32 = 12u;
const TERRAIN_SIZE: u32 = 13u;
const TERRAIN_HEIGHT: u32 = 15u;
const TERRAIN_SAMPLES: u32 = 16u;
const TERRAIN_LAYER_COUNT: u32 = 17u;
const TERRAIN_TRIPLANAR: u32 = 18u;
const TERRAIN_GEOMETRY_FLAGS: u32 = 19u;
const TERRAIN_LAYERS: u32 = 20u;
const TERRAIN_LAYER_WORDS: u32 = 4u;
const TERRAIN_LAYERS_MOST: u32 = 8u;
const TERRAIN_HAS_ALBEDO: u32 = 4u;
const TERRAIN_HAS_NORMAL: u32 = 8u;
const TERRAIN_SPLAT_0: u32 = 256u;
const TERRAIN_SPLAT_1: u32 = 512u;
const TERRAIN_PATCH_ORIGIN: u32 = 0u;
const TERRAIN_PATCH_SPAN: u32 = 2u;
const TERRAIN_PATCH_SKIRT: u32 = 4u;
const TERRAIN_PATCH_TERRAIN: u32 = 5u;
const TERRAIN_PATCH_WORDS: u32 = 6u;

@group(2) @binding(8) var<storage, read> terrain_frame: array<u32>;
@group(1) @binding(12) var terrain_height_map: texture_2d<f32>;
@group(1) @binding(13) var terrain_height_sampler: sampler;

fn terrain_f32(at: u32) -> f32 {
    return bitcast<f32>(terrain_frame[at]);
}

// The word the record of the terrain of patch `instance` is at.
fn terrain_of(instance: u32) -> u32 {
    return terrain_frame[terrain_frame[TERRAIN_FRAME_PATCHES_AT] + instance * TERRAIN_PATCH_WORDS + TERRAIN_PATCH_TERRAIN];
}

// The matrix of the terrain whose record is at word `t` (layout revision 13, `Terrain.world`): the terrain's own space
// to the world. The record holds its three axes and then its place, three words each; a terrain's matrix is affine, so
// the fourth row is 0, 0, 0, 1. The templates place a vertex with it and turn its normal by its cofactors
// (`world_normal`), and the surface turns the pixel's normal the same way.
fn terrain_world(t: u32) -> mat4x4f {
    let a = t + TERRAIN_WORLD;
    return mat4x4f(
        vec4f(terrain_f32(a), terrain_f32(a + 1u), terrain_f32(a + 2u), 0.0),
        vec4f(terrain_f32(a + 3u), terrain_f32(a + 4u), terrain_f32(a + 5u), 0.0),
        vec4f(terrain_f32(a + 6u), terrain_f32(a + 7u), terrain_f32(a + 8u), 0.0),
        vec4f(terrain_f32(a + 9u), terrain_f32(a + 10u), terrain_f32(a + 11u), 1.0),
    );
}

// The unit normal a height map's texel holds in its blue and alpha, in the terrain's own space: x and z as a byte
// each, 128 for 0, 127 a unit.
fn terrain_normal(packed: vec2f) -> vec3f {
    let xz = clamp((packed * 255.0 - vec2f(128.0)) / 127.0, vec2f(-1.0), vec2f(1.0));
    return normalize(vec3f(xz.x, sqrt(max(1.0 - dot(xz, xz), 0.0)), xz.y));
}

// A vertex of a patch, in the terrain's own space (metres from its corner, height from its lowest), its normal in
// that space too, and the matrix that places the terrain: its node's whole one, with its turn and its scale.
struct TerrainVertex {
    position: vec3f,
    normal: vec3f,
    world: mat4x4f,
}

// The vertex of patch `instance` at the grid's `unit` (x and z 0 to 1 across the patch; y -1: a skirt's lower edge).
fn terrain_vertex(unit: vec3f, instance: u32) -> TerrainVertex {
    let record = terrain_frame[TERRAIN_FRAME_PATCHES_AT] + instance * TERRAIN_PATCH_WORDS;
    let t = terrain_frame[record + TERRAIN_PATCH_TERRAIN];
    let origin = vec2f(terrain_f32(record + TERRAIN_PATCH_ORIGIN), terrain_f32(record + TERRAIN_PATCH_ORIGIN + 1u));
    let span = vec2f(terrain_f32(record + TERRAIN_PATCH_SPAN), terrain_f32(record + TERRAIN_PATCH_SPAN + 1u));
    let size = vec2f(terrain_f32(t + TERRAIN_SIZE), terrain_f32(t + TERRAIN_SIZE + 1u));
    let samples = i32(terrain_frame[t + TERRAIN_SAMPLES]);
    let cell = size / f32(samples - 1);
    let local = origin + unit.xz * span;
    // the sample the vertex stands on: a patch's vertices are whole cells apart
    let at = clamp(vec2i(floor(local / cell + vec2f(0.5))), vec2i(0), vec2i(samples - 1));
    let texel = textureLoad(terrain_height_map, at, 0);
    // the sample's high byte in red, its low byte in green
    let raw = round(texel.r * 255.0) * 256.0 + round(texel.g * 255.0);
    var height = raw / 65535.0 * terrain_f32(t + TERRAIN_HEIGHT);
    if (unit.y < -0.5) {
        height -= terrain_f32(record + TERRAIN_PATCH_SKIRT);
    }
    var out: TerrainVertex;
    out.position = vec3f(local.x, height, local.y);
    out.normal = terrain_normal(texel.ba);
    out.world = terrain_world(t);
    return out;
}
