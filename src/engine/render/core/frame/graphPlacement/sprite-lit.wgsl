//@@ model sprite
//@@ keywords
//@@ values 0
//@@ refused 2D lights, the sprite's textures, tint and mask (D16)
//@@ slot vertex.definitions
// Myco shader graph
@group(1) @binding(10) var uDraw_sprite: texture_2d<f32>;
@group(1) @binding(11) var uDraw_spriteSampler: sampler;
//@@ slot albedoBlock
var m2_rgba: vec4f = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv);
var m2_rgb: vec3f = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb;
var m2_r: f32 = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.r;
var m2_g: f32 = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.g;
var m2_b: f32 = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).rgb.b;
var m2_a: f32 = textureSample(uDraw_sprite, uDraw_spriteSampler, surface.uv).a;
var mOut_baseColor: vec3f = m2_rgb;
var mOut_alpha: f32 = m2_a;
var mOut_normal: vec3f = m2_rgb;
var mOut_mask: vec4f = m2_rgba;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
