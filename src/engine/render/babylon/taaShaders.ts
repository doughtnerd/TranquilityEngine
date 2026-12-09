/**
 * The temporal anti-aliasing resolve (ADR 0685, as built), written once in KSL (ADR 0250) and registered in Babylon's
 * shader store in WGSL and GLSL. One full-screen pass a frame blends the jittered frame into the history:
 *
 * - **Reprojection:** the history is read where the pixel was last frame (its motion vector, the longest of its 3×3
 *   neighbourhood so edges move with the object over them), with a Catmull-Rom filter: a bilinear read each frame
 *   would blur the history a little more every frame (the smear of a plain TAA).
 * - **Clipping:** the history is clipped toward the current neighbourhood's mean, inside a box of one standard deviation
 *   in YCoCg: what the pixel no longer shows (a ghost of something that moved away, a particle, a sprite with no motion
 *   vector) is clipped out instead of trailing.
 * - **Pre-exposed:** the resolve works on the colour times the camera's exposure (the manual one, or with automatic
 *   exposure last frame's adapted EV, the texture the finish pass reads), and divides it back out, as Unreal's and
 *   HDRP's TAA work on pre-exposed colour. The tonemap below assumes values about 1: on a scene in nits (ADR 0686)
 *   every colour sat at 0.999, the neighbourhood box collapsed and the untonemap capped everything at 10⁴ (the sky's
 *   clouds flattened, the water darkened in patches).
 * - **Sanitised input:** every colour read is held to [0, 65000] (half-float range, as HDRP and Unreal clamp TAA's
 *   input): an unclamped highlight past half-float range is +Inf, the tonemap turned it into NaN, and the 3×3
 *   neighbourhood and the history spread it into growing black patches. min/max return the other operand for NaN (D3D
 *   and Vulkan rules), so a NaN reads as 0.
 * - **Blend:** in a tonemapped space (c / (1 + max(c))), so one bright sample doesn't flicker; the current frame weighs
 *   more as the pixel moves faster, and alone off screen or after a cut.
 *
 * The functions are plain KSL, so tests can run them as JavaScript (`shaderSource(...).js`).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** The resolve's name in the shader store, its uniforms and textures. */
export interface TAAResolveShader {
  readonly name: string;
  readonly source: ShaderSource;
  readonly entry: string;
  readonly uniforms: readonly string[];
  readonly samplers: readonly string[];
}

const RESOLVE = shaderSource(/* KSL */ `
// taaInfo: one texel (UV), the base share of the current frame, 1 to start the history again (a cut) or 0.
UNIFORM(KV4, taaInfo);
// taaExposure: the exposure (the compensation with automatic exposure), 1 with automatic exposure (or 0), 0, 0.
UNIFORM(KV4, taaExposure);
TEXTURE2D(taaColor);
TEXTURE2D(taaHistory);
TEXTURE2D(taaVelocity);
TEXTURE2D(taaExposureSampler);

// The camera's exposure, as the finish pass computes it: with automatic exposure, the adapted EV100 it reads (last frame's).
FN(KF, mycoTaaExposure) {
  VAR(KF, ev) = KTEX(taaExposureSampler, KV2(0.5, 0.5)).x;
  return max(UNI(taaExposure).x * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(taaExposure).y > 0.5), 1e-20);
}

// Into [0, 65000]: NaN to 0, +Inf and anything past half-float range to its edge.
FN(KV3, mycoTaaFinite, KV3 c) { return min(max(c, KV3(0.0)), KV3(65000.0)); }
FN(KV3, mycoTaaTonemap, KV3 c) { return c / (1.0 + max(max(c.x, c.y), c.z)); }
FN(KV3, mycoTaaUntonemap, KV3 c) { return c / max(1.0 - max(max(c.x, c.y), c.z), 0.0001); }
FN(KV3, mycoTaaToYCoCg, KV3 c) { return KV3(0.25 * c.x + 0.5 * c.y + 0.25 * c.z, 0.5 * c.x - 0.5 * c.z, -0.25 * c.x + 0.5 * c.y - 0.25 * c.z); }
FN(KV3, mycoTaaFromYCoCg, KV3 y) {
  VAR(KF, t) = y.x - y.z;
  return KV3(t + y.y, y.x + y.z, t - y.y);
}

// The history at \`uv\`, filtered by a five-tap Catmull-Rom (the four corner taps' weights are negligible). Each tap is
// sanitised first: the filter's negative lobes would turn an infinite texel into Inf − Inf = NaN.
FN(KV3, mycoTaaHistory, KV2 uv) {
  VAR(KV2, texel) = UNI(taaInfo).xy;
  VAR(KV2, pos) = uv / texel;
  VAR(KV2, c1) = floor(pos - 0.5) + 0.5;
  VAR(KV2, f) = pos - c1;
  VAR(KV2, w0) = f * (-0.5 + f * (1.0 - 0.5 * f));
  VAR(KV2, w1) = 1.0 + f * f * (-2.5 + 1.5 * f);
  VAR(KV2, w2) = f * (0.5 + f * (2.0 - 1.5 * f));
  VAR(KV2, w3) = f * f * (-0.5 + 0.5 * f);
  VAR(KV2, w12) = w1 + w2;
  VAR(KV2, t12) = (c1 + w2 / w12) * texel;
  VAR(KV2, t0) = (c1 - 1.0) * texel;
  VAR(KV2, t3) = (c1 + 2.0) * texel;
  VAR(KF, a) = w12.x * w0.y;
  VAR(KF, b) = w0.x * w12.y;
  VAR(KF, c) = w12.x * w12.y;
  VAR(KF, d) = w3.x * w12.y;
  VAR(KF, e) = w12.x * w3.y;
  VAR(KV3, sum) = mycoTaaFinite(KTEX(taaHistory, KV2(t12.x, t0.y)).xyz) * a + mycoTaaFinite(KTEX(taaHistory, KV2(t0.x, t12.y)).xyz) * b + mycoTaaFinite(KTEX(taaHistory, t12).xyz) * c
    + mycoTaaFinite(KTEX(taaHistory, KV2(t3.x, t12.y)).xyz) * d + mycoTaaFinite(KTEX(taaHistory, KV2(t12.x, t3.y)).xyz) * e;
  return mycoTaaFinite(sum / (a + b + c + d + e));
}

FN(KV4, mycoTaaResolve, KV2 uv) {
  VAR(KV2, texel) = UNI(taaInfo).xy;
  VAR(KF, k) = mycoTaaExposure();
  VAR(KV4, centre) = KTEX(taaColor, uv);
  centre = KV4(mycoTaaFinite(centre.xyz), centre.w);
  VAR(KV3, exposed) = centre.xyz * k;
  VAR(KV3, cur) = mycoTaaToYCoCg(mycoTaaTonemap(exposed));
  VAR(KV3, m1) = KV3(0.0);
  VAR(KV3, m2) = KV3(0.0);
  VAR(KV2, velocity) = KV2(0.0);
  VAR(KF, longest) = -1.0;
  for (VAR(KI, x) = -1; x <= 1; x++) {
    for (VAR(KI, y) = -1; y <= 1; y++) {
      VAR(KV2, o) = uv + KV2(KF(x), KF(y)) * texel;
      VAR(KV3, s) = mycoTaaToYCoCg(mycoTaaTonemap(mycoTaaFinite(KTEX(taaColor, o).xyz) * k));
      m1 = m1 + s;
      m2 = m2 + s * s;
      VAR(KV2, v) = KTEX(taaVelocity, o).xy;
      VAR(KF, l) = dot(v, v);
      if (l > longest) { longest = l; velocity = v; }
    }
  }
  VAR(KV3, mean) = m1 / 9.0;
  VAR(KV3, sigma) = sqrt(max(m2 / 9.0 - mean * mean, KV3(0.0)));
  VAR(KV2, prev) = uv + velocity;
  // Off screen or after a cut, the frame alone (never mixed: a history not yet written may hold anything, NaN included).
  if (prev.x < 0.0 || prev.x > 1.0 || prev.y < 0.0 || prev.y > 1.0 || UNI(taaInfo).w > 0.5) { return centre; }
  VAR(KV3, hist) = mycoTaaToYCoCg(mycoTaaTonemap(mycoTaaHistory(prev) * k));
  // Clip the history toward the mean, into the box of one standard deviation around it.
  VAR(KV3, extent) = sigma + KV3(0.0001);
  VAR(KV3, toHist) = hist - mean;
  VAR(KV3, units) = abs(toHist / extent);
  VAR(KF, far) = max(units.x, max(units.y, units.z));
  if (far > 1.0) { hist = mean + toHist / far; }
  // The current frame's share: more as the pixel moves (in pixels a frame).
  VAR(KF, speed) = length(velocity / texel);
  VAR(KF, share) = clamp(UNI(taaInfo).z + speed * 0.02, UNI(taaInfo).z, 0.5);
  return KV4(mycoTaaFinite(mycoTaaUntonemap(mycoTaaFromYCoCg(mix(hist, cur, share))) / k), centre.w);
}
`);

/** The resolve's shader, registered in both languages when this module loads. */
export const TAA_RESOLVE: TAAResolveShader = { name: "mycoTaaResolve", source: RESOLVE, entry: "mycoTaaResolve", uniforms: ["taaInfo", "taaExposure"], samplers: ["taaColor", "taaHistory", "taaVelocity", "taaExposureSampler"] };

ShaderStore.ShadersStore[`${TAA_RESOLVE.name}PixelShader`] = `varying vec2 vUV;\n${RESOLVE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${TAA_RESOLVE.entry}(vUV);\n}\n`;
ShaderStore.ShadersStoreWGSL[`${TAA_RESOLVE.name}PixelShader`] = `varying vUV: vec2f;\n${RESOLVE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${TAA_RESOLVE.entry}(input.vUV);\n}\n`;
