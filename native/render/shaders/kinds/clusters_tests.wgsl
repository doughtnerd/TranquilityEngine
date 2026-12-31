// The clusters' cull tests (task D8b'): `render-core/src/clusters/twin.rs`' functions of the same names, line for
// line. They read the module's `view` (the repetition's block), `instances`, `pyramid` and `late_state`.
//
// From `src/engine/render/clusters/kernels/shared.ts`, with the pyramid the core builds
// (`passes/kinds/pyramid.rs`): its level 0 is half the view's depth, row 0 the top of the picture, device depth.

fn to_world(m: mat4x4f, lo: vec3f, hi: vec3f) -> Bounds {
    let centre = (m * vec4f((lo + hi) * 0.5, 1.0)).xyz;
    let e = (hi - lo) * 0.5;
    let extent = abs(m[0].xyz) * e.x + abs(m[1].xyz) * e.y + abs(m[2].xyz) * e.z;
    return Bounds(centre - extent, centre + extent);
}

fn in_planes(b: Bounds) -> bool {
    let count = min(view.plane_count, MAX_PLANES);
    for (var p = 0u; p < count; p++) {
        let plane = view.planes[p];
        if (dot(plane.xyz, select(b.lo, b.hi, plane.xyz >= vec3f(0.0))) + plane.w + 0.001 < 0.0) {
            return false;
        }
    }
    return true;
}

fn big_enough(b: Bounds) -> bool {
    let least = view.min_size;
    if (least <= 0.0) {
        return true;
    }
    let half = (b.hi - b.lo) * 0.5;
    if ((view.flags & VIEW_SIZE_FIXED) != 0u) {
        return dot(half, half) >= least * least;
    }
    let away = b.lo + half - view.eye.xyz;
    return dot(half, half) >= least * least * dot(away, away);
}

fn error_pixels(instance: u32, sphere: vec4f, error: f32) -> f32 {
    let s = instances[instance].error_scale;
    let pixels = error * s * view.pixel_scale;
    if ((view.flags & VIEW_ORTHOGRAPHIC) != 0u) {
        return pixels;
    }
    let centre = (instances[instance].world * vec4f(sphere.xyz, 1.0)).xyz;
    if ((view.flags & VIEW_LOCAL) != 0u) {
        return pixels / local_distance(centre, sphere.w * s);
    }
    return pixels / max(distance(view.eye.xyz, centre) - sphere.w * s, view.near);
}

// The distance a local map's error is divided by: the sphere's least depth along the map's axis times the least cosine
// of the angles its points are seen at, no angle past the map's corner.
fn local_distance(centre: vec3f, radius: f32) -> f32 {
    let axis = vec4f(view.clip[0].w, view.clip[1].w, view.clip[2].w, view.clip[3].w);
    let depth = dot(axis, vec4f(centre, 1.0));
    let away = centre - view.eye.xyz;
    let far2 = dot(away, away);
    let tangent2 = far2 - radius * radius;
    var cosine = view.corner;
    if (tangent2 > 0.0) {
        let beside = sqrt(max(far2 - depth * depth, 0.0));
        cosine = max(cosine, (depth * sqrt(tangent2) - beside * radius) / far2);
    }
    return max(depth - radius, view.near) * cosine;
}

fn imperceptible(instance: u32, sphere: vec4f, error: f32) -> bool {
    return error_pixels(instance, sphere, error) < view.pixel_error;
}

fn metres(depth: f32) -> f32 {
    let linear = depth * view.unproject_a + view.unproject_b;
    if ((view.flags & VIEW_ORTHOGRAPHIC) != 0u) {
        return linear;
    }
    return 1.0 / linear;
}

fn is_late() -> bool {
    return view.phase == PHASE_LATE;
}

fn tests_occlusion(flags: u32) -> bool {
    if ((view.flags & VIEW_OCCLUSION) == 0u || (flags & INSTANCE_OCCLUDABLE) == 0u || view.pyramid_width == 0u) {
        return false;
    }
    // What an early cull finds behind the pyramid is drawn by the late kernels alone: it tests when they ran.
    if (!is_late() && late_state.ran == 0u) {
        return false;
    }
    // A pyramid never written is zeros, and depth 0 would hide everything.
    return pyramid[view.pyramid_top] != 0.0;
}

fn seen_world(instance: u32) -> mat4x4f {
    if (is_late()) {
        return instances[instance].world;
    }
    return instances[instance].previous;
}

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

fn occluded(b: Bounds) -> bool {
    var clip = view.pyramid_clip;
    if (is_late()) {
        clip = view.clip;
    }
    let near = view.near;
    let orthographic = (view.flags & VIEW_ORTHOGRAPHIC) != 0u;
    var least = vec2f(2.0);
    var most = vec2f(-2.0);
    var nearest = 1e30;
    for (var c = 0u; c < 8u; c++) {
        let corner = select(b.lo, b.hi, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
        let p = clip * vec4f(corner, 1.0);
        var depth_m = p.w;
        if (orthographic) {
            depth_m = metres(p.z);
        }
        if (depth_m <= near) {
            return false;
        }
        let at = p.xy / p.w;
        least = min(least, at);
        most = max(most, at);
        nearest = min(nearest, depth_m);
    }
    if (any(least < vec2f(-1.0)) || any(most > vec2f(1.0))) {
        return false;
    }
    let width = view.pyramid_width;
    let height = view.pyramid_height;
    // in half pixels: pixel `p` is in level `l`'s texel `min(p >> (l + 1), last)`, so half the picture's size, and
    // not level 0's extent (half a texel short for an odd size: a box's last column went unread)
    let size = vec2f(f32(width), f32(height)) * 0.5;
    let start = vec2f(least.x * 0.5 + 0.5, 0.5 - most.y * 0.5) * size;
    let end = vec2f(most.x * 0.5 + 0.5, 0.5 - least.y * 0.5) * size;
    let across = max(end.x - start.x, end.y - start.y);
    let levels = pyramid_levels(width, height);
    let level = min(u32(ceil(log2(max(across, 1.0)))), levels - 1u);
    let last = vec2u(pyramid_extent(width, level), pyramid_extent(height, level)) - 1u;
    let p0 = min(vec2u(start) >> vec2u(level), last);
    let p1 = min(vec2u(end) >> vec2u(level), last);
    let row = last.x + 1u;
    let first = view.pyramid_first + pyramid_start(width, height, level);
    var far = 0.0;
    for (var y = p0.y; y <= p1.y; y++) {
        for (var x = p0.x; x <= p1.x; x++) {
            far = max(far, pyramid[first + y * row + x]);
        }
    }
    return nearest > metres(far) * 1.002 + 0.05;
}
