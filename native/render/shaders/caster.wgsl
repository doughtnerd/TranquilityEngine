// The shadow casters of a cascade (ADR 0827; rulings R48 to R51; proof-layouts.md section 6): depth only, into one
// layer of the cascade map, instanced.
//
// The arithmetic is Babylon's shadow map shader's, in its order (`shadowMap.vertex`, `shadowMapVertexNormalBias`,
// `shadowMapVertexMetric`, `shadowMapFragment`, and the engine's fade dither, `lodFade.ts`), so a layer the core draws
// holds the depths Babylon's own pass would have written. Where a line looks as if it could be simpler (the bias
// added in the vertex stage and again in the fragment stage, the normal divided by the squared axis lengths), it
// is that way there.
//
// Variants are cut by the lines `#ifdef NAME`, `#else` and `#endif`, which the pass resolves before the text reaches
// the device (`passes/shader.rs`): NORMAL (the mesh has normals), CUTOUT (the material tests an alpha texture; the
// mesh has a UV set), CLAMP (the fragment stage writes the depth), FADE (the batch crossfades), TURN (with CUTOUT, the
// core frame's: the UV set turns before its scale and offset; the hybrid never defines it). One pipeline layout
// serves every variant: a variant that does not read a binding does not declare it.
#ifdef KIND_HOOKS_CONTRACT
// (No kind defines KIND_HOOKS_CONTRACT: these lines document the hooks and give no line in a resolved text, so a
// variant with no kind keeps its bytes.)
//
// A KIND'S HOOKS (seam S0c; `render_shader::kind`; this file's and `local_caster.wgsl`'s). A kind fills hooks with chunk
// files of its own and never edits this file. A conditional on a `KIND_` define is a hook's: the resolver
// (`passes/shader.rs`) gives no line at all for its directive lines and for its branch not taken, and its
// `#include <kind/...>` gives the kind's chunk there. What each chunk gives:
//   KIND_VERTEX_INPUTS  `kind/vertex_inputs`: members added at the end of `struct VertexIn`, the kind's vertex streams
//                       at `@location`s 8 to 15 (the built-in ones use 0 to 2 here, 0 to 3 in the scene passes; 4 to
//                       7 are the mesh's own streams': `passes/kinds/streams.rs`).
//   KIND_CASTER_VERTEX  `kind/caster_vertex`: module-scope declarations, among them
//                       `fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f)`, which moves the vertex as
//                       the scene passes' `kind_vertex` does (writes `(*in).position`, and `(*in).normal` under NORMAL).
//                       `project` copies its vertex to a `var in` and calls it first.
// A chunk may use this file's conditionals (`#ifdef NORMAL`), resolved with the same defines.
#endif

struct Cascade {
    view_projection: mat4x4f,
    // xyz: the direction the light travels. w: 1, or -1 where the map is drawn upside down.
    light: vec4f,
    // Depth bias, normal bias, min z, min z + max z.
    bias: vec4f,
}

struct Material {
    // x: the alpha cutoff. z, w: with TURN, the UV rotation's cosine and sine.
    alpha: vec4f,
    // Scale x, y, then offset x, y, of the UV set.
    uv: vec4f,
}

@group(0) @binding(0) var<uniform> cascade: Cascade;
#ifdef CUTOUT
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var alpha_texture: texture_2d<f32>;
@group(1) @binding(2) var alpha_sampler: sampler;
#endif
@group(2) @binding(0) var<storage, read> worlds: array<mat4x4f>;
#ifdef FADE
@group(2) @binding(1) var<storage, read> fades: array<f32>;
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
#ifdef KIND_VERTEX_INPUTS
#include <kind/vertex_inputs>
#endif
}

struct VertexOut {
    @builtin(position) position: vec4f,
#ifdef CLAMP
    @location(0) z: f32,
#endif
#ifdef CUTOUT
    @location(1) uv: vec2f,
#endif
#ifdef FADE
    @location(2) fade: f32,
#endif
}

#ifdef KIND_CASTER_VERTEX
#include <kind/caster_vertex>

fn project(vertex: VertexIn, world: mat4x4f) -> VertexOut {
    var in = vertex;
    kind_caster_vertex(&in, world);
#else
fn project(in: VertexIn, world: mat4x4f) -> VertexOut {
#endif
    var at = world * vec4f(in.position, 1.0);
#ifdef NORMAL
    if (cascade.bias.y != 0.0) {
        let axes = mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz);
        var normal = in.normal / vec3f(dot(axes[0], axes[0]), dot(axes[1], axes[1]), dot(axes[2], axes[2]));
        normal = normalize(axes * normal);
        let to_light = normalize(-cascade.light.xyz);
        let n_dot_l = dot(normal, to_light);
        // Babylon takes the root of `1 - n_dot_l * n_dot_l` as it is; rounding can put that a hair under 0 for a
        // face that looks straight at the light, and the root of a negative number is no number at all.
        let sine = sqrt(max(1.0 - n_dot_l * n_dot_l, 0.0));
        at = vec4f(at.xyz - normal * (cascade.bias.y * sine), at.w);
    }
#endif
    var out: VertexOut;
    out.position = cascade.view_projection * at;
    out.position.z += cascade.bias.x * out.position.w * 0.5;
#ifdef CLAMP
    out.z = out.position.z;
    out.position.z = 0.0;
#endif
    out.position.y *= cascade.light.w;
#ifdef CUTOUT
#ifdef TURN
    // The core frame's cutout (task C17): the UV set turned by the material's rotation (cosine, sine in alpha z, w)
    // before its scale and offset, as the geometry pass's `transform_uv` turns it (Babylon's `wAng`).
    let turn = material.alpha.zw;
    let turned = vec2f(in.uv.x * turn.x - in.uv.y * turn.y, in.uv.x * turn.y + in.uv.y * turn.x);
    out.uv = turned * material.uv.xy + material.uv.zw;
#else
    out.uv = in.uv * material.uv.xy + material.uv.zw;
#endif
#endif
#ifdef FADE
    out.fade = fades[in.instance];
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
    return project(in, worlds[in.instance]);
}

// Of a range with both kinds, the instances whose matrix does not mirror.
@vertex
fn vertex_plain(in: VertexIn) -> VertexOut {
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return left_out();
    }
    return project(in, world);
}

// Of a range with both kinds, the instances whose matrix mirrors.
@vertex
fn vertex_mirrored(in: VertexIn) -> VertexOut {
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return project(in, world);
    }
    return left_out();
}

#ifdef FADE
fn bayer2(p: vec2f) -> f32 {
    return (2.0 * p.y + p.x + 1.0) % 4.0;
}

fn bayer4(p: vec2f) -> f32 {
    return 4.0 * bayer2(p % 2.0) + bayer2(floor(0.5 * (p % 4.0)));
}
#endif

#ifdef FRAGMENT
@fragment
#ifdef CLAMP
fn fragment(in: VertexOut) -> @builtin(frag_depth) f32 {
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
    if (textureSample(alpha_texture, alpha_sampler, in.uv).a < material.alpha.x) {
        discard;
    }
#endif
#ifdef CLAMP
    let depth = (in.z + cascade.bias.z) / cascade.bias.w + cascade.bias.x;
    return clamp(depth, 0.0, 1.0);
#endif
}
#endif
