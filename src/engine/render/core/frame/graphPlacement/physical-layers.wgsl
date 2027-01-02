//@@ model default
//@@ keywords
//@@ values 16
//@@ value uP1_Tint vec4f
//@@ refused clear coat (the layer's task)
//@@ refused sheen (the layer's task)
//@@ refused iridescence (the layer's task)
//@@ refused anisotropy (the layer's task)
//@@ slot vertex.definitions
// Myco shader graph
@group(1) @binding(10) var uP4_Map: texture_2d<f32>;
@group(1) @binding(11) var uP4_MapSampler: sampler;
fn mycoGraphSample(map: texture_2d<f32>, map_sampler: sampler, uv: vec2f) -> vec4f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return textureSample(map, map_sampler, uv);
#else
  return textureSampleBias(map, map_sampler, uv, view.mip_bias);
#endif
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var m4_rgba: vec4f = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv);
var m4_rgb: vec3f = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv).rgb;
var m4_r: f32 = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.r;
var m4_g: f32 = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.g;
var m4_b: f32 = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv).rgb.b;
var m4_a: f32 = mycoGraphSample(uP4_Map, uP4_MapSampler, surface.uv).a;
var m1_out: vec4f = plugin.myco_graph.uP1_Tint;
var m6_out: vec4f = (vec4f(m4_rgb, 1.0) * m1_out);
var mOut_baseColor: vec3f = m6_out.xyz;
var mOut_alpha: f32 = m4_a;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var mOut_emission: vec3f = vec3f(0.0, 0.0, 0.0);
var mOut_clearcoat: f32 = 1.0;
var mOut_clearcoatRoughness: f32 = 0.0;
var mOut_sheenColor: vec3f = vec3f(1.0, 0.0, 0.0);
var mOut_sheenRoughness: f32 = 1.0;
var mOut_iridescence: f32 = 0.5;
var mOut_anisotropy: f32 = 0.5;
var mOut_anisotropyDirection: vec2f = vec2f(1.0, 0.0);
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
