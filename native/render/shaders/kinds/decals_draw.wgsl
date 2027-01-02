// The decals' boxes drawn into the DBuffer (task D15a; ADR 0785 sections 6.2 and 6.7). One draw is a run of boxes of one
// material, in the World's order; the far faces of each box are drawn, with no depth test, so a box draws with the camera
// inside it. A pixel rebuilds the opaque surface behind it from the geometry pass's view depth, reads its normal and
// flags, and places it in the box. The rules are today's, `src/engine/render/babylon/decals.ts` (`decalParts`,
// `dbufferOutputs`), which each function below names; the targets and blends are `render/decals.ts`' `DBUFFER_LAYOUT`.
//
// The records are written by `render-core/src/passes/kinds/decals/record.rs`, which holds this file's structs to its
// own offsets. The functions that take values alone are run in tests (`render-shader/tests/kernels_decals.rs`).

// The bits of `Decal.flags` (`record.rs`' `bits`).
const DECAL_ALBEDO: u32 = 1u;
const DECAL_NORMAL: u32 = 2u;
const DECAL_MASK: u32 = 4u;
const DECAL_MULTIPLY: u32 = 8u;
const DECAL_MIRRORED: u32 = 16u;
const DECAL_OCCLUSION: u32 = 32u;

// A camera's values.
struct DecalView {
    // World (origin-relative) to clip, and to view.
    view_projection: mat4x4f,
    view: mat4x4f,
    // View to world.
    inverse_view: mat4x4f,
    // x: 1 for an orthographic camera, 0 for a perspective one; yzw: a registered shader's (`decals_graph.wgsl`).
    kind: vec4f,
    // x: what a decal's textures are read by past their level (`geometry.wgsl`'s `mip_bias`).
    bias: vec4f,
}

// One decal of the frame.
struct Decal {
    // The unit cube (-0.5 to 0.5) to the world.
    world: mat4x4f,
    // The rows of its inverse.
    to_box_x: vec4f,
    to_box_y: vec4f,
    to_box_z: vec4f,
    // Linear rgb, and the opacity.
    colour: vec4f,
    // The UV's scale (xy) and offset (zw).
    uv: vec4f,
    // The cosines the angle fade starts (x) and ends (y) at; z: how much of its normal it blends in; w: 0.
    angle: vec4f,
    // The edge fades: the sides, the bottom, the top; w: 0.
    edge: vec4f,
    flags: u32,
    pad_0: u32,
    pad_1: u32,
    pad_2: u32,
}

// A decal shown by a view: its row in `decals`, and its fade there (the distance's).
struct Shown {
    decal: u32,
    fade: f32,
}

// The decal's material (the material row's columns; `geometry.wgsl`'s `Material` has the same words).
struct DecalMaterial {
    // rgb: the base colour, linear; a: its alpha.
    base_colour: vec4f,
    emissive: vec4f,
    // x: metal; y: roughness; z: the normal map's strength; w: the alpha cutoff.
    surface: vec4f,
    // zw: the cosine and sine of the UV rotation.
    extra: vec4f,
    uv_transform: vec4f,
    // x: 1 when the normal map is bound; y: 1 when its green points down; z: 1 when the base texture's alpha is not the
    // decal's (an opaque material); w: 0.
    maps: vec4f,
}

@group(0) @binding(0) var<uniform> camera: DecalView;
@group(0) @binding(1) var<storage, read> decals: array<Decal>;
@group(0) @binding(2) var<storage, read> shown: array<Shown>;
@group(0) @binding(3) var surface_depth: texture_2d<f32>;
@group(0) @binding(4) var surface_normal: texture_2d<f32>;

@group(1) @binding(0) var<uniform> material: DecalMaterial;
@group(1) @binding(1) var base_colour_texture: texture_2d<f32>;
@group(1) @binding(2) var base_colour_sampler: sampler;
@group(1) @binding(3) var normal_texture: texture_2d<f32>;
@group(1) @binding(4) var normal_sampler: sampler;
@group(1) @binding(5) var mask_texture: texture_2d<f32>;
@group(1) @binding(6) var mask_sampler: sampler;

struct DecalVertex {
    @builtin(position) position: vec4f,
    @location(0) world: vec3f,
    @location(1) @interpolate(flat) shown: u32,
}

// Corner `vertex` (0 to 35) of the unit cube's twelve triangles, each wound the same way seen from outside; turned round
// for a mirrored box, whose matrix turns every triangle over, so the culled side is the near one in both.
fn box_corner(vertex: u32, mirrored: bool) -> vec3f {
    let face = vertex / 6u;
    let axis = face % 3u;
    let high = face < 3u;
    var corner = vertex % 3u;
    if (high == mirrored) {
        corner = (3u - corner) % 3u;
    }
    let second = (vertex / 3u) % 2u == 1u;
    let u = select(select(0.0, 1.0, corner != 0u), select(0.0, 1.0, corner == 1u), second);
    let v = select(select(0.0, 1.0, corner == 2u), select(0.0, 1.0, corner != 0u), second);
    let side = select(0.0, 1.0, high);
    let at = vec3f(side, u, v) - vec3f(0.5);
    if (axis == 0u) {
        return at;
    }
    if (axis == 1u) {
        return at.zxy;
    }
    return at.yzx;
}

// The clip position of a point of a box: the camera's, with a depth neither the near nor the far plane cuts (there is no
// depth test; a pixel is kept by where its surface is). What is behind the eye of a perspective camera is still cut (w).
fn box_position(view_projection: mat4x4f, world: vec3f) -> vec4f {
    let clip = view_projection * vec4f(world, 1.0);
    return vec4f(clip.xy, 0.5 * clip.w, clip.w);
}

@vertex
fn vertex_decal(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> DecalVertex {
    let decal = shown[instance].decal;
    let corner = box_corner(vertex, (decals[decal].flags & DECAL_MIRRORED) != 0u);
    let world = (decals[decal].world * vec4f(corner, 1.0)).xyz;
    var out: DecalVertex;
    out.position = box_position(camera.view_projection, world);
    out.world = world;
    out.shown = instance;
    return out;
}

// The opaque surface behind a pixel: `box_view` is the drawn box's point there in view space, on the pixel's ray, and
// `depth` the surface's view depth (`decals.ts`' `mycoSv`).
fn surface_view(box_view: vec3f, depth: f32, orthographic: bool) -> vec3f {
    if (orthographic) {
        return vec3f(box_view.xy, depth);
    }
    return box_view * (depth / max(abs(box_view.z), 1e-6));
}

// A world point in the box, -0.5 to 0.5 an axis inside it (`mycoL`).
fn box_point(to_x: vec4f, to_y: vec4f, to_z: vec4f, world: vec3f) -> vec3f {
    let at = vec4f(world, 1.0);
    return vec3f(dot(to_x, at), dot(to_y, at), dot(to_z, at));
}

fn edge_hash(i: f32) -> f32 {
    return fract(sin(i * 12.9898) * 43758.5453);
}

fn edge_noise(x: f32) -> f32 {
    let i = floor(x);
    let f = fract(x);
    let s = f * f * (3.0 - 2.0 * f);
    return mix(edge_hash(i), edge_hash(i + 1.0), s);
}

// The edge fade (ADR 0775): 0 at the box's edge, whole `band` in, along a line that wavers by noise along the edge
// (`mycoDecalEdge`).
fn edge_fade(t: f32, band: f32, along: f32) -> f32 {
    if (band < 1e-4) {
        return 1.0;
    }
    let n = 0.65 * edge_noise(along) + 0.35 * edge_noise(along * 2.7 + 5.3);
    return smoothstep(0.0, band, t * (1.0 + n));
}

// The decal's strength at box point `at` of a surface whose normal is `facing` to the projector (1: square on): the
// angle fade and the four edge fades (`mycoDecalFade`). `uv` is the decal's UV there.
fn decal_fade(at: vec2f, uv: vec2f, facing: f32, angle: vec2f, edge: vec3f) -> f32 {
    let t = at + vec2f(0.5);
    return smoothstep(angle.y, angle.x, facing)
        * edge_fade(t.x, edge.x, uv.y * 5.0) * edge_fade(1.0 - t.x, edge.x, uv.y * 5.0 + 17.0)
        * edge_fade(t.y, edge.y, uv.x * 5.0) * edge_fade(1.0 - t.y, edge.z, uv.x * 5.0 + 31.0);
}

// The UV a texture is read at, and the normal map's normal: `geometry.wgsl`'s functions, word for word
// (`render-shader/tests/kernels_decals.rs` holds the two texts together).
fn transform_uv(uv: vec2f, transform: vec4f, turn: vec2f) -> vec2f {
    let scale = select(transform.xy, vec2f(1.0), transform.xy == vec2f(0.0));
    let cs = select(turn, vec2f(1.0, 0.0), all(turn == vec2f(0.0)));
    let turned = vec2f(uv.x * cs.x - uv.y * cs.y, uv.x * cs.y + uv.y * cs.x);
    return turned * scale + transform.zw;
}

fn perturb_normal(normal: vec3f, normal_texel: vec3f, strength: f32, dp1: vec3f, dp2: vec3f, duv1: vec2f, duv2: vec2f, tangent_space: vec2f) -> vec3f {
    let dp2perp = cross(dp2, normal);
    let dp1perp = cross(normal, dp1);
    let tangent = (dp2perp * duv1.x + dp1perp * duv2.x) * tangent_space.x;
    let bitangent = (dp2perp * duv1.y + dp1perp * duv2.y) * tangent_space.y;
    let det = max(dot(tangent, tangent), dot(bitangent, bitangent));
    let invmax = select(inverseSqrt(det), 0.0, det == 0.0);
    let mapped = normalize((normal_texel * 2.0 - 1.0) * vec3f(strength, strength, 1.0));
    return normalize(tangent * invmax * mapped.x + bitangent * invmax * mapped.y + normal * mapped.z);
}

// The four planes a pixel adds. A plane the decal does not change is given 0 with alpha 0 (white for the tint), which the
// blends leave as it was.
struct DecalOut {
    @location(0) albedo: vec4f,
    @location(1) normal: vec4f,
    @location(2) mask: vec4f,
    @location(3) tint: vec4f,
}

// How much of a decal is there before its fade, 0 to 1: its material's alpha, its texture's (`unread` 1 leaves that one
// out: an opaque material covers its box) and its own.
fn decal_coverage(material: f32, texel: f32, unread: f32, decal: f32) -> f32 {
    return material * max(texel, unread) * decal;
}

// Metal, occlusion and roughness: the material's factors (metal, roughness) and its map's texel, whose red is occlusion
// only where the decal says so.
fn decal_factors(flags: u32, factors: vec2f, texel: vec3f) -> vec3f {
    let occlusion = select(1.0, texel.r, (flags & DECAL_OCCLUSION) != 0u);
    return vec3f(factors.x * texel.b, occlusion, factors.y * texel.g);
}

// `strength`: the fade times the opacity, 0 to 1; `mask`: metal, occlusion, roughness; `normal_share`: how much of its
// normal it blends in, 0 without a normal map (`dbufferOutputs`).
fn decal_out(flags: u32, strength: f32, albedo: vec3f, normal: vec3f, normal_share: f32, mask: vec3f) -> DecalOut {
    var out: DecalOut;
    if ((flags & DECAL_MULTIPLY) != 0u) {
        out.albedo = vec4f(0.0);
        out.normal = vec4f(0.0);
        out.mask = vec4f(0.0);
        out.tint = vec4f(mix(vec3f(1.0), albedo, strength), 1.0);
        return out;
    }
    let of_albedo = select(0.0, strength, (flags & DECAL_ALBEDO) != 0u);
    let of_normal = select(0.0, strength * normal_share, (flags & DECAL_NORMAL) != 0u);
    let of_mask = select(0.0, strength, (flags & DECAL_MASK) != 0u);
    out.albedo = vec4f(albedo * of_albedo, of_albedo);
    out.normal = vec4f((normal * 0.5 + 0.5) * of_normal, of_normal);
    out.mask = vec4f(mask * of_mask, of_mask);
    out.tint = vec4f(1.0);
    return out;
}

@fragment
fn fragment_decal(in: DecalVertex) -> DecalOut {
    let one = shown[in.shown];
    let decal = decals[one.decal];
    let pixel = vec2i(in.position.xy);
    let depth = textureLoad(surface_depth, pixel, 0).r;
    let surface = textureLoad(surface_normal, pixel, 0);
    let behind = surface_view((camera.view * vec4f(in.world, 1.0)).xyz, depth, camera.kind.x > 0.5);
    let world = (camera.inverse_view * vec4f(behind, 1.0)).xyz;
    let at = box_point(decal.to_box_x, decal.to_box_y, decal.to_box_z, world);
    let uv = (at.xy + vec2f(0.5)) * decal.uv.xy + decal.uv.zw;

    // sampled before anything is discarded: a texture's level comes from the pixels beside this one
    let texture_uv = transform_uv(uv, material.uv_transform, material.extra.zw);
    let base_texel = textureSampleBias(base_colour_texture, base_colour_sampler, texture_uv, camera.bias.x);
    var normal_texel = textureSampleBias(normal_texture, normal_sampler, texture_uv, camera.bias.x).xyz;
    let mask_texel = textureSampleBias(mask_texture, mask_sampler, texture_uv, camera.bias.x);
    let dp1 = dpdx(world);
    let dp2 = -dpdy(world);
    // the drawn faces are the box's far ones, back faces: Babylon turns the UV round on those (bumpFragment 13)
    let duv1 = dpdx(-texture_uv);
    let duv2 = -dpdy(-texture_uv);

    // no surface there, or one that takes no decals (`geometryFlags.ts`: bit 0), or one outside the box
    let takes = (u32(surface.a + 0.5) & 1u) != 0u;
    if (!takes || depth == 0.0 || any(abs(at) > vec3f(0.5))) {
        discard;
    }
    let normal = normalize((camera.inverse_view * vec4f(surface.xyz, 0.0)).xyz);
    let facing = dot(normal, -normalize(decal.to_box_z.xyz));
    let fade = decal_fade(at.xy, uv, facing, decal.angle.xy, decal.edge.xyz) * one.fade;
    if (fade <= 0.0) {
        discard;
    }
    let coverage = decal_coverage(material.base_colour.a, base_texel.a, material.maps.z, decal.colour.a);
    let strength = clamp(coverage * fade, 0.0, 1.0);
    let albedo = material.base_colour.rgb * base_texel.rgb * decal.colour.rgb;
    if (material.maps.y > 0.5) {
        normal_texel.y = 1.0 - normal_texel.y;
    }
    let mapped = perturb_normal(normal, normal_texel, material.surface.z, dp1, dp2, duv1, duv2, vec2f(-1.0, -1.0));
    let mask = decal_factors(decal.flags, material.surface.xy, mask_texel.rgb);
    return decal_out(decal.flags, strength, albedo, mapped, decal.angle.z * material.maps.x, mask);
}
