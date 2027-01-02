//@@ model default
//@@ keywords
//@@ values 48
//@@ value uP0_Gain f32
//@@ value uP2_Sway vec3f
//@@ value uP1_Tint vec4f
//@@ slot vertex.definitions
// Myco shader graph
@group(1) @binding(10) var uP4_Map: texture_2d<f32>;
@group(1) @binding(11) var uP4_MapSampler: sampler;
@group(1) @binding(12) var uTex0: texture_2d<f32>;
@group(1) @binding(13) var uTex0Sampler: sampler;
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
fn mycoGraphSample(map: texture_2d<f32>, map_sampler: sampler, uv: vec2f) -> vec4f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return textureSample(map, map_sampler, uv);
#else
  return textureSampleBias(map, map_sampler, uv, view.mip_bias);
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
var m10_out: vec3f = mycoFaceNormal(vertex.normal);
var m2_out: f32 = plugin.myco_graph.uP0_Gain;
var m11_out: vec3f = (m10_out * vec3f(m2_out));
var m8_out: vec3f = plugin.myco_graph.uP2_Sway;
var m12_out: vec3f = (m11_out + m8_out);
var mOut_vertexOffset: vec3f = m12_out;
vertex.pos_local = vertex.pos_local + (mOut_vertexOffset);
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
var mOut_metalness: f32 = 0.3;
var m2_out: f32 = plugin.myco_graph.uP0_Gain;
var mOut_roughness: f32 = m2_out;
var mOut_emission: vec3f = m1_out.xyz;
var m5_rgba: vec4f = vec4f((mycoGraphSample(uTex0, uTex0Sampler, surface.uv).rgb * 2.0 - 1.0), mycoGraphSample(uTex0, uTex0Sampler, surface.uv).a);
var m5_rgb: vec3f = (mycoGraphSample(uTex0, uTex0Sampler, surface.uv).rgb * 2.0 - 1.0);
var m5_r: f32 = (mycoGraphSample(uTex0, uTex0Sampler, surface.uv).rgb * 2.0 - 1.0).r;
var m5_g: f32 = (mycoGraphSample(uTex0, uTex0Sampler, surface.uv).rgb * 2.0 - 1.0).g;
var m5_b: f32 = (mycoGraphSample(uTex0, uTex0Sampler, surface.uv).rgb * 2.0 - 1.0).b;
var m5_a: f32 = mycoGraphSample(uTex0, uTex0Sampler, surface.uv).a;
var mOut_normal: vec3f = m5_rgb;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
surface.normal_w = mycoGraphNormal(surface.pos_w, mycoFaceNormal(surface.normal_w), surface.uv, surface.tangent, mOut_normal);
#ifdef TEMPLATE_DECALS
decal_has_normal = 1.0;
#endif
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
