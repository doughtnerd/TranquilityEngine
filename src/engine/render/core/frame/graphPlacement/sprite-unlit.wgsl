//@@ model sprite
//@@ keywords
//@@ values 0
//@@ refused the sprite's textures and tint (D16)
//@@ slot vertex.definitions
// Myco shader graph
@group(1) @binding(10) var uDraw_sprite: texture_2d<f32>;
@group(1) @binding(11) var uDraw_spriteSampler: sampler;
fn mycoGraphSample(map: texture_2d<f32>, map_sampler: sampler, uv: vec2f) -> vec4f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return textureSample(map, map_sampler, uv);
#else
  return textureSampleBias(map, map_sampler, uv, view.mip_bias);
#endif
}
var<private> mycoGraphClip: f32;
//@@ slot albedoBlock
var m2_rgba: vec4f = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv);
var m2_rgb: vec3f = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb;
var m2_r: f32 = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.r;
var m2_g: f32 = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.g;
var m2_b: f32 = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.b;
var m2_a: f32 = mycoGraphSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).a;
var mOut_baseColor: vec3f = m2_rgb;
var mOut_alpha: f32 = m2_a;
var mOut_alphaClip: f32 = 0.2;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphClip = mOut_alphaClip;
//@@ slot alphaTestCutoff
return mycoGraphClip;
//@@ slot fragment.alpha
#ifndef CUTOUT
if (surface.alpha < mycoGraphClip) {
  discard;
}
#endif
