//@@ model unlit
//@@ keywords
//@@ values 16
//@@ value uP1_Tint vec4f
//@@ refused the unlit look (it is lit until F5)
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
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
