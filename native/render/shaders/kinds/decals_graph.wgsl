// The decals of a shader graph or a shader asset (task K83): the decal pass's template a registered shader's own code is
// composed into (`render_shader::decals::DECALS`), as `geometry.wgsl` is the surfaces'. It is `decals_draw.wgsl` whole,
// with that file's vertex stage and functions, and another fragment stage: the values the built-in decal reads from its
// material and its three maps come from the shader's slots.
//
// WHAT A SHADER IS SHOWN. The surface behind the pixel, in its `SurfaceCtx`: `pos_w` and `normal_w` are the opaque
// surface's (the geometry pass's depth and normal), `uv` and `uv2` the decal's UV there, `own0` and `own1` the point and
// the normal in the decal's box (a graph's object space: the box is a unit cube about its origin), `tangent` 0, so a
// normal map is read in the frame of the screen's derivatives of `pos_w` and `uv`. That frame is the projection's own on
// a plain and on a mirrored box. The surface starts white (so a graph's Particle Color is white: the decal's colour is
// laid over what it makes), whole, rough and not metal. `view` has the members of the surfaces' that a graph reads, and
// `kind_world()` is the box's matrix.
//
// THE SLOTS run once, before anything is discarded: a texture's level comes from the pixels beside this one. Here are
// `vertex.definitions`, `fragment.top`, `fragment.definitions`, `fragment.begin`, `albedoBlock`,
// `fragment.metallicRoughness` and `fragment.alpha` (where a graph discards by its own clip). There is no vertex slot:
// the box is the projection, and moving its corners would change which pixels are asked, not the decal. There is no
// `reflectanceFactors`: the DBuffer holds the base colour, metal and roughness the surface's own reflectance is made of,
// and no plane of it holds light.
//
// WHAT A SHADER SAYS of a decal beside the surface: `decal_opacity` (x: of the base colour; y: of the normal; z: of
// metal, occlusion and roughness, each 0 to 1, over the decal's strength) and `decal_has_normal` (1: it makes a normal;
// 0: the surface's stays), which `graphPlacement.ts` sets under TEMPLATE_DECALS, and `surface.occlusion`.
#include <decals/draw>
#include <composer/contexts>

// `DecalView`'s bytes by the names a graph's functions read (`coreWgsl.ts`, `FRAME_FUNCTIONS`): one of the two
// variables of binding 0 an entry point.
struct GraphView {
    view_projection: mat4x4f,
    view: mat4x4f,
    // View to world: the columns of its turn, and the eye.
    inverse_x: vec4f,
    inverse_y: vec4f,
    inverse_z: vec4f,
    eye: vec4f,
    // 1 for an orthographic camera, 0 for a perspective one.
    orthographic: f32,
    // The frame's time in seconds, and the view's target in pixels.
    time: f32,
    size: vec2f,
    // What the surface's textures are read by past their level (`geometry.wgsl`'s `mip_bias`).
    mip_bias: f32,
}

@group(0) @binding(0) var<uniform> view: GraphView;

var<private> decal_opacity: vec3f = vec3f(1.0);
var<private> decal_has_normal: f32 = 0.0;
// The world matrix of the decal being drawn.
var<private> decal_world: mat4x4f;

fn kind_world() -> mat4x4f {
    return decal_world;
}

//@slot vertex.definitions
//@slot fragment.top
//@slot fragment.definitions

// A direction in the view turned to the world, unit length; 0 for none (a pixel with no surface).
fn graph_normal_w(inverse_x: vec3f, inverse_y: vec3f, inverse_z: vec3f, normal: vec3f) -> vec3f {
    let turned = inverse_x * normal.x + inverse_y * normal.y + inverse_z * normal.z;
    let length2 = dot(turned, turned);
    return turned * inverseSqrt(select(length2, 1.0, length2 == 0.0));
}

// `decal_out` with an opacity of its own for the base colour (and a multiply decal's tint), the normal and the mask.
// The planes are premultiplied, so a plane's opacity scales the whole of it; a multiply decal's are 0 but the tint.
fn graph_out(flags: u32, strength: f32, albedo: vec3f, normal: vec3f, normal_share: f32, mask: vec3f, opacity: vec3f) -> DecalOut {
    let multiply = (flags & DECAL_MULTIPLY) != 0u;
    var out = decal_out(flags, select(strength, strength * opacity.x, multiply), albedo, normal, normal_share, mask);
    out.albedo = out.albedo * opacity.x;
    out.normal = out.normal * opacity.y;
    out.mask = out.mask * opacity.z;
    return out;
}

@fragment
fn fragment_graph(in: DecalVertex) -> DecalOut {
    let one = shown[in.shown];
    let decal = decals[one.decal];
    let pixel = vec2i(in.position.xy);
    let depth = textureLoad(surface_depth, pixel, 0).r;
    let behind = textureLoad(surface_normal, pixel, 0);
    let at_view = surface_view((view.view * vec4f(in.world, 1.0)).xyz, depth, view.orthographic > 0.5);
    let world = view.inverse_x.xyz * at_view.x + view.inverse_y.xyz * at_view.y + view.inverse_z.xyz * at_view.z + view.eye.xyz;
    let at = box_point(decal.to_box_x, decal.to_box_y, decal.to_box_z, world);
    let uv = (at.xy + vec2f(0.5)) * decal.uv.xy + decal.uv.zw;
    let normal = graph_normal_w(view.inverse_x.xyz, view.inverse_y.xyz, view.inverse_z.xyz, behind.xyz);

    decal_world = decal.world;
    var surface: SurfaceCtx;
    surface.albedo = vec3f(1.0);
    surface.alpha = 1.0;
    surface.normal_w = normal;
    surface.pos_w = world;
    surface.uv = uv;
    surface.uv2 = uv;
    surface.roughness = 1.0;
    surface.occlusion = 1.0;
    surface.view_dir = normalize(view.eye.xyz - world);
    surface.ndv = abs(dot(normal, surface.view_dir));
    surface.own0 = vec4f(at, 1.0);
    // (a normal goes to the box by the box's own matrix, turned round)
    surface.own1 = vec4f(normal * mat3x3f(decal.world[0].xyz, decal.world[1].xyz, decal.world[2].xyz), 0.0);
    //@slot fragment.begin
    //@slot albedoBlock
    //@slot fragment.metallicRoughness
    //@slot fragment.alpha

    // no surface there, or one that takes no decals, or one outside the box (`fragment_decal`)
    let takes = (u32(behind.a + 0.5) & 1u) != 0u;
    if (!takes || depth == 0.0 || any(abs(at) > vec3f(0.5))) {
        discard;
    }
    let facing = dot(normal, -normalize(decal.to_box_z.xyz));
    let fade = decal_fade(at.xy, uv, facing, decal.angle.xy, decal.edge.xyz) * one.fade;
    if (fade <= 0.0) {
        discard;
    }
    let strength = clamp(surface.alpha * decal.colour.a * fade, 0.0, 1.0);
    // (each plane holds 0 to 1 of what is weighted; a graph's number may be any)
    let albedo = clamp(surface.albedo * decal.colour.rgb, vec3f(0.0), vec3f(1.0));
    let mask = clamp(vec3f(surface.metallic, surface.occlusion, surface.roughness), vec3f(0.0), vec3f(1.0));
    return graph_out(decal.flags, strength, albedo, surface.normal_w, decal.angle.z * decal_has_normal, mask, decal_opacity);
}
