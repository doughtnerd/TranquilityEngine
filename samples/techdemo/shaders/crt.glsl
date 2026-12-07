// CRT screen for the arcade cabinet (techdemo M6). Samples the mini-game's render texture through a
// barrel-curved tube: scanlines, an RGB aperture mask, a vignette and a faint flicker. The picture is
// emission, so it glows in the dark back room and feeds bloom; the glass itself is near-black and glossy.
vec2 crtCurve(vec2 uv, float k) {
  vec2 c = uv * 2.0 - 1.0;
  float r2 = dot(c, c);
  return (c * (1.0 + k * r2)) * 0.5 + 0.5;
}

void surface(MycoSurfaceInput s, inout MycoSurface o) {
  vec2 uv = vec2(s.uv.x, mix(s.uv.y, 1.0 - s.uv.y, FlipY));
  uv = crtCurve(uv, Curvature);
  vec3 picture = texture(Screen, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);

  float scan = 1.0 - Scanlines * (0.5 - 0.5 * cos(uv.y * Resolution.y * 6.2831853));
  float column = floor(uv.x * Resolution.x * 3.0) - 3.0 * floor(uv.x * Resolution.x);
  vec3 mask = mix(vec3(1.0 - Mask), vec3(1.0),
    vec3(step(column, 0.5), step(0.5, column) * step(column, 1.5), step(1.5, column)));
  vec2 edge = max(uv * (1.0 - uv), vec2(0.0));
  float vignette = mix(1.0, clamp(pow(edge.x * edge.y * 16.0 + 1e-5, 0.35), 0.0, 1.0), Vignette);
  float flicker = 0.97 + 0.03 * sin(s.time * 59.0);

  vec3 colour = picture * scan * mask * vignette * flicker * inside;
  o.baseColor = vec3(0.01, 0.012, 0.014);
  o.metalness = 0.0;
  o.roughness = 0.15;
  o.emission = colour * Brightness;
}
