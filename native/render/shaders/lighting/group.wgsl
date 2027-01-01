// The lighting's shared ground (seam S3 of milestone CM4; `layouts.md` section 27): the view's row, what every chunk is
// told of the pixel, and the two bindings all of them read. Group 3 is the last group WebGPU guarantees
// (maxBindGroups 4) and the frame's whole: groups 0 to 2 are the geometry template's
// (`render_shader::geometry::bind`), and a chunk of `lighting/` declares the bindings that are its own.
//
// AN INPUT A FRAME HAS NOT costs a test of the row and no texture read: its flag is clear, its count 0 or its layer -1,
// and its chunk answers "absent" before it reads anything. What is bound then is a stand-in
// (`render_shader::lighting::bind`).

// One directional light (48 bytes).
struct Sun {
    // xyz: the direction the light travels, world space (Babylon's `DirectionalLight.direction`, sent as
    // `vLightData.xyz`, light.js 323 and lightFragment 43; the engine sets it to minus the light's direction to it,
    // lighting.ts 856), not necessarily of length 1: the shader normalises it and reads its length as Babylon does
    // (pbrDirectLightingSetupFunctions 28). w: the light's radius, Babylon's `Light.radius` (0.00001 by default,
    // light.js 252; the engine never sets it), sent as `vLightSpecular.a` (light.js 328): it widens the roughness.
    direction: vec4f,
    // rgb: the light's radiance, its linear colour times its intensity (`vLightDiffuse.rgb`, light.js 322-325: the
    // photometric scale of a directional light is 1, light.js 717-721). w: 0.
    radiance: vec4f,
    // x: its row in the light table (0: the default rig's). y: its slot in `shadows` plus one, 0 with no map
    // (`render_shader::lighting::sun_shadow_of`): whose shadow `sun_shadow` reads; `SHADOW_PAGED` for a sun whose shadow is
    // of the virtual maps' pages (`lighting/pages.wgsl`). z: the layers it lights. w: its
    // channel of the contact shadows plus one in the low half, its cookie's record plus one in the high; 0 with none.
    which: vec4u,
}

// What the view is lit by (one row a view, at a dynamic offset). `render_shader::lighting::LightingRow` is the same
// struct and says what each member is; an input a frame has not is told by a clear flag, a count of 0 or a layer of -1.
struct Lighting {
    suns: array<Sun, 4>,
    // The ambient lights of some layers alone: x the first one's record in `lights`, y how many.
    ambient_masked: vec4u,
    // rgb: the ambient lights of every layer, their linear colours times their intensities summed: what a hemispheric
    // light's sky and ground colours are, which the engine sets equal (lighting.ts 1134-1136: "the same from every
    // direction"), so it is an irradiance over pi. Black when there is none.
    ambient_radiance: vec4f,
    // x `LIGHTING_*` bits, y the suns, z the view's local lights, w the view's row.
    counts: vec4u,
    clusters: vec4u,
    cluster_refs: vec4u,
    cluster_scale: vec4f,
    environment: EnvironmentLight,
    captures: vec4u,
    capture_first: vec4u,
    fog_colour: vec4f,
    fog: vec4f,
    height_fog: vec4f,
    height_fog_colour: vec4f,
    fog_light: vec4f,
    froxels: vec4f,
    // The shadow of the sky's clouds (`lighting/clouds.wgsl`): xy the middle of its map (origin-relative x and z), z 1 over
    // its side in metres, 0 with none, w which of `suns` it is of; then xy how far its ray goes aside a metre up, z the
    // height of the World's origin over the ground.
    clouds: vec4f,
    cloud_sun: vec4f,
    screen_shadow: vec4i,
    screen_indirect: vec4i,
    screen_other: vec4i,
    rect: vec4f,
}

// Bits of `Lighting.counts.x` (`render_shader::lighting::flag`).
// Babylon's SPECULARTERM: a light's specular colour is not black. With it clear no light has a specular term.
const LIGHTING_SPECULAR: u32 = 1u;
const LIGHTING_ENVIRONMENT: u32 = 2u;
const LIGHTING_CLUSTERED: u32 = 4u;
const LIGHTING_AREA: u32 = 8u;
const LIGHTING_COOKIES: u32 = 16u;
const LIGHTING_PROFILES: u32 = 32u;
const LIGHTING_LOCAL_SHADOWS: u32 = 64u;
const LIGHTING_CAPTURES: u32 = 128u;
const LIGHTING_PROBE_VOLUMES: u32 = 256u;
const LIGHTING_FOG_DISTANCE: u32 = 512u;
const LIGHTING_FOG_HEIGHT: u32 = 1024u;
const LIGHTING_FROXELS: u32 = 2048u;
const LIGHTING_PAGES: u32 = 4096u;
const LIGHTING_GLOBAL_ILLUMINATION: u32 = 8192u;

@group(3) @binding(0) var<uniform> lighting: Lighting;
// Babylon's environment BRDF table (the scene's `environmentBRDFTexture`, brdfTextureTools.js 25-45): the weights of
// the height-correlated split-sum reflectance (Smith GGX), x of F90 - F0 and y of F0, so the reflectance is
// `(F90 - F0) * x + F0 * y` (pbrBRDFFunctions' `getReflectanceFromBRDFLookup`, BRDF_V_HEIGHT_CORRELATED), y being the
// directional albedo; read at (NdotV, perceptual roughness) (pbrBRDFFunctions 24). The pass binds the same table as
// Babylon's: decoded from its RGBD form (Babylon expands it, brdfTextureTools.js 45), one level, row 0 at roughness 0
// (made with no Y flip, 32), sampled bilinear with clamped edges (32, 41-42).
// It is a level of its own among the tables (`render_shader::lighting::table`), read at that very level.
@group(3) @binding(1) var lighting_luts: texture_2d<f32>;
const BRDF_LEVEL: f32 = 1.0;
// Trilinear, clamped: what every float texture of the group is read with.
@group(3) @binding(2) var linear_clamp: sampler;
// The records of what was captured and of the cookies, each kind's from its lane of `lighting.capture_first`
// (`lighting/captures.wgsl`, `lighting/cookies.wgsl`).
@group(3) @binding(10) var<storage, read> captures: array<vec4u>;

// The pixel, as every lighting chunk reads it.
struct LitPoint {
    // World space, origin-relative.
    position: vec3f,
    // The shading normal, after the normal map, the decals and a back face's turn.
    normal: vec3f,
    // The interpolated normal, or the face's.
    geometric_normal: vec3f,
    // To the camera.
    view_dir: vec3f,
    n_dot_v: f32,
    // The specular anti-aliasing (`specular_aa`): x the roughness a direct light's highlight is at least, y what the
    // indirect light's average slope is widened by.
    aa: vec2f,
    // The diffuse albedo, the metalness, the perceptual roughness, F0 and F90, the emitted light.
    albedo: vec3f,
    metal: f32,
    roughness: f32,
    f0: vec3f,
    f90: vec3f,
    emissive: vec3f,
    // What the material itself keeps of the indirect light (an occlusion map's; 1: the core reads none yet).
    occlusion: f32,
    // The layers the instance is on, and its `LIT_*` bits (`geometry.wgsl`).
    layers: u32,
    lit: u32,
#ifdef LIGHTMAP
    // Where the pixel is in its lightmap (read while `lit` has LIT_LIGHTMAP).
    lightmap: vec2f,
#endif
    // The fragment's position: xy the pixel in the view's target, z its depth.
    frag: vec4f,
}

// Light by what reflects it.
struct Lobes {
    // Before the albedo.
    diffuse: vec3f,
    specular: vec3f,
}

// The texel of a texture as large as the view's target (`screen_light`, `screen_bits`).
fn pixel_of(p: LitPoint) -> vec2i {
    return vec2i(p.frag.xy);
}
