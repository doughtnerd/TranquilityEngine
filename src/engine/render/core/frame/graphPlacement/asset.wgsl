//@@ model default
//@@ keywords KW_FROST
//@@ values 64
//@@ value Gain f32
//@@ value Tint vec4f
//@@ value Sway vec3f
//@@ value Tile vec2f
//@@ slot vertex.definitions
// Myco shader asset
struct MycoVertex { position: vec3f, normal: vec3f, uv: vec2f, time: f32 }
struct MycoSurfaceInput { uv: vec2f, position: vec3f, normal: vec3f, viewDir: vec3f, time: f32 }
struct MycoSurface { baseColor: vec3f, alpha: f32, metalness: f32, roughness: f32, emission: vec3f, normal: vec3f }
@group(1) @binding(10) var mycoOwn_Map: texture_2d<f32>;
@group(1) @binding(11) var mycoOwn_MapSampler: sampler;
// uniforms.uMycoMainLight is only named here
fn mycoOwn_lift(p: vec3f) -> f32 {
  return sin(p.x + mycoTime()) * plugin.myco_graph.Gain;
}
fn vertexOffset(v: MycoVertex) -> vec3f {
  return v.normal * mycoOwn_lift(v.position);
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let base = textureSample(mycoOwn_Map, mycoOwn_MapSampler, s.uv) * plugin.myco_graph.Tint;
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
fn mycoMeshNormal(n: vec3f, tangent: vec4f, across: vec3f, mapped: vec3f) -> vec3f {
  var along: vec3f = vec3f(tangent.x, tangent.y, tangent.z);
  var up: vec3f = cross(n, along) * tangent.w;
  var side: f32 = select(1.0, -1.0, dot(up, across) < 0.0);
  var turned: vec3f = along * (side * mapped.x) + up * mapped.y + n * mapped.z;
  var size: f32 = length(turned);
  if (size == 0.0) {
    return vec3f(0.0, 0.0, 0.0);
  }
  return turned / size;
}
fn mycoGraphNormal(pos: vec3f, n: vec3f, uv: vec2f, tangent: vec4f, mapped: vec3f) -> vec3f {
#if defined(TANGENT) && defined(NORMAL)
#ifdef TWO_SIDED
  let across = mycoTangentFrame(pos, n, uv)[1];
#else
  let across = vec3f(0.0);
#endif
#ifdef KIND_OWN_TANGENT
  let screen = mycoTangentFrame(pos, n, uv);
  return select(mycoMeshNormal(n, tangent, across, mapped), mycoFaceNormal(screen * mapped), dot(tangent.xyz, tangent.xyz) == 0.0);
#else
  return mycoMeshNormal(n, tangent, across, mapped);
#endif
#else
  return mycoFaceNormal(mycoTangentFrame(pos, n, uv) * mapped);
#endif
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
surface.normal_w = mycoGraphNormal(surface.pos_w, mycoFaceNormal(surface.normal_w), surface.uv, surface.tangent, mycoS.normal);
#ifdef TEMPLATE_DECALS
decal_has_normal = 1.0;
#endif
mycoGraphMetalRough = vec2f(mycoS.metalness, mycoS.roughness);
mycoGraphEmission = mycoS.emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
