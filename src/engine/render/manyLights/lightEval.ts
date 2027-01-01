/**
 * One local light at one surface point (ADR 0783 §1, §5), as Babylon's PBR material lights it, in KSL: the shade pass
 * (T15) and the sampling pass's importance (T13) compile it to WGSL, and its JavaScript twin is tested against Babylon's
 * formulas (`lightEval.test.ts`), so a light looks the same with the setting on and off. Pure functions of their
 * arguments; no bindings. Internal.
 *
 * Babylon 9.32's PBR, as the engine configures it (`babylon/enginePbr.ts`: glTF falloff; Babylon's defaults otherwise):
 * - **Distance** (`computeDistanceLightFalloff_GLTF`, `pbrDirectLightingFalloffFunctions`): `1 / max(d², ε) ×
 *   saturate(1 − (d² / range²)²)²`.
 * - **Cone** (`computeDirectionalLightFalloff_GLTF`): `saturate(dot(−direction, L) × scale + offset)²`, with the spot's
 *   `lightAngleScale` and `lightAngleOffset` (`spotLight.pure.js:331-332`). An **IES** profile replaces the cone
 *   (`computeDirectionalLightFalloff_IES`): its row sampled bilinearly at `acos(dot(−direction, L)) / π`, clamped at the
 *   ends, as Babylon's 180-texel profile texture (`babylon/iesTextures.ts`).
 * - **Lighting** (`computePointAndSpotPreLightingInfo`, `computeDiffuseLighting`, `computeSpecularLighting`):
 *   `NdotL = clamp(N·L, ε, 1)`, `NdotV = |N·V| + ε`, `NdotH = clamp(N·H, ε, 1)`, `VdotH = saturate(V·H)`; diffuse
 *   `1/π × attenuation × NdotL` (Babylon's default diffuse is EON at a base diffuse roughness of 0, which is Lambert to
 *   1e-14); specular `F × D × Vis × attenuation × NdotL` with Trowbridge-Reitz `D`, height-correlated Smith `Vis`
 *   (`BRDF_V_HEIGHT_CORRELATED`, Babylon's default), `α = roughness² + 0.0005` and Schlick's `F`. A light's radius
 *   doesn't widen the roughness: Babylon's `adjustRoughnessFromLightProperties` reads its `radius`, which the engine
 *   leaves at Babylon's 1e-5.
 * - **Area lights** (`computeAreaPreLightingInfo`, 0688, ADR 0785 §3): the shape's LTC integral in the shading frame
 *   (`lights/areaShapes.ts`'s `mycoAreaShapeLight`): diffuse is the identity's form factor × colour; specular the
 *   forward path's `computeAreaSpecularLighting` as the engine corrects it (ADR 0811 §2), `c × (F0·fresnel.x + (F90 −
 *   F0)·fresnel.y) × form factor` with `c` the light's colour (its specular colour, which the rig sets equal) and
 *   `fresnel` the LTC2 table's magnitude and bias.
 *
 * `mlPunctualTerms` returns the per-colour-channel factors (the colour multiplies them; `F` is per channel), so the shade
 * pass keeps diffuse and specular apart and demodulated (§1): `diffuse = colour × x`, `specular = colour × F(VdotH) × y`.
 *
 * **An area light's sample** (ADR 0783 §3, T23; the talk's p. 28–29): the shape is split into 4 cells (a rectangle's and
 * a disc's quadrants, a tube's lengthwise quarters: `lights/areaShapes.ts`'s `sampleCell`), and a sample picks one by the
 * 2 × 2 visibility bitmask its tile's visible list kept for the light (`mlAreaCellPick`: a cell seen lit weighs 1, one
 * not seen `AREA_HIDDEN_SHARE`, all equal without a mask), then a point uniformly in it (`mlAreaCellUv` into the shape's
 * square, `mlAreaPoint`, the KSL twin of `samplePoint`). The sample's weight is multiplied by `¼ / p(cell)`, so the
 * visible share the samples estimate is the shape's (by area) whatever the steering, and the shade pass multiplies it
 * by the shape's analytic LTC integral: shadowing apart from shading, as the talk's p. 32 (Heitz et al. 2018).
 */
import { AREA_SHAPE_FUNCTIONS } from "../lights/areaShapes";
import { AREA_COOKIE_LOOKUP } from "../lights/cookieRows";
import { COOKIE_BORDER } from "../lights/cookies";
import { shaderSource } from "../shaderSource/shaderSource";
import { COOKIE_PACKED } from "./layout";

/** Babylon's `Epsilon` (`helperFunctions`) and `MINIMUMVARIANCE` (`pbrHelperFunctions`). */
export const BABYLON_EPSILON = 0.0000001;
export const BABYLON_MINIMUM_VARIANCE = 0.0005;
/**
 * How likely an area light's cell is to be picked, against 1 for a cell its visible list saw lit, where it saw none lit
 * (`mlAreaCellPick`). Above 0 so every cell keeps a chance and the estimate stays unbiased.
 */
const AREA_HIDDEN_SHARE = 0.25;

export const LIGHT_EVAL = shaderSource(
  AREA_SHAPE_FUNCTIONS,
  /* KSL */ `
CONST(KF, ML_PI) = 3.14159265358979;
CONST(KF, ML_EPSILON) = ${BABYLON_EPSILON.toExponential()};
CONST(KF, ML_MINIMUM_VARIANCE) = ${BABYLON_MINIMUM_VARIANCE};
CONST(KF, ML_AREA_HIDDEN_SHARE) = ${AREA_HIDDEN_SHARE};

FN(KF, mlRangeWindow, KF distanceSquared, KF inverseSquaredRange) {
  VAR(KF, factor) = distanceSquared * inverseSquaredRange;
  VAR(KF, attenuation) = clamp(1.0 - factor * factor, 0.0, 1.0);
  return attenuation * attenuation;
}

FN(KF, mlDistanceFalloff, KF distanceSquared, KF inverseSquaredRange) {
  return mlRangeWindow(distanceSquared, inverseSquaredRange) / max(distanceSquared, ML_EPSILON);
}

FN(KF, mlConeFalloff, KV3 direction, KV3 toLight, KF scale, KF offset) {
  VAR(KF, f) = clamp(dot(direction * -1.0, toLight) * scale + offset, 0.0, 1.0);
  return f * f;
}

FN(KV2, mlIesTexels, KV3 direction, KV3 toLight, KF samples) {
  VAR(KF, c) = clamp(dot(direction * -1.0, toLight), -1.0, 1.0);
  VAR(KF, x) = clamp(acos(c) / ML_PI * samples - 0.5, 0.0, samples - 1.0);
  VAR(KF, first) = floor(x);
  return KV2(first, x - first);
}

FN(KF, mlIesLerp, KF a, KF b, KF t) {
  return a + (b - a) * t;
}

FN(KF, mlGgxDistribution, KF NdotH, KF alphaG) {
  VAR(KF, a2) = alphaG * alphaG;
  VAR(KF, d) = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / (ML_PI * d * d);
}

FN(KF, mlGgxVisibility, KF NdotL, KF NdotV, KF alphaG) {
  VAR(KF, a2) = alphaG * alphaG;
  VAR(KF, gv) = NdotL * sqrt(NdotV * (NdotV - a2 * NdotV) + a2);
  VAR(KF, gl) = NdotV * sqrt(NdotL * (NdotL - a2 * NdotL) + a2);
  return 0.5 / (gv + gl);
}

FN(KF, mlFresnel, KF VdotH, KF f0, KF f90) {
  VAR(KF, m) = 1.0 - VdotH;
  VAR(KF, m2) = m * m;
  return f0 + (f90 - f0) * m2 * m2 * m;
}

FN(KV4, mlPunctualTerms, KV3 surface, KV3 N, KV3 V, KF roughness, KV3 lightPosition, KF inverseSquaredRange, KV3 direction, KF coneScale, KF coneOffset, KF ies) {
  VAR(KV3, offset) = lightPosition - surface;
  VAR(KF, distanceSquared) = dot(offset, offset);
  VAR(KV3, L) = normalize(offset);
  VAR(KV3, H) = normalize(V + L);
  VAR(KF, attenuation) = mlDistanceFalloff(distanceSquared, inverseSquaredRange);
  if (ies >= 0.0) {
    attenuation = attenuation * ies;
  } else {
    attenuation = attenuation * mlConeFalloff(direction, L, coneScale, coneOffset);
  }
  VAR(KF, NdotL) = clamp(dot(N, L), ML_EPSILON, 1.0);
  VAR(KF, NdotV) = abs(dot(N, V)) + ML_EPSILON;
  VAR(KF, NdotH) = clamp(dot(N, H), ML_EPSILON, 1.0);
  VAR(KF, VdotH) = clamp(dot(V, H), 0.0, 1.0);
  VAR(KF, alphaG) = roughness * roughness + ML_MINIMUM_VARIANCE;
  VAR(KF, diffuse) = attenuation * NdotL / ML_PI;
  VAR(KF, specular) = mlGgxDistribution(NdotH, alphaG) * mlGgxVisibility(NdotL, NdotV, alphaG) * attenuation * NdotL;
  return KV4(diffuse, specular, VdotH, attenuation);
}

FN(KV3, mlToShadingFrame, KV3 p, KV3 N, KV3 V) {
  VAR(KV3, t1) = V - N * dot(V, N);
  VAR(KF, len) = length(t1);
  if (len < 1e-6) {
    VAR(KV3, other) = KV3(1.0, 0.0, 0.0);
    if (abs(N.x) > 0.9) {
      other = KV3(0.0, 1.0, 0.0);
    }
    t1 = normalize(other - N * dot(other, N));
  } else {
    t1 = t1 / len;
  }
  VAR(KV3, t2) = cross(N, t1);
  return KV3(dot(t1, p), dot(t2, p), dot(N, p));
}

FN(KV2, mlAreaTerms, KF shape, KM3 minv, KV3 surface, KV3 N, KV3 V, KV3 center, KV3 halfX, KV3 halfY) {
  VAR(KV3, c) = mlToShadingFrame(center - surface, N, V);
  VAR(KV3, hx) = mlToShadingFrame(halfX, N, V);
  VAR(KV3, hy) = mlToShadingFrame(halfY, N, V);
  return mycoAreaShapeLight(shape, minv, c, hx, hy);
}

FN(KF, mlAreaSpecularChannel, KF lightColor, KF f0, KF f90, KV2 fresnel, KF formFactor) {
  return lightColor * (f0 * fresnel.x + (f90 - f0) * fresnel.y) * formFactor;
}

FN(KF, mlLuminance, KV3 c) {
  return dot(c, KV3(0.2126, 0.7152, 0.0722));
}

FN(KV2, mlAreaCellPick, KU mask, KF u) {
  VAR(KF, w0) = 1.0;
  VAR(KF, w1) = 1.0;
  VAR(KF, w2) = 1.0;
  VAR(KF, w3) = 1.0;
  if (mask != 0u) {
    w0 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 1u) != 0u);
    w1 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 2u) != 0u);
    w2 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 4u) != 0u);
    w3 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 8u) != 0u);
  }
  VAR(KF, total) = w0 + w1 + w2 + w3;
  VAR(KF, x) = u * total;
  if (x < w0) {
    return KV2(0.0, w0 / total);
  }
  if (x < w0 + w1) {
    return KV2(1.0, w1 / total);
  }
  if (x < w0 + w1 + w2) {
    return KV2(2.0, w2 / total);
  }
  return KV2(3.0, w3 / total);
}

FN(KV2, mlAreaCellUv, KF shape, KF cell, KF u1, KF u2) {
  if (shape > 1.5) {
    return KV2((cell + u1) * 0.25, u2);
  }
  VAR(KU, c) = KU(cell);
  return KV2((KF(c % 2u) + u1) * 0.5, (KF(c / 2u) + u2) * 0.5);
}

FN(KV3, mlAreaPoint, KF shape, KV3 center, KV3 halfX, KV3 halfY, KV2 uv) {
  VAR(KF, hw) = length(halfX);
  VAR(KF, hh) = length(halfY);
  VAR(KV3, x) = halfX * (1.0 / max(hw, 1e-9));
  VAR(KV3, y) = halfY * (1.0 / max(hh, 1e-9));
  VAR(KV3, z) = cross(x, y);
  VAR(KF, a) = (2.0 * uv.x - 1.0) * hw;
  VAR(KF, b) = (2.0 * uv.y - 1.0) * hh;
  VAR(KF, along) = 0.0;
  if (shape > 1.5) {
    VAR(KF, r) = hh;
    VAR(KF, cap) = r * 0.5;
    VAR(KF, s) = uv.x * (2.0 * cap + 2.0 * hw);
    VAR(KF, angle) = 2.0 * ML_PI * uv.y;
    VAR(KF, ca) = cos(angle);
    VAR(KF, sa) = sin(angle);
    if (s < cap || s >= cap + 2.0 * hw) {
      VAR(KF, rr) = r * sqrt(min(s / max(cap, 1e-9), 1.0));
      a = -hw;
      if (s >= cap) {
        rr = r * sqrt(clamp((s - cap - 2.0 * hw) / max(cap, 1e-9), 0.0, 1.0));
        a = hw;
      }
      b = rr * ca;
      along = rr * sa;
    } else {
      a = s - cap - hw;
      b = r * ca;
      along = r * sa;
    }
  } else {
    if (shape > 0.5) {
      VAR(KF, sx) = 2.0 * uv.x - 1.0;
      VAR(KF, sy) = 2.0 * uv.y - 1.0;
      VAR(KF, rr) = 0.0;
      VAR(KF, phi) = 0.0;
      if (abs(sx) > abs(sy)) {
        rr = sx;
        phi = ML_PI * 0.25 * (sy / sx);
      } else {
        if (abs(sy) > 0.0) {
          rr = sy;
          phi = ML_PI * 0.5 - ML_PI * 0.25 * (sx / sy);
        }
      }
      a = rr * cos(phi) * hw;
      b = rr * sin(phi) * hh;
    }
  }
  return center + x * a + y * b + z * along;
}
`,
);

/**
 * A light's cookie in the many-lights kernels (ADR 0785 §2.4, T20, T22), in KSL over the forward path's own read
 * (`lights/cookieRows.ts`' `COOKIE_LOOKUP` and `AREA_COOKIE_LOOKUP`), so a cookie lands on the same texel whichever path
 * lights the pixel. The light table holds the rectangle packed in one word (`layout.ts`' `COOKIE_PACKED`) and the rest
 * of the forward row comes from the light's own fields: the origin is its position, a spot's or point light's u and v
 * axes ride in its half-axes and its +Z is its direction, a spot's cone half-angle is its glTF cone's outer edge.
 *
 * - `mlCookieRect(packed, atlasSize)`: the rectangle in atlas UV (the forward row's `r0`); the atlas need not be square.
 * - `mlCookieWhole(l, packed, atlasSize)`: a lookup's place kept to the texels its rectangle (with its border) fills whole
 *   at the coarser of the two levels the read mixes: a texel past them is a neighbour's too, and a cookie far away got
 *   dark or foreign edges from it.
 * - `mlCookieLevels(packed)`: (the rectangle's larger side in texels, its last level), `r2.w` and `r3.w`: the last level
 *   is where its shorter side is 4 texels (`cookieMipCount`), the "4 × 4 mip" sampling weighs by.
 * - `mlSpotTanHalf(coneScale, coneOffset)`: tan of the cone's half-angle, from the table's glTF cone (`r4.w`).
 * - `mlCookieLookupAt(...)`: `mycoCookieLookup` for a spot (kind 1) or point light (2), in any space the arguments
 *   share (the kernels' view space): (atlas u, atlas v, level, inside).
 * - `mlCookieCoarse(l, packed)`: a lookup moved to the rectangle's last level, its mean over a few texels around the
 *   direction: what sampling's importance reads, so the dark parts of a cookie draw few samples.
 * - `mlAreaCookieAt(...)`: a rectangle area light's textured fetch for one LTC lobe (`mycoAreaCookieLookup`), its
 *   rectangle's width edge `w` (Babylon's, the table's −`AXIS_X`) and height edge `h` (`AXIS_Y`).
 * - `mlSurfaceStep(p, N, ray)`: where the neighbouring pixel's ray (`mlViewRay`, z = 1, from the eye at the origin)
 *   meets the surface's tangent plane at `p`, less `p`: the position's screen derivative a fragment shader's `dpdx`
 *   gives, for a compute kernel's cookie footprint. Clamped to 1/8–8 times the step at `p`'s depth, so a surface seen
 *   edge-on doesn't read the last level everywhere.
 */
export const LIGHT_COOKIES = shaderSource(
  AREA_COOKIE_LOOKUP,
  /* KSL */ `
FN(KV4, mlCookieRect, KU word, KV2 atlasSize) {
  VAR(KF, x) = KF(word & ${COOKIE_PACKED.X_MASK}u);
  VAR(KF, y) = KF((word >> ${COOKIE_PACKED.Y_SHIFT}u) & ${COOKIE_PACKED.X_MASK}u);
  VAR(KF, w) = exp2(KF(((word >> ${COOKIE_PACKED.WIDTH_SHIFT}u) & ${COOKIE_PACKED.SIDE_MASK}u) + ${COOKIE_PACKED.MIN_LOG2}u));
  VAR(KF, h) = exp2(KF(((word >> ${COOKIE_PACKED.HEIGHT_SHIFT}u) & ${COOKIE_PACKED.SIDE_MASK}u) + ${COOKIE_PACKED.MIN_LOG2}u));
  return KV4(x / atlasSize.x, y / atlasSize.y, w / atlasSize.x, h / atlasSize.y);
}

FN(KV2, mlCookieLevels, KU word) {
  VAR(KU, lw) = (word >> ${COOKIE_PACKED.WIDTH_SHIFT}u) & ${COOKIE_PACKED.SIDE_MASK}u;
  VAR(KU, lh) = (word >> ${COOKIE_PACKED.HEIGHT_SHIFT}u) & ${COOKIE_PACKED.SIDE_MASK}u;
  return KV2(exp2(KF(max(lw, lh) + ${COOKIE_PACKED.MIN_LOG2}u)), KF(min(lw, lh)));
}

FN(KV2, mlCookieWhole, KV4 l, KU word, KV2 atlasSize) {
  VAR(KV4, rect) = mlCookieRect(word, atlasSize);
  VAR(KV2, corner) = KV2(rect.x, rect.y) * atlasSize;
  VAR(KV2, past) = corner + KV2(rect.z, rect.w) * atlasSize;
  VAR(KF, texel) = exp2(ceil(l.z));
  VAR(KV2, first) = (ceil((corner - KV2(${COOKIE_BORDER}.0)) / texel) + KV2(0.5)) * texel;
  VAR(KV2, last) = (floor((past + KV2(${COOKIE_BORDER}.0)) / texel) - KV2(0.5)) * texel;
  return clamp(KV2(l.x, l.y) * atlasSize, first, last) / atlasSize;
}

FN(KF, mlSpotTanHalf, KF coneScale, KF coneOffset) {
  VAR(KF, c) = clamp(0.0 - coneOffset / max(coneScale, 0.000001), 0.0001, 1.0);
  return sqrt(max(1.0 - c * c, 0.0)) / c;
}

FN(KV4, mlCookieLookupAt, KU word, KV2 atlasSize, KF kind, KV3 origin, KV3 right, KV3 up, KV3 forward, KF tanHalf, KV3 p, KV3 dpx, KV3 dpy) {
  VAR(KV2, lv) = mlCookieLevels(word);
  VAR(KV4, r1) = KV4(origin.x, origin.y, origin.z, kind);
  VAR(KV4, r2) = KV4(right.x, right.y, right.z, lv.x);
  VAR(KV4, r3) = KV4(up.x, up.y, up.z, lv.y);
  VAR(KV4, r4) = KV4(forward.x, forward.y, forward.z, tanHalf);
  return mycoCookieLookup(mlCookieRect(word, atlasSize), r1, r2, r3, r4, p, dpx, dpy);
}

FN(KV4, mlCookieCoarse, KV4 l, KU word) {
  return KV4(l.x, l.y, mlCookieLevels(word).y, l.w);
}

FN(KV3, mlAreaCookieAt, KU word, KV2 atlasSize, KV3 toLight, KV3 w, KV3 h, KV3 n, KV3 v, KV4 t1, KF specular) {
  VAR(KV2, lv) = mlCookieLevels(word);
  VAR(KV4, r2) = KV4(0.0, 0.0, 0.0, lv.x);
  VAR(KV4, r3) = KV4(0.0, 0.0, 0.0, lv.y);
  return mycoAreaCookieLookup(toLight, w, h, n, v, t1, specular, mlCookieRect(word, atlasSize), r2, r3);
}

FN(KV3, mlSurfaceStep, KV3 p, KV3 N, KV3 ray) {
  VAR(KF, ahead) = p.z / max(ray.z, 0.000001);
  VAR(KF, d) = dot(N, ray);
  VAR(KF, t) = ahead;
  if (abs(d) > 0.000001) {
    t = dot(N, p) / d;
  }
  t = clamp(t, ahead * 0.125, ahead * 8.0);
  return ray * t - p;
}
`,
);
