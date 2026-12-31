// What the sky's passes are told of a view (CM4, task D12b; `render-core/src/passes/sky/view.rs` writes it). It takes the
// place `geometry.wgsl` has for a drawn surface: the lighting's chunks read `view.view` and `view.eye` and call
// `view_depth`.
struct View {
    // The world (origin-relative) to the view; left-handed, +Z forward. And the view to the world.
    view: mat4x4f,
    world: mat4x4f,
    // The world (origin-relative, of this frame) to the clip space of the frame before.
    to_previous: mat4x4f,
    // xyz: the camera; w: 1 for an orthographic view.
    eye: vec4f,
    // A pixel's place in the target to its x and y in the view: `pixel * place.xy + place.zw`, a metre away in a
    // perspective view.
    place: vec4f,
    // The clouds' rectangle in their textures, texels: x, y, width, height.
    clouds: vec4f,
    // x: 1 where they are marched. y: 1 where the frame before's are this view's. z: where in its step a ray begins this
    // frame, 0 to 1. w: 1 for a picture that lights the World: it has no disc and no star.
    marched: vec4f,
}

@group(0) @binding(0) var<uniform> view: View;

// The way a pixel at `pixel` in the view's target looks, of length 1. An orthographic view looks one way.
fn ray_of(pixel: vec2f) -> vec3f {
    let across = select(pixel * view.place.xy + view.place.zw, vec2f(0.0), view.eye.w == 1.0);
    return normalize(view.world[0].xyz * across.x + view.world[1].xyz * across.y + view.world[2].xyz);
}
