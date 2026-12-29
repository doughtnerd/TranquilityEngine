// The impostor kind's coverage (`kind/coverage`; task D14 part 2 of CM3): the three baked views of the pixel, blended,
// and the pixel kept or not by its dithered coverage. Both scene passes run this text on the same varyings, so the
// colour pass keeps exactly the pixels whose depth the geometry pass wrote.
//
// What the three views give, kept for `kind_surface` (`impostor_surface.wgsl`), which runs after it in the same
// pixel: the atlases are read once a pixel.
struct ImpostorBlend {
    // rgb: the frames' colours, linear, each times its weight; a: the weights' sum, the coverage.
    colour: vec4f,
    // The frames' model-space normals, each times its weight.
    normal: vec3f,
}

var<private> impostor_blend: ImpostorBlend;

// One of the three frames of the grid place `grid` at the pixel whose ray, in the model's space, starts at `cam`
// along `ray`: the frame is read where the ray meets its plane, moved once along the ray by the depth it holds there
// (the parallax). Its weight is the grid's times its coverage; off its square a frame sees nothing.
fn impostor_tap(grid: vec4f, k: i32, cam: vec3f, ray: vec3f) -> ImpostorBlend {
    let radius = impostor.sphere.w;
    let frames = impostor.atlas.x;
    let frame_px = impostor.atlas.y;
    let frame = impostor_frame(grid, k);
    let d = impostor_frame_dir(frame.xy, frames, impostor.atlas.z);
    let q = impostor_ray_plane(cam, ray, d);
    let depth = textureSample(impostor_normal, impostor_normal_sampler,
        impostor_atlas_uv(frame.xy, impostor_local(d, q, radius), frames, frame_px)).a;
    let local = impostor_local(d, impostor_parallax(q, ray, d, depth, radius), radius);
    let uv = impostor_atlas_uv(frame.xy, local, frames, frame_px);
    let colour = textureSample(impostor_colour, impostor_colour_sampler, uv);
    let normal = textureSample(impostor_normal, impostor_normal_sampler, uv);
    let inside = step(0.0, local.x) * step(local.x, 1.0) * step(0.0, local.y) * step(local.y, 1.0);
    let weight = frame.z * colour.a * inside;
    return ImpostorBlend(vec4f(colour.rgb * weight, weight), (normal.rgb * 2.0 - 1.0) * weight);
}

// The three frames of the pixel `in`, blended. The camera and the pixel are in the model's space relative to the
// sphere's centre: the pixel's world position and what the view looks from, through the instance's inverse. An
// orthographic view looks from far along its axis (a thousand radii, as Babylon's path places it).
fn impostor_sampled(in: VertexOut) -> ImpostorBlend {
    let inverse = mat3x3f(in.impostor_x.xyz, in.impostor_y.xyz, in.impostor_z.xyz);
    let centre = vec3f(in.impostor_x.w, in.impostor_y.w, in.impostor_z.w);
    let pixel = inverse * (in.world_position - centre);
    let far = impostor_unit(inverse * -impostor_forward()) * (impostor.sphere.w * 1000.0);
    let cam = select(inverse * (view.eye.xyz - centre), far, impostor_orthographic(view.view_projection));
    let ray = impostor_unit(pixel - cam);
    let grid = impostor_grid(impostor_unit(cam), impostor.atlas.x, impostor.atlas.z);
    // (three calls, none in a branch: every atlas read has its derivatives)
    let a = impostor_tap(grid, 0, cam, ray);
    let b = impostor_tap(grid, 1, cam, ray);
    let c = impostor_tap(grid, 2, cam, ray);
    return ImpostorBlend(a.colour + b.colour + c.colour, a.normal + b.normal + c.normal);
}

// Whether the pixel is kept: its coverage against the view's dither (`impostor_noise`). The index is the view's,
// which a variant with FADE declares; an impostor's batch always has it (the batch is its own crossfade twin,
// `frame/impostorRows.ts`), and one drawn without holds the still pattern.
fn kind_keeps(in: VertexOut) -> bool {
    impostor_blend = impostor_sampled(in);
#ifdef FADE
    let index = view.dither;
#else
    let index = 0u;
#endif
    return impostor_keeps(impostor_blend.colour.a, impostor_noise(in.position.xy, index));
}
