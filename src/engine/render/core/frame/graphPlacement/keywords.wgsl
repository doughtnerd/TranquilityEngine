//@@ model default
//@@ keywords KW_WET KW_LOOK_A KW_LOOK_B KW_LOOK_C
//@@ values 0
//@@ slot vertex.definitions
// Myco shader graph
#ifdef KW_WET
const mycoKw_WET: bool = true;
#else
const mycoKw_WET: bool = false;
#endif
#if defined(KW_LOOK_B)
const mycoKw_LOOK: u32 = 1u;
#elif defined(KW_LOOK_C)
const mycoKw_LOOK: u32 = 2u;
#else
const mycoKw_LOOK: u32 = 0u;
#endif
var<private> mycoGraphMetalRough: vec2f;
var<private> mycoGraphEmission: vec3f;
//@@ slot albedoBlock
var mOut_baseColor: vec3f = vec3f(1.0, 1.0, 1.0);
var mOut_alpha: f32 = 1.0;
var m1_out: f32 = select(0.0, 1.0, mycoKw_WET);
var mOut_metalness: f32 = m1_out;
var m2_out: f32 = select(select(0.1, 0.5, mycoKw_LOOK == 1u), 0.9, mycoKw_LOOK == 2u);
var mOut_roughness: f32 = m2_out;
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
