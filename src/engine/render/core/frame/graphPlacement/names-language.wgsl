//@@ model default
//@@ keywords KW_FROST
//@@ values 16
//@@ value Gain f32
//@@ slot vertex.definitions
// Myco shader asset
struct MycoVertex { position: vec3f, normal: vec3f, uv: vec2f, time: f32 }
struct MycoSurfaceInput { uv: vec2f, position: vec3f, normal: vec3f, viewDir: vec3f, time: f32 }
struct MycoSurface { baseColor: vec3f, alpha: f32, metalness: f32, roughness: f32, emission: vec3f, normal: vec3f }
@group(1) @binding(10) var mycoOwn_sampler: texture_2d<f32>;
@group(1) @binding(11) var mycoOwn_samplerSampler: sampler;
const mycoOwn_position = 0.5;
const mycoOwn_flat = 1.0;
const mycoOwn_off = 1.0;
const mycoOwn_derivative_uniformity = 1.0;
const mycoOwn_function = 1.0;
const mycoOwn_read_write = 1.0;
const mycoOwn_rgba8unorm = 1.0;
const mycoOwn_xy = 1.0;
struct mycoOwn_Lane { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32 }
fn mycoOwn_saturate(x: f32) -> f32 {
  return clamp(x, 0.0, mycoOwn_position);
}
fn mycoOwn_stored(t: texture_storage_2d<rgba8unorm, read_write>) -> vec2f {
  return textureLoad(t, vec2i(0)).xy * mycoOwn_xy * mycoOwn_rgba8unorm * mycoOwn_read_write;
}
@diagnostic(off, derivative_uniformity) fn mycoOwn_gainΔ(p: ptr<function, f32>) -> f32 {
  *p = *p * mycoOwn_function;
  return mycoOwn_saturate(*p) * mycoOwn_flat * mycoOwn_off * mycoOwn_derivative_uniformity;
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  var uniformsΔ = plugin.myco_graph.Gain;
  let sampled = textureSample(mycoOwn_sampler, mycoOwn_samplerSampler, s.uv);
  (*out).baseColor = sampled.rgb;
  (*out).alpha = mycoOwn_gainΔ(&uniformsΔ);
}
fn mycoAssetSurface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  surface(s, out);
}
fn mycoTangentFrame(eyePos: vec3f, n: vec3f, uv: vec2f) -> mat3x3f {
  let q0: vec3f = dpdx(eyePos);
  let q1: vec3f = -dpdy(eyePos);
  let st0: vec2f = dpdx(uv);
  let st1: vec2f = -dpdy(uv);
  let q1perp: vec3f = cross(n, q1); // left-handed order (ADR 0164)
  let q0perp: vec3f = cross(q0, n);
  let T: vec3f = q1perp * st0.x + q0perp * st1.x;
  let B: vec3f = q1perp * st0.y + q0perp * st1.y;
  let det: f32 = max(dot(T, T), dot(B, B));
  let scale: f32 = select(inverseSqrt(det), 0.0, det == 0.0);
  return mat3x3f(T * scale, B * scale, n);
}
fn mycoTime() -> f32 {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return 0.0;
#else
  return view.time;
#endif
}
fn mycoEye() -> vec3f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return vec3f(0.0);
#else
  return view.eye.xyz;
#endif
}
fn mycoFaceNormal(n: vec3f) -> vec3f {
  let length2 = dot(n, n);
  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var mycoS: MycoSurface = MycoSurface(vec3f(1.0), 1.0, 0.0, 0.5, vec3f(0.0), vec3f(0.0, 0.0, 1.0));
mycoAssetSurface(MycoSurfaceInput(surface.uv, surface.pos_w, mycoFaceNormal(surface.normal_w), mycoFaceNormal(mycoEye() - surface.pos_w), mycoTime()), &mycoS);
surface.albedo = mycoS.baseColor;
surface.alpha = mycoS.alpha;
mycoGraphMetalRough = vec2f(mycoS.metalness, mycoS.roughness);
mycoGraphEmission = mycoS.emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
