// Planar reflections (CM4, task D13c; ADR 0785): from a mirror's picture, which the frame's own passes drew from the
// mirrored camera, to what each pixel of a camera mirrors (`render-core/src/passes/planar`), as Unreal composites a
// `PlanarReflection` over the reflection environment. Two passes:
//
//   cs_blur      a level of the picture from the one above it, by the binomial [1 3 3 1] / 8 each way: a rough
//                surface reads further down
//   fs_resolve   a triangle a picture and a view, inside what the picture's receivers cover: the light a pixel
//                mirrors, times its weight, and that weight
//
// WHICH MIRROR A PIXEL TAKES. Of the view's receivers (a rectangle and how far off its plane a surface may lie) those
// that hold the pixel, that its normal faces and whose roughness it does not pass; of these the one whose plane is
// nearest, and of two as near the first. So a pixel reads one picture, whatever else overlaps there, and a draw of
// another picture leaves it alone.
//
// WHERE IT READS. The picture was drawn with the camera mirrored in the plane, so what lies along a pixel's reflected ray
// `r` is where `p + r t` lands in it. On a flat mirror that is one texel for every `t`; a bent normal (ripples, a normal
// map) moves it along the ray, whose length is taken as the eye's distance, so that the bend keeps its size on screen.
//
// WHERE IT HAS NO ANSWER (a weight of 0) the surface keeps its probes, then the environment
// (`lighting/screen.wgsl`, `planar_reflection`).

struct PlanarView {
    // The view's rectangle in its target, in pixels from the top left: x, y, width, height.
    rect: vec4u,
    // A pixel's place from the rectangle's corner, y down, to the view's x and y: `pixel * place.xy + place.zw`, a metre
    // away in a perspective view and as it is in an orthographic one.
    place: vec4f,
    // x: 1 for an orthographic view. y: the picture bound. z, w: the view's first receiver and how many it has.
    which: vec4u,
    // The view to the world.
    world: mat4x4f,
    // The world to the picture's clip space.
    into: mat4x4f,
    // x: the pixels of the picture a metre spans, a metre from its eye. y: its coarsest level. z: the share of itself the
    // stored view depth may be off by. w: the view's far plane.
    chain: vec4f,
}

struct Receiver {
    // The mirror's plane: its unit normal and the distance, above 0 in front.
    plane: vec4f,
    // The point's x and y in the mirror's rectangle, metres from its middle: `dot(along.xyz, p) + along.w`.
    along: vec4f,
    up: vec4f,
    // Half the width, half the height, how far off the plane a surface may lie, the strength of the reflection.
    size: vec4f,
    // x: the roughest surface that reads it. y: its picture. z: 1 where a rough surface reads a blurred level.
    look: vec4f,
}

@group(0) @binding(0) var<uniform> view: PlanarView;
@group(0) @binding(1) var<storage, read> receivers: array<Receiver>;
@group(0) @binding(2) var view_depth: texture_2d<f32>;
// With the decals in them.
@group(0) @binding(3) var normals: texture_2d<f32>;
@group(0) @binding(4) var reflectivity: texture_2d<f32>;
@group(0) @binding(5) var picture: texture_2d<f32>;
@group(0) @binding(6) var trilinear: sampler;

// A level of the picture and the one under it (`cs_blur`).
@group(0) @binding(7) var above: texture_2d<f32>;
@group(0) @binding(8) var linear: sampler;
@group(0) @binding(9) var below: texture_storage_2d<rgba16float, write>;

// The share of the thickness from which a surface off the plane fades out, as Unreal's (`DistanceFromPlaneFadeoutStart`
// 60 and `DistanceFromPlaneFadeoutEnd` 100).
const FADE_FROM: f32 = 0.6;
// The border of the rectangle a reflection fades out over: this share of the thickness, and no more of half a side.
const BORDER: f32 = 0.4;
const BORDER_SHARE: f32 = 0.025;
// The cosine between a surface's normal and the mirror's from which it is whole.
const FACING: f32 = 0.2;
// The last share of a mirror's roughest surface over which it fades out.
const ROUGH_SHARE: f32 = 0.2;
// How far past the picture's edge a bent ray is still answered, by the edge's texel, fading: a share of its side.
const PAST_EDGE: f32 = 0.05;
// The least length of the reflected ray a bend is measured at, metres.
const RAY_LEAST: f32 = 1.0;
// How far from the mirror what it shows is taken to be, as a share of the eye's distance, for the level a rough surface
// reads.
const BLUR_DISTANCE: f32 = 0.5;

fn saturated(v: f32) -> f32 {
    return clamp(v, 0.0, 1.0);
}

// --- The chain ------------------------------------------------------------------------------------------------------

// A texel of the level `below`: four bilinear reads three quarters of a texel off are the sixteen texels' binomial
// weights.
fn blurred(texel: vec2u) -> vec4f {
    let at = (vec2f(texel) + 0.5) / vec2f(textureDimensions(below));
    let off = 0.75 / vec2f(textureDimensions(above));
    var sum = textureSampleLevel(above, linear, at + vec2f(-off.x, -off.y), 0.0);
    sum += textureSampleLevel(above, linear, at + vec2f(off.x, -off.y), 0.0);
    sum += textureSampleLevel(above, linear, at + vec2f(-off.x, off.y), 0.0);
    sum += textureSampleLevel(above, linear, at + off, 0.0);
    return 0.25 * sum;
}

@compute @workgroup_size(8, 8)
fn cs_blur(@builtin(global_invocation_id) id: vec3u) {
    if (all(id.xy < textureDimensions(below))) {
        textureStore(below, id.xy, blurred(id.xy));
    }
}

// --- What a pixel mirrors -------------------------------------------------------------------------------------------

// How much a surface at `point`, facing `normal`, of `roughness` (perceptual) reads of the mirror `r`, 0 to 1. `slack`:
// how far along the ray from the eye the point may be off, as a vector.
fn received(r: Receiver, point: vec3f, normal: vec3f, roughness: f32, slack: vec3f) -> f32 {
    let off = abs(dot(r.plane.xyz, point) + r.plane.w) - abs(dot(r.plane.xyz, slack));
    let thick = max(r.size.z, 1.0e-4);
    let across = vec2f(dot(r.along.xyz, point) + r.along.w, dot(r.up.xyz, point) + r.up.w);
    let inside = r.size.xy - abs(across);
    let facing = dot(r.plane.xyz, normal);
    if (off >= thick || min(inside.x, inside.y) <= 0.0 || facing <= 0.0 || roughness > r.look.x) {
        return 0.0;
    }
    let border = max(min(vec2f(BORDER * thick), BORDER_SHARE * r.size.xy), vec2f(1.0e-5));
    let edges = clamp(inside / border, vec2f(0.0), vec2f(1.0));
    var weight = saturated((thick - off) / ((1.0 - FADE_FROM) * thick)) * edges.x * edges.y * saturated(facing / FACING);
    if (r.look.x < 1.0) {
        weight *= saturated((r.look.x - roughness) / (ROUGH_SHARE * max(r.look.x, 1.0e-4)));
    }
    return weight;
}

// The receiver a pixel takes, of the view's: its place, and how much of it; a weight of 0 for none.
struct Taken {
    receiver: u32,
    weight: f32,
}

fn taken(point: vec3f, normal: vec3f, roughness: f32, slack: vec3f) -> Taken {
    var best = Taken(0u, 0.0);
    var nearest = 1.0e30;
    for (var at = view.which.z; at < view.which.z + view.which.w; at++) {
        let r = receivers[at];
        let off = abs(dot(r.plane.xyz, point) + r.plane.w);
        if (off < nearest) {
            let weight = received(r, point, normal, roughness, slack);
            if (weight > 0.0) {
                nearest = off;
                best = Taken(at, weight);
            }
        }
    }
    return best;
}

// Where the light that `point` reflects along `ray`, `far` metres from its eye, is in the picture: u and v from its top
// left, and how much of an answer that is.
fn looked_up(point: vec3f, ray: vec3f, far: f32) -> vec3f {
    let clip = view.into * vec4f(point + ray * max(far, RAY_LEAST), 1.0);
    if (clip.w <= 0.0) {
        return vec3f(0.0);
    }
    let at = clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5;
    let past = max(max(-at.x, at.x - 1.0), max(-at.y, at.y - 1.0));
    return vec3f(clamp(at, vec2f(0.0), vec2f(1.0)), 1.0 - saturated(past / PAST_EDGE));
}

// The level a surface of `roughness` reads: the wider its lobe, the more texels one of its pixels mirrors.
fn blurred_level(roughness: f32) -> f32 {
    return clamp(log2(1.0 + roughness * roughness * BLUR_DISTANCE * view.chain.x), 0.0, view.chain.y);
}

@vertex
fn vs_screen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// The read of the picture at a pixel (from the rectangle's corner): u, v, the level, and the light's strength in the
// weight's place, with the weight beside it.
struct Read {
    at: vec3f,
    weight: f32,
    strength: f32,
}

fn read_at(pixel: vec2u) -> Read {
    let none = Read(vec3f(0.0), 0.0, 0.0);
    let texel = view.rect.xy + pixel;
    let depth = textureLoad(view_depth, texel, 0).x;
    let laid = textureLoad(normals, texel, 0).xyz;
    let size = dot(laid, laid);
    // nothing is drawn there (the far plane, or 0), or what is has no normal
    if (depth <= 0.0 || depth >= view.chain.w * 0.999 || size < 0.01) {
        return none;
    }
    let flat_view = view.which.x != 0u;
    let across = (vec2f(pixel) + 0.5) * view.place.xy + view.place.zw;
    // from the eye, or, in an orthographic view, from the plane through it
    let there = vec4f(across * select(depth, 1.0, flat_view), depth, 1.0);
    let seen = select(there.xyz, vec3f(0.0, 0.0, depth), flat_view);
    let point = (view.world * there).xyz;
    let along = (view.world * vec4f(seen, 0.0)).xyz;
    let normal = normalize((view.world * vec4f(laid, 0.0)).xyz);
    let roughness = 1.0 - textureLoad(reflectivity, texel, 0).w;
    let found = taken(point, normal, roughness, along * view.chain.z);
    if (found.weight <= 0.0) {
        return none;
    }
    let r = receivers[found.receiver];
    if (u32(r.look.y) != view.which.y) {
        return none;
    }
    let far = length(along);
    let at = looked_up(point, reflect(along / far, normal), far);
    let level = select(0.0, blurred_level(roughness), r.look.z != 0.0);
    return Read(vec3f(at.xy, level), found.weight * at.z, r.size.w);
}

@fragment
fn fs_resolve(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let read = read_at(vec2u(position.xy) - view.rect.xy);
    if (read.weight <= 0.0) {
        discard;
    }
    // the picture's alpha is where it has light at all: a sky the environment stands for is left to it
    let light = textureSampleLevel(picture, trilinear, read.at.xy, read.at.z) * read.weight;
    return vec4f(light.rgb * read.strength, light.a);
}
