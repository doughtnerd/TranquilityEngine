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
fn mycoOwn_seen() -> vec3f {
  return (mycoViewMatrix() * vec4f(mycoEye(), -1.0)).xyz + mycoOldWorld[3].xyz * mycoResolution().x * mycoTime();
}
fn vertexOffset(v: MycoVertex) -> vec3f {
  return mycoOwn_seen() * 0.0;
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  (*out).baseColor = mycoOwn_seen() + mycoOldPosW + mycoOldNormalW;
  (*out).emission = mycoOldMainLightColor * max(dot(s.normal, normalize(mycoOldMainLightDir)), 0.0);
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
fn mycoViewMatrix() -> mat4x4f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return mat4x4f();
#else
  return view.view;
#endif
}
fn mycoFaceNormal(n: vec3f) -> vec3f {
  let length2 = dot(n, n);
  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);
}
var<private> mycoOldPosW: vec3f;
var<private> mycoOldNormalW: vec3f;
var<private> mycoOldMainLightDir: vec3f;
var<private> mycoOldMainLightColor: vec3f;
var<private> mycoOldWorld: mat4x4f;
fn mycoWorldMatrix(instance: u32) -> mat4x4f {
#if defined(KIND_WORLD)
  return kind_world();
#elif defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return worlds[instance];
#else
  return instances[instance].world;
#endif
}
fn mycoMainLightToward() -> vec3f {
#if defined(TEMPLATE_COLOUR)
  if (lighting.counts.y != 0u) {
    return normalize(-lighting.suns[0].direction.xyz);
  }
#endif
  return normalize(vec3f(4.0, 10.0, -6.0));
}
fn mycoMainLightRadiance() -> vec3f {
#if defined(TEMPLATE_COLOUR)
  if (lighting.counts.y != 0u) {
    return lighting.suns[0].radiance.rgb;
  }
#endif
  return vec3f(1.0);
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot vertex.position
mycoOldWorld = mycoWorldMatrix(vertex.instance);
let mycoOffset: vec3f = vertexOffset(MycoVertex(vertex.pos_local, vertex.normal, vertex.uv, mycoTime()));
vertex.pos_local = vertex.pos_local + (mycoOffset);
//@@ slot albedoBlock
mycoOldPosW = surface.pos_w;
mycoOldNormalW = surface.normal_w;
mycoOldMainLightDir = mycoMainLightToward();
mycoOldMainLightColor = mycoMainLightRadiance();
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
