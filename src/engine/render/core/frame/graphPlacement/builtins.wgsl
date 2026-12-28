//@@ model default
//@@ keywords
//@@ values 0
//@@ slot vertex.definitions
// Myco shader graph
fn mycoRandom(uv: vec2f) -> f32 { return fract(sin(dot(uv, vec2f(12.9898, 78.233))) * 43758.5453); }
fn mycoValueNoise(uv: vec2f) -> f32 {
  let i: vec2f = floor(uv);
  var f: vec2f = fract(uv);
  f = f * f * (3.0 - 2.0 * f);
  let a: f32 = mycoRandom(i);
  let b: f32 = mycoRandom(i + vec2f(1.0, 0.0));
  let c: f32 = mycoRandom(i + vec2f(0.0, 1.0));
  let d: f32 = mycoRandom(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
fn mycoSimpleNoise(uv: vec2f, scale: f32) -> f32 {
  var t: f32 = 0.0;
  for (var i: i32 = 0; i < 3; i++) {
    let freq: f32 = pow(2.0, f32(i));
    let amp: f32 = pow(0.5, f32(3 - i));
    t += mycoValueNoise(uv * scale / freq) * amp;
  }
  return t;
}
fn mycoTime() -> f32 {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return 0.0;
#else
  return view.time;
#endif
}
fn mycoResolution() -> vec2f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return vec2f(0.0);
#else
  return view.size;
#endif
}
fn mycoEye() -> vec3f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return vec3f(0.0);
#else
  return view.eye.xyz;
#endif
}
fn mycoViewMatrix() -> mat4x4f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return mat4x4f();
#else
  return view.view;
#endif
}
fn mycoPixel(world: vec3f) -> vec2f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return vec2f(0.0);
#else
  let clip = view.view_projection * vec4f(world, 1.0);
  return (clip.xy / clip.w * 0.5 + 0.5) * view.size;
#endif
}
fn mycoWorldMatrix(instance: u32) -> mat4x4f {
#if defined(KIND_WORLD)
  return kind_world();
#elif defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return worlds[instance];
#else
  return instances[instance].world;
#endif
}
fn mycoFaceNormal(n: vec3f) -> vec3f {
  let length2 = dot(n, n);
  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot vertex.position
var m1_out: vec3f = vertex.pos_local;
var m2_out: vec3f = (mycoWorldMatrix(vertex.instance) * vec4f(vertex.pos_local, 1.0)).xyz;
var m15_out: vec3f = (m1_out + m2_out);
var m3_out: vec3f = (mycoViewMatrix() * (mycoWorldMatrix(vertex.instance) * vec4f(vertex.pos_local, 1.0))).xyz;
var m4_out: vec3f = mycoFaceNormal(vertex.normal);
var m16_out: vec3f = (m3_out + m4_out);
var m18_out: vec3f = (m15_out + m16_out);
var m5_out: vec3f = mycoFaceNormal((mycoWorldMatrix(vertex.instance) * vec4f(vertex.normal, 0.0)).xyz);
var m6_out: vec3f = mycoFaceNormal((mycoViewMatrix() * (mycoWorldMatrix(vertex.instance) * vec4f(vertex.normal, 0.0))).xyz);
var m17_out: vec3f = (m5_out + m6_out);
var m7_out: vec3f = mycoFaceNormal(mycoEye() - (mycoWorldMatrix(vertex.instance) * vec4f(vertex.pos_local, 1.0)).xyz);
var m19_out: vec3f = (m17_out + m7_out);
var m20_out: vec3f = (m18_out + m19_out);
var m8_out: f32 = mycoSimpleNoise(vertex.uv, 500.0);
var m21_out: vec3f = (m20_out + vec3f(m8_out));
var mOut_vertexOffset: vec3f = m21_out;
vertex.pos_local = vertex.pos_local + (mOut_vertexOffset);
vertex.own0 = vec4f(vertex.pos_local, 1.0);
vertex.own1 = vec4f(vertex.normal, 0.0);
//@@ slot albedoBlock
let mycoVColor: vec4f = vec4f(surface.albedo, 1.0);
var mOut_baseColor: vec3f = vec3f(1.0, 1.0, 1.0);
var mOut_alpha: f32 = 1.0;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var m1_out: vec3f = surface.own0.xyz;
var m2_out: vec3f = surface.pos_w;
var m15_out: vec3f = (m1_out + m2_out);
var m3_out: vec3f = (mycoViewMatrix() * vec4f(surface.pos_w, 1.0)).xyz;
var m4_out: vec3f = mycoFaceNormal(surface.own1.xyz);
var m16_out: vec3f = (m3_out + m4_out);
var m18_out: vec3f = (m15_out + m16_out);
var m5_out: vec3f = mycoFaceNormal(surface.normal_w);
var m6_out: vec3f = mycoFaceNormal((mycoViewMatrix() * vec4f(surface.normal_w, 0.0)).xyz);
var m17_out: vec3f = (m5_out + m6_out);
var m7_out: vec3f = mycoFaceNormal(mycoEye() - surface.pos_w);
var m19_out: vec3f = (m17_out + m7_out);
var m20_out: vec3f = (m18_out + m19_out);
var m8_out: f32 = mycoSimpleNoise(surface.uv, 500.0);
var m21_out: vec3f = (m20_out + vec3f(m8_out));
var m9_rgba: vec4f = mycoVColor;
var m9_rgb: vec3f = mycoVColor.rgb;
var m9_a: f32 = mycoVColor.a;
var m22_out: vec3f = (m21_out + m9_rgb);
var m10_out: f32 = pow(1.0 - clamp(dot(normalize(mycoFaceNormal(surface.normal_w)), normalize(mycoFaceNormal(mycoEye() - surface.pos_w))), 0.0, 1.0), 1.0);
var m23_out: vec3f = (m22_out + vec3f(m10_out));
var m12_out: vec2f = (mycoPixel(surface.pos_w) / mycoResolution());
var m14_r: f32 = vec4f(m12_out, 0.0, 1.0).x;
var m14_g: f32 = vec4f(m12_out, 0.0, 1.0).y;
var m14_b: f32 = vec4f(m12_out, 0.0, 1.0).z;
var m14_a: f32 = vec4f(m12_out, 0.0, 1.0).w;
var m11_time: f32 = mycoTime();
var m11_sine: f32 = sin(mycoTime());
var m11_cosine: f32 = cos(mycoTime());
var m13_rgba: vec4f = vec4f(m14_r, m14_g, m11_time, 0.0);
var m13_rgb: vec3f = vec3f(m14_r, m14_g, m11_time);
var m13_rg: vec2f = vec2f(m14_r, m14_g);
var m24_out: vec3f = (m23_out + m13_rgb);
var mOut_emission: vec3f = m24_out;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
