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
TEXTURE2D(taaColor);
TEXTURE2D(taaHistory);
TEXTURE2D(taaVelocity);

FN(KV3, mycoTaaTonemap, KV3 c) { return c / (1.0 + max(max(c.x, c.y), c.z)); }
FN(KV3, mycoTaaUntonemap, KV3 c) { return c / max(1.0 - max(max(c.x, c.y), c.z), 0.0001); }
FN(KV3, mycoTaaToYCoCg, KV3 c) { return KV3(0.25 * c.x + 0.5 * c.y + 0.25 * c.z, 0.5 * c.x - 0.5 * c.z, -0.25 * c.x + 0.5 * c.y - 0.25 * c.z); }
FN(KV3, mycoTaaFromYCoCg, KV3 y) {
  VAR(KF, t) = y.x - y.z;
  return KV3(t + y.y, y.x + y.z, t - y.y);
}

// The history at \`uv\`, filtered by a five-tap Catmull-Rom (the four corner taps' weights are negligible).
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
  VAR(KV3, sum) = KTEX(taaHistory, KV2(t12.x, t0.y)).xyz * a + KTEX(taaHistory, KV2(t0.x, t12.y)).xyz * b + KTEX(taaHistory, t12).xyz * c
    + KTEX(taaHistory, KV2(t3.x, t12.y)).xyz * d + KTEX(taaHistory, KV2(t12.x, t3.y)).xyz * e;
  return max(sum / (a + b + c + d + e), KV3(0.0));
}

FN(KV4, mycoTaaResolve, KV2 uv) {
  VAR(KV2, texel) = UNI(taaInfo).xy;
  VAR(KV4, centre) = KTEX(taaColor, uv);
  VAR(KV3, cur) = mycoTaaToYCoCg(mycoTaaTonemap(centre.xyz));
  VAR(KV3, m1) = KV3(0.0);
  VAR(KV3, m2) = KV3(0.0);
  VAR(KV2, velocity) = KV2(0.0);
  VAR(KF, longest) = -1.0;
  for (VAR(KI, x) = -1; x <= 1; x++) {
    for (VAR(KI, y) = -1; y <= 1; y++) {
      VAR(KV2, o) = uv + KV2(KF(x), KF(y)) * texel;
      VAR(KV3, s) = mycoTaaToYCoCg(mycoTaaTonemap(KTEX(taaColor, o).xyz));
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
  VAR(KV3, hist) = mycoTaaToYCoCg(mycoTaaTonemap(mycoTaaHistory(prev)));
  // Clip the history toward the mean, into the box of one standard deviation around it.
  VAR(KV3, extent) = sigma + KV3(0.0001);
  VAR(KV3, toHist) = hist - mean;
  VAR(KV3, units) = abs(toHist / extent);
  VAR(KF, far) = max(units.x, max(units.y, units.z));
  if (far > 1.0) { hist = mean + toHist / far; }
  // The current frame's share: more as the pixel moves (in pixels a frame).
  VAR(KF, speed) = length(velocity / texel);
  VAR(KF, share) = clamp(UNI(taaInfo).z + speed * 0.02, UNI(taaInfo).z, 0.5);
  return KV4(mycoTaaUntonemap(mycoTaaFromYCoCg(mix(hist, cur, share))), centre.w);
}
`);

/** The resolve's shader, registered in both languages when this module loads. */
export const TAA_RESOLVE: TAAResolveShader = { name: "mycoTaaResolve", source: RESOLVE, entry: "mycoTaaResolve", uniforms: ["taaInfo"], samplers: ["taaColor", "taaHistory", "taaVelocity"] };

ShaderStore.ShadersStore[`${TAA_RESOLVE.name}PixelShader`] = `varying vec2 vUV;\n${RESOLVE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${TAA_RESOLVE.entry}(vUV);\n}\n`;
ShaderStore.ShadersStoreWGSL[`${TAA_RESOLVE.name}PixelShader`] = `varying vUV: vec2f;\n${RESOLVE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${TAA_RESOLVE.entry}(input.vUV);\n}\n`;
