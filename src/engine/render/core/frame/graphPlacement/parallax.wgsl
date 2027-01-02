//@@ model default
//@@ keywords
//@@ values 0
//@@ slot vertex.definitions
// Myco shader graph
@group(1) @binding(10) var uTex0: texture_2d<f32>;
@group(1) @binding(11) var uTex0Sampler: sampler;
@group(1) @binding(12) var uTex1: texture_2d<f32>;
@group(1) @binding(13) var uTex1Sampler: sampler;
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
fn mycoParallaxOcclusion(t: texture_2d<f32>, s: sampler, uv: vec2f, tbn: mat3x3f, viewDir: vec3f, scale: f32, steps: f32) -> vec2f {
  let v: vec3f = transpose(tbn) * normalize(viewDir);
  let n: f32 = clamp(floor(steps), 1.0, 64.0);
  let gx: vec2f = dpdx(uv);
  let gy: vec2f = dpdy(uv);
  let stepUv: vec2f = v.xy / max(v.z, 0.05) * scale / n;
  let stepH: f32 = 1.0 / n;
  var ray: f32 = 1.0;
  var at: vec2f = uv;
  var h: f32 = textureSampleGrad(t, s, at, gx, gy).r;
  var lastH: f32 = h;
  for (var i: i32 = 0; i < 64; i++) {
    if (f32(i) >= n || h >= ray) { break; }
    lastH = h;
    at = at - stepUv;
    ray = ray - stepH;
    h = textureSampleGrad(t, s, at, gx, gy).r;
  }
  let below: f32 = h - ray;
  let above: f32 = (ray + stepH) - lastH;
  let w: f32 = select(clamp(below / (below + above), 0.0, 1.0), 0.0, below + above <= 0.0);
  return mix(at, at + stepUv, w);
}
fn mycoEye() -> vec3f {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return vec3f(0.0);
#else
  return view.eye.xyz;
#endif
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
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var m1_uv: vec2f = mycoParallaxOcclusion(uTex1, uTex1Sampler, surface.uv, mycoTangentFrame(surface.pos_w, mycoFaceNormal(surface.normal_w), surface.uv), mycoFaceNormal(mycoEye() - surface.pos_w), 0.05, 16.0);
var m2_rgba: vec4f = mycoGraphSample(uTex0, uTex0Sampler, m1_uv);
var m2_rgb: vec3f = mycoGraphSample(uTex0, uTex0Sampler, m1_uv).rgb;
var m2_r: f32 = mycoGraphSample(uTex0, uTex0Sampler, m1_uv).rgb.r;
var m2_g: f32 = mycoGraphSample(uTex0, uTex0Sampler, m1_uv).rgb.g;
var m2_b: f32 = mycoGraphSample(uTex0, uTex0Sampler, m1_uv).rgb.b;
var m2_a: f32 = mycoGraphSample(uTex0, uTex0Sampler, m1_uv).a;
var mOut_baseColor: vec3f = m2_rgb;
var mOut_alpha: f32 = 1.0;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var mOut_emission: vec3f = vec3f(0.0, 0.0, 0.0);
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
