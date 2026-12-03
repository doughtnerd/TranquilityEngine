/**
 * The shader graph's KSL helper library (ADR 0250, 0676): the helpers a node may call (`EmitContext.helper`), in KSL,
 * for graphs that compile to KSL (fog graphs). Each matches its WGSL twin in `wgslHelpers.ts`; Noise 3D is written
 * only here, and its WGSL is translated from this text. A helper with no KSL text (the main light, the tangent frame:
 * surface-only) isn't here, and a node that asks for it reads zero in a fog graph.
 *
 * KSL's rules are in `shaderSource/shaderSource.ts`: braces on every `if`/`for`, `select` for `?:`, vector bounds for a
 * vector's clamp, no float `%`.
 */
import type { HelperName } from "./wgslHelpers";

/**
 * Fractal 3D value noise (ADR 0676): trilinear value noise with smooth weights over a lattice hash, summed over
 * `octaves` (1–4, rounded) at doubling frequency and halving weight, then divided by the weights' sum, so it stays in
 * 0…1 with mean ½. `scale` multiplies the frequency. The hash is Dave Hoskins' sine-free hash13, steady in f32.
 */
export const NOISE3D_KSL = /* KSL */ `FN(KF, mycoHash13, KV3 p) {
  VAR(KV3, q) = fract(p * 0.1031);
  q = q + KV3(dot(q, q.zyx + KV3(31.32)));
  return fract((q.x + q.y) * q.z);
}
FN(KF, mycoValueNoise3, KV3 p) {
  VAR(KV3, i) = floor(p);
  VAR(KV3, f) = fract(p);
  VAR(KV3, u) = f * f * (KV3(3.0) - f * 2.0);
  VAR(KF, n000) = mycoHash13(i);
  VAR(KF, n100) = mycoHash13(i + KV3(1.0, 0.0, 0.0));
  VAR(KF, n010) = mycoHash13(i + KV3(0.0, 1.0, 0.0));
  VAR(KF, n110) = mycoHash13(i + KV3(1.0, 1.0, 0.0));
  VAR(KF, n001) = mycoHash13(i + KV3(0.0, 0.0, 1.0));
  VAR(KF, n101) = mycoHash13(i + KV3(1.0, 0.0, 1.0));
  VAR(KF, n011) = mycoHash13(i + KV3(0.0, 1.0, 1.0));
  VAR(KF, n111) = mycoHash13(i + KV3(1.0, 1.0, 1.0));
  VAR(KF, z0) = mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y);
  VAR(KF, z1) = mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y);
  return mix(z0, z1, u.z);
}
FN(KF, mycoNoise3D, KV3 p, KF scale, KF octaves) {
  VAR(KI, n) = KI(clamp(floor(octaves + 0.5), 1.0, 4.0));
  VAR(KV3, q) = p * scale;
  VAR(KF, sum) = 0.0;
  VAR(KF, weight) = 1.0;
  VAR(KF, total) = 0.0;
  for (VAR(KI, o) = 0; o < 4; o++) {
    if (o >= n) { break; }
    sum = sum + mycoValueNoise3(q) * weight;
    total = total + weight;
    weight = weight * 0.5;
    q = q * 2.0 + KV3(17.31, 5.17, 11.73);
  }
  return sum / total;
}
`;

/** Helper functions in KSL, by the name a node asks for. */
export const HELPERS_KSL: Partial<Record<HelperName, string>> = {
  random: `FN(KF, mycoRandom, KV2 uv) {
  return fract(sin(dot(uv, KV2(12.9898, 78.233))) * 43758.5453);
}
`,
  valueNoise: `FN(KF, mycoValueNoise, KV2 uv) {
  VAR(KV2, i) = floor(uv);
  VAR(KV2, f) = fract(uv);
  f = f * f * (KV2(3.0) - f * 2.0);
  VAR(KF, a) = mycoRandom(i);
  VAR(KF, b) = mycoRandom(i + KV2(1.0, 0.0));
  VAR(KF, c) = mycoRandom(i + KV2(0.0, 1.0));
  VAR(KF, d) = mycoRandom(i + KV2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`,
  simpleNoise: `FN(KF, mycoSimpleNoise, KV2 uv, KF scale) {
  VAR(KF, t) = 0.0;
  for (VAR(KI, i) = 0; i < 3; i++) {
    VAR(KF, freq) = pow(2.0, KF(i));
    VAR(KF, amp) = pow(0.5, KF(3 - i));
    t = t + mycoValueNoise(uv * scale / freq) * amp;
  }
  return t;
}
`,
  gradientNoise: `FN(KF, mycoMod289, KF x) {
  return x - 289.0 * floor(x / 289.0);
}
FN(KV2, mycoGradientDir, KV2 pIn) {
  VAR(KV2, p) = pIn - floor(pIn / 289.0) * 289.0;
  VAR(KF, x) = mycoMod289((34.0 * p.x + 1.0) * p.x) + p.y;
  x = mycoMod289((34.0 * x + 1.0) * x);
  x = fract(x / 41.0) * 2.0 - 1.0;
  return normalize(KV2(x - floor(x + 0.5), abs(x) - 0.5));
}
FN(KF, mycoGradientNoise, KV2 uv, KF scale) {
  VAR(KV2, p) = uv * scale;
  VAR(KV2, ip) = floor(p);
  VAR(KV2, fp) = fract(p);
  VAR(KF, d00) = dot(mycoGradientDir(ip), fp);
  VAR(KF, d01) = dot(mycoGradientDir(ip + KV2(0.0, 1.0)), fp - KV2(0.0, 1.0));
  VAR(KF, d10) = dot(mycoGradientDir(ip + KV2(1.0, 0.0)), fp - KV2(1.0, 0.0));
  VAR(KF, d11) = dot(mycoGradientDir(ip + KV2(1.0, 1.0)), fp - KV2(1.0, 1.0));
  fp = fp * fp * fp * (fp * (fp * 6.0 - KV2(15.0)) + KV2(10.0));
  return mix(mix(d00, d01, fp.y), mix(d10, d11, fp.y), fp.x) + 0.5;
}
`,
  // WGSL's mat2x2f(15.27, 47.63, 99.41, 89.98) * v, written out (KSL has no 2×2 matrix).
  voronoi: `FN(KV2, mycoVoronoiOffset, KV2 uvIn, KF offset) {
  VAR(KV2, m) = KV2(15.27 * uvIn.x + 99.41 * uvIn.y, 47.63 * uvIn.x + 89.98 * uvIn.y);
  VAR(KV2, uv) = fract(sin(m) * 46839.32);
  return KV2(sin(uv.y * offset) * 0.5 + 0.5, cos(uv.x * offset) * 0.5 + 0.5);
}
FN(KV2, mycoVoronoi, KV2 uv, KF angleOffset, KF cellDensity) {
  VAR(KV2, g) = floor(uv * cellDensity);
  VAR(KV2, f) = fract(uv * cellDensity);
  VAR(KF, best) = 8.0;
  VAR(KF, cell) = 0.0;
  for (VAR(KI, y) = -1; y <= 1; y++) {
    for (VAR(KI, x) = -1; x <= 1; x++) {
      VAR(KV2, lattice) = KV2(KF(x), KF(y));
      VAR(KV2, o) = mycoVoronoiOffset(lattice + g, angleOffset);
      VAR(KF, d) = distance(lattice + o, f);
      if (d < best) {
        best = d;
        cell = o.x;
      }
    }
  }
  return KV2(best, cell);
}
`,
  hsv: `FN(KV3, mycoRgbToHsv, KV3 c) {
  VAR(KV4, K) = KV4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  VAR(KV4, p) = mix(KV4(c.bg, K.wz), KV4(c.gb, K.xy), step(c.b, c.g));
  VAR(KV4, q) = mix(KV4(p.xyw, c.r), KV4(c.r, p.yzx), step(p.x, c.r));
  VAR(KF, d) = q.x - min(q.w, q.y);
  VAR(KF, e) = 1e-10;
  return KV3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
FN(KV3, mycoHsvToRgb, KV3 c) {
  VAR(KV4, K) = KV4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  VAR(KV3, p) = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return mix(K.xxx, clamp(p - K.xxx, KV3(0.0), KV3(1.0)), c.y) * c.z;
}
`,
  rotate: `FN(KV2, mycoRotate, KV2 uv, KV2 center, KF r) {
  VAR(KV2, d) = uv - center;
  VAR(KF, s) = sin(r);
  VAR(KF, c) = cos(r);
  return KV2(d.x * c - d.y * s, d.x * s + d.y * c) + center;
}
`,
  noise3D: NOISE3D_KSL,
};
