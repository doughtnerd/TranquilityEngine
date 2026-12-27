// The depth pyramid (ruling R114; `passes/kinds/pyramid.rs` holds its contract): the farthest depth of every part
// of a view's depth, level after level in one buffer. The twin: `render-core/src/clusters/twin.rs`'
// `pyramid_build`.
//
// A texel of a level is the farthest (largest) depth of the texels of the level before that it covers: the four
// under it, and where that level's width or height is odd, the column or row past them too. Level 0 is built from
// the view's depth, the others from the level before, each in its own step of the view's repetition.

const PYRAMID_LEVELS_MOST: u32 = 12u;

struct PyramidView {
    // The texels of the depth the view drew into: its first, and its size.
    origin: vec2u,
    size: vec2u,
    // The first texel of the view's pyramid in the buffer.
    first: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
}

@group(0) @binding(0) var<uniform> params: PyramidView;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var<storage, read_write> pyramid: array<f32>;

fn pyramid_extent(size: u32, level: u32) -> u32 {
    return max(size >> (level + 1u), 1u);
}

fn pyramid_levels(width: u32, height: u32) -> u32 {
    var levels = 1u;
    while (levels < PYRAMID_LEVELS_MOST && (pyramid_extent(width, levels - 1u) > 1u || pyramid_extent(height, levels - 1u) > 1u)) {
        levels++;
    }
    return levels;
}

fn pyramid_start(width: u32, height: u32, level: u32) -> u32 {
    var start = 0u;
    for (var at = 0u; at < level; at++) {
        start += pyramid_extent(width, at) * pyramid_extent(height, at);
    }
    return start;
}

// The texels of the level before that texel `at` of a level of `size` texels covers, on one axis: its two, and the
// rest of the row or column for the last texel (`source` is the level before's size).
fn covered(at: u32, size: u32, source: u32) -> vec2u {
    let lo = min(at * 2u, source - 1u);
    return vec2u(lo, select(lo + 1u, source - 1u, at == size - 1u));
}

fn reduce(level: u32, id: vec2u) {
    let width = params.size.x;
    let height = params.size.y;
    if (level >= pyramid_levels(width, height)) {
        return;
    }
    let size = vec2u(pyramid_extent(width, level), pyramid_extent(height, level));
    if (id.x >= size.x || id.y >= size.y) {
        return;
    }
    var source = params.size;
    var source_first = 0u;
    if (level > 0u) {
        source = vec2u(pyramid_extent(width, level - 1u), pyramid_extent(height, level - 1u));
        source_first = params.first + pyramid_start(width, height, level - 1u);
    }
    let xs = covered(id.x, size.x, source.x);
    let ys = covered(id.y, size.y, source.y);
    var far = 0.0;
    for (var y = ys.x; y <= ys.y; y++) {
        for (var x = xs.x; x <= xs.y; x++) {
            if (level == 0u) {
                far = max(far, textureLoad(depth, params.origin + vec2u(x, y), 0));
            } else {
                far = max(far, pyramid[source_first + y * source.x + x]);
            }
        }
    }
    pyramid[params.first + pyramid_start(width, height, level) + id.y * size.x + id.x] = far;
}

@compute @workgroup_size(8, 8)
fn level0(@builtin(global_invocation_id) id: vec3u) { reduce(0u, id.xy); }
@compute @workgroup_size(8, 8)
fn level1(@builtin(global_invocation_id) id: vec3u) { reduce(1u, id.xy); }
@compute @workgroup_size(8, 8)
fn level2(@builtin(global_invocation_id) id: vec3u) { reduce(2u, id.xy); }
@compute @workgroup_size(8, 8)
fn level3(@builtin(global_invocation_id) id: vec3u) { reduce(3u, id.xy); }
@compute @workgroup_size(8, 8)
fn level4(@builtin(global_invocation_id) id: vec3u) { reduce(4u, id.xy); }
@compute @workgroup_size(8, 8)
fn level5(@builtin(global_invocation_id) id: vec3u) { reduce(5u, id.xy); }
@compute @workgroup_size(8, 8)
fn level6(@builtin(global_invocation_id) id: vec3u) { reduce(6u, id.xy); }
@compute @workgroup_size(8, 8)
fn level7(@builtin(global_invocation_id) id: vec3u) { reduce(7u, id.xy); }
@compute @workgroup_size(8, 8)
fn level8(@builtin(global_invocation_id) id: vec3u) { reduce(8u, id.xy); }
@compute @workgroup_size(8, 8)
fn level9(@builtin(global_invocation_id) id: vec3u) { reduce(9u, id.xy); }
@compute @workgroup_size(8, 8)
fn level10(@builtin(global_invocation_id) id: vec3u) { reduce(10u, id.xy); }
@compute @workgroup_size(8, 8)
fn level11(@builtin(global_invocation_id) id: vec3u) { reduce(11u, id.xy); }
