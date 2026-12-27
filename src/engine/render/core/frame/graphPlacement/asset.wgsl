//@@ model default
//@@ keywords KW_FROST
//@@ values 64
//@@ slot vertex.definitions
// Myco shader asset
struct MycoVertex { position: vec3f, normal: vec3f, uv: vec2f, time: f32 }
struct MycoSurfaceInput { uv: vec2f, position: vec3f, normal: vec3f, viewDir: vec3f, time: f32 }
struct MycoSurface { baseColor: vec3f, alpha: f32, metalness: f32, roughness: f32, emission: vec3f, normal: vec3f }
struct MycoGraphValues {
  Gain: f32,
  Tint: vec4f,
  Sway: vec3f,
  Tile: vec2f,
}
@group(1) @binding(9) var<uniform> uniforms: MycoGraphValues;
@group(1) @binding(10) var Map: texture_2d<f32>;
@group(1) @binding(11) var MapSampler: sampler;
// uniforms.uMycoMainLight is only named here
fn lift(p: vec3f) -> f32 {
  return sin(p.x + mycoTime()) * uniforms.Gain;
}
fn vertexOffset(v: MycoVertex) -> vec3f {
  return v.normal * lift(v.position);
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let base = textureSample(Map, MapSampler, s.uv) * uniforms.Tint;
  (*out).baseColor = base.rgb;
  (*out).alpha = base.a;
#ifdef KW_FROST
  (*out).roughness = 0.9;
#endif
  (*out).emission = s.viewDir * mycoResolution().x * 0.0;
  (*out).normal = vec3f(0.1, 0.0, 1.0);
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
fn mycoFaceNormal(n: vec3f) -> vec3f {
  let length2 = dot(n, n);
  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot vertex.position
let mycoOffset: vec3f = vertexOffset(MycoVertex(vertex.pos_local, vertex.normal, vertex.uv, mycoTime()));
vertex.pos_local = vertex.pos_local + (mycoOffset);
//@@ slot albedoBlock
var mycoS: MycoSurface = MycoSurface(vec3f(1.0), 1.0, 0.0, 0.5, vec3f(0.0), vec3f(0.0, 0.0, 1.0));
mycoAssetSurface(MycoSurfaceInput(surface.uv, surface.pos_w, mycoFaceNormal(surface.normal_w), mycoFaceNormal(mycoEye() - surface.pos_w), mycoTime()), &mycoS);
surface.albedo = mycoS.baseColor;
surface.alpha = mycoS.alpha;
surface.normal_w = mycoFaceNormal(mycoTangentFrame(surface.pos_w, mycoFaceNormal(surface.normal_w), surface.uv) * (mycoS.normal));
mycoGraphMetalRough = vec2f(mycoS.metalness, mycoS.roughness);
mycoGraphEmission = mycoS.emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
