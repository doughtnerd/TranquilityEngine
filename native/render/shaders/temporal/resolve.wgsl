// The temporal anti-aliasing (CM4, task D10′): a camera's picture is moved by part of a pixel, another each frame
// (`View.jitter`), and what a pixel shows is the mean of what its frames saw. After Karis 2014, "High Quality Temporal
// Supersampling" (Unreal's), with the running mean of Epic's Temporal Super Resolution: as many frames as a pixel has, 16
// at most, fewer while it moves.
//
//   - It is run on the scene's light before everything that is done to a picture, in the light's own range; its samples are
//     weighed by one over one plus their brightness, so a pixel half of which is a lamp is not a lamp.
//   - What was seen before is found by the motion of the nearest surface of the nine pixels around, so an edge goes with
//     what is in front; where nothing was drawn, by the camera's alone.
//   - It is held to what the pixels around show now: in a box of their brightness and two differences of colour, the mean
//     of that of the nine and that of the five in a cross, drawn towards this frame's colour until it is inside.
//   - Where it nearly leaves that box this frame's share is small: a line thinner than a pixel is there in one frame and
//     not in the next, and would flicker. (It is steady then, and fainter than it should be: one thinner than about three
//     quarters of a pixel that runs along the pixels all but goes, as in every anti-aliasing that is held to such a box.)
//   - A picture drawn smaller than it is shown goes through the same: a pixel shown counts the samples of the frame by how
//     near it they fell, in its own pixels, and has as much of a sample from them as a picture of its own size would have
//     given (Epic counts a history's samples a pixel shown the same way, `r.TSR.History.SampleCount`). What was seen before
//     is held to the pixels drawn around it. A pixel that has nothing yet shows the samples about it, smoothed.
//   - What is thinner than a pixel drawn is in some frames and missed by others, whose box would take it away. Epic keeps
//     a detected line of high contrast for some frames and eases the box there (TSR's thin geometry detection); how it
//     finds one isn't told, so the test and how long it lasts are FSR 2's locks' (`ffx_fsr2_lock.h`, MIT): a pixel
//     brighter or darker than all about it but its like, which don't fill a square with it, seen twice in a turn of the
//     places the picture is moved over.
//   - It is not taken where a surface that stood in front has gone (all nine depths there are nearer than this one's would
//     have been), past the picture's edge, or after a cut.
//   - It is kept in halves, whose steps are wider than a sixteenth of what is left to go once a pixel is nearly there. So
//     it is rounded up or down by chance, as often up as it is far along a step: to the nearest, or down as a device may
//     store it, it would stay a level of 255 from its light, and what stood before the sky would never leave it.
//
// What Epic's pass has and this has not is in `docs/decisions/0821`.
//
// `render-shader/tests/temporal.rs` runs it on the CPU.

struct View {
    // The rectangle it was drawn in, in pixels: x, y, width, height.
    rect: vec4f,
    // xy: how far this frame's picture is moved, in the pixels drawn, y down. z: what its light is multiplied by before the tone map.
    // w: 1 when the frame before's is this view's.
    jitter: vec4f,
    // A drawn pixel's place in its target to the x and y a metre ahead: `pixel * place.xy + place.zw`.
    place: vec4f,
    // A place in the view, w 1, to the depth it had in the frame before, had it stood still.
    depth_before: vec4f,
    // A shown pixel's place in its target, of a picture that is moved by nothing, to where the frame before saw what is endlessly
    // far there: the clip space's x, y and w, as `(away_x * x + away_y * y + away).xyz`. And `away.w`: the depth from
    // which on nothing was drawn.
    away_x: vec4f,
    away_y: vec4f,
    away: vec4f,
    // x: this frame's turn in what is left to chance, 0 to 1: the golden ratio's multiples, which fill it evenly.
    turn: vec4f,
    // The rectangle it is shown in, and the frame before's was: `rect`, or a larger one.
    shown: vec4f,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var linear_edge: sampler;
@group(0) @binding(2) var seen: texture_2d<f32>;
@group(0) @binding(3) var view_depth: texture_2d<f32>;
@group(0) @binding(4) var velocity: texture_2d<f32>;
@group(0) @binding(5) var before: texture_2d<f32>;
@group(0) @binding(6) var before_kept: texture_2d<u32>;
@group(0) @binding(7) var resolved: texture_storage_2d<rgba16float, write>;
// The depth, a half; how many samples are in the mean, ten bits; and how long a thin thing is still kept, six: see
// `packed`.
@group(0) @binding(8) var kept: texture_storage_2d<r32uint, write>;

// The frames in the mean at most, of a picture drawn at its own size, and of any other as many samples a pixel shown:
// Epic's `r.TSR.History.SampleCount`. And where the picture moves by a pixel a frame or more: a mean of more is a smear (`r.TSR.Velocity.WeightClampingSampleCount`).
const FRAMES: f32 = 16.0;
const FRAMES_MOVING: f32 = 4.0;
// A sample's weight a distance off in pixels, exp(-FALL d^2): the Gaussian that is nearest to a Blackman-Harris filter
// 3.3 pixels wide (Karis 2014).
const FALL: f32 = 2.29;
// What is as far as anything can be: the most a half holds, rounded down.
const FAR: f32 = 60000.0;
// How much nearer than it should have been a depth is of another surface.
const GONE: f32 = 0.95;
// The box is this much wider each way, of the root of the brightness (about three levels of 255 of a picture): the noise
// of light gathered from few rays moves the pixels of a wall together, and a box of them alone would pass it on.
const SLACK: f32 = 0.015;
// The part of the box, from its edge, where this frame's share falls, and to what part of it.
const EDGE: f32 = 0.5;
const SHARE_AT_EDGE: f32 = 0.25;
const MOST: f32 = 65000.0;
// Two pixels are alike where neither is this many times as bright as the other (1.05 of the sixth root: FSR 2's).
const ALIKE: f32 = 1.34;
// The samples a pixel shown gets while the picture goes once over its places.
const TURN: f32 = 8.0;

fn brightness(c: vec3f) -> f32 {
    return dot(c, vec3f(0.25, 0.5, 0.25));
}

// Light to what is averaged, and back: one over one plus its brightness (Karis 2014).
fn weighed(light: vec3f) -> vec3f {
    return light / (1.0 + brightness(light));
}

fn unweighed(c: vec3f) -> vec3f {
    return c / max(1.0 - brightness(c), 1e-5);
}

// Red, green and blue to brightness and two differences (YCoCg), and back.
fn parted(c: vec3f) -> vec3f {
    return vec3f(brightness(c), 0.5 * (c.x - c.z), 0.5 * c.y - 0.25 * (c.x + c.z));
}

fn joined(c: vec3f) -> vec3f {
    let rest = c.x - c.z;
    return vec3f(rest + c.y, c.x + c.z, rest - c.y);
}

// A pixel the view is shown in, the nearest inside it.
fn inside_shown(pixel: vec2i) -> vec2i {
    let first = vec2i(view.shown.xy);
    return clamp(pixel, first, first + vec2i(view.shown.zw) - 1);
}

// A pixel the view was drawn in, the nearest inside it.
fn inside(pixel: vec2i) -> vec2i {
    let first = vec2i(view.rect.xy);
    return clamp(pixel, first, first + vec2i(view.rect.zw) - 1);
}

// The light there, its alpha as it is. (What is no number, or none a light can be, is no light.)
fn light_at(pixel: vec2i) -> vec4f {
    let light = textureLoad(seen, pixel, 0);
    return vec4f(clamp(light.xyz, vec3f(0.0), vec3f(MOST)), light.w);
}

// The depth there, FAR where nothing was drawn (the far plane the geometry pass clears to, or 0).
fn depth_at(pixel: vec2i) -> f32 {
    let depth = textureLoad(view_depth, pixel, 0).x;
    return select(min(depth, FAR), FAR, depth <= 0.0 || depth >= view.away.w);
}

// What is nearest of the nine pixels about `at`: the pixel, and its depth.
struct Nearest {
    pixel: vec2i,
    depth: f32,
}

fn nearest_about(at: vec2i) -> Nearest {
    var found = Nearest(at, depth_at(at));
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let pixel = inside(at + vec2i(x, y));
            let depth = depth_at(pixel);
            if (depth < found.depth) {
                found = Nearest(pixel, depth);
            }
        }
    }
    return found;
}

// Where the frame before showed what is at `middle` now, in the pixels shown (xy), and how deep, had it stood still (z). A
// depth of 0: it did not. `at`: the pixel drawn that is nearest to it.
fn place_before(middle: vec2f, at: vec2i) -> vec3f {
    let front = nearest_about(at);
    if (front.depth < FAR) {
        // half the way in the clip space's units, whose y goes up; neither frame's move is in it
        let moved = textureLoad(velocity, front.pixel, 0).xy * vec2f(view.shown.z, -view.shown.w);
        let ahead = (vec2f(front.pixel) + 0.5) * view.place.xy + view.place.zw;
        return vec3f(middle + moved, dot(vec4f(ahead * front.depth, front.depth, 1.0), view.depth_before));
    }
    let clip = (view.away_x * middle.x + view.away_y * middle.y + view.away).xyz;
    if (clip.z <= 0.0) {
        return vec3f(0.0);
    }
    return vec3f(view.shown.xy + (vec2f(0.5) + vec2f(0.5, -0.5) * clip.xy / clip.z) * view.shown.zw, FAR);
}

// How many samples' mean is at `place` of the frame before, 0 where it is of another surface: one that stood in front of
// what was `depth` deep. And how long a thin thing there is still kept.
fn frames_before(place: vec2f, depth: f32) -> vec2f {
    let at = vec2i(floor(place));
    var deepest = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            deepest = max(deepest, unpack2x16float(textureLoad(before_kept, inside_shown(at + vec2i(x, y)), 0).x & 0xFFFFu).x);
        }
    }
    let rest = textureLoad(before_kept, inside_shown(at), 0).x >> 16u;
    let found = vec2f(f32(rest & 1023u), f32(rest >> 10u)) / vec2f(63.0, 31.5);
    return select(found, vec2f(0.0), deepest < min(depth, FAR) * GONE);
}

// The same, as it is kept. `chance`: 0 to 1, by which what is left of a thin thing goes up or down to what six bits hold.
fn packed(depth: f32, frames: f32, thin: f32, chance: f32) -> u32 {
    let rest = u32(frames * 63.0 + 0.5) | (u32(min(thin * 31.5 + chance, 63.0)) << 10u);
    return (pack2x16float(vec2f(depth, 0.0)) & 0xFFFFu) | (rest << 16u);
}

fn before_at(place: vec2f) -> vec4f {
    let edge = view.shown.xy + 0.5;
    let held = clamp(place, edge, edge + view.shown.zw - 1.0);
    return textureSampleLevel(before, linear_edge, held / vec2f(textureDimensions(before)), 0.0);
}

// The picture of the frame before at `place`, by a Catmull-Rom spline through its pixels: a bilinear read smooths a little
// each frame, and over the frames a lot. Five reads, the corners left out (Jimenez 2016, "Filmic SMAA").
fn smooth_before(place: vec2f) -> vec4f {
    let base = floor(place - 0.5) + 0.5;
    let f = place - base;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let first = base - 1.0;
    let middle = base + w2 / w12;
    let last = base + 2.0;
    let whole = w12.x * w12.y;
    let left = w0.x * w12.y;
    let right = w3.x * w12.y;
    let above = w12.x * w0.y;
    let below = w12.x * w3.y;
    let sum = before_at(middle) * whole + before_at(vec2f(first.x, middle.y)) * left
        + before_at(vec2f(last.x, middle.y)) * right + before_at(vec2f(middle.x, first.y)) * above
        + before_at(vec2f(middle.x, last.y)) * below;
    return max(sum / (whole + left + right + above + below), vec4f(0.0));
}

// The four squares of two by two that hold the middle one of nine pixels, a bit each, row by row.
const SQUARES = vec4u(0x01Bu, 0x036u, 0x0D8u, 0x1B0u);

// What the pixels about a place show now.
struct Around {
    // The picture there, moved back to its place, and its alpha: brightness and two differences of colour.
    now: vec4f,
    // What fell so near the place that it is of the pixel shown there, and how much of a sample that is: `now` and 1 in a
    // picture drawn at its own size.
    near: vec4f,
    sample: f32,
    // The box what was seen before is held to, and that of the alpha.
    least: vec3f,
    most: vec3f,
    alphas: vec2f,
    // Whether the pixel drawn is of something thinner than two.
    thin: bool,
}

// `at`: the pixel drawn that is nearest to the place; `first`: from the place to what that pixel shows, in the pixels drawn.
fn around(at: vec2i, first: vec2f) -> Around {
    let finer = view.shown.zw / view.rect.zw;
    var sum = vec4f(0.0);
    var weights = 0.0;
    var near = vec4f(0.0);
    var nears = 0.0;
    var least = vec4f(MOST);
    var most = vec4f(-MOST);
    var least_cross = vec4f(MOST);
    var most_cross = vec4f(-MOST);
    let own = brightness(weighed(light_at(inside(at)).xyz * view.jitter.z));
    // the pixels that are its like, a bit each, and the brightness of those that aren't
    var alike = 0u;
    var others = vec2f(MOST, 0.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let light = light_at(inside(at + vec2i(x, y)));
            let c = vec4f(parted(weighed(light.xyz * view.jitter.z)), light.w);
            let off = first + vec2f(f32(x), f32(y));
            let weight = exp(-FALL * dot(off, off));
            sum += c * weight;
            weights += weight;
            let off_shown = off * finer;
            let weight_shown = exp(-FALL * dot(off_shown, off_shown));
            near += c * weight_shown;
            nears += weight_shown;
            least = min(least, c);
            most = max(most, c);
            if (max(c.x, own) <= ALIKE * min(c.x, own)) {
                alike |= 1u << u32(3 * y + x + 4);
            } else {
                others = vec2f(min(others.x, c.x), max(others.y, c.x));
            }
            if (x == 0 || y == 0) {
                least_cross = min(least_cross, c);
                most_cross = max(most_cross, c);
            }
        }
    }
    let now = sum / weights;
    let slack = SLACK * sqrt(max(now.x, 0.0));
    return Around(now, near / nears, min(nears / weights, 1.0), min(0.5 * (least + least_cross), now).xyz - slack,
        max(0.5 * (most + most_cross), now).xyz + slack, vec2f(least.w, most.w),
        (own > others.y || own < others.x) && !any((vec4u(alike) & SQUARES) == SQUARES));
}

// `old` drawn towards `now` until it is in the box.
fn held_to(now: vec3f, old: vec3f, least: vec3f, most: vec3f) -> vec3f {
    let way = old - now;
    let room = max(select(now - least, most - now, way > vec3f(0.0)), vec3f(1e-6));
    let past = abs(way) / room;
    return now + way / max(max(past.x, max(past.y, past.z)), 1.0);
}

// The part of its share this frame keeps where `old` is the brightness of what is held: all of it in the box's middle,
// little at its edge, and all where the pixels around are as good as one colour.
fn share_kept(old: f32, least: f32, most: f32, now: f32) -> f32 {
    let wide = most - least;
    let slack = 2.0 * SLACK * sqrt(max(now, 0.0));
    let differs = saturate((wide - slack) / max(slack, 1e-6) - 1.0);
    let inner = saturate(min(old - least, most - old) / max(0.5 * EDGE * wide, 1e-6));
    return 1.0 - differs * (1.0 - SHARE_AT_EDGE) * (1.0 - inner);
}

struct Made {
    light: vec4f,
    // How many samples are in it: of a picture drawn at its own size, one a frame.
    frames: f32,
    // How long a thin thing there is still kept: 1 and more, in turns of the picture's places; up to 1, one was seen once.
    thin: f32,
}

// A mean, its alpha last, as the light it is of.
fn light_of(mean: vec4f) -> vec4f {
    let light = unweighed(max(joined(mean.xyz), vec3f(0.0))) / view.jitter.z;
    return vec4f(min(light, vec3f(MOST)), mean.w);
}

// What the pixel shown at `at` shows.
fn made_at(at: vec2i) -> Made {
    let middle = vec2f(at) + 0.5;
    let drawn = nearest_drawn(at);
    let here = around(drawn, vec2f(drawn) + 0.5 - view.jitter.xy - drawn_place(middle));
    // (of the pixel shown only where the pixel drawn fell on it)
    let to = abs(drawn_place(middle) + view.jitter.xy - vec2f(drawn) - 0.5) * view.shown.zw;
    let thin = here.thin && all(to <= 0.5 * view.rect.zw);
    let alone = Made(light_of(here.now), here.sample, f32(thin));
    if (view.jitter.w == 0.0) {
        return alone;
    }
    let was = place_before(middle, drawn);
    if (was.z <= 0.0 || any(was.xy < view.shown.xy) || any(was.xy > view.shown.xy + view.shown.zw)) {
        return alone;
    }
    let speed = distance(was.xy, middle);
    let found = frames_before(was.xy, was.z);
    let frames = min(found.x, mix(FRAMES, FRAMES_MOVING, saturate(speed)) - here.sample);
    if (frames <= 0.0) {
        return alone;
    }
    let left = select(max(found.y - here.sample / TURN, 0.0), select(1.0, 2.0, found.y > 0.0), thin);
    let free = saturate(4.0 * (left - 1.0));
    let old = smooth_before(was.xy);
    let seen_before = parted(weighed(old.xyz * view.jitter.z));
    let held = held_to(here.now.xyz, seen_before, here.least, here.most);
    let part = mix(share_kept(held.x, here.least.x, here.most.x, here.now.x), 1.0, free);
    let kept = vec4f(mix(held, seen_before, free), clamp(old.w, here.alphas.x, here.alphas.y));
    let share = part * here.sample / (frames + here.sample);
    return Made(light_of(mix(kept, here.near, share)), frames + here.sample, left);
}

// A place among the pixels shown, among those drawn.
fn drawn_place(place: vec2f) -> vec2f {
    return view.rect.xy + (place - view.shown.xy) * (view.rect.zw / view.shown.zw);
}

// The pixel drawn that shows what is nearest to the middle of the pixel shown at `at`.
fn nearest_drawn(at: vec2i) -> vec2i {
    return inside(vec2i(floor(drawn_place(vec2f(at) + 0.5) + view.jitter.xy)));
}

@compute @workgroup_size(8, 8)
fn cs_resolve(@builtin(global_invocation_id) id: vec3u) {
    if (any(vec2f(id.xy) >= view.shown.zw)) {
        return;
    }
    let at = vec2i(view.shown.xy) + vec2i(id.xy);
    let made = made_at(at);
    let chance = chances(at);
    textureStore(resolved, at, halved(made.light, chance));
    textureStore(kept, at, vec4u(packed(depth_at(nearest_drawn(at)), made.frames, made.thin, chance.x), 0u, 0u, 0u));
}

// Numbers of 0 up to 1, one for each of four values of a pixel, others the next frame (Jimenez 2014's interleaved gradient
// noise, turned).
fn chances(at: vec2i) -> vec4f {
    let first = fract(52.9829189 * fract(dot(vec2f(at), vec2f(0.06711056, 0.00583715))));
    return fract(vec4f(0.0, 0.25, 0.5, 0.75) + first + view.turn.x);
}

// `c`, which is not below 0, as a half holds it: one of the two nearest, the upper where `chance` is past what is left to
// it. What a half holds stays.
fn halved(c: vec4f, chance: vec4f) -> vec4f {
    // (ten bits below the value's own power of two; below 2^-14 a half's steps are all one size)
    let step = bitcast<vec4f>((max(bitcast<vec4u>(c) >> vec4u(23u), vec4u(113u)) - 10u) << vec4u(23u));
    return floor(c / step + chance) * step;
}

// A view whose picture is not moved, in a target with one whose is: as it is, or stretched.
@compute @workgroup_size(8, 8)
fn cs_copy(@builtin(global_invocation_id) id: vec3u) {
    if (any(vec2f(id.xy) >= view.shown.zw)) {
        return;
    }
    let at = vec2i(view.shown.xy) + vec2i(id.xy);
    let place = drawn_place(vec2f(at) + 0.5);
    if (all(view.rect.zw == view.shown.zw)) {
        textureStore(resolved, at, textureLoad(seen, vec2i(floor(place)), 0));
    } else {
        let held = clamp(place, view.rect.xy + 0.5, view.rect.xy + view.rect.zw - 0.5);
        textureStore(resolved, at, textureSampleLevel(seen, linear_edge, held / vec2f(textureDimensions(seen)), 0.0));
    }
    textureStore(kept, at, vec4u(0u));
}
