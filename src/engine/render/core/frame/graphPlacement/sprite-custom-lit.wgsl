//@@ model sprite
//@@ keywords
//@@ values 0
//@@ refused 2D lights, the sprite's textures and tint (D16)
//@@ slot vertex.definitions
// Myco shader graph
//@@ slot albedoBlock
var m1_out: vec3f = vec3f(0.0);
var mOut_baseColor: vec3f = m1_out;
var mOut_alpha: f32 = 1.0;
surface.albedo = mOut_baseColor;
surface.alpha = mOut_alpha;
