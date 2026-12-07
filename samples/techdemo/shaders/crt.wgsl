// CRT screen for the arcade cabinet (techdemo M6). Samples the mini-game's render texture through a
// barrel-curved tube: scanlines, an RGB aperture mask, a vignette and a faint flicker. The picture is
// emission, so it glows in the dark back room and feeds bloom; the glass itself is near-black and glossy.
fn crtCurve(uv: vec2f, k: f32) -> vec2f {
  let c = uv * 2.0 - 1.0;
  let r2 = dot(c, c);
  return (c * (1.0 + k * r2)) * 0.5 + 0.5;
}

fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  var uv = vec2f(s.uv.x, mix(s.uv.y, 1.0 - s.uv.y, uniforms.FlipY));
  uv = crtCurve(uv, uniforms.Curvature);
  // Sample before any branch: textureSample needs uniform control flow.
  let picture = textureSample(Screen, ScreenSampler, clamp(uv, vec2f(0.0), vec2f(1.0))).rgb;
  let inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);

  let res = uniforms.Resolution;
  let scan = 1.0 - uniforms.Scanlines * (0.5 - 0.5 * cos(uv.y * res.y * 6.2831853));
  let column = floor(uv.x * res.x * 3.0) - 3.0 * floor(uv.x * res.x);
  let mask = mix(vec3f(1.0 - uniforms.Mask), vec3f(1.0),
    vec3f(step(column, 0.5), step(0.5, column) * step(column, 1.5), step(1.5, column)));
  let edge = max(uv * (1.0 - uv), vec2f(0.0));
  let vignette = mix(1.0, clamp(pow(edge.x * edge.y * 16.0 + 1e-5, 0.35), 0.0, 1.0), uniforms.Vignette);
  let flicker = 0.97 + 0.03 * sin(s.time * 59.0);

  let colour = picture * scan * mask * vignette * flicker * inside;
  (*out).baseColor = vec3f(0.01, 0.012, 0.014);
  (*out).metalness = 0.0;
  (*out).roughness = 0.15;
  (*out).emission = colour * uniforms.Brightness;
}
