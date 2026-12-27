//@@ model eye
//@@ keywords
//@@ values 32
//@@ refused the eye's refraction and lighting (CM4, D18′)
//@@ slot vertex.definitions
// Myco shader graph
struct MycoGraphValues {
  uP3_Tile: vec2f,
  uP1_Tint: vec4f,
}
@group(1) @binding(9) var<uniform> uniforms: MycoGraphValues;
@group(1) @binding(10) var uP4_Map: texture_2d<f32>;
@group(1) @binding(11) var uP4_MapSampler: sampler;
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var m8_out: vec2f = uniforms.uP3_Tile;
var m9_out: vec2f = (surface.uv * m8_out + vec2f(0.0, 0.0));
var mOut_eyeIrisUv: vec2f = m9_out;
var mOut_irisDepth: f32 = 2.5;
var mOut_corneaIOR: f32 = 1.376;
var mOut_limbalRing: f32 = 0.1;
var m4_rgba: vec4f = textureSample(uP4_Map, uP4_MapSampler, surface.uv);
var m4_rgb: vec3f = textureSample(uP4_Map, uP4_MapSampler, surface.uv).rgb;
var m4_r: f32 = textureSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.r;
var m4_g: f32 = textureSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.g;
var m4_b: f32 = textureSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.b;
var m4_a: f32 = textureSample(uP4_Map, uP4_MapSampler, surface.uv).a;
var m1_out: vec4f = uniforms.uP1_Tint;
var m6_out: vec4f = (vec4f(m4_rgb, 1.0) * m1_out);
var mOut_baseColor: vec3f = m6_out.xyz;
var mOut_alpha: f32 = m4_a;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var mOut_emission: vec3f = vec3f(0.0, 0.0, 0.0);
var mOut_scatteringColor: vec3f = vec3f(0.7912983683680552, 0.43415352650826816, 0.3515326237405846);
var mOut_scatteringRadius: f32 = 1.0;
var mOut_skinThickness: f32 = 1.0;
var mOut_translucency: f32 = 0.0;
var mOut_skinSpecular: f32 = 0.7;
var mOut_skinSecondaryRoughness: f32 = 0.6;
var mOut_lobeMix: f32 = 0.15;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
