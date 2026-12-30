// The shadow casters of a local light's map (task C7a; ADR 0827): a spot light's map (depth only) or one face of a
// point light's cube (the normalised distance to the light in red, with a depth buffer), one layer of the frame
// graph's `shadow.spot` or `shadow.point`, instanced.
//
// The arithmetic is Babylon's shadow map shader's for a `ShadowGenerator` of a spot or point light, in its order
// (Babylon.js 9.32, `ShadersWGSL/shadowMap.vertex.js`, `ShadersInclude/shadowMapVertexNormalBias.js`,
// `shadowMapVertexMetric.js`, `shadowMapFragment.js`), with the defines the engine's generators get
// (`babylon/shadowPasses.ts` `shadowFilter`; `Lights/Shadows/shadowGenerator.js` `_prepareShadowDefines`, 1110 to 1122):
//
// - `SM_DIRECTIONINLIGHTDATA` 0 (not a directional light): the normal bias leans each vertex away from the light's
//   position, `lightDataSM` the light's place (`shadowGenerator.js` 953), not from a direction (the cascades' caster,
//   `caster.wgsl`, has the other branch).
// - A spot light is filtered by PCF or PCSS: `SM_DEPTHTEXTURE` 1, the map is the depth attachment, the depth bias added
//   to the clip depth in the vertex stage, halved for WebGPU's 0-to-1 depth (`BIASFACTOR` 0.5); `SM_USEDISTANCE` 0;
//   no depth clamp (only the cascaded generator has one). PCF turns colour writes off (`shadowGenerator.js` 757): no
//   colour target.
// - A point light's `filter` setter turns PCF and PCSS into Poisson sampling on a cube (`shadowGenerator.js` 153 to
//   171): `SM_DEPTHTEXTURE` 0 (no depth bias in the vertex stage), `SM_USEDISTANCE` 1 (`needCube`), `SM_FLOAT` 1 (half
//   float): the fragment writes `vec4(depthSM, 1, 1, 1)`, `depthSM` the distance from the light over its depth range
//   plus the depth bias, unclamped.
//
// Where a line looks as if it could be simpler (the normal divided by the squared axis lengths, the root of
// `1 - n_dot_l * n_dot_l` kept from going below 0), it is the cascades' caster's line, kept the same.
//
// Variants are cut by the lines `#ifdef NAME`, `#else` and `#endif`, which the pass resolves before the text reaches
// the device (`passes/shader.rs`): NORMAL (the mesh has normals), CUTOUT (the material tests an alpha texture; the
// mesh has a UV set), FADE (the batch crossfades), TURN (with CUTOUT: the UV set turns before its scale and offset),
// POINT (a point light's face: the distance in red), OVER (with POINT: the movers of a face drawn over its restored
// still casters, keeping the nearer distance: Babylon blends them by the minimum, `localShadows.ts` head; here the
// still casters' distance is read from the face's cache layer and a farther mover's fragment is discarded, which leaves
// the same texel), FRAGMENT (the variant has a fragment stage: CUTOUT, FADE or POINT).
#ifdef KIND_HOOKS_CONTRACT
// (No kind defines KIND_HOOKS_CONTRACT: these lines give no line in a resolved text.) A kind's hooks here are the
// cascades' caster's, KIND_VERTEX_INPUTS and KIND_CASTER_VERTEX, with the same contract (the vertex contract, which
// result wins, the handedness, `kind_world()`): see `caster.wgsl`'s head.
#endif
#ifdef SLOTS_CONTRACT
// (Nothing defines SLOTS_CONTRACT: these lines give no line in a resolved text.) The slots here are the cascades'
// caster's, under the same conditionals (SLOTS, SLOTS_VERTEX, SLOTS_SURFACE, SLOTS_OWN; ATTRIBUTES with the streams'
// UV, TANGENT, UV2) and with the same contexts: see `caster.wgsl`'s head.
#endif

struct LocalView {
    view_projection: mat4x4f,
    // xyz: the light's position. w: 1, or -1 where the map is drawn upside down.
    light: vec4f,
    // Depth bias, normal bias, the depth range's near (`depthValuesSM.x`), near plus far (`depthValuesSM.y`).
    bias: vec4f,
}

struct Material {
    // x: the alpha cutoff. z, w: with TURN, the UV rotation's cosine and sine.
    alpha: vec4f,
    // Scale x, y, then offset x, y, of the UV set.
    uv: vec4f,
}

@group(0) @binding(0) var<uniform> local_view: LocalView;
#ifdef CUTOUT
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var alpha_texture: texture_2d<f32>;
@group(1) @binding(2) var alpha_sampler: sampler;
#endif
@group(2) @binding(0) var<storage, read> worlds: array<mat4x4f>;
#ifdef FADE
@group(2) @binding(1) var<storage, read> fades: array<f32>;
#endif
#ifdef OVER
@group(3) @binding(0) var kept_face: texture_2d<f32>;
#endif
#ifdef SLOTS
#include <composer/contexts>
//@slot vertex.definitions
//@slot fragment.top
//@slot fragment.definitions
#endif
#ifdef KIND_WORLD
// The matrix of the vertex the slots are shown (`geometry.wgsl`'s head, on `kind_world()`), set by `project` before
// them.
var<private> kind_shown_world: mat4x4f;

fn kind_world() -> mat4x4f {
    return kind_shown_world;
}
#endif

struct VertexIn {
    @builtin(instance_index) instance: u32,
    @location(0) position: vec3f,
#ifdef NORMAL
    @location(1) normal: vec3f,
#endif
#ifdef CUTOUT
    @location(2) uv: vec2f,
#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef CUTOUT
#else
#ifdef UV
    @location(2) uv: vec2f,
#endif
#endif
#ifdef TANGENT
    @location(4) tangent: vec4f,
#endif
#ifdef UV2
    @location(5) uv2: vec2f,
#endif
#endif
#endif
#ifdef KIND_VERTEX_INPUTS
#include <kind/vertex_inputs>
#endif
}

struct VertexOut {
    @builtin(position) position: vec4f,
#ifdef POINT
    @location(0) world: vec3f,
#endif
#ifdef CUTOUT
    @location(1) uv: vec2f,
#endif
#ifdef FADE
    @location(2) fade: f32,
#endif
#ifdef SLOTS_SURFACE
#ifdef CUTOUT
    // The world position before the bias, for the surface slots.
    @location(3) slots_world: vec3f,
#ifdef ATTRIBUTES
#ifdef UV2
    @location(9) uv2: vec2f,
#endif
#ifdef TANGENT
    @location(10) tangent: vec4f,
#endif
#endif
#endif
#endif
#ifdef SLOTS_OWN
    @location(11) own0: vec4f,
    @location(12) own1: vec4f,
#endif
#ifdef HASHED
    // The object-space position the hashed threshold is made from, as `geometry.wgsl`'s: before any slot moves it.
    @location(15) hashed_position: vec3f,
#endif
}

// `shadowMapFragment`'s `depthSM` with `SM_USEDISTANCE` 1: the distance from the light over the depth range, plus the
// depth bias. `let` statements and one `return` (the shader crate's tests evaluate it as WGSL constants).
fn distance_metric(world: vec3f, light: vec3f, depth_values: vec2f, depth_bias: f32) -> f32 {
    let to_light = world - light;
    let distance = length(to_light);
    return (distance + depth_values.x) / depth_values.y + depth_bias;
}

#ifdef NORMAL
// The world normal, `geometry.wgsl`'s `world_normal` word for word (its note is there).
fn world_normal(world: mat4x4f, normal: vec3f) -> vec3f {
    let across = cross(world[1].xyz, world[2].xyz);
    let turned = mat3x3f(across, cross(world[2].xyz, world[0].xyz), cross(world[0].xyz, world[1].xyz)) * normal;
    let length2 = dot(turned, turned);
    let mirrors = dot(world[0].xyz, across) < 0.0;
    return select(turned, -turned, mirrors) * inverseSqrt(select(length2, 1.0, length2 == 0.0));
}

#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef TANGENT
// The world tangent, as `geometry.wgsl`'s `world_tangent`.
fn world_tangent(world: mat4x4f, tangent: vec4f) -> vec4f {
    let axes = mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz);
    let turned = axes * tangent.xyz;
    let length2 = dot(turned, turned);
    let mirrors = dot(axes[0], cross(axes[1], axes[2])) < 0.0;
    return vec4f(select(turned * inverseSqrt(length2), vec3f(0.0), length2 == 0.0), select(tangent.w, -tangent.w, mirrors));
}

#endif
#endif
#endif
#ifdef SLOTS_VERTEX
// The vertex slots (`caster.wgsl`'s head): the vertex `in` of the instance whose matrix is `world`, as the slots
// leave it.
#ifdef KIND_CASTER_VERTEX
// (Under a kind, `in` and `world` are the kind's own; `kind` gives what they have no member for.)
fn slots_vertex(in: VertexIn, world: mat4x4f, kind: KindVertex) -> VertexCtx {
#else
fn slots_vertex(in: VertexIn, world: mat4x4f) -> VertexCtx {
#endif
    var vertex: VertexCtx;
    vertex.pos_local = in.position;
#ifdef NORMAL
    vertex.normal = in.normal;
#endif
#ifdef CUTOUT
    vertex.uv = in.uv;
#endif
    vertex.instance = in.instance;
#ifdef ATTRIBUTES
#ifdef CUTOUT
#else
#ifdef UV
    vertex.uv = in.uv;
#endif
#endif
#ifdef UV2
    vertex.uv2 = in.uv2;
#else
    vertex.uv2 = vertex.uv;
#endif
#ifdef TANGENT
    vertex.tangent = in.tangent;
#endif
#else
    vertex.uv2 = vertex.uv;
#endif
#ifdef KIND_CASTER_VERTEX
    vertex.tangent = kind.tangent;
    vertex.inst_st = kind.lightmap;
#endif
    //@slot vertex.position
    vertex.pos_world = (world * vec4f(vertex.pos_local, 1.0)).xyz;
#ifdef NORMAL
    vertex.normal = world_normal(world, vertex.normal);
#endif
    //@slot vertex.world
    //@slot worldPosition
    //@slot vertex.end
    return vertex;
}

#endif
#ifdef KIND_CASTER_VERTEX
// What a kind hands the templates about a vertex (`caster.wgsl`'s head; `geometry.wgsl`'s struct word for word).
struct KindVertex {
    // Object space, after the pose or the pull: what `vertex.position` receives.
    position: vec3f,
    // Object space; read under NORMAL.
    normal: vec3f,
    // xyz the tangent in object space, w its handedness; w 0: none. Read under TANGENT, and by the slots.
    tangent: vec4f,
    // Object space, the frame before, before the slots.
    previous: vec3f,
    // Before the pose: what a hashed cutout hashes.
    rest: vec3f,
    // Local to world, origin-relative.
    world: mat4x4f,
    // The frame before's `world`.
    prev_world: mat4x4f,
    // As `Instance.tags`: x the geometry flags, y the crossfade's bits, z the layers, w the `LIT_*` bits.
    tags: vec4u,
    // As `Instance.lightmap`: the lightmap rectangle.
    lightmap: vec4f,
    // Nothing is drawn of this vertex's instance: the template returns its empty triangle.
    left_out: bool,
}

#include <kind/caster_vertex>

// The struct of a vertex the bound matrix places: what this file reads for a plain mesh.
fn kind_bound(in: VertexIn) -> KindVertex {
    var kind: KindVertex;
    kind.position = in.position;
#ifdef NORMAL
    kind.normal = in.normal;
#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef TANGENT
    kind.tangent = in.tangent;
#endif
#endif
#endif
    kind.rest = in.position;
    kind.world = worlds[in.instance];
#ifdef FADE
    kind.tags.y = bitcast<u32>(fades[in.instance]);
#endif
    return kind;
}

// Which of a range's instances an entry point draws (`project`'s `side`), as `geometry.wgsl`'s.
const SIDE_ALL: u32 = 0u;
const SIDE_PLAIN: u32 = 1u;
const SIDE_MIRRORED: u32 = 2u;

fn project(vertex: VertexIn, side: u32) -> VertexOut {
    var in = vertex;
    let kind = kind_vertex(&in);
    if (kind.left_out || (side != SIDE_ALL && (handedness(kind.world) < 0.0) != (side == SIDE_MIRRORED))) {
        return left_out();
    }
    // the kind's vertex in the places this file reads a plain mesh's
    in.position = kind.position;
#ifdef NORMAL
    in.normal = kind.normal;
#endif
    let world = kind.world;
#else
fn project(in: VertexIn, world: mat4x4f) -> VertexOut {
#endif
#ifdef KIND_WORLD
    kind_shown_world = world;
#endif
#ifdef SLOTS_VERTEX
#ifdef KIND_CASTER_VERTEX
    var slots = slots_vertex(in, world, kind);
    // WHICH RESULT WINS (ruling R132, kept through wave 3 by R134): the kind's position and normal, over what a
    // material's vertex code left of them. The code ran for its varyings; a displacement is not applied. This is the
    // one place: without these lines the slots' result is drawn.
    slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;
#ifdef NORMAL
    slots.normal = world_normal(kind.world, kind.normal);
#endif
#else
    let slots = slots_vertex(in, world);
#endif
    var at = vec4f(slots.pos_world, 1.0);
#else
    var at = world * vec4f(in.position, 1.0);
#endif
#ifdef SLOTS_SURFACE
#ifdef CUTOUT
    let slots_world = at.xyz;
#endif
#endif
#ifdef NORMAL
    if (local_view.bias.y != 0.0) {
#ifdef SLOTS_VERTEX
        let normal = slots.normal;
#else
        let normal = world_normal(world, in.normal);
#endif
        // `SM_DIRECTIONINLIGHTDATA` 0: towards the light's position from this vertex
        let to_light = normalize(local_view.light.xyz - at.xyz);
        let n_dot_l = dot(normal, to_light);
        let sine = sqrt(max(1.0 - n_dot_l * n_dot_l, 0.0));
        at = vec4f(at.xyz - normal * (local_view.bias.y * sine), at.w);
    }
#endif
    var out: VertexOut;
    out.position = local_view.view_projection * at;
#ifdef POINT
    // `SM_USEDISTANCE` 1: the biased world position, for the distance in the fragment stage; no clip depth bias
    out.world = at.xyz;
#else
    // `SM_DEPTHTEXTURE` 1 on WebGPU's 0-to-1 depth
    out.position.z += local_view.bias.x * out.position.w * 0.5;
#endif
    out.position.y *= local_view.light.w;
#ifdef CUTOUT
#ifdef SLOTS_VERTEX
    // The UV set as the vertex slots leave it, transformed as below.
#ifdef TURN
    let turn = material.alpha.zw;
    let turned = vec2f(slots.uv.x * turn.x - slots.uv.y * turn.y, slots.uv.x * turn.y + slots.uv.y * turn.x);
    out.uv = turned * material.uv.xy + material.uv.zw;
#else
    out.uv = slots.uv * material.uv.xy + material.uv.zw;
#endif
#else
#ifdef TURN
    let turn = material.alpha.zw;
    let turned = vec2f(in.uv.x * turn.x - in.uv.y * turn.y, in.uv.x * turn.y + in.uv.y * turn.x);
    out.uv = turned * material.uv.xy + material.uv.zw;
#else
    out.uv = in.uv * material.uv.xy + material.uv.zw;
#endif
#endif
#ifdef SLOTS_SURFACE
    out.slots_world = slots_world;
#ifdef ATTRIBUTES
#ifdef UV2
#ifdef SLOTS_VERTEX
    out.uv2 = slots.uv2;
#else
    out.uv2 = in.uv2;
#endif
#endif
#ifdef TANGENT
#ifdef SLOTS_VERTEX
    out.tangent = world_tangent(world, slots.tangent);
#else
#ifdef KIND_CASTER_VERTEX
    out.tangent = world_tangent(world, kind.tangent);
#else
    out.tangent = world_tangent(world, in.tangent);
#endif
#endif
#endif
#endif
#endif
#endif
#ifdef SLOTS_OWN
#ifdef SLOTS_VERTEX
    out.own0 = slots.own0;
    out.own1 = slots.own1;
#endif
#endif
#ifdef FADE
#ifdef KIND_CASTER_VERTEX
    out.fade = bitcast<f32>(kind.tags.y);
#else
    out.fade = fades[in.instance];
#endif
#endif
#ifdef HASHED
#ifdef KIND_CASTER_VERTEX
    out.hashed_position = kind.rest;
#else
    out.hashed_position = in.position;
#endif
#endif
    return out;
}

// A position no triangle is drawn from: every vertex of an instance the draw leaves out lands on it.
fn left_out() -> VertexOut {
    var out: VertexOut;
    out.position = vec4f(0.0, 0.0, 0.0, 0.0);
    return out;
}

fn handedness(world: mat4x4f) -> f32 {
    return determinant(mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz));
}

// Every instance of the range.
@vertex
fn vertex_all(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_ALL);
#else
    return project(in, worlds[in.instance]);
#endif
}

// Of a range with both kinds, the instances whose matrix does not mirror.
@vertex
fn vertex_plain(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_PLAIN);
#else
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return left_out();
    }
    return project(in, world);
#endif
}

// Of a range with both kinds, the instances whose matrix mirrors.
@vertex
fn vertex_mirrored(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_MIRRORED);
#else
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return project(in, world);
    }
    return left_out();
#endif
}

#ifdef FADE
fn bayer2(p: vec2f) -> f32 {
    return (2.0 * p.y + p.x + 1.0) % 4.0;
}

fn bayer4(p: vec2f) -> f32 {
    return 4.0 * bayer2(p % 2.0) + bayer2(floor(0.5 * (p % 4.0)));
}
#endif

#ifdef HASHED
// THE HASHED CUTOUT (with CUTOUT; task D3′): the scene passes' test, `geometry.wgsl`'s three functions word for word
// (their notes are there), with the salt 0: a map may be kept from frame to frame, so its noise holds still.
fn hashed_cell(position: vec3f, level: f32, salt: u32) -> f32 {
    let cell = vec3u(vec3i(floor(position * exp2(level) + vec3f(0.3711, 0.5693, 0.2207)))) + vec3u(salt * 2654435769u);
    let a = cell * 1664525u + 1013904223u;
    let x1 = a.x + a.y * a.z;
    let y1 = a.y + a.z * x1;
    let z1 = a.z + x1 * y1;
    let b = vec3u(x1, y1, z1) ^ (vec3u(x1, y1, z1) >> vec3u(16u));
    return f32((b.x + b.y * b.z) >> 8u) / 16777216.0;
}

fn hashed_threshold(coarse: f32, fine: f32, blend: f32) -> f32 {
    let x = (1.0 - blend) * coarse + blend * fine;
    let a = max(min(blend, 1.0 - blend), 0.0001);
    let low = x * x / (2.0 * a * (1.0 - a));
    let middle = (x - 0.5 * a) / (1.0 - a);
    let high = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * a * (1.0 - a));
    return clamp(select(select(high, middle, x < 1.0 - a), low, x < a), 0.000001, 1.0);
}

fn hashed_cut(threshold: f32, cutoff: f32) -> f32 {
    return select(cutoff + (2.0 * threshold - 1.0) * (1.0 - cutoff), 2.0 * threshold * cutoff, threshold < 0.5);
}
#endif

#ifdef FRAGMENT
@fragment
#ifdef POINT
fn fragment(in: VertexOut) -> @location(0) vec4f {
#else
fn fragment(in: VertexOut) {
#endif
#ifdef FADE
    {
        let threshold = floor(abs(in.fade) * 16.0 + 0.5);
        let rank = bayer4(floor(in.position.xy));
        if (select((rank < threshold), (rank >= threshold), in.fade < 0.0)) {
            discard;
        }
    }
#endif
#ifdef CUTOUT
#ifdef HASHED
    let hashed_width = max(length(dpdx(in.hashed_position)), length(dpdy(in.hashed_position)));
    let hashed_level = clamp(-log2(max(hashed_width, 0.00000001)), -24.0, 24.0);
    let hashed = hashed_threshold(hashed_cell(in.hashed_position, floor(hashed_level), 0u),
        hashed_cell(in.hashed_position, floor(hashed_level) + 1.0, 0u), fract(hashed_level));
#endif
#ifdef SLOTS_SURFACE
    {
        var surface: SurfaceCtx;
        surface.alpha = textureSample(alpha_texture, alpha_sampler, in.uv).a;
        // what a mesh without vertex colours has: a graph's Vertex Color node reads it
        surface.albedo = vec3f(1.0);
        surface.uv = in.uv;
        surface.pos_w = in.slots_world;
        surface.uv2 = in.uv;
#ifdef ATTRIBUTES
#ifdef UV2
        surface.uv2 = in.uv2;
#endif
#ifdef TANGENT
        {
            let tangent_length2 = dot(in.tangent.xyz, in.tangent.xyz);
            surface.tangent = vec4f(select(in.tangent.xyz * inverseSqrt(tangent_length2), vec3f(0.0),
                tangent_length2 == 0.0), select(1.0, -1.0, in.tangent.w < 0.0));
        }
#endif
#endif
#ifdef SLOTS_OWN
        surface.own0 = in.own0;
        surface.own1 = in.own1;
#endif
        var cutoff = material.alpha.x;
        //@slot fragment.begin
        //@slot albedoBlock
        //@slot alphaTestCutoff
#ifdef HASHED
        cutoff = hashed_cut(hashed, cutoff);
#endif
        if (surface.alpha < cutoff) {
            discard;
        }
        //@slot fragment.alpha
    }
#else
#ifdef HASHED
    if (textureSample(alpha_texture, alpha_sampler, in.uv).a < hashed_cut(hashed, material.alpha.x)) {
#else
    if (textureSample(alpha_texture, alpha_sampler, in.uv).a < material.alpha.x) {
#endif
        discard;
    }
#endif
#endif
#ifdef POINT
    let depth = distance_metric(in.world, local_view.light.xyz, local_view.bias.zw, local_view.bias.x);
#ifdef OVER
    // the still casters' distance at this texel, as the cache layer holds it: a mover no nearer leaves it
    if (depth >= textureLoad(kept_face, vec2i(floor(in.position.xy)), 0).r) {
        discard;
    }
#endif
    return vec4f(depth, 1.0, 1.0, 1.0);
#endif
}
#endif
