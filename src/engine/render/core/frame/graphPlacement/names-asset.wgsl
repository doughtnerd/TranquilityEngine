//@@ model default
//@@ keywords KW_FROST
//@@ values 32
//@@ value Gain f32
//@@ value Tint vec4f
//@@ slot vertex.definitions
// Myco shader asset
struct MycoVertex { position: vec3f, normal: vec3f, uv: vec2f, time: f32 }
struct MycoSurfaceInput { uv: vec2f, position: vec3f, normal: vec3f, viewDir: vec3f, time: f32 }
struct MycoSurface { baseColor: vec3f, alpha: f32, metalness: f32, roughness: f32, emission: vec3f, normal: vec3f }
@group(1) @binding(10) var mycoOwn_plugin: texture_2d<f32>;
@group(1) @binding(11) var mycoOwn_pluginSampler: sampler;
struct mycoOwn_Params { Gain: f32, plugin: f32 }
struct mycoOwn_Material { plugin: vec3f }
const mycoOwn_plugin_values = 0.5;
fn mycoOwn_plugin_myco_graph(uniforms: mycoOwn_Params) -> f32 {
  return uniforms.Gain + uniforms.plugin;
}
fn mycoOwn_world_normal(p: vec3f) -> vec3f {
  return p;
}
fn mycoOwn_mycoTime() -> f32 {
  return mycoTime() * mycoOwn_plugin_values;
}
fn mycoOwn_tinted(uv: vec2f) -> vec4f {
  let mycoOwn_plugin = textureSample(mycoOwn_plugin, mycoOwn_pluginSampler, uv);
  return mycoOwn_plugin * plugin.myco_graph.Tint * mycoOwn_mycoTime();
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let gain = plugin.myco_graph.Gain;
  let uniforms = mycoOwn_Params(gain * plugin.myco_graph.Gain, 0.0);
  let own = mycoOwn_Material(mycoOwn_world_normal(s.normal));
  (*out).baseColor = mycoOwn_tinted(s.uv).rgb * uniforms.Gain + own.plugin;
  (*out).alpha = mycoOwn_plugin_myco_graph(uniforms);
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
