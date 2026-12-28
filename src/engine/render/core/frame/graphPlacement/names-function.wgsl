//@@ model default
//@@ keywords
//@@ values 16
//@@ value uP0_Gain f32
//@@ slot vertex.definitions
// Myco shader graph
struct plugin_2_Out { struct_like: f32 }
fn plugin_2(uniforms: f32, mycoOwn_mycoTime: f32) -> plugin_2_Out {
  var struct_like: f32 = 0.0;
struct_like += uniforms * mycoOwn_mycoTime;
let mycoOwn_plugin = struct_like;
{
  let uniforms = mycoOwn_plugin;
  struct_like += uniforms;
}
struct_like += mycoOwn_plugin * sin(uniforms);
  return plugin_2_Out(struct_like);
}
struct plugin_3_Out { plugin: f32 }
fn plugin_3() -> plugin_3_Out {
  var mycoOwn_plugin: f32 = 0.0;
mycoOwn_plugin = mycoTime();
let mycoOwn_mycoTime = mycoResolution().x;
mycoOwn_plugin += mycoOwn_mycoTime;
  return plugin_3_Out(mycoOwn_plugin);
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
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var mOut_baseColor: vec3f = vec3f(1.0, 1.0, 1.0);
var mOut_alpha: f32 = 1.0;
var mOut_metalness: f32 = 0.0;
var m1_out: f32 = plugin.myco_graph.uP0_Gain;
var m3ret: plugin_3_Out = plugin_3();
var m3_plugin: f32 = m3ret.plugin;
var m2ret: plugin_2_Out = plugin_2(m1_out, m3_plugin);
var m2_struct_like: f32 = m2ret.struct_like;
var mOut_roughness: f32 = m2_struct_like;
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
