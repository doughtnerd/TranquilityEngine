/**
 * Volumetric clouds' shader functions and kernels (ADR 0689), in KSL (ADR 0250): one text for WGSL, GLSL and the
 * JavaScript the tests run. Renderer-neutral; `render/babylon/sky/BabylonClouds.ts` draws the kernels, and the sky
 * bake (`skyShader.ts`) embeds `CLOUD_VOLUME` for its reduced march.
 *
 * - Noise: `cloudNoiseBase` / `cloudNoiseDetail` write the tiling 3D noises into their 2D slice atlases
 *   (`CLOUD_NOISE`), once at load: Perlin-Worley and Worley octaves (base), Worley octaves (detail).
 * - Density: base noise shaped by coverage and a height gradient per cloud type, eroded by the detail noise.
 * - Light: Beer–Powder extinction along a short march towards the light, a dual-lobe Henyey–Greenstein phase, and the
 *   sky's ambient, integrated with the energy-conserving step of Hillaire 2016.
 * - `cloudMarchKernel`: one ray per texel of the quarter-resolution target, offset by interleaved gradient noise that
 *   moves each frame; out: premultiplied light (rgb) and transmittance (a).
 * - `cloudResolveKernel`: blends the new march with last frame's result reprojected by the camera's turn, the
 *   history clamped to the new march's neighbourhood.
 * - `cloudShadowKernel`: the light let through to the ground below each texel of the top-down shadow map.
 *
 * Heights are metres above the ground, on a planet of Earth's radius (the shells curve down to the horizon).
 */
import { fl, shaderSource } from "../shaderSource/shaderSource";
import { CLOUD_BASE_RANGE, CLOUD_NOISE, CLOUD_UNIFORMS, cloudAtlasSize, type CloudNoiseLayout } from "./cloudFrame";

const atlas = (name: string, n: CloudNoiseLayout) => {
  const [w, h] = cloudAtlasSize(n);
  return { name, n: fl(n.size), cols: fl(n.columns), size: `KV2(${fl(w)}, ${fl(h)})` };
};
const BASE = atlas("cloudBase", CLOUD_NOISE.base);
const DETAIL = atlas("cloudDetail", CLOUD_NOISE.detail);

/** A noise atlas sampled at q (tile units; x, y across a slice, z through the slices), trilinear and wrapped. */
const noiseAt = (fn: string, a: ReturnType<typeof atlas>) => /* KSL */ `
FN(KV4, ${fn}, KV3 q) {
  VAR(KF, n) = ${a.n};
  VAR(KF, z) = fract(q.z) * n - 0.5;
  VAR(KF, z0) = floor(z);
  VAR(KF, f) = z - z0;
  VAR(KF, s0) = z0 - n * floor(z0 / n);
  VAR(KF, s1) = s0 + 1.0 - n * floor((s0 + 1.0) / n);
  VAR(KV4, a) = KTEX(${a.name}, cvAtlasUv(q.xy, s0, n, ${a.cols}, ${a.size}));
  VAR(KV4, b) = KTEX(${a.name}, cvAtlasUv(q.xy, s1, n, ${a.cols}, ${a.size}));
  return mix(a, b, f);
}
`;

/** Functions every cloud text shares (no uniforms or textures). */
const CLOUD_COMMON = /* KSL */ `
CONST(KF, CV_PI) = 3.14159265;
CONST(KF, CV_RE) = 6371e3;

FN(KF, cvRemap, KF x, KF a, KF b, KF c, KF d) {
  return c + (x - a) * (d - c) / max(b - a, 1e-5);
}

// The texture coordinate of xy (tile units, wrapped) in slice "slice" of an atlas of "cols" columns of (n + 2)^2 tiles.
FN(KV2, cvAtlasUv, KV2 xy, KF slice, KF n, KF cols, KV2 size) {
  VAR(KF, tile) = n + 2.0;
  VAR(KF, row) = floor((slice + 0.5) / cols);
  VAR(KF, col) = slice - row * cols;
  return (KV2(col, row) * tile + fract(xy) * n + 1.0) / size;
}

// Distances (near, far) along a ray from height h (cos of its angle from straight up mu) to the sphere at height H;
// near > far when it misses. Written so the planet's radius never cancels in f32.
FN(KV2, cvSphere, KF h, KF mu, KF H) {
  VAR(KF, b) = (CV_RE + h) * mu;
  VAR(KF, c) = (H - h) * (2.0 * CV_RE + H + h);
  VAR(KF, d) = b * b + c;
  if (d < 0.0) { return KV2(1e9, -1e9); }
  VAR(KF, s) = sqrt(d);
  VAR(KF, q) = -b - s * select(-1.0, 1.0, b >= 0.0);
  if (abs(q) < 1e-6) { return KV2(0.0, 0.0); }
  VAR(KF, t1) = -c / q;
  return KV2(min(q, t1), max(q, t1));
}

// The stretch of a ray from height h (mu: cos from up) inside the shell between heights bottom and top: (enter, leave),
// enter > leave when it never enters (a ray below the horizon from under the shell meets the ground first).
FN(KV2, cvShellSpan, KF h, KF mu, KF bottom, KF top) {
  VAR(KV2, none) = KV2(1e9, -1e9);
  VAR(KV2, inner) = cvSphere(h, mu, bottom);
  VAR(KV2, outer) = cvSphere(h, mu, top);
  if (h < bottom) {
    VAR(KV2, ground) = cvSphere(h, mu, 0.0);
    if (mu < 0.0 && ground.x <= ground.y && ground.y > 0.0) { return none; }
    return KV2(inner.y, outer.y);
  }
  if (h <= top) {
    if (inner.x <= inner.y && inner.x > 0.0) { return KV2(0.0, inner.x); }
    return KV2(0.0, outer.y);
  }
  if (outer.x > outer.y || outer.x < 0.0) { return none; }
  if (inner.x <= inner.y && inner.x > 0.0) { return KV2(outer.x, inner.x); }
  return KV2(outer.x, outer.y);
}

// Henyey-Greenstein: the share of light scattered at cos(angle) mu for anisotropy g (integrates to 1 over the sphere).
FN(KF, cvHG, KF mu, KF g) {
  VAR(KF, g2) = g * g;
  return (1.0 - g2) / (4.0 * CV_PI * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}

// Two lobes: a strong forward one (silver linings towards the sun) and a weak backward one.
FN(KF, cvPhase, KF mu) {
  return mix(cvHG(mu, -0.3), cvHG(mu, 0.8), 0.7);
}

// Sunlight left after optical depth od of cloud, counting the light scattered forwards. Cloud droplets absorb almost
// nothing and scatter mostly forwards (g about 0.85), so light taken out of the beam largely keeps going near the sun's
// direction: the long tail is the delta-Eddington scaling of the extinction, sigma (1 - g^2), about a quarter
// (Wrenninge's multiple-scattering octaves, as Frostbite and Unreal light their clouds). The ground under a cloud and
// the cloud's own interior use the same curve, so the sun a cloud lets through matches how lit its base looks.
FN(KF, cvSunTransmittance, KF od) {
  return max(exp(-od), 0.7 * exp(-0.25 * od));
}

// Beer-Powder: the sunlight left after optical depth od, darkened where the cloud is thin and little light has
// scattered towards the viewer yet (the powder term).
FN(KF, cvBeerPowder, KF od) {
  return cvSunTransmittance(od) * (1.0 - 0.5 * exp(-2.0 * od));
}

// How much cloud the height h (0 at the shell's bottom, 1 at its top) holds for a cloud type (0 stratus, 0.5
// stratocumulus, 1 cumulus).
FN(KF, cvHeightGradient, KF h, KF kind) {
  VAR(KF, stratus) = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.15, 0.3, h));
  VAR(KF, strato) = smoothstep(0.0, 0.2, h) * (1.0 - smoothstep(0.35, 0.65, h));
  VAR(KF, cumulus) = smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(0.6, 0.95, h));
  VAR(KF, a) = mix(stratus, strato, clamp(kind * 2.0, 0.0, 1.0));
  return mix(a, cumulus, clamp(kind * 2.0 - 1.0, 0.0, 1.0));
}
`;

/** The uniforms and textures of a cloud march. */
const CLOUD_DECLARATIONS = /* KSL */ `
${CLOUD_UNIFORMS.map((u) => `UNIFORM(KV4, ${u});`).join("\n")}
TEXTURE2D(cloudBase);
TEXTURE2D(cloudDetail);
`;

/** Density and the march, over the declarations. */
const CLOUD_MARCH = /* KSL */ `
${noiseAt("cvBaseNoise", BASE)}
${noiseAt("cvDetailNoise", DETAIL)}

// Extinction per metre of a layer at pos (x, z: metres in the layer's noise frame; y: height above the ground).
// shell: bottom, top, coverage, extinction; shape: 1/base period, 1/detail period, cloud type, on.
FN(KF, cvDensity, KV3 pos, KV4 shell, KV4 shape, KB detail) {
  VAR(KF, h) = (pos.y - shell.x) / max(shell.y - shell.x, 1.0);
  if (h < 0.0 || h > 1.0) { return 0.0; }
  VAR(KV4, n) = cvBaseNoise(KV3(pos.x, pos.z, pos.y) * shape.x);
  VAR(KF, low) = n.y * 0.625 + n.z * 0.25 + n.w * 0.125;
  VAR(KF, shaped) = cvRemap(n.x, low - 1.0, 1.0, 0.0, 1.0);
  // ADR 0774: spread evenly over 0-1 (smoothstep standing in for the shape's cumulative distribution), so coverage is
  // about the share of the shell holding cloud.
  VAR(KF, base) = smoothstep(${fl(CLOUD_BASE_RANGE[0])}, ${fl(CLOUD_BASE_RANGE[1])}, shaped) * cvHeightGradient(h, shape.z);
  VAR(KF, cov) = shell.z;
  if (cov <= 0.0) { return 0.0; }
  // 0 at a cloud's edge, rising towards its core; how dense the core is is the layer's density, not its coverage.
  VAR(KF, c) = clamp(cvRemap(base, 1.0 - cov, 1.0, 0.0, 1.0), 0.0, 1.0);
  if (c <= 0.0) { return 0.0; }
  if (detail) {
    VAR(KV4, d) = cvDetailNoise(KV3(pos.x, pos.z, pos.y) * shape.y);
    VAR(KF, hf) = d.x * 0.625 + d.y * 0.25 + d.z * 0.125;
    VAR(KF, m) = mix(hf, 1.0 - hf, clamp(h * 10.0, 0.0, 1.0));
    c = clamp(cvRemap(c, m * 0.35, 1.0, 0.0, 1.0), 0.0, 1.0);
  }
  return c * shell.w;
}

// Optical depth from pos towards the light, through the rest of the shell (base noise only).
FN(KF, cvLightDepth, KV3 pos, KV4 shell, KV4 shape, KF lsteps) {
  VAR(KV3, sun) = UNI(cvSun).xyz;
  VAR(KF, len) = min(max(shell.y - pos.y, 0.0) / max(sun.y, 0.15), 3000.0);
  VAR(KF, stepLen) = len / max(lsteps, 1.0);
  VAR(KF, od) = 0.0;
  for (VAR(KI, k) = 0; k < 8; k++) {
    if (KF(k) >= lsteps) { break; }
    VAR(KV3, q) = pos + sun * (stepLen * (KF(k) + 0.5));
    od += cvDensity(q, shell, shape, false) * stepLen;
  }
  return od;
}

// One layer along direction dir from height h: (premultiplied light, transmittance). jitter (0-1) offsets the samples.
FN(KV4, cvMarchLayer, KV3 dir, KF h, KV4 shell, KV4 shape, KV4 wind, KV3 tint, KF steps, KF lsteps, KF jitter) {
  if (shape.w < 0.5) { return KV4(0.0, 0.0, 0.0, 1.0); }
  VAR(KV2, span) = cvShellSpan(h, dir.y, shell.x, shell.y);
  VAR(KF, maxD) = UNI(cvMarch).z;
  if (span.x > span.y || span.x > maxD) { return KV4(0.0, 0.0, 0.0, 1.0); }
  VAR(KF, t0) = span.x;
  VAR(KF, ds) = (min(span.y, maxD) - t0) / max(steps, 1.0);
  VAR(KF, phase) = cvPhase(dot(dir, UNI(cvSun).xyz)) * 4.0 * CV_PI;
  VAR(KV3, light) = KV3(0.0);
  VAR(KF, T) = 1.0;
  for (VAR(KI, i) = 0; i < 128; i++) {
    if (KF(i) >= steps || T < 0.01) { break; }
    VAR(KF, t) = t0 + ds * (KF(i) + jitter);
    VAR(KV3, p) = KV3(wind.x + dir.x * t, h + t * dir.y + t * t * (1.0 - dir.y * dir.y) / (2.0 * CV_RE), wind.y + dir.z * t);
    VAR(KF, sigma) = cvDensity(p, shell, shape, true);
    if (sigma > 0.0) {
      VAR(KF, od) = cvLightDepth(p, shell, shape, lsteps);
      VAR(KF, hh) = clamp((p.y - shell.x) / max(shell.y - shell.x, 1.0), 0.0, 1.0);
      VAR(KV3, s) = tint * (UNI(cvSunCol).xyz * (phase * cvBeerPowder(od)) + UNI(cvAmb).xyz * (0.4 + 0.6 * hh));
      VAR(KF, a) = exp(-sigma * ds);
      light += s * (T * (1.0 - a));
      T *= a;
    }
  }
  VAR(KF, fade) = 1.0 - smoothstep(0.5 * maxD, maxD, t0);
  return KV4(light * fade, mix(1.0, T, fade));
}

// Both layers along dir (A, the lower, in front): premultiplied light and transmittance.
FN(KV4, cloudMarch, KV3 dir, KF jitter) {
  VAR(KF, h) = UNI(cvCam).y;
  VAR(KF, steps) = UNI(cvMarch).x;
  VAR(KF, lsteps) = UNI(cvMarch).y;
  VAR(KV4, a) = cvMarchLayer(dir, h, UNI(cvShellA), UNI(cvShapeA), UNI(cvWindA), UNI(cvColA).xyz, steps, lsteps, jitter);
  if (a.w < 0.01) { return a; }
  VAR(KV4, b) = cvMarchLayer(dir, h, UNI(cvShellB), UNI(cvShapeB), UNI(cvWindB), UNI(cvColB).xyz, steps, lsteps, jitter);
  return KV4(a.xyz + b.xyz * a.w, a.w * b.w);
}
`;

/** The march over its uniforms and noise textures: `cloudMarch(dir, jitter)`, for a text that marches inline (the sky bake). */
export const CLOUD_VOLUME = shaderSource(CLOUD_DECLARATIONS, CLOUD_COMMON, CLOUD_MARCH);

/** The direction through a texture coordinate of the march target, from the rotation-only inverse view-projection's rows. */
const RAY = /* KSL */ `
UNIFORM(KV4, cvInv0);
UNIFORM(KV4, cvInv1);
UNIFORM(KV4, cvInv2);
UNIFORM(KV4, cvInv3);
FN(KV3, cvRayDir, KV2 uv) {
  VAR(KV4, ndc) = KV4(uv.x * 2.0 - 1.0, uv.y * 2.0 - 1.0, 0.5, 1.0);
  VAR(KV4, p) = KV4(dot(UNI(cvInv0), ndc), dot(UNI(cvInv1), ndc), dot(UNI(cvInv2), ndc), dot(UNI(cvInv3), ndc));
  return normalize(p.xyz / p.w);
}
`;

const MARCH_KERNEL = /* KSL */ `
UNIFORM(KV4, cvTarget);
// cvTarget: width, height (texels), this frame's jitter (0-1), -.
FN(KV4, cloudMarchKernel, KV2 uv) {
  VAR(KV3, dir) = cvRayDir(uv);
  VAR(KV2, px) = floor(uv * UNI(cvTarget).xy);
  VAR(KF, ign) = fract(52.9829189 * fract(0.06711056 * px.x + 0.00583715 * px.y));
  return cloudMarch(dir, fract(ign + UNI(cvTarget).z));
}
`;

const RESOLVE_KERNEL = /* KSL */ `
UNIFORM(KV4, cvPrev0);
UNIFORM(KV4, cvPrev1);
UNIFORM(KV4, cvPrev2);
UNIFORM(KV4, cvPrev3);
UNIFORM(KV4, cvResolve);
UNIFORM(KV4, cvRegion);
TEXTURE2D(cloudCurrent);
TEXTURE2D(cloudHistory);
// cvResolve: share of the new march, 1 if the history may be used, 1/width, 1/height of the allocated targets.
// cvRegion: the part of the targets this frame's march covers (x, y), and last frame's (z, w), as shares (ADR 0821 gap 38):
// the march and the resolve draw the bottom-left of targets made for the largest size, and read them the same way.
FN(KV2, cloudRegionUv, KV2 uv, KV2 share) {
  VAR(KV2, texel) = UNI(cvResolve).zw;
  return clamp(uv * share, texel * 0.5, max(share - texel * 0.5, texel * 0.5));
}
FN(KV4, cloudResolveKernel, KV2 uv) {
  VAR(KV4, r) = UNI(cvResolve);
  VAR(KV2, own) = UNI(cvRegion).xy;
  VAR(KV4, cur) = KTEX(cloudCurrent, cloudRegionUv(uv, own));
  if (r.y < 0.5) { return cur; }
  VAR(KV4, d) = KV4(cvRayDir(uv), 1.0);
  VAR(KV4, c) = KV4(dot(UNI(cvPrev0), d), dot(UNI(cvPrev1), d), dot(UNI(cvPrev2), d), dot(UNI(cvPrev3), d));
  if (c.w <= 0.0) { return cur; }
  VAR(KV2, puv) = KV2(c.x / c.w, c.y / c.w) * 0.5 + 0.5;
  if (puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0) { return cur; }
  VAR(KV2, inner) = uv * own;
  VAR(KV4, n1) = KTEX(cloudCurrent, clamp(inner + KV2(r.z, 0.0), r.zw * 0.5, max(own - r.zw * 0.5, r.zw * 0.5)));
  VAR(KV4, n2) = KTEX(cloudCurrent, clamp(inner - KV2(r.z, 0.0), r.zw * 0.5, max(own - r.zw * 0.5, r.zw * 0.5)));
  VAR(KV4, n3) = KTEX(cloudCurrent, clamp(inner + KV2(0.0, r.w), r.zw * 0.5, max(own - r.zw * 0.5, r.zw * 0.5)));
  VAR(KV4, n4) = KTEX(cloudCurrent, clamp(inner - KV2(0.0, r.w), r.zw * 0.5, max(own - r.zw * 0.5, r.zw * 0.5)));
  VAR(KV4, lo) = min(min(min(cur, n1), min(n2, n3)), n4);
  VAR(KV4, hi) = max(max(max(cur, n1), max(n2, n3)), n4);
  VAR(KV4, pad) = (hi - lo) * 0.25;
  VAR(KV4, hist) = clamp(KTEX(cloudHistory, cloudRegionUv(puv, UNI(cvRegion).zw)), lo - pad, hi + pad);
  return mix(hist, cur, r.x);
}
`;

const SHADOW_KERNEL = /* KSL */ `
UNIFORM(KV4, cvShadow);
// cvShadow: metres a side of the map (centred on the camera), metres of the shell traced along the sun's ray at most, -, -.
// The trace starts where the sun's ray enters the (curved) shell, as Unreal's ShadowTracingDistance does, so a sun
// sinking towards the horizon dims smoothly instead of jumping back to full light once the shell is far away.
FN(KF, cvShadowDepth, KV2 ground, KV4 shell, KV4 shape, KV4 wind) {
  if (shape.w < 0.5) { return 0.0; }
  VAR(KV3, sun) = UNI(cvSun).xyz;
  VAR(KF, mu) = max(sun.y, 0.0);
  VAR(KV2, span) = cvShellSpan(0.0, mu, shell.x, shell.y);
  if (span.x > span.y) { return 0.0; }
  VAR(KF, t0) = span.x;
  VAR(KF, t1) = min(span.y, t0 + UNI(cvShadow).y);
  VAR(KF, ds) = (t1 - t0) / 8.0;
  VAR(KF, od) = 0.0;
  for (VAR(KI, k) = 0; k < 8; k++) {
    VAR(KF, t) = t0 + ds * (KF(k) + 0.5);
    VAR(KF, y) = t * mu + t * t * (1.0 - mu * mu) / (2.0 * CV_RE);
    VAR(KV3, p) = KV3(wind.x + ground.x + sun.x * t, y, wind.y + ground.y + sun.z * t);
    od += cvDensity(p, shell, shape, false) * ds;
  }
  return od;
}
FN(KV4, cloudShadowKernel, KV2 uv) {
  VAR(KV2, g) = (uv - 0.5) * UNI(cvShadow).x;
  VAR(KF, od) = cvShadowDepth(g, UNI(cvShellA), UNI(cvShapeA), UNI(cvWindA)) + cvShadowDepth(g, UNI(cvShellB), UNI(cvShapeB), UNI(cvWindB));
  VAR(KF, t) = cvSunTransmittance(od);
  return KV4(t, t, t, 1.0);
}
`;

/** The tiling noise functions the generators use (period: cells across one tile). */
const NOISE = /* KSL */ `
FN(KV3, cvHash33, KV3 p) {
  VAR(KV3, q) = fract(p * KV3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}

FN(KV3, cvWrap, KV3 c, KF period) {
  return c - period * floor(c / period);
}

// Worley (cellular) noise, inverted (1 at feature points), tiling over [0, 1) with freq cells a side.
FN(KF, cvWorley, KV3 p, KF freq) {
  VAR(KV3, x) = p * freq;
  VAR(KV3, id) = floor(x);
  VAR(KV3, f) = x - id;
  VAR(KF, best) = 1e9;
  for (VAR(KI, k) = 0; k < 27; k++) {
    VAR(KV3, o) = KV3(KF(k % 3) - 1.0, KF((k / 3) % 3) - 1.0, KF(k / 9) - 1.0);
    VAR(KV3, d) = o + cvHash33(cvWrap(id + o, freq)) - f;
    best = min(best, dot(d, d));
  }
  return 1.0 - clamp(sqrt(best), 0.0, 1.0);
}

FN(KF, cvWorleyFbm, KV3 p, KF freq) {
  return cvWorley(p, freq) * 0.625 + cvWorley(p, freq * 2.0) * 0.25 + cvWorley(p, freq * 4.0) * 0.125;
}

FN(KF, cvGrad, KV3 c, KV3 f, KF period) {
  VAR(KV3, g) = cvHash33(cvWrap(c, period)) * 2.0 - 1.0;
  return dot(normalize(g + KV3(1e-4)), f);
}

// Gradient (Perlin) noise, about -1 to 1, tiling over [0, 1) with freq cells a side.
FN(KF, cvPerlin, KV3 p, KF freq) {
  VAR(KV3, x) = p * freq;
  VAR(KV3, i) = floor(x);
  VAR(KV3, f) = x - i;
  VAR(KV3, u) = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  VAR(KF, a0) = mix(cvGrad(i, f, freq), cvGrad(i + KV3(1.0, 0.0, 0.0), f - KV3(1.0, 0.0, 0.0), freq), u.x);
  VAR(KF, a1) = mix(cvGrad(i + KV3(0.0, 1.0, 0.0), f - KV3(0.0, 1.0, 0.0), freq), cvGrad(i + KV3(1.0, 1.0, 0.0), f - KV3(1.0, 1.0, 0.0), freq), u.x);
  VAR(KF, b0) = mix(cvGrad(i + KV3(0.0, 0.0, 1.0), f - KV3(0.0, 0.0, 1.0), freq), cvGrad(i + KV3(1.0, 0.0, 1.0), f - KV3(1.0, 0.0, 1.0), freq), u.x);
  VAR(KF, b1) = mix(cvGrad(i + KV3(0.0, 1.0, 1.0), f - KV3(0.0, 1.0, 1.0), freq), cvGrad(i + KV3(1.0, 1.0, 1.0), f - KV3(1.0), freq), u.x);
  return mix(mix(a0, a1, u.y), mix(b0, b1, u.y), u.z);
}

FN(KF, cvPerlinFbm, KV3 p, KF freq) {
  VAR(KF, v) = cvPerlin(p, freq) * 0.5 + cvPerlin(p, freq * 2.0) * 0.25 + cvPerlin(p, freq * 4.0) * 0.125;
  return clamp(v / 0.875 * 0.5 + 0.5, 0.0, 1.0);
}

// The voxel (x, y across the slice, z the slice) whose texel of an atlas uv is at, as a point in the unit cube; w < 0 for a
// texel in no slice.
FN(KV4, cvVoxel, KV2 uv, KF n, KF cols, KV2 size) {
  VAR(KV2, px) = floor(uv * size);
  VAR(KF, tile) = n + 2.0;
  VAR(KV2, cell) = floor((px + 0.5) / tile);
  VAR(KV2, v) = px - cell * tile - 1.0;
  v = v - n * floor(v / n);
  VAR(KF, slice) = cell.y * cols + cell.x;
  return KV4((KV3(v.x, v.y, slice) + 0.5) / n, select(1.0, -1.0, slice >= n));
}
`;

const NOISE_BASE_KERNEL = /* KSL */ `
FN(KV4, cloudNoiseBase, KV2 uv) {
  VAR(KV4, v) = cvVoxel(uv, ${BASE.n}, ${BASE.cols}, ${BASE.size});
  if (v.w < 0.0) { return KV4(0.0); }
  VAR(KF, wf) = cvWorleyFbm(v.xyz, 4.0);
  VAR(KF, pf) = cvPerlinFbm(v.xyz, 4.0);
  return KV4(clamp(cvRemap(pf, 0.0, 1.0, wf, 1.0), 0.0, 1.0), wf, cvWorleyFbm(v.xyz, 8.0), cvWorleyFbm(v.xyz, 16.0));
}
`;

const NOISE_DETAIL_KERNEL = /* KSL */ `
FN(KV4, cloudNoiseDetail, KV2 uv) {
  VAR(KV4, v) = cvVoxel(uv, ${DETAIL.n}, ${DETAIL.cols}, ${DETAIL.size});
  if (v.w < 0.0) { return KV4(0.0); }
  return KV4(cvWorleyFbm(v.xyz, 2.0), cvWorleyFbm(v.xyz, 4.0), cvWorleyFbm(v.xyz, 8.0), 1.0);
}
`;

export type CloudKernel = "noiseBase" | "noiseDetail" | "march" | "resolve" | "shadow";

const INVERSE = ["cvInv0", "cvInv1", "cvInv2", "cvInv3"];

/** Each kernel: its KSL, its entry `FN(KV4, entry, KV2 uv)`, and the uniforms and samplers it declares. */
export const CLOUD_KERNELS: Record<CloudKernel, { source: ReturnType<typeof shaderSource>; entry: string; uniforms: readonly string[]; samplers: readonly string[] }> = {
  noiseBase: { source: shaderSource(CLOUD_COMMON, NOISE, NOISE_BASE_KERNEL), entry: "cloudNoiseBase", uniforms: [], samplers: [] },
  noiseDetail: { source: shaderSource(CLOUD_COMMON, NOISE, NOISE_DETAIL_KERNEL), entry: "cloudNoiseDetail", uniforms: [], samplers: [] },
  march: { source: shaderSource(CLOUD_VOLUME, RAY, MARCH_KERNEL), entry: "cloudMarchKernel", uniforms: [...CLOUD_UNIFORMS, ...INVERSE, "cvTarget"], samplers: ["cloudBase", "cloudDetail"] },
  resolve: { source: shaderSource(RAY, RESOLVE_KERNEL), entry: "cloudResolveKernel", uniforms: [...INVERSE, "cvPrev0", "cvPrev1", "cvPrev2", "cvPrev3", "cvResolve", "cvRegion"], samplers: ["cloudCurrent", "cloudHistory"] },
  shadow: { source: shaderSource(CLOUD_VOLUME, SHADOW_KERNEL), entry: "cloudShadowKernel", uniforms: [...CLOUD_UNIFORMS, "cvShadow"], samplers: ["cloudBase", "cloudDetail"] },
};
