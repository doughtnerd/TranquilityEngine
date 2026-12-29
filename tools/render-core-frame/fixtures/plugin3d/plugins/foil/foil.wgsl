// The foil: horizontal bands, dark and rough between bright and smooth, on a mesh rippled along its own normal. The ripple
// reads the object's position and normal and a property alone, never the time or the texture coordinate: what a shadow
// caster lacks, so the shadow is the picture's shape.
const FOIL_RIPPLES: f32 = 24.0; // radians a metre up the object
const FOIL_BANDS: f32 = 10.0; // radians a metre up the world

fn vertexOffset(v: MycoVertex) -> vec3f {
  return v.normal * (uniforms.Bulge * sin(v.position.y * FOIL_RIPPLES));
}

fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let band = 0.5 + 0.5 * sin(s.position.y * FOIL_BANDS);
  (*out).baseColor = uniforms.Tint.rgb * mix(0.4, 1.0, band);
  (*out).metalness = uniforms.Metal;
  (*out).roughness = mix(0.7, 0.3, band);
}
