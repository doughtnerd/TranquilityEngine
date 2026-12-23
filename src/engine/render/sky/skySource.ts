/**
 * The procedural sky's renderer-neutral source (ADR 0112, 0250, 0727): its vec4 uniforms, its textures and `skyColor(dir)`,
 * written once in KSL. The Babylon module (`render/babylon/sky/skyShader.ts`) wraps it in its programs; the lightmap bake
 * runs the same text as JavaScript (`.js(...)`), so the bake sees the sky the GPU draws. No renderer here.
 *
 * Every parameter is a vec4 uniform (`SKY_UNIFORMS`), packed on the CPU by `skyUniforms.ts`.
 * Images (sRGB) are decoded with a 2.2 power. Textures are sampled at level 0 (`textureSampleLevel`) so WGSL may sample in non-uniform control flow.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { CLOUD_VOLUME } from "../clouds/cloudShader";
import { CLOUD_UNIFORMS } from "../clouds/cloudFrame";

export const SKY_UNIFORMS = [
  "sunDir", // xyz towards the sun, w mode (0 atmosphere, 1 gradient)
  "moonDir", // xyz towards the moon, w 1 while baking (no discs or stars)
  "sunDisc", // cos(angular radius), glow, intensity (0 = off), -
  "sunTint", // rgb disc colour, w sun radiance for the atmosphere
  "moonDisc", // cos(angular radius), glow, intensity (0 = off), 1 if textured
  "moonTint", // rgb, w earthshine
  "atmos", // Rayleigh scale, Mie scale, Mie anisotropy g, viewer height (m)
  "groundCol", // rgb ground lit by the sky's driven light (atmosphere mode), w -
  "zenithCol", // rgb, w gradient sharpness
  "horizonCol", // rgb, w -
  "groundGrad", // rgb gradient ground, w -
  "cloudA", // coverage, density, 1/scale, curvature
  "cloudADrift", // offset x, offset z, 1 if on, -
  "cloudACol", // rgb
  "cloudB",
  "cloudBDrift",
  "cloudBCol",
  "cloudLit", // rgb direct light on clouds
  "cloudAmb", // rgb ambient light on clouds
  "stars", // threshold (1 - density), brightness, twinkle, time (s)
  "milky", // intensity, 1 if textured, -, -
  "starRot0", // star-space rotation, columns
  "starRot1",
  "starRot2",
  "fogCol", // rgb horizon/fog colour, w horizon blend 0–1
  "fogShape", // sin(horizon height), whole-sky fog 0–1, height fog density at the eye (0: none), its falloff (ADR 0729)
  "nightCol", // rgb night-sky glow
  "quality", // atmosphere view steps (≤ 12), light steps (≤ 6), cloud octaves (≤ 5), - (`SKY_QUALITY`)
  "skyOut", // multiplier (exposure × skybox intensity), -, -, -
  "cloudVP0", // volumetric clouds (ADR 0689): rows of the rotation-only view-projection the march target was drawn with
  "cloudVP1",
  "cloudVP2",
  "cloudVP3",
  "cloudVol", // 1 if volumetric clouds draw (from `cloudTex`, or marched inline in the bake), -, -, -
  "cloudView", // ADR 0821 gap 38: the part of `cloudTex` the march covers (x, y shares of it) and the farthest a read may reach (z, w)
  "groundAlb", // rgb the ground's albedo (atmosphere mode: lit by the sky from above, ADR 0705), w -
  "atmosPhys", // ADR 0727: multiple scattering (0/1, from `msLut`), ozone layer scale, -, - (both on with physical units)
  // ADR 0779 M1 wave 3: where the sky's own height fog starts, as a view depth (0: at the eye; the drawing camera's
  // volumetric grid's end while one runs, whose apply fogs the sky up to it), and the camera's view-z axis (xyz of `yzw`)
  "fogStart",
] as const;

export type SkyUniform = (typeof SKY_UNIFORMS)[number];

/**
 * The textures the sky samples (always bound; a 1×1 placeholder when unused): `cloudTex` is the volumetric clouds'
 * resolved march, `msLut` the atmosphere's multiple scattering Ψms (ADR 0727, `sky/atmosphereLut.ts`; bilinear, clamped).
 */
export const SKY_SAMPLERS = ["moonTex", "milkyTex", "cloudTex", "msLut"] as const;

/** The bake's uniforms and samplers: the sky's, and the volumetric clouds' it marches inline at reduced steps (ADR 0689). */
export const SKY_BAKE_UNIFORMS = [...SKY_UNIFORMS, ...CLOUD_UNIFORMS] as const;
export const SKY_BAKE_SAMPLERS = [...SKY_SAMPLERS, "cloudBase", "cloudDetail"] as const;
/** The define the bake compiles with: it marches volumetric clouds itself instead of reading `cloudTex`. */
export const SKY_BAKE_DEFINE = "MYCO_CLOUD_BAKE";

// --- the sky (KSL) -----------------------------------------------------------------------------------

/** The sky's uniforms, textures and `skyColor(dir)`. */
/** How far height fog fogs the sky along a level view, metres (ADR 0729): where the sky's own aerial perspective takes over. */
const SKY_FOG_DISTANCE = 20000;

export const SKY = shaderSource(/* KSL */ `
${SKY_UNIFORMS.map((u) => `UNIFORM(KV4, ${u});`).join("\n")}
TEXTURE2D(moonTex);
TEXTURE2D(milkyTex);
TEXTURE2D(cloudTex);
TEXTURE2D(msLut);
#ifdef MYCO_CLOUD_BAKE
${CLOUD_VOLUME.ksl}
#endif

CONST(KF, PI) = 3.14159265;
CONST(KF, RE) = 6371e3;
CONST(KF, RA) = 6471e3;
CONST(KV3, K_RLH) = KV3(5.5e-6, 13.0e-6, 22.4e-6);
CONST(KF, K_MIE) = 21e-6;
CONST(KF, SH_RLH) = 8e3;
CONST(KF, SH_MIE) = 1.2e3;
CONST(KV3, K_OZO) = KV3(0.65e-6, 1.881e-6, 0.085e-6);

// The ozone layer's density (ADR 0727): a tent centred on 25 km, 30 km wide (ozoneDensity in skyMath.ts).
FN(KF, ozone, KF h) {
  return max(0.0, 1.0 - abs(h - 25e3) / 15e3);
}

FN(KV2, rsi, KV3 ro, KV3 rd, KF r) {
  VAR(KF, b) = dot(ro, rd);
  VAR(KF, c) = dot(ro, ro) - r * r;
  VAR(KF, d) = b * b - c;
  if (d < 0.0) { return KV2(1e5, -1e5); }
  VAR(KF, s) = sqrt(d);
  return KV2(-b - s, -b + s);
}

// Sunlight scattered along r (after wwwtyro's glsl-atmosphere, with fewer, quadratically spaced steps): single
// scattering by Rayleigh and Mie phase, and (ADR 0727, with atmosPhys.x) every higher order from the multiple
// scattering table, σs(h) · Ψms(h, cos sun zenith), as Hillaire 2020; ozone (atmosPhys.y) absorbs along both rays.
FN(KV3, atmosphere, KV3 r, KV3 sun) {
  VAR(KV3, ro) = KV3(0.0, RE + UNI(atmos).w, 0.0);
  VAR(KV2, p) = rsi(ro, r, RA);
  if (p.x > p.y) { return KV3(0.0); }
  VAR(KV2, ground) = rsi(ro, r, RE);
  if (ground.x <= ground.y && ground.x > 0.0) { p.y = min(p.y, ground.x); }
  // Steps grow quadratically: the dense air (and haze) near the viewer gets most of the samples.
  VAR(KF, t0) = max(p.x, 0.0);
  VAR(KF, len) = p.y - t0;
  VAR(KV3, totalRlh) = KV3(0.0);
  VAR(KV3, totalMie) = KV3(0.0);
  VAR(KV3, totalMs) = KV3(0.0);
  VAR(KF, odR) = 0.0;
  VAR(KF, odM) = 0.0;
  VAR(KF, odO) = 0.0;
  VAR(KF, mu) = dot(r, sun);
  VAR(KF, g) = UNI(atmos).z;
  VAR(KF, pRlh) = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  VAR(KF, pMie) = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (mu * mu + 1.0)) / (pow(max(1.0 + g * g - 2.0 * mu * g, 1e-4), 1.5) * (2.0 + g * g));
  VAR(KV3, kR) = K_RLH * UNI(atmos).x;
  VAR(KF, kM) = K_MIE * UNI(atmos).y;
  VAR(KV3, kO) = K_OZO * UNI(atmosPhys).y;
  VAR(KF, n) = UNI(quality).x;
  for (VAR(KI, i) = 0; i < 12; i++) {
    if (KF(i) >= n) { break; }
    VAR(KF, fa) = KF(i) / n;
    VAR(KF, fb) = KF(i + 1) / n;
    VAR(KF, iStart) = t0 + len * fa * fa;
    VAR(KF, iStep) = len * (fb * fb - fa * fa);
    VAR(KV3, iPos) = ro + r * (iStart + iStep * 0.5);
    VAR(KF, iHeight) = length(iPos) - RE;
    VAR(KF, odStepR) = exp(-iHeight / SH_RLH) * iStep;
    VAR(KF, odStepM) = exp(-iHeight / SH_MIE) * iStep;
    VAR(KF, odStepO) = ozone(iHeight) * iStep;
    // Sunlight that passes through the planet doesn't reach this sample.
    VAR(KV2, shade) = rsi(iPos, sun, RE);
    VAR(KF, lit) = select(1.0, 0.0, shade.x <= shade.y && shade.x > 0.0);
    VAR(KF, jStep) = rsi(iPos, sun, RA).y / UNI(quality).y;
    VAR(KF, jTime) = 0.0;
    VAR(KF, jodR) = 0.0;
    VAR(KF, jodM) = 0.0;
    VAR(KF, jodO) = 0.0;
    for (VAR(KI, j) = 0; j < 6; j++) {
      if (KF(j) >= UNI(quality).y) { break; }
      VAR(KV3, jPos) = iPos + sun * (jTime + jStep * 0.5);
      VAR(KF, jHeight) = length(jPos) - RE;
      jodR += exp(-jHeight / SH_RLH) * jStep;
      jodM += exp(-jHeight / SH_MIE) * jStep;
      jodO += ozone(jHeight) * jStep;
      jTime += jStep;
    }
    // The view ray's transmittance to the sample's middle, and the sun's to the sample.
    VAR(KV3, view) = exp(-(kM * 1.1 * (odM + 0.5 * odStepM) + kR * (odR + 0.5 * odStepR) + kO * (odO + 0.5 * odStepO)));
    VAR(KV3, attn) = view * lit * exp(-(kM * 1.1 * jodM + kR * jodR + kO * jodO));
    totalRlh += odStepR * attn;
    totalMie += odStepM * attn;
    VAR(KV2, msUv) = KV2(dot(iPos, sun) / (iHeight + RE) * 0.5 + 0.5, iHeight / (RA - RE));
    totalMs += (kR * odStepR + kM * odStepM) * view * KTEX(msLut, msUv).rgb;
    odR += odStepR;
    odM += odStepM;
    odO += odStepO;
  }
  return UNI(sunTint).w * (pRlh * kR * totalRlh + pMie * kM * totalMie + totalMs * UNI(atmosPhys).x);
}

FN(KF, hash12, KV2 p) {
  VAR(KV3, p3) = fract(p.xyx * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

FN(KV4, hash43, KV3 p) {
  VAR(KV4, p4) = fract(p.xyzx * KV4(0.1031, 0.1030, 0.0973, 0.1099));
  p4 += dot(p4, p4.wzxy + 33.33);
  return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}

FN(KF, noise2, KV2 p) {
  VAR(KV2, i) = floor(p);
  VAR(KV2, f) = fract(p);
  VAR(KV2, u) = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + KV2(1.0, 0.0)), u.x), mix(hash12(i + KV2(0.0, 1.0)), hash12(i + KV2(1.0, 1.0)), u.x), u.y);
}

FN(KF, fbm, KV2 p0) {
  VAR(KV2, p) = p0;
  VAR(KF, v) = 0.0;
  VAR(KF, a) = 0.5;
  for (VAR(KI, i) = 0; i < 5; i++) {
    if (KF(i) >= UNI(quality).z) { break; }
    v += a * noise2(p);
    p = p * 2.03 + KV2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}

// One flat cloud layer over the base colour; none for a volumetric layer (drift.w) while volumetric clouds draw.
FN(KV3, cloudLayer, KV3 base, KV3 dir, KV3 sun, KV4 shape, KV4 drift, KV3 tint, KB marched) {
  if (drift.z < 0.5 || dir.y <= 0.0 || (marched && drift.w > 0.5)) { return base; }
  // z mirrored: the pattern from when north was -Z
  VAR(KV2, uv) = KV2(dir.x, -dir.z) / (dir.y + shape.w) * shape.z + drift.xy;
  VAR(KF, n) = fbm(uv);
  VAR(KF, edge) = 1.0 - shape.x;
  VAR(KF, d) = smoothstep(edge, edge + 0.35 * (1.0 - 0.7 * shape.y) + 0.02, n);
  VAR(KF, alpha) = d * (0.35 + 0.65 * shape.y) * smoothstep(0.0, 0.12, dir.y);
  VAR(KF, thick) = smoothstep(edge, 1.0, n);
  VAR(KF, forward) = pow(max(dot(dir, sun), 0.0), 6.0);
  VAR(KV3, lit) = tint * (UNI(cloudAmb).rgb + UNI(cloudLit).rgb * (1.0 - 0.6 * thick * shape.y) * (0.6 + 0.4 * sun.y)) + UNI(cloudLit).rgb * forward * (1.0 - thick) * 0.6;
  return mix(base, lit, clamp(alpha, 0.0, 1.0));
}

FN(KV3, skyColor, KV3 dir) {
  VAR(KV3, sun) = UNI(sunDir).xyz;
  VAR(KB, baking) = UNI(moonDir).w > 0.5;
  VAR(KV3, col) = KV3(0.0);
  VAR(KF, up) = dir.y;
  if (UNI(sunDir).w < 0.5) {
    VAR(KV3, h) = normalize(KV3(dir.x, max(up, 0.002), dir.z));
    col = atmosphere(h, sun);
    if (up < 0.0) { col = mix(col, UNI(groundCol).rgb + UNI(groundAlb).rgb * atmosphere(KV3(0.0, 1.0, 0.0), sun), smoothstep(0.0, -0.03, up)); }
  } else {
    VAR(KF, t) = pow(clamp(abs(up), 0.0, 1.0), 1.0 / max(UNI(zenithCol).w, 0.1));
    col = select(mix(UNI(horizonCol).rgb, UNI(groundGrad).rgb, t), mix(UNI(horizonCol).rgb, UNI(zenithCol).rgb, t), up >= 0.0);
  }
  col += UNI(nightCol).rgb * smoothstep(-0.05, 0.3, up + 0.05);

  VAR(KF, mu) = dot(dir, sun);
  // Glow around the sun (kept in the bake), then the discs and stars (not baked: lights and noise).
  col += UNI(sunTint).rgb * UNI(sunDisc).z * UNI(sunDisc).y * (0.02 * pow(max(mu, 0.0), 8.0) + 0.25 * pow(max(mu, 0.0), 120.0)) * step(0.0, up + 0.02);
  VAR(KV3, moon) = UNI(moonDir).xyz;
  VAR(KF, mm) = dot(dir, moon);
  col += UNI(moonTint).rgb * UNI(moonDisc).z * UNI(moonDisc).y * 0.05 * pow(max(mm, 0.0), 60.0) * step(0.0, up);
  if (!baking && up > -0.02) {
    VAR(KF, lum) = dot(col, KV3(0.2126, 0.7152, 0.0722));
    VAR(KF, vis) = clamp(1.0 - lum * 8.0, 0.0, 1.0) * smoothstep(-0.02, 0.15, up);
    if (vis > 0.0 && UNI(stars).y > 0.0) {
      VAR(KV3, s) = KM3(UNI(starRot0).xyz, UNI(starRot1).xyz, UNI(starRot2).xyz) * dir;
      VAR(KV3, p) = s * 160.0;
      VAR(KV3, cell) = floor(p);
      VAR(KV4, hs) = hash43(cell);
      if (hs.x > UNI(stars).x) {
        VAR(KV3, c) = cell + 0.15 + 0.7 * hs.yzw;
        VAR(KF, d) = length(p - c);
        VAR(KF, tw) = 1.0 - UNI(stars).z * 0.5 * (1.0 + sin(UNI(stars).w * (2.0 + 6.0 * hs.y) + hs.z * 60.0));
        VAR(KF, b) = hs.w * hs.w;
        col += KV3(0.8 + 0.2 * hs.y, 0.85, 0.8 + 0.2 * hs.z) * smoothstep(0.12, 0.0, d) * UNI(stars).y * (0.3 + 2.0 * b) * tw * vis;
      }
      if (UNI(milky).y > 0.5) {
        VAR(KV2, uv) = KV2(atan2(s.x, -s.z) / (2.0 * PI) + 0.5, acos(clamp(s.y, -1.0, 1.0)) / PI);
        col += pow(KTEX(milkyTex, uv).rgb, KV3(2.2)) * UNI(milky).x * vis;
      }
    }
    if (UNI(sunDisc).z > 0.0 && mu > UNI(sunDisc).x) {
      VAR(KF, r) = sqrt(clamp((1.0 - mu) / max(1.0 - UNI(sunDisc).x, 1e-6), 0.0, 1.0));
      VAR(KF, limb) = 1.0 - 0.6 * (1.0 - sqrt(max(1.0 - r * r, 0.0)));
      col += UNI(sunTint).rgb * UNI(sunDisc).z * 40.0 * limb * smoothstep(1.0, 0.85, r);
    }
    if (UNI(moonDisc).z > 0.0 && mm > UNI(moonDisc).x) {
      // Left-handed axes (ADR 0164): the texture keeps its picture.
      VAR(KV3, tx) = normalize(cross(moon, select(KV3(1.0, 0.0, 0.0), KV3(0.0, 1.0, 0.0), abs(moon.y) < 0.99)));
      VAR(KV3, ty) = cross(tx, moon);
      VAR(KF, rad) = sqrt(max(1.0 - UNI(moonDisc).x * UNI(moonDisc).x, 1e-8));
      VAR(KV2, q) = KV2(dot(dir, tx), dot(dir, ty)) / rad;
      VAR(KF, rr) = dot(q, q);
      if (rr < 1.0) {
        VAR(KV3, n) = q.x * tx + q.y * ty + sqrt(1.0 - rr) * moon;
        VAR(KF, lit) = max(dot(n, sun), 0.0) + UNI(moonTint).w;
        VAR(KV3, albedo) = KV3(1.0);
        if (UNI(moonDisc).w > 0.5) { albedo = pow(KTEX(moonTex, q * KV2(0.5, -0.5) + 0.5).rgb, KV3(2.2)); }
        VAR(KF, a) = smoothstep(1.0, 0.92, rr);
        col = mix(col, col * 0.2 + UNI(moonTint).rgb * albedo * lit * UNI(moonDisc).z * 2.0, a);
      }
    }
  }
  // Volumetric clouds (ADR 0689): the resolved march where it covers this direction (else the layers draw flat), or
  // in the bake a reduced march here. They go over the flat layers.
  VAR(KV4, vol) = KV4(0.0, 0.0, 0.0, 1.0);
  VAR(KB, marched) = false;
  if (UNI(cloudVol).x > 0.5) {
#ifdef MYCO_CLOUD_BAKE
    vol = cloudMarch(dir, 0.5);
    marched = true;
#else
    VAR(KV4, d4) = KV4(dir, 1.0);
    VAR(KV4, clip) = KV4(dot(UNI(cloudVP0), d4), dot(UNI(cloudVP1), d4), dot(UNI(cloudVP2), d4), dot(UNI(cloudVP3), d4));
    if (clip.w > 0.0) {
      VAR(KV2, cuv) = KV2(clip.x / clip.w, clip.y / clip.w) * 0.5 + 0.5;
      if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
        vol = KTEX(cloudTex, min(cuv * UNI(cloudView).xy, UNI(cloudView).zw));
        marched = true;
      }
    }
#endif
  }
  col = cloudLayer(col, dir, sun, UNI(cloudA), UNI(cloudADrift), UNI(cloudACol).rgb, marched);
  col = cloudLayer(col, dir, sun, UNI(cloudB), UNI(cloudBDrift), UNI(cloudBCol).rgb, marched);
  col = col * vol.w + vol.xyz;
  // Horizon blend towards the fog colour, then the World's fog over the whole sky (ADR 0071).
  col *= UNI(skyOut).x;
  VAR(KF, hb) = UNI(fogCol).w * (1.0 - smoothstep(0.0, max(UNI(fogShape).x, 1e-3), max(up, 0.0)));
  // A bake keeps the ground below the horizon unfogged (ADR 0705): it lights surfaces from below, as the ground near
  // them does (Unreal's sky light keeps its lower hemisphere apart too).
  VAR(KF, fogged) = select(1.0, smoothstep(-0.03, 0.0, up), UNI(moonDir).w > 0.5);
  col = mix(col, UNI(fogCol).rgb, clamp(hb, 0.0, 1.0) * fogged);
  // ADR 0729: with height fog, its optical depth to the sky's distance along dir (thin overhead, thick at the horizon).
  // ADR 0779 M1 wave 3: from fogStart on. While volumetric fog runs, its apply pass fogs the sky with the grid's far
  // slice, which holds the height fog up to the grid's end (view depth fogStart.x, at fogStart.x / dot(dir, view z)
  // along dir), and the sky adds only what lies beyond, or the first metres were fogged twice. Godot 4 fogs its sky the
  // same way round: its own fog first, then the volumetric fog's far value over it (sky.glsl:283-295).
  VAR(KF, skyFog) = UNI(fogShape).y;
  if (UNI(fogShape).z > 0.0) {
    VAR(KF, kf) = UNI(fogShape).w * max(dir.y, 0.0);
    VAR(KF, s0) = 0.0;
    if (UNI(fogStart).x > 0.0) { s0 = min(UNI(fogStart).x / max(dot(dir, UNI(fogStart).yzw), 1e-3), ${SKY_FOG_DISTANCE}.0); }
    VAR(KF, tau) = UNI(fogShape).z * select(${SKY_FOG_DISTANCE}.0 - s0, (exp(-kf * s0) - exp(-kf * ${SKY_FOG_DISTANCE}.0)) / max(kf, 1e-9), kf > 1e-6);
    skyFog = skyFog * (1.0 - exp(-tau));
  }
  col = mix(col, UNI(fogCol).rgb, skyFog * fogged);
  return max(col, KV3(0.0));
}
`);
