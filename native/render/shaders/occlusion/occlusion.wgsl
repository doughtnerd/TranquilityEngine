// Ambient occlusion (CM4, task D11c; ruling R163): how much of the light from everywhere reaches a pixel, from the depth
// and the normals the geometry pass laid. Ground-truth occlusion (Jimenez, Wu, Pesce and Jarabo 2016, "Practical
// Realtime Strategies for Accurate Indirect Occlusion"), in the shape Unreal and Intel's XeGTAO give it. Four passes a
// target set (`render-core/src/passes/kinds/occlusion`):
//
//   occlusion_chain    the view depth at the size it is worked out at, and three smaller levels of it
//   occlusion_trace    the horizons about a pixel a texel, and the light between them
//   occlusion_filter   five by five texels of one surface, averaged
//   fragment_resolve   a pixel each: the texels of its own surface, and the frames before
//
// A VIEW NEVER READS PAST ITS EDGE. Of the target it reads its own rectangle (`rect`); in the textures made here it has a
// layer of its own, from texel 0.
//
// WHAT IS ONE EVERYWHERE STAYS ONE. A plane is open at any angle and distance: a slice's light is divided by what it
// would be with nothing in the way, not by its share on average, and a level of the depth keeps a plane a plane (the mean
// of what is linear on the screen: one over the depth of a perspective view).
//
// Functions that read no texture, and those that read one by `textureLoad`, are run on the CPU against rays marched
// through the same scenes by `render-shader/tests/occlusion.rs`.

struct OcclusionView {
    // The view's rectangle in its target, in pixels from the top left: x, y, width, height.
    rect: vec4u,
    // Its size in the textures made here; the pixels a texel covers each way, 1 or 2; its layer.
    work: vec4u,
    // A pixel's place from the rectangle's corner, y down, to the view's x and y: `pixel * place.xy + place.zw`, a metre
    // away in a perspective view and as it is in an orthographic one.
    place: vec4f,
    // The radius, metres; what the light let through is raised to; the slices; the steps to each side of one.
    look: vec4f,
    // x: 1 for an orthographic view. y: the far plane. z: the share of itself the stored depth may be off by.
    // w: the frames a pixel remembers at most.
    lens: vec4f,
    // x: the frame's number, which turns the noise. y: 1 when the frame before's result is this view's.
    turn: vec4u,
    // This frame's view space to the clip space of the frame before, of what stood still; and the view depth there as
    // `dot(clip, previous_depth)`.
    to_previous: mat4x4f,
    previous_depth: vec4f,
}

@group(0) @binding(0) var<uniform> view: OcclusionView;
@group(0) @binding(1) var view_depth: texture_2d<f32>;
// The normals with the decals in them.
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var velocity: texture_2d<f32>;
@group(0) @binding(4) var chain: texture_2d_array<f32>;
// x: what of the light is let through. y: the depth it is of, 0 where nothing is drawn.
@group(0) @binding(5) var traced: texture_2d_array<f32>;
// The frame before's pixels: x as `traced`'s, y the depth, z the frames in it.
@group(0) @binding(6) var history: texture_2d<f32>;
@group(0) @binding(7) var chain_0: texture_storage_2d_array<r32float, write>;
@group(0) @binding(8) var chain_1: texture_storage_2d_array<r32float, write>;
@group(0) @binding(9) var chain_2: texture_storage_2d_array<r32float, write>;
@group(0) @binding(10) var chain_3: texture_storage_2d_array<r32float, write>;
@group(0) @binding(11) var traced_out: texture_storage_2d_array<rgba16float, write>;

const PI: f32 = 3.14159265;
const HALF_PI: f32 = 1.57079633;
// The depth of a pixel nothing is drawn at, in the chain: past everything's reach.
const NOTHING: f32 = 1.0e6;
const LEVELS_MOST: f32 = 3.0;
// How far the horizons are looked for, of the radius: of a wall that reaches past it a few steps find a point short of
// the highest inside it, so the mean of them is too open. With this and the falloff the light at a crease is that of rays
// as long as the radius, within some hundredths of it.
const REACH: f32 = 1.5;
// The outer share of that an occluder fades over.
const FALLOFF: f32 = 0.2;
// How far a horizon falls back over one side's steps once the surface behind an occluder shows again: an occluder is
// as thick as it is seen to be long, not endless.
const THICKNESS: f32 = 0.35;

fn saturated(v: f32) -> f32 {
    return clamp(v, 0.0, 1.0);
}

fn is_orthographic() -> bool {
    return view.lens.x != 0.0;
}

// The view depth at a pixel of the view's rectangle, the nearest inside it; NOTHING where none is drawn (the far plane
// the geometry pass clears to, or 0).
fn depth_at(pixel: vec2i) -> f32 {
    let inside = clamp(pixel, vec2i(0), vec2i(view.rect.zw) - 1);
    let depth = textureLoad(view_depth, vec2i(view.rect.xy) + inside, 0).x;
    return select(depth, NOTHING, depth <= 0.0 || depth >= view.lens.y * 0.999);
}

// The view-space normal there; towards the eye where the surface has none.
fn normal_at(pixel: vec2i) -> vec3f {
    let normal = textureLoad(normals, vec2i(view.rect.xy) + pixel, 0).xyz;
    let size = dot(normal, normal);
    if (size < 0.01) {
        return vec3f(0.0, 0.0, -1.0);
    }
    return normal / sqrt(size);
}

// The view-space point at `depth` behind `at`, pixels from the rectangle's corner.
fn point_at(at: vec2f, depth: f32) -> vec3f {
    let across = at * view.place.xy + view.place.zw;
    return vec3f(across * select(depth, 1.0, is_orthographic()), depth);
}

// Metres a pixel covers at `depth`, along the view's x and y (y is up, so below 0).
fn metres_at(depth: f32) -> vec2f {
    return view.place.xy * select(depth, 1.0, is_orthographic());
}

// --- The depth's levels ---------------------------------------------------------------------------------------------

// One depth for four: the mean of those within reach of the farthest. A thin thing before a far wall leaves the wall, so
// what a level loses is never light.
fn depth_mean(depths: vec4f) -> f32 {
    let far = max(max(depths.x, depths.y), max(depths.z, depths.w));
    let reach = 0.75 * view.look.x;
    let weights = clamp((vec4f(reach) - (vec4f(far) - depths)) / (FALLOFF * reach), vec4f(0.0), vec4f(1.0));
    let sum = dot(weights, vec4f(1.0));
    if (is_orthographic()) {
        return dot(weights, depths) / sum;
    }
    return sum / dot(weights, vec4f(1.0) / depths);
}

// Level 0 at `texel`: the pixels it covers.
fn first_level(texel: vec2u) -> f32 {
    let at = vec2i(texel * view.work.z);
    if (view.work.z == 1u) {
        return depth_at(at);
    }
    return depth_mean(vec4f(depth_at(at), depth_at(at + vec2i(1, 0)), depth_at(at + vec2i(0, 1)), depth_at(at + vec2i(1, 1))));
}

var<workgroup> kept: array<array<f32, 8>, 8>;

fn mean_of(at: vec2u, apart: u32) -> f32 {
    return depth_mean(vec4f(kept[at.y][at.x], kept[at.y][at.x + apart], kept[at.y + apart][at.x], kept[at.y + apart][at.x + apart]));
}

@compute @workgroup_size(8, 8)
fn occlusion_chain(@builtin(global_invocation_id) texel: vec3u, @builtin(local_invocation_id) local: vec3u) {
    let at = local.xy;
    let layer = view.work.w;
    let first = first_level(texel.xy);
    textureStore(chain_0, texel.xy, layer, vec4f(first));
    kept[at.y][at.x] = first;
    workgroupBarrier();
    if (all(at % 2u == vec2u(0u))) {
        let mean = mean_of(at, 1u);
        textureStore(chain_1, texel.xy / 2u, layer, vec4f(mean));
        kept[at.y][at.x] = mean;
    }
    workgroupBarrier();
    if (all(at % 4u == vec2u(0u))) {
        let mean = mean_of(at, 2u);
        textureStore(chain_2, texel.xy / 4u, layer, vec4f(mean));
        kept[at.y][at.x] = mean;
    }
    workgroupBarrier();
    if (all(at == vec2u(0u))) {
        textureStore(chain_3, texel.xy / 8u, layer, vec4f(mean_of(at, 4u)));
    }
}

// --- The horizons ---------------------------------------------------------------------------------------------------

// The pixel texel `texel` looks from: of the four it covers another each frame, so in four every pixel had its own.
fn pixel_seen(texel: vec2u) -> vec2u {
    let turn = view.turn.x & 3u;
    let within = vec2u(turn & 1u, u32(turn == 1u || turn == 3u) ^ (turn >> 1u)) * (view.work.z - 1u);
    return min(texel * view.work.z + within, view.rect.zw - 1u);
}

// Interleaved gradient noise (Jimenez 2014) at `at`, moved on by `by` a frame.
fn noise_at(at: vec2u, by: f32) -> f32 {
    return fract(52.9829189 * fract(dot(vec2f(at), vec2f(0.06711056, 0.00583715))) + by * f32(view.turn.x & 63u));
}

// The point the chain holds `texels` from the view's corner, at the level for a step of `step_length` texels, or at the
// first where the view ends inside that level's texel.
fn sampled_point(texels: vec2f, step_length: f32) -> vec3f {
    let at = vec2u(texels);
    var level = u32(clamp(log2(step_length) - 2.8, 0.0, LEVELS_MOST));
    if (any(((at >> vec2u(level)) + 1u) * (view.work.z << level) > view.rect.zw)) {
        level = 0u;
    }
    let texel = at >> vec2u(level);
    let covers = view.work.z << level;
    let depth = textureLoad(chain, texel, view.work.w, level).x;
    // the middle of the pixels it is the mean of
    return point_at(0.5 * vec2f(texel * covers + min(texel * covers + covers, view.rect.zw)), depth);
}

// The cosine of the horizon the surface itself makes towards `there`, a point `distance` away whose cosine is `height`.
fn own_horizon(there: vec3f, distance: f32, height: f32, normal: vec3f, to_eye: vec3f) -> f32 {
    let facing = max(dot(normal, to_eye), 0.0);
    let along = dot(normal, there) - distance * height * facing;
    let across = facing * distance * sqrt(max(1.0 - height * height, 0.0));
    return -along / max(sqrt(across * across + along * along), 1.0e-12);
}

// The light of a slice from its axis to `horizon`, of a normal `n` from that axis (the paper's closed form, by the cosine).
fn arc(horizon: f32, n: f32) -> f32 {
    return 0.25 * (cos(n) + 2.0 * horizon * sin(n) - cos(2.0 * horizon - n));
}

// The cosine of the horizon from `centre` along `way`, texels on the screen, which starts at the surface's own, `low`.
//
// A texel's point stands beside the slice, not in it, and the horizon a tilted surface makes is another there: what
// counts is how far it is over the surface's own towards it. So a plane is open, whatever its angle to the eye.
fn horizon_along(start: vec2f, way: vec2f, reach: f32, offset: f32, centre: vec3f, normal: vec3f, to_eye: vec3f, low: f32) -> f32 {
    let steps = view.look.w;
    let back = 1.0 - pow(1.0 - THICKNESS, 1.0 / steps);
    var horizon = low;
    for (var i = 0.0; i < steps; i += 1.0) {
        let share = (i + offset) / steps;
        let step_length = 1.0 + share * sqrt(share) * (reach - 1.0);
        let at = start + way * step_length;
        if (any(at < vec2f(0.0)) || any(at >= vec2f(view.work.xy))) {
            break;
        }
        let there = sampled_point(at, step_length) - centre;
        let distance = max(length(there), 1.0e-6);
        let weight = saturated((REACH * view.look.x - distance) / (FALLOFF * REACH * view.look.x));
        let height = clamp(dot(there, to_eye) / distance, -1.0, 1.0);
        let over = max(height - own_horizon(there, distance, height, normal, to_eye), 0.0);
        let seen = min(low + over * weight, 1.0);
        if (seen >= horizon) {
            horizon = seen;
        } else {
            horizon = mix(horizon, seen, back * weight);
        }
    }
    return horizon;
}

// How far the horizons are looked for at `depth`, in texels: half the view at most, so the steps from a surface close to
// the eye fall inside it.
fn reach_at(depth: f32) -> f32 {
    let texels = REACH * view.look.x / (abs(metres_at(depth).x) * f32(view.work.z));
    return min(texels, 0.5 * f32(max(view.work.x, view.work.y)));
}

// What of the light from everywhere, by the cosine, reaches the surface at `pixel`. Where the radius is a few texels long
// it fades to all of it.
fn light_seen(pixel: vec2u, texel: vec2u, depth: f32, normal: vec3f) -> f32 {
    let reach = reach_at(depth);
    let near = smoothstep(1.0, 4.0, reach);
    if (near <= 0.0) {
        return 1.0;
    }
    let middle = vec2f(pixel) + 0.5;
    // towards the eye by what the stored depth may be off by: a plane is not its own occluder
    let centre = point_at(middle, depth * (1.0 - view.lens.z));
    let to_eye = select(normalize(-centre), vec3f(0.0, 0.0, -1.0), is_orthographic());
    let metres = metres_at(depth);
    let slices = view.look.z;
    // two noises that do not follow each other, over the picture or in time
    let turned = noise_at(texel, 0.618034);
    let offset = noise_at(texel.yx + 17u, 0.754878);
    let start = middle / f32(view.work.z);
    var open = 0.0;
    var seen = 0.0;
    for (var slice = 0.0; slice < slices; slice += 1.0) {
        let angle = (slice + turned) * PI / slices;
        let way = vec2f(cos(angle), sin(angle));
        let along = vec3f(way * metres, 0.0);
        let level = along - dot(along, to_eye) * to_eye;
        let axis = normalize(cross(level, to_eye));
        // the normal in the slice, and how much of it lies there
        let flat_normal = normal - axis * dot(normal, axis);
        let share = length(flat_normal);
        if (share < 1.0e-4) {
            continue;
        }
        let away = acos(saturated(dot(flat_normal, to_eye) / share));
        let n = select(-away, away, dot(level, flat_normal) >= 0.0);
        let ahead = acos(horizon_along(start, way, reach, offset, centre, normal, to_eye, cos(n + HALF_PI)));
        let behind = -acos(horizon_along(start, -way, reach, offset, centre, normal, to_eye, cos(n - HALF_PI)));
        seen += share * (arc(ahead, n) + arc(behind, n));
        open += share * (cos(n) + n * sin(n));
    }
    if (open <= 0.0) {
        return 1.0;
    }
    return mix(1.0, saturated(seen / open), near);
}

fn trace_at(texel: vec2u) -> vec2f {
    let pixel = pixel_seen(texel);
    let depth = depth_at(vec2i(pixel));
    if (depth >= NOTHING) {
        return vec2f(1.0, 0.0);
    }
    return vec2f(light_seen(pixel, texel, depth, normal_at(vec2i(pixel))), depth);
}

@compute @workgroup_size(8, 8)
fn occlusion_trace(@builtin(global_invocation_id) texel: vec3u) {
    if (all(texel.xy < view.work.xy)) {
        textureStore(traced_out, texel.xy, view.work.w, vec4f(trace_at(texel.xy), 0.0, 0.0));
    }
}

// --- The filter in space --------------------------------------------------------------------------------------------

// Whether `other` lies on the plane through `centre`: 1 on it, 0 from a tenth of the radius off it.
fn same_surface(centre: vec3f, normal: vec3f, other: vec3f) -> f32 {
    let slack = 0.1 * view.look.x + 0.5 * f32(view.work.z) * abs(metres_at(centre.z).x);
    return saturated(1.0 - abs(dot(normal, other - centre)) / slack);
}

// `traced` at `texel` and where its surface is; `w` 0 where nothing is drawn, or outside the view.
struct Texel {
    seen: f32,
    place: vec3f,
    there: bool,
    pixel: vec2f,
}

fn texel_at(texel: vec2i) -> Texel {
    if (any(texel < vec2i(0)) || any(texel >= vec2i(view.work.xy))) {
        return Texel(1.0, vec3f(0.0), false, vec2f(0.0));
    }
    let held = textureLoad(traced, texel, view.work.w, 0);
    let pixel = vec2f(pixel_seen(vec2u(texel))) + 0.5;
    return Texel(held.x, point_at(pixel, held.y), held.y > 0.0, pixel);
}

fn filter_at(texel: vec2u) -> vec2f {
    let own = texel_at(vec2i(texel));
    if (!own.there) {
        return vec2f(1.0, 0.0);
    }
    let normal = normal_at(vec2i(pixel_seen(texel)));
    var sum = 0.0;
    var weights = 0.0;
    for (var y = -2; y <= 2; y++) {
        for (var x = -2; x <= 2; x++) {
            let other = texel_at(vec2i(texel) + vec2i(x, y));
            if (!other.there) {
                continue;
            }
            let weight = f32((3 - abs(x)) * (3 - abs(y))) * same_surface(own.place, normal, other.place);
            sum += weight * other.seen;
            weights += weight;
        }
    }
    return vec2f(sum / weights, own.place.z);
}

@compute @workgroup_size(8, 8)
fn occlusion_filter(@builtin(global_invocation_id) texel: vec3u) {
    if (all(texel.xy < view.work.xy)) {
        textureStore(traced_out, texel.xy, view.work.w, vec4f(filter_at(texel.xy), 0.0, 0.0));
    }
}

// --- A pixel each, and the frames before ----------------------------------------------------------------------------

// What this frame says of a pixel: the mean of the texels of its surface about it, the least and the most of them, and
// how much of them there is (0: no texel has the surface; the mean is then the one nearest in depth).
struct Now {
    seen: f32,
    least: f32,
    most: f32,
    sure: f32,
}

fn seen_now(pixel: vec2u, centre: vec3f, normal: vec3f) -> Now {
    let middle = vec2f(pixel) + 0.5;
    let nearest = vec2i(pixel / view.work.z);
    var now = Now(0.0, 1.0, 0.0, 0.0);
    var closest = NOTHING;
    var otherwise = 1.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let other = texel_at(nearest + vec2i(x, y));
            if (!other.there) {
                continue;
            }
            let apart = abs(other.place.z - centre.z);
            if (apart < closest) {
                closest = apart;
                otherwise = other.seen;
            }
            let off = max(vec2f(1.0) - abs(other.pixel - middle) / (1.5 * f32(view.work.z)), vec2f(0.0));
            let weight = off.x * off.y * same_surface(centre, normal, other.place);
            if (weight > 0.0) {
                now.seen += weight * other.seen;
                now.least = min(now.least, other.seen);
                now.most = max(now.most, other.seen);
                now.sure += weight;
            }
        }
    }
    if (now.sure < 0.01) {
        return Now(otherwise, 0.0, 1.0, 0.0);
    }
    now.seen /= now.sure;
    now.sure = min(now.sure, 1.0);
    return now;
}

// What the frame before holds of a surface that was at `at` (pixels from the rectangle's corner), `depth` away give or
// take `slack`: x what it let through, y the frames in it, 0 for a surface it did not show.
fn seen_before(at: vec2f, depth: f32, slack: f32) -> vec2f {
    let corner = floor(at - 0.5);
    let part = at - 0.5 - corner;
    var sum = vec2f(0.0);
    var weights = 0.0;
    for (var i = 0; i < 4; i++) {
        let step = vec2i(i & 1, i >> 1u);
        let pixel = vec2i(corner) + step;
        if (any(pixel < vec2i(0)) || any(pixel >= vec2i(view.rect.zw))) {
            continue;
        }
        let held = textureLoad(history, vec2i(view.rect.xy) + pixel, 0);
        if (held.y <= 0.0 || abs(held.y - depth) > slack) {
            continue;
        }
        let share = mix(vec2f(1.0) - part, part, vec2f(step));
        let weight = share.x * share.y;
        sum += weight * held.xz;
        weights += weight;
    }
    if (weights < 0.05) {
        return vec2f(1.0, 0.0);
    }
    return sum / weights;
}

// This frame's word on a pixel and the frames' before it: x what the light let through is, y the frames in it.
fn blended(now: Now, before: vec2f) -> vec2f {
    if (before.y <= 0.0) {
        return vec2f(now.seen, now.sure);
    }
    // what an occluder left behind goes at once: the past is held to what the surface about the pixel says now
    let held = clamp(before.x, now.least - 0.03, now.most + 0.03);
    let frames = min(before.y, view.lens.w - 1.0) * saturated(1.0 - 4.0 * abs(held - before.x));
    let share = max(now.sure, 0.1) / (frames + 1.0);
    return vec2f(mix(held, now.seen, share), frames + now.sure);
}

// How much the depth of the plane through `centre` changes over a pixel.
fn slope_at(centre: vec3f, normal: vec3f) -> f32 {
    let ray = select(centre / centre.z, vec3f(0.0, 0.0, 1.0), is_orthographic());
    let turned = abs(normal.x * view.place.x) + abs(normal.y * view.place.y);
    return select(centre.z, 1.0, is_orthographic()) * turned / max(abs(dot(normal, ray)), 0.02);
}

// The pixel, whole: x what the light let through is, y the depth (0: nothing drawn), z the frames in it.
fn resolved_at(pixel: vec2u) -> vec3f {
    let depth = depth_at(vec2i(pixel));
    if (depth >= NOTHING) {
        return vec3f(1.0, 0.0, 0.0);
    }
    let normal = normal_at(vec2i(pixel));
    let middle = vec2f(pixel) + 0.5;
    let centre = point_at(middle, depth);
    let now = seen_now(pixel, centre, normal);
    var before = vec2f(1.0, 0.0);
    if (view.turn.y != 0u) {
        let size = vec2f(view.rect.zw);
        let clip = view.to_previous * vec4f(centre, 1.0);
        // where it was: by the velocity the geometry pass wrote, half the way in the clip space's units
        let motion = textureLoad(velocity, vec2i(view.rect.xy + pixel), 0).xy;
        let at = middle + motion * vec2f(size.x, -size.y);
        let still = (vec2f(0.5) + vec2f(0.5, -0.5) * clip.xy / clip.w) * size;
        // of a thing that moved, how far away it was is not known so well
        let moved = saturated(distance(at, still) - 0.5);
        let slack = depth * mix(0.01, 0.05, moved) + slope_at(centre, normal);
        before = seen_before(at, dot(clip, view.previous_depth), slack);
    }
    let made = blended(now, before);
    return vec3f(made.x, depth, made.y);
}

// What the indirect light is multiplied by: `seen` to the power the settings' intensity is. A power of 0 is 1.
fn darkened(seen: f32) -> f32 {
    return exp2(view.look.y * log2(max(seen, 1.0e-4)));
}

@vertex
fn vertex_screen(@builtin(vertex_index) corner: u32) -> @builtin(position) vec4f {
    return vec4f(f32(corner & 1u) * 4.0 - 1.0, f32(corner >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

struct ResolveOut {
    // The layer of `screen_light`.
    @location(0) light: vec4f,
    @location(1) history: vec4f,
}

@fragment
fn fragment_resolve(@builtin(position) position: vec4f) -> ResolveOut {
    let made = resolved_at(vec2u(position.xy) - view.rect.xy);
    return ResolveOut(vec4f(vec3f(darkened(made.x)), 1.0), vec4f(made, 0.0));
}
