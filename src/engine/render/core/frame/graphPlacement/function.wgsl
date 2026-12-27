//@@ model default
//@@ keywords
//@@ values 0
//@@ slot vertex.definitions
// Myco shader graph
struct Glow_1_Out { o: vec3f }
fn Glow_1(a: f32) -> Glow_1_Out {
  var o: vec3f = vec3f(0.0);
o = vec3f(a * sin(mycoTime()));
  return Glow_1_Out(o);
}
fn mycoTime() -> f32 {
#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)
  return 0.0;
#else
  return view.time;
#endif
}
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot vertex.position
var m1ret: Glow_1_Out = Glow_1(2.0);
var m1_o: vec3f = m1ret.o;
var mOut_vertexOffset: vec3f = m1_o;
vertex.pos_local = vertex.pos_local + (mOut_vertexOffset);
//@@ slot albedoBlock
var mOut_baseColor: vec3f = vec3f(1.0, 1.0, 1.0);
var mOut_alpha: f32 = 1.0;
var mOut_metalness: f32 = 0.0;
var mOut_roughness: f32 = 0.5;
var m1ret: Glow_1_Out = Glow_1(2.0);
var m1_o: vec3f = m1ret.o;
var mOut_emission: vec3f = m1_o;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
mycoGraphMetalRough = vec2f(mOut_metalness, mOut_roughness);
mycoGraphEmission = mOut_emission;
//@@ slot fragment.metallicRoughness
surface.metallic = mycoGraphMetalRough.x;
surface.roughness = mycoGraphMetalRough.y;
//@@ slot reflectanceFactors
surface.emissive = mycoGraphEmission;
