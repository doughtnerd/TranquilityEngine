// The composer's worked example (task D2; `render-shader`'s `variant` module): the records the example lit template's
// bindings hold. Chunk `composer/scene`; gives `View`, `Light`, `Material`, `Instance`. Not drawn by any pass: it is the
// shape the templates take on the composer (the geometry template's move, task D3′, follows it).

// Once a view: the camera, the main shadow's projection and the ambient term.
struct View {
    view_projection: mat4x4f,
    shadow_matrix: mat4x4f,
    eye: vec3f,
    ambient: f32,
}

// One light of the view's list: direction towards the light, intensity, linear colour.
struct Light {
    dir: vec3f,
    intensity: f32,
    color: vec3f,
    pad: f32,
}

// A material's values. `shading_model` and `params` reach the lighting half through `GBufferCtx`.
struct Material {
    base_colour: vec4f,
    emissive: vec3f,
    metal: f32,
    roughness: f32,
    alpha_cutoff: f32,
    normal_scale: f32,
    shading_model: u32,
    params: array<vec4f, 2>,
}

// One instance of a draw's range.
struct Instance {
    world: mat4x4f,
}
