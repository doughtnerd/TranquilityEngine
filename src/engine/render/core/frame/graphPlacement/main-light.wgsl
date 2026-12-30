//@@ model default
//@@ keywords
//@@ values 0
//@@ slot vertex.definitions
// Myco shader graph
fn mycoMainLightDirection() -> vec3f {
  return normalize(mycoOldMainLightDir);
}
fn mycoMainLightColor() -> vec3f {
  return mycoOldMainLightColor;
}
fn mycoFaceNormal(n: vec3f) -> vec3f {
  let length2 = dot(n, n);
  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);
}
var<private> mycoOldMainLightDir: vec3f;
var<private> mycoOldMainLightColor: vec3f;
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
//@@ slot albedoBlock
mycoOldMainLightDir = mycoMainLightToward();
mycoOldMainLightColor = mycoMainLightRadiance();
var m1_out: vec3f = mycoMainLightDirection();
var mOut_baseColor: vec3f = m1_out;
var mOut_alpha: f32 = 1.0;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var m2_out: vec3f = mycoMainLightColor();
var m3_out: f32 = max(dot(normalize(mycoFaceNormal(surface.normal_w)), mycoMainLightDirection()), 0.0);
var m4_out: vec3f = (m2_out * vec3f(m3_out));
var mOut_emission: vec3f = m4_out;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
