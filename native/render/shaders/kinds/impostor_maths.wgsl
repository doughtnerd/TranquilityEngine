// The maths of octahedral impostors (ADR 0770; task D14 part 2 of CM3): `src/engine/render/impostorShading.ts`'s
// functions, the ones the baker places its frames with, in WGSL, and what the card's vertex stage and its coverage
// add. Everything of the atlas is in the model's space relative to the centre of its bounding sphere, Y up; see that
// file's head for the layout, the frames, the blend, the projection and the atlas.
//
// EVERY FUNCTION HERE IS PURE: `let` statements and one `return` over its parameters, no binding, no texture, so
// `render-shader/tests/kinds_impostors.rs` runs each with naga's evaluator against oracles written in the test. Keep
// them so. The chunks that read the bindings are `impostor_scene.wgsl` and `impostor_coverage.wgsl`.

// A vector made unit length; one of no length stays 0 (a camera at the sphere's centre has no direction).
fn impostor_unit(v: vec3f) -> vec3f {
    return v / max(length(v), 1e-12);
}

// A direction's point of the square [-1, 1]² (`mycoImpostorOctEncode`): the whole sphere, its lower half folded over
// the corners, or with `hemi` the upper hemisphere alone, turned 45° to fill the square.
fn impostor_oct_encode(dir: vec3f, hemi: f32) -> vec2f {
    let lifted = select(dir, vec3f(dir.x, max(dir.y, 0.0), dir.z), hemi > 0.5);
    let d = lifted / max(abs(lifted.x) + abs(lifted.y) + abs(lifted.z), 1e-6);
    let folded = vec2f((1.0 - abs(d.z)) * select(-1.0, 1.0, d.x >= 0.0), (1.0 - abs(d.x)) * select(-1.0, 1.0, d.z >= 0.0));
    let sphere = select(d.xz, folded, d.y < 0.0);
    return select(sphere, vec2f(d.x + d.z, d.x - d.z), hemi > 0.5);
}

// The direction of a point of the square (`mycoImpostorOctDecode`), unit length.
fn impostor_oct_decode(uv: vec2f, hemi: f32) -> vec3f {
    let half_x = 0.5 * (uv.x + uv.y);
    let half_z = 0.5 * (uv.x - uv.y);
    let half = vec3f(half_x, max(1.0 - abs(half_x) - abs(half_z), 0.0), half_z);
    let y = 1.0 - abs(uv.x) - abs(uv.y);
    let folded = vec2f((1.0 - abs(uv.y)) * select(-1.0, 1.0, uv.x >= 0.0), (1.0 - abs(uv.x)) * select(-1.0, 1.0, uv.y >= 0.0));
    let xz = select(uv, folded, y < 0.0);
    return normalize(select(vec3f(xz.x, y, xz.y), half, hemi > 0.5));
}

// The direction frame `ij` of `frames` a side was baked from (`mycoImpostorFrameDir`): from the centre to the viewer.
fn impostor_frame_dir(ij: vec2f, frames: f32, hemi: f32) -> vec3f {
    return impostor_oct_decode(ij / max(frames - 1.0, 1.0) * 2.0 - 1.0, hemi);
}

// The grid cell a view direction falls in and where in it (`mycoImpostorGrid`): xy the cell, zw the place, 0 to 1.
fn impostor_grid(dir: vec3f, frames: f32, hemi: f32) -> vec4f {
    let g = (impostor_oct_encode(dir, hemi) * 0.5 + 0.5) * (frames - 1.0);
    let cell = clamp(floor(g), vec2f(0.0), vec2f(frames - 2.0));
    let f = clamp(g - cell, vec2f(0.0), vec2f(1.0));
    return vec4f(cell, f);
}

// Frame `k` (0 to 2) of the three a grid place blends (`mycoImpostorFrame`): xy the frame, z its weight; the three
// weights sum to 1 (the cell's triangle holding the place, barycentric).
fn impostor_frame(grid: vec4f, k: i32) -> vec3f {
    let fx = grid.z;
    let fy = grid.w;
    let lower = fx + fy < 1.0;
    let corner = select(vec3f(grid.x + 1.0, grid.y + 1.0, fx + fy - 1.0), vec3f(grid.x, grid.y, 1.0 - fx - fy), lower);
    let along_x = vec3f(grid.x + 1.0, grid.y, select(1.0 - fy, fx, lower));
    let along_y = vec3f(grid.x, grid.y + 1.0, select(1.0 - fx, fy, lower));
    return select(select(along_y, along_x, k == 1), corner, k == 0);
}

// The right axis of the frame baked from direction `d` (`mycoImpostorRight`): a left-handed look-at's, up +Y, or -Z
// looking straight down or up.
fn impostor_right(d: vec3f) -> vec3f {
    let up = select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), abs(d.y) > 0.999);
    return normalize(cross(up, -d));
}

// Where the point `p` lands in the frame baked from `d` (`mycoImpostorLocal`): 0 to 1 across the sphere's diameter.
fn impostor_local(d: vec3f, p: vec3f, radius: f32) -> vec2f {
    let right = impostor_right(d);
    let up = cross(-d, right);
    return vec2f(dot(p, right), dot(p, up)) / (2.0 * radius) + 0.5;
}

// Where the ray from `cam` along `ray` meets the plane through the centre facing `d` (`mycoImpostorRayPlane`).
fn impostor_ray_plane(cam: vec3f, ray: vec3f, d: vec3f) -> vec3f {
    let along = dot(ray, d);
    let k = select(along, -1e-4, abs(along) < 1e-4);
    return cam + ray * (-dot(cam, d) / k);
}

// The point `q` of a frame's plane moved once along the ray by the frame's depth there (`mycoImpostorParallax`): the
// surface the frame saw. `depth` is the normal atlas's alpha, 0.5 on the plane.
fn impostor_parallax(q: vec3f, ray: vec3f, d: vec3f, depth: f32, radius: f32) -> vec3f {
    let h = (depth - 0.5) * 2.0 * radius;
    let k = min(dot(ray, d), -0.2);
    return q + ray * (h / k);
}

// The atlas UV of the place `local` of frame `ij` (`mycoImpostorAtlasUv`): half a texel inside the frame, v up.
fn impostor_atlas_uv(ij: vec2f, local: vec2f, frames: f32, frame_px: f32) -> vec2f {
    let inset = 0.5 / max(frame_px, 1.0);
    return (ij + clamp(local, vec2f(inset), vec2f(1.0 - inset))) / frames;
}

// The inverse of a matrix's linear part, by its cofactors: for any matrix that has one, a sheared and a mirrored one
// too. A matrix with none (an axis of no scale) gives zeroes. Its transpose turns a normal to the world (the inverse
// transpose, as `world_normal`'s cofactors are, to a scale). Babylon's path multiplies by the transpose over the
// squared length of the first axis, which is the inverse only under a uniform scale (ruling R107: not the reference
// there).
fn impostor_inverse(m: mat3x3f) -> mat3x3f {
    let c0 = cross(m[1], m[2]);
    let c1 = cross(m[2], m[0]);
    let c2 = cross(m[0], m[1]);
    let det = dot(m[0], c0);
    let scale = select(1.0, 0.0, det == 0.0) / select(det, 1.0, det == 0.0);
    // (the cofactors are the inverse's rows; written out, which naga's evaluator runs where it does not `transpose`)
    return mat3x3f(vec3f(c0.x, c1.x, c2.x) * scale, vec3f(c0.y, c1.y, c2.y) * scale, vec3f(c0.z, c1.z, c2.z) * scale);
}

// The radius in the world of a sphere of `radius` under `m`: by the longest axis, so the card holds the model under a
// scale that is not uniform (Babylon's path reads the first axis alone).
fn impostor_world_radius(m: mat3x3f, radius: f32) -> f32 {
    return radius * max(length(m[0]), max(length(m[1]), length(m[2])));
}

// Whether a view is orthographic: its clip w does not follow the position (`view_projection`'s last row is 0, 0, 0,
// 1; a perspective view's is the view's forward axis, of length 1).
fn impostor_orthographic(view_projection: mat4x4f) -> bool {
    let w = vec3f(view_projection[0][3], view_projection[1][3], view_projection[2][3]);
    return dot(w, w) < 0.25;
}

// The card of a sphere at `centre` of `radius` (world) for a view: the unit direction to what the view looks from,
// its right and up axes, and how much the card grows.
struct ImpostorCard {
    to_eye: vec3f,
    right: vec3f,
    up: vec3f,
    grow: f32,
}

// A perspective view looks from `eye`: the card faces it, grown to the sphere's silhouette on the plane through its
// centre, r·D/√(D² − r²), at most 4r (the eye near or inside the sphere). An orthographic one looks along `forward`
// (unit, the view's +Z in the world): the card faces against it, as large as the sphere.
fn impostor_card(centre: vec3f, radius: f32, eye: vec3f, forward: vec3f, orthographic: bool) -> ImpostorCard {
    let offset = eye - centre;
    let distance = max(length(offset), 1e-4);
    let silhouette = distance / sqrt(max(distance * distance - radius * radius, distance * distance * 0.0625));
    let to_eye = select(offset / distance, -forward, orthographic);
    let grow = select(silhouette, 1.0, orthographic);
    let across = cross(vec3f(0.0, 1.0, 0.0), to_eye);
    let right = normalize(select(across, vec3f(1.0, 0.0, 0.0), length(across) < 1e-4));
    return ImpostorCard(to_eye, right, cross(to_eye, right), grow);
}

// The coverage threshold of the pixel at `pixel` for a view whose dither index is `index`: interleaved gradient
// noise (Jimenez, "Next Generation Post Processing in Call of Duty: Advanced Warfare", SIGGRAPH 2014), 0 to 1, moved
// by the index as Unreal's DitherTemporalAA moves it. The index is the view's (`render_shader::geometry::
// dither_index`: it moves each frame only while a temporal resolve accumulates the view's frames), so a view with
// none holds one pattern whatever the tier (ruling R107's entry: the core decides it a view).
fn impostor_noise(pixel: vec2f, index: u32) -> f32 {
    return fract(52.9829189 * fract(dot(pixel + 5.588238 * f32(index), vec2f(0.06711056, 0.00583715))));
}

// Whether a pixel whose frames cover `coverage` of it is kept against `threshold`: none of it never, all of it
// always (the noise is below 1), a canopy covering 60 % of a texel in 60 % of its pixels.
fn impostor_keeps(coverage: f32, threshold: f32) -> bool {
    return coverage > threshold;
}
