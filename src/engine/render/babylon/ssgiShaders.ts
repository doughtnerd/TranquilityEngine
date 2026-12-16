/**
 * Screen-space global illumination's shaders (ADR 0687 §3), written once in KSL (ADR 0250) and registered in Babylon's
 * shader store in WGSL and GLSL. Four full-screen passes, each a function of the pixel's UV:
 *
 * 1. **Trace** (`mycoSsgiTrace<rays>`, at the quality's resolution): from the pixel's view position, `rays`
 *    cosine-weighted rays around its normal step through the depth buffer out to the radius; where one passes just
 *    behind the depth buffer it gathers the previous frame's lit colour at that point (reprojected by its motion
 *    vector). Rays that leave the screen gather nothing, faded over the screen's edge, so the probes' and environment's
 *    irradiance already in the image stays alone there. What a ray gathers is held to a luminance of a few times paper
 *    white after the camera's exposure (ADR 0762), so a sun glint or an emissive window doesn't blow out the surfaces
 *    around it; and nothing is gathered in a frame whose lit colour isn't last frame's of this view (a cut, a new graph).
 *    Writes the average radiance (rgb: the pixel's irradiance over π, which a Lambertian surface turns into outgoing
 *    light by its albedo) and the pixel's view depth (a).
 * 2. **Accumulate** (`mycoSsgiAccumulate`): blends the trace with last frame's accumulation reprojected through the
 *    motion vectors, rejected off screen, where its depth disagrees (disocclusion) or after a camera cut.
 * 3. **Blur** (`mycoSsgiBlur`, run twice: across, then down): seven taps weighted by distance, depth and normal.
 * 4. **Composite** (`mycoSsgiComposite`, full resolution): `colour + gi × albedo × intensity`.
 *
 * Every colour a pass reads or writes is held finite, in half-float range (`mycoSsgiFinite`).
 *
 * ADR 0780 §2.2: the passes draw into this frame's sub-rectangle of their targets (dynamic resolution) and take every
 * UV as a whole-view UV, reading through `SSGI_VIEW` (`viewportScale.ts`'s helpers): full-size textures (the geometry
 * pass's, the colour) in this frame's sub-rectangle, trace-size ones in theirs, and the two histories (the
 * accumulation, the lit colour) in last frame's. At full scale they read what they read before.
 *
 * The functions are plain KSL, so tests run them as JavaScript (`shaderSource(...).js`).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { SSGI_MAX_GATHERED, SSGI_STEPS } from "../ssgi";
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS } from "./viewportScale";

/** One SSGI pass's shader: its name in the store, its KSL, its entry function, uniforms and textures. */
export interface SSGIPassShader {
  readonly name: string;
  readonly source: ShaderSource;
  readonly entry: string;
  readonly uniforms: readonly string[];
  readonly samplers: readonly string[];
}

/**
 * The maths every pass shares: view positions from depth and back, cosine-weighted directions, the per-pixel noise,
 * the screen-edge fade and the depth weight. No declarations, so each pass declares only what it binds.
 */
export const SSGI_COMMON = shaderSource(/* KSL */ `
// The share of the screen at each edge over which gathered light fades out.
CONST(KF, SSGI_EDGE) = 0.1;

// The view-space position (left-handed, z forward, metres) at screen \`uv\` and linear view depth \`d\`. \`proj\` holds
// the projection's x and y scales and centre offsets (P00, P11, and P20/P21, or P30/P31 when orthographic).
FN(KV3, mycoSsgiViewPos, KV2 uv, KF d, KV4 proj, KF ortho) {
  VAR(KF, w) = mix(d, 1.0, ortho);
  return KV3((uv.x * 2.0 - 1.0 - proj.z) * w / proj.x, (uv.y * 2.0 - 1.0 - proj.w) * w / proj.y, d);
}

// The screen UV a view-space position projects to.
FN(KV2, mycoSsgiScreenUv, KV3 p, KV4 proj, KF ortho) {
  VAR(KF, w) = mix(max(p.z, 0.0001), 1.0, ortho);
  return KV2((proj.x * p.x / w + proj.z) * 0.5 + 0.5, (proj.y * p.y / w + proj.w) * 0.5 + 0.5);
}

// A direction around the unit normal \`n\`, cosine-weighted, for the sample (u1, u2) in [0, 1).
FN(KV3, mycoSsgiCosineDir, KV3 n, KF u1, KF u2) {
  VAR(KF, r) = sqrt(u1);
  VAR(KF, phi) = 6.28318531 * u2;
  VAR(KV3, a) = KV3(0.0, 1.0, 0.0);
  if (abs(n.y) > 0.9) { a = KV3(1.0, 0.0, 0.0); }
  VAR(KV3, t) = normalize(cross(a, n));
  VAR(KV3, b) = cross(n, t);
  return normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - u1)));
}

// Interleaved gradient noise (Jimenez 2014) at a pixel: a different offset per pixel for the frame's samples.
FN(KF, mycoSsgiNoise, KV2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, KV2(0.06711056, 0.00583715))));
}

// 1 inside the screen, falling to 0 over its outer edge and outside it.
FN(KF, mycoSsgiEdgeFade, KV2 uv) {
  VAR(KF, e) = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  return clamp(e / SSGI_EDGE, 0.0, 1.0);
}

// Into [0, 65000]: NaN to 0, +Inf and anything past half-float range to its edge (as TAA holds its reads,
// \`taaShaders.ts\`). The trace gathers last frame's colour, so one non-finite texel there (a half-float target
// stores a sun glint past its range as +Inf) would, unheld, spread through the blur and the history and come back
// each frame through the composite: the tech demo's sea and the sky over it turned red, one tile at a time.
FN(KV3, mycoSsgiFinite, KV3 c) { return min(max(c, KV3(0.0)), KV3(65000.0)); }

// How much a neighbour at view depth \`b\` belongs with a pixel at depth \`a\`: 1 when equal, 0 beyond a tenth of \`a\`.
FN(KF, mycoSsgiDepthWeight, KF a, KF b) {
  return clamp(1.0 - abs(a - b) / (0.1 * max(a, 0.0001)), 0.0, 1.0);
}
`);

/**
 * Where each pass reads (ADR 0780 §2.2): a whole-view UV into this frame's sub-rectangle of a full-size texture
 * (`mycoSsgiFull`), of a trace-size one (`mycoSsgiLow`), and into last frame's of a trace-size history
 * (`mycoSsgiLowPrev`), each held half a texel inside it.
 */
const SSGI_VIEW = shaderSource(
  VIEWPORT_SCALE_KSL,
  /* KSL */ `
// ssgiTexel: one texel of the trace-size targets (as allocated) in UV, -, -
UNIFORM(KV4, ssgiTexel);
FN(KV2, mycoSsgiFull, KV2 uv) { return mycoViewUv(uv); }
FN(KV2, mycoSsgiLow, KV2 uv) { return mycoViewUvAt(uv, UNI(ssgiTexel).xy); }
FN(KV2, mycoSsgiLowPrev, KV2 uv) { return mycoPrevViewUvAt(uv, UNI(ssgiTexel).xy); }
`,
);

/** The uniforms every pass reads through `SSGI_VIEW` (vec4s), set from the camera's `ViewportScale`. */
const SSGI_VIEW_UNIFORMS: readonly string[] = [...VIEWPORT_SCALE_UNIFORMS, "ssgiTexel"];

/** The trace pass's uniforms (vec4s). */
const TRACE_UNIFORMS = ["ssgiProj", "ssgiInfo", "ssgiFrame", "ssgiSamples", "ssgiExposure", ...SSGI_VIEW_UNIFORMS];

/** The trace pass for `rays` rays per pixel (1 or 2): each count is its own shader. */
function tracePass(rays: number): SSGIPassShader {
  const sample = (r: number) => (r === 0 ? "xy" : "zw");
  const gather = Array.from({ length: rays }, (_, r) => {
    const s = sample(r);
    return `  sum = sum + mycoSsgiMarch(p, mycoSsgiCosineDir(n, fract(UNI(ssgiSamples).${s[0]} + noise), fract(UNI(ssgiSamples).${s[1]} + noise * 1.6180339)), fract(noise * 7.0 + ${fl(r * 0.5)}), limit);\n`;
  }).join("");
  const source = shaderSource(
    SSGI_COMMON,
    SSGI_VIEW,
    /* KSL */ `
// ssgiProj: the projection's P00, P11 and centre offsets (see mycoSsgiViewPos)
UNIFORM(KV4, ssgiProj);
// ssgiInfo: orthographic (0/1), radius (m), far plane (m), hit thickness (m)
UNIFORM(KV4, ssgiInfo);
// ssgiFrame: the trace's width and height this frame (texels drawn), near plane (m), 1 when the lit colour is last frame's of this view
// (0 after a cut or in a new graph's first frame: gather nothing)
UNIFORM(KV4, ssgiFrame);
// ssgiSamples: this frame's samples (render/ssgi.ts): ray 0's (u1, u2), ray 1's (u1, u2)
UNIFORM(KV4, ssgiSamples);
// ssgiExposure: the exposure (the compensation with automatic exposure), 1 with automatic exposure (or 0), -, -
UNIFORM(KV4, ssgiExposure);
TEXTURE2D(ssgiDepth);
TEXTURE2D(ssgiNormal);
TEXTURE2D(ssgiVelocity);
TEXTURE2D(ssgiLit);
TEXTURE2D(ssgiExposureSampler);

// The camera's exposure, as the finish pass computes it: with automatic exposure, the adapted EV100 it reads (last
// frame's), as TAA's resolve does (taaShaders.ts).
FN(KF, mycoSsgiExposure) {
  VAR(KF, ev) = KTEX(ssgiExposureSampler, KV2(0.5, 0.5)).x;
  return max(UNI(ssgiExposure).x * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(ssgiExposure).y > 0.5), 1e-20);
}

// \`c\` with its luminance held to \`limit\`, its hue kept (ADR 0762).
FN(KV3, mycoSsgiHold, KV3 c, KF limit) {
  VAR(KF, l) = dot(c, KV3(0.2126, 0.7152, 0.0722));
  return c * min(1.0, limit / max(l, 1e-20));
}

// March from \`origin\` along \`dir\` (view space) in ${SSGI_STEPS} steps spaced quadratically out to the radius, \`jitter\`
// (0 to 1) shifting them; the previous frame's lit colour where the ray first passes just behind the depth buffer, its
// luminance held to \`limit\`.
FN(KV3, mycoSsgiMarch, KV3 origin, KV3 dir, KF jitter, KF limit) {
  for (VAR(KI, s) = 0; s < ${SSGI_STEPS}; s++) {
    VAR(KF, f) = (KF(s) + jitter + 0.5) / ${fl(SSGI_STEPS)};
    VAR(KV3, q) = origin + dir * (UNI(ssgiInfo).y * f * f);
    if (q.z <= UNI(ssgiFrame).z) { break; }
    VAR(KV2, uv) = mycoSsgiScreenUv(q, UNI(ssgiProj), UNI(ssgiInfo).x);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { break; }
    VAR(KF, behind) = q.z - abs(KTEX(ssgiDepth, mycoSsgiFull(uv)).x);
    if (behind > 0.0 && behind < UNI(ssgiInfo).w) {
      VAR(KV2, prev) = uv + KTEX(ssgiVelocity, mycoSsgiFull(uv)).xy;
      return mycoSsgiHold(mycoSsgiFinite(KTEX(ssgiLit, mycoSsgiLowPrev(prev)).xyz), limit) * (mycoSsgiEdgeFade(uv) * mycoSsgiEdgeFade(prev));
    }
  }
  return KV3(0.0);
}

FN(KV4, mycoSsgiTrace, KV2 uv) {
  VAR(KF, d) = abs(KTEX(ssgiDepth, mycoSsgiFull(uv)).x);
  if (d <= 0.0 || d >= UNI(ssgiInfo).z * 0.999) { return KV4(0.0, 0.0, 0.0, d); }
  VAR(KV3, n) = normalize(KTEX(ssgiNormal, mycoSsgiFull(uv)).xyz);
  // Lifted off the surface along its normal, more with distance, so rays don't hit the surface they start on.
  VAR(KV3, p) = mycoSsgiViewPos(uv, d, UNI(ssgiProj), UNI(ssgiInfo).x) + n * (0.01 + 0.002 * d);
  VAR(KF, noise) = mycoSsgiNoise(floor(uv * UNI(ssgiFrame).xy));
  // The brightest light a ray gathers, before the exposure: SSGI_MAX_GATHERED after it.
  VAR(KF, limit) = ${fl(SSGI_MAX_GATHERED)} / mycoSsgiExposure();
  VAR(KV3, sum) = KV3(0.0);
${gather}  return KV4(sum * (UNI(ssgiFrame).w / ${fl(rays)}), d);
}
`,
  );
  return { name: `mycoSsgiTrace${rays}`, source, entry: "mycoSsgiTrace", uniforms: TRACE_UNIFORMS, samplers: ["ssgiDepth", "ssgiNormal", "ssgiVelocity", "ssgiLit", "ssgiExposureSampler"] };
}

const ACCUMULATE = shaderSource(
  SSGI_COMMON,
  SSGI_VIEW,
  /* KSL */ `
// ssgiTemporal: how much history to keep (0: start again), the depth difference that rejects it (a share of depth), -, -
UNIFORM(KV4, ssgiTemporal);
TEXTURE2D(ssgiCurrent);
TEXTURE2D(ssgiHistory);
TEXTURE2D(ssgiVelocity);

FN(KV4, mycoSsgiAccumulate, KV2 uv) {
  VAR(KV4, cur) = KTEX(ssgiCurrent, mycoSsgiLow(uv));
  VAR(KV2, prev) = uv + KTEX(ssgiVelocity, mycoSsgiFull(uv)).xy;
  // Last frame's accumulation, in last frame's sub-rectangle (ADR 0780 §2.2).
  VAR(KV4, hist) = KTEX(ssgiHistory, mycoSsgiLowPrev(prev));
  VAR(KF, w) = UNI(ssgiTemporal).x;
  if (prev.x < 0.0 || prev.x > 1.0 || prev.y < 0.0 || prev.y > 1.0) { w = 0.0; }
  if (abs(hist.w - cur.w) > UNI(ssgiTemporal).y * max(cur.w, 0.0001)) { w = 0.0; }
  return KV4(mycoSsgiFinite(mix(mycoSsgiFinite(cur.xyz), mycoSsgiFinite(hist.xyz), w)), cur.w);
}
`,
);

const BLUR = shaderSource(
  SSGI_COMMON,
  SSGI_VIEW,
  /* KSL */ `
// ssgiBlur: the step between taps (whole-view UV: one texel drawn this frame, across or down), -, -
UNIFORM(KV4, ssgiBlur);
TEXTURE2D(ssgiInput);
TEXTURE2D(ssgiNormal);

FN(KV4, mycoSsgiBlur, KV2 uv) {
  VAR(KV4, c) = KTEX(ssgiInput, mycoSsgiLow(uv));
  VAR(KV3, n) = KTEX(ssgiNormal, mycoSsgiFull(uv)).xyz;
  VAR(KV3, sum) = c.xyz;
  VAR(KF, total) = 1.0;
  for (VAR(KI, k) = -3; k <= 3; k++) {
    if (k != 0) {
      VAR(KV2, o) = uv + UNI(ssgiBlur).xy * KF(k);
      VAR(KV4, s) = KTEX(ssgiInput, mycoSsgiLow(o));
      VAR(KF, w) = exp(-0.15 * KF(k * k)) * mycoSsgiDepthWeight(c.w, s.w) * pow(max(dot(n, KTEX(ssgiNormal, mycoSsgiFull(o)).xyz), 0.0), 8.0);
      sum = sum + s.xyz * w;
      total = total + w;
    }
  }
  return KV4(sum / total, c.w);
}
`,
);

const COMPOSITE = shaderSource(
  SSGI_COMMON,
  SSGI_VIEW,
  /* KSL */ `
// ssgiComposite: intensity, -, -, -
UNIFORM(KV4, ssgiComposite);
TEXTURE2D(ssgiColor);
TEXTURE2D(ssgiResult);
TEXTURE2D(ssgiAlbedo);

FN(KV4, mycoSsgiComposite, KV2 uv) {
  VAR(KV2, at) = mycoSsgiFull(uv);
  VAR(KV4, c) = KTEX(ssgiColor, at);
  return KV4(mycoSsgiFinite(c.xyz + mycoSsgiFinite(KTEX(ssgiResult, mycoSsgiLow(uv)).xyz) * KTEX(ssgiAlbedo, at).xyz * UNI(ssgiComposite).x), c.w);
}
`,
);

/** The SSGI passes' shaders, registered in both languages when this module loads. */
export const SSGI_PASSES = {
  trace1: tracePass(1),
  trace2: tracePass(2),
  accumulate: { name: "mycoSsgiAccumulate", source: ACCUMULATE, entry: "mycoSsgiAccumulate", uniforms: ["ssgiTemporal", ...SSGI_VIEW_UNIFORMS], samplers: ["ssgiCurrent", "ssgiHistory", "ssgiVelocity"] },
  blur: { name: "mycoSsgiBlur", source: BLUR, entry: "mycoSsgiBlur", uniforms: ["ssgiBlur", ...SSGI_VIEW_UNIFORMS], samplers: ["ssgiInput", "ssgiNormal"] },
  composite: { name: "mycoSsgiComposite", source: COMPOSITE, entry: "mycoSsgiComposite", uniforms: ["ssgiComposite", ...SSGI_VIEW_UNIFORMS], samplers: ["ssgiColor", "ssgiResult", "ssgiAlbedo"] },
} as const satisfies Record<string, SSGIPassShader>;

/** The trace pass for a ray count (1 or 2). */
export function ssgiTracePass(rays: number): SSGIPassShader {
  return rays >= 2 ? SSGI_PASSES.trace2 : SSGI_PASSES.trace1;
}

for (const pass of Object.values(SSGI_PASSES) as SSGIPassShader[]) {
  ShaderStore.ShadersStore[`${pass.name}PixelShader`] = `varying vec2 vUV;\n${pass.source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${pass.entry}(vUV);\n}\n`;
  ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`] = `varying vUV: vec2f;\n${pass.source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${pass.entry}(input.vUV);\n}\n`;
}
