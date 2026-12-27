//@@ model default
//@@ keywords
//@@ values 32
//@@ slot vertex.definitions
// Myco shader graph
struct MycoGraphValues {
  uP1_Tint: vec4f,
  uP0_Gain: f32,
}
@group(1) @binding(9) var<uniform> uniforms: MycoGraphValues;
@group(1) @binding(10) var uP4_Map: texture_2d<f32>;
@group(1) @binding(11) var uP4_MapSampler: sampler;
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
var<private> mycoGraphBase: vec3f;
var<private> mycoGraphSpecular: vec3f;
var<private> mycoGraphTransmission: f32;
//@@ slot albedoBlock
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
var mOut_metalness: f32 = 0.2;
var mOut_roughness: f32 = 0.5;
var mOut_emission: vec3f = vec3f(0.0, 0.0, 0.0);
var m2_out: f32 = uniforms.uP0_Gain;
var mOut_transmission: f32 = m2_out;
var mOut_thickness: f32 = 0.0;
var mOut_ior: f32 = 1.4;
var mOut_specularIntensity: f32 = 0.8;
var mOut_specularColor: vec3f = vec3f(0.7874122893956172, 0.6038273388553378, 0.44798841244188325);
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
mycoGraphSpecular = vec3f(pow((mOut_ior - 1.0) / (mOut_ior + 1.0), 2.0) * (mOut_specularIntensity)) * (mOut_specularColor);
mycoGraphTransmission = clamp(mOut_transmission, 0.0, 1.0);
//@@ slot fragment.alpha
surface.alpha = surface.alpha * (1.0 - mycoGraphTransmission);
//@@ slot fragment.metallicRoughness
mycoGraphBase = surface.albedo;
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.albedo = mycoGraphBase * (vec3f(1.0) - mycoGraphSpecular) * (1.0 - surface.metallic);
surface.reflectivity = mycoGraphSpecular * (1.0 - surface.metallic) + mycoGraphBase * surface.metallic;
surface.emissive = mycoGraphEmission;
