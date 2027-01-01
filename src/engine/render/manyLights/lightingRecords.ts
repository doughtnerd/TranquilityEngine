/**
 * A pixel's lighting as the many-lights kernels keep it, one `vec4u` each, and the WGSL that packs and unpacks it, so
 * the passes that write it and those that read it know one layout. Internal.
 *
 * Both hold diffuse and specular as six half floats, and differ in the last word:
 * - **Raw** (`MlRaw`: `shade.ts` writes it; `denoise.ts`, `reference.ts` and `debug.ts` read it), the frame's own: the
 *   shadow ratio in 8 bits (0 to 1), the confidence in 8 (0 to 1 in steps of 1/240, which holds every share of up to six
 *   samples exactly; 255: −1, no sample was the surface's), and how far off the lamps lie whose highlight the pixel has,
 *   a half float (K132; 0 where it has none). Neither of the first two needs more: a ratio is one frame's and is averaged
 *   after, a confidence is a share of four samples.
 * - **History** (`MlKept`: `denoise.ts` writes and reads it, `debug.ts` shows its frames): the ratio as a half float, as
 *   it is a running mean a coarser step would stall; the frames the diffuse's mean holds and the specular's, 8 bits each
 *   in sevenths, which holds every whole number up to 32.
 */
export const LIGHTING_RECORDS_WGSL = /* wgsl */ `
struct MlRaw {
  diffuse: vec3f,
  specular: vec3f,
  ratio: f32,
  confidence: f32,
  distance: f32,
}

struct MlKept {
  diffuse: vec3f,
  specular: vec3f,
  ratio: f32,
  frames: f32,
  specularFrames: f32,
}

fn mlPackColours(diffuse: vec3f, specular: vec3f, last: u32) -> vec4u {
  let d = min(diffuse, vec3f(65000.0));
  let s = min(specular, vec3f(65000.0));
  return vec4u(pack2x16float(d.xy), pack2x16float(vec2f(d.z, s.x)), pack2x16float(s.yz), last);
}

fn mlDiffuseOf(v: vec4u) -> vec3f {
  return vec3f(unpack2x16float(v.x), unpack2x16float(v.y).x);
}

fn mlSpecularOf(v: vec4u) -> vec3f {
  return vec3f(unpack2x16float(v.y).y, unpack2x16float(v.z));
}

fn mlPackRaw(r: MlRaw) -> vec4u {
  let ratio = u32(round(clamp(r.ratio, 0.0, 1.0) * 255.0));
  var confidence = 255u;
  if (r.confidence >= 0.0) {
    confidence = u32(round(min(r.confidence, 1.0) * 240.0));
  }
  let distance = pack2x16float(vec2f(min(r.distance, 65000.0), 0.0)) & 0xffffu;
  return mlPackColours(r.diffuse, r.specular, distance | (ratio << 16u) | (confidence << 24u));
}

fn mlUnpackRaw(v: vec4u) -> MlRaw {
  let held = v.w >> 24u;
  let confidence = select(f32(held) / 240.0, -1.0, held == 255u);
  return MlRaw(mlDiffuseOf(v), mlSpecularOf(v), f32((v.w >> 16u) & 0xffu) / 255.0, confidence, unpack2x16float(v.w & 0xffffu).x);
}

fn mlPackKept(k: MlKept) -> vec4u {
  let frames = u32(round(clamp(k.frames, 0.0, 36.0) * 7.0));
  let specularFrames = u32(round(clamp(k.specularFrames, 0.0, 36.0) * 7.0));
  return mlPackColours(k.diffuse, k.specular, (pack2x16float(vec2f(k.ratio, 0.0)) & 0xffffu) | (frames << 16u) | (specularFrames << 24u));
}

fn mlUnpackKept(v: vec4u) -> MlKept {
  return MlKept(mlDiffuseOf(v), mlSpecularOf(v), unpack2x16float(v.w & 0xffffu).x, f32((v.w >> 16u) & 0xffu) / 7.0, f32(v.w >> 24u) / 7.0);
}
`;
