/**
 * A cookie light's row (ADR 0785 §2.4), renderer-neutral: the five vec4s every reader of a cookie takes (the forward
 * plugin's table, `babylon/cookieLights.ts`; the fog's lights; GI's voxel lighting, `gi/lights.ts`, T23), how a light's
 * pose and atlas rectangle pack into it, and the read's maths in KSL (`COOKIE_LOOKUP`, with `COOKIE_PROJECTIONS`). No
 * Babylon here.
 */
import { COOKIE_PROJECTIONS, type CookieRect } from "./cookies";
import { shaderSource } from "../shaderSource/shaderSource";

/** A cookie light's vec4s in the table (`writeCookieRow`). */
export const COOKIE_ROW_VEC4S = 5;
/** A cookie light's floats in the table. */
export const COOKIE_ROW_FLOATS = COOKIE_ROW_VEC4S * 4;

/** What a row says the light projects (its `r1.w`): 0 none. */
export const COOKIE_KINDS = Object.freeze({ none: 0, spot: 1, point: 2, directional: 3, area: 4 });

/**
 * How a cookie light is placed this frame: what `writeCookieRow` packs. Vectors are world space. An area light's row
 * needs only its rectangle and mips (the forward read takes the light's shape from its own uniforms); its origin is the
 * rectangle's centre.
 */
export interface CookieLightPose {
  readonly kind: "spot" | "point" | "directional" | "area";
  /** The light's position (spot, point). */
  readonly origin: readonly [number, number, number];
  /** Unit axes of the light's node: X (the cookie's u), Y (its v) and Z (where a spot points). */
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  /** Spot: the cone's full angle in degrees (`Light.spotAngle`). */
  readonly spotAngle: number;
  /** Directional: metres per repeat (`Light.cookieSize`) and the shift in metres (`Light.cookieOffset`). */
  readonly size: readonly [number, number];
  readonly offset: readonly [number, number];
}

/**
 * One cookie light's row at `out[at…at + COOKIE_ROW_FLOATS)`:
 * - r0: the rectangle in atlas UV (x, y, width, height), `cookieRectUniform`'s;
 * - r1: the origin (spot, point) or (size x, size y, 0) (directional), and the kind (`COOKIE_KINDS`);
 * - r2: the right axis, and the rectangle's larger side in texels (the read's level);
 * - r3: the up axis, and the last level to read (the rectangle's `mips` − 1);
 * - r4: the forward axis and tan(half the cone) (spot), or (offset x / size x, offset y / size y, 0, 0) (directional:
 *   `cookieOffset` is metres, the projection adds repeats).
 */
export function writeCookieRow(out: Float32Array, at: number, pose: CookieLightPose, rect: CookieRect, atlasSize: number): void {
  out[at] = rect.x / atlasSize;
  out[at + 1] = rect.y / atlasSize;
  out[at + 2] = rect.width / atlasSize;
  out[at + 3] = rect.height / atlasSize;
  const directional = pose.kind === "directional";
  const sx = Math.max(1e-3, Math.abs(pose.size[0])) * (pose.size[0] < 0 ? -1 : 1);
  const sy = Math.max(1e-3, Math.abs(pose.size[1])) * (pose.size[1] < 0 ? -1 : 1);
  out[at + 4] = directional ? sx : pose.origin[0];
  out[at + 5] = directional ? sy : pose.origin[1];
  out[at + 6] = directional ? 0 : pose.origin[2];
  out[at + 7] = COOKIE_KINDS[pose.kind];
  out[at + 8] = pose.right[0];
  out[at + 9] = pose.right[1];
  out[at + 10] = pose.right[2];
  out[at + 11] = Math.max(rect.width, rect.height);
  out[at + 12] = pose.up[0];
  out[at + 13] = pose.up[1];
  out[at + 14] = pose.up[2];
  out[at + 15] = Math.max(0, rect.mips - 1);
  if (directional) {
    out[at + 16] = pose.offset[0] / sx;
    out[at + 17] = pose.offset[1] / sy;
    out[at + 18] = 0;
    out[at + 19] = 0;
  } else {
    out[at + 16] = pose.forward[0];
    out[at + 17] = pose.forward[1];
    out[at + 18] = pose.forward[2];
    out[at + 19] = Math.tan((Math.min(Math.max(pose.spotAngle, 1), 179) * Math.PI) / 360);
  }
}

/**
 * The cookie read's maths (ADR 0785 §2.3), in KSL with `COOKIE_PROJECTIONS`: from a row's five vec4s, the world position
 * and its screen derivatives, the atlas UV, the level to read it at, and whether the point takes the cookie (0 behind a
 * spot or off its cookie). Shared by the forward plugin and the fog's lights.
 *
 * - `KV2 mycoCookieLocalUv(r1, r2, r3, r4, p)`: the cookie UV at `p`, unwrapped (directional) or as the projection gives it.
 * - `KV4 mycoCookieLookup(r0, r1, r2, r3, r4, p, dpx, dpy)`: (atlas u, atlas v, level, inside). The level is the
 *   footprint of the pixel on the cookie in texels (log₂, from finite differences of the UV, or for a point light the
 *   angle the pixel spans, about 0.45 × the side texels a radian on the octahedral square), clamped to the rectangle's
 *   last mip. An area light's row (kind 4) reads its rectangle's last level at the centre, the cookie's mean colour: what
 *   a reader far from the light's own textured fetch (`AREA_COOKIE_LOOKUP`) takes, the fog's and GI's coarse light.
 */
export const COOKIE_LOOKUP = shaderSource(
  COOKIE_PROJECTIONS,
  /* KSL */ `
FN(KV2, mycoCookieLocalUv, KV4 r1, KV4 r2, KV4 r3, KV4 r4, KV3 p) {
  if (r1.w > 2.5) {
    return mycoCookieDirectionalUv(p, KV3(r2.x, r2.y, r2.z), KV3(r3.x, r3.y, r3.z), KV2(r1.x, r1.y), KV2(r4.x, r4.y));
  }
  VAR(KV3, d) = p - KV3(r1.x, r1.y, r1.z);
  VAR(KV3, local) = KV3(dot(d, KV3(r2.x, r2.y, r2.z)), dot(d, KV3(r3.x, r3.y, r3.z)), dot(d, KV3(r4.x, r4.y, r4.z)));
  if (r1.w > 1.5) {
    return mycoCookiePointUv(local);
  }
  return mycoCookieSpotUv(local, r4.w);
}

FN(KV4, mycoCookieLookup, KV4 r0, KV4 r1, KV4 r2, KV4 r3, KV4 r4, KV3 p, KV3 dpx, KV3 dpy) {
  if (r1.w > 3.5) {
    VAR(KV2, mean) = mycoCookieAtlasUv(KV2(0.5), r0);
    return KV4(mean.x, mean.y, r3.w, 1.0);
  }
  VAR(KV2, uv) = mycoCookieLocalUv(r1, r2, r3, r4, p);
  VAR(KF, inside) = 1.0;
  VAR(KF, foot) = 0.0;
  if (r1.w > 1.5 && r1.w < 2.5) {
    VAR(KF, dist) = max(length(p - KV3(r1.x, r1.y, r1.z)), 0.0001);
    foot = max(length(dpx), length(dpy)) / dist * 0.45;
    uv = clamp(uv, KV2(0.0), KV2(0.99999));
  } else {
    VAR(KV2, ux) = mycoCookieLocalUv(r1, r2, r3, r4, p + dpx) - uv;
    VAR(KV2, uy) = mycoCookieLocalUv(r1, r2, r3, r4, p + dpy) - uv;
    foot = max(length(ux), length(uy));
    if (r1.w < 1.5) {
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        inside = 0.0;
      }
      uv = clamp(uv, KV2(0.0), KV2(0.99999));
    }
  }
  VAR(KF, lod) = clamp(log2(max(foot * r2.w, 0.000001)), 0.0, r3.w);
  VAR(KV2, a) = mycoCookieAtlasUv(uv, r0);
  return KV4(a.x, a.y, lod, inside);
}
`,
);

/**
 * A rectangle area light's textured fetch (ADR 0785 §2.4; Heitz and Hill 2016 §6, as Godot's textured area lights do it),
 * in KSL with `COOKIE_PROJECTIONS`: where on the rectangle, and how blurred, the light's cookie is read for one LTC lobe.
 *
 * - `KV3 mycoAreaCookieUv(KM3 minv, KV3 c, KV3 w, KV3 h)`: in the lobe's frame (`minv` applied to the rectangle centred
 *   on `c` with half-edges `w` (the cookie's u) and `h` (its v)), the point of the rectangle's plane nearest the shading
 *   point, as the rectangle's (u, v) (0–1 on it; u = 0 at `c − w`), and the lobe's footprint there, the plane's distance
 *   over the square root of the rectangle's area (a fraction of its side).
 * - `KV3 mycoAreaCookieLookup(toLight, w, h, n, v, t1, specular, r0, r2, r3)`: the same from world vectors (`toLight` the
 *   centre from the shading point, `n` the normal, `v` toward the eye, `t1` LTC1's texel), for the specular lobe
 *   (`specular` > 0.5: Babylon's inverse LTC matrix, built in its frame) or the diffuse one (the clamped cosine, `minv`
 *   the identity): (atlas u, atlas v, level), the level the footprint's width in texels of the rectangle's prefiltered
 *   chain (log₂), clamped to its last level. The uv is clamped to the rectangle: past its edge the lobe sees the edge.
 *
 * Seen from in front of the light (looking along its −Z), u runs to the right (`w`, Babylon's width edge, the node's
 * −X) and v up (`h`, its +Y): the rectangle shows the image as drawn.
 */
export const AREA_COOKIE_LOOKUP = shaderSource(
  COOKIE_LOOKUP,
  /* KSL */ `
FN(KV3, mycoAreaCookieUv, KM3 minv, KV3 c, KV3 w, KV3 h) {
  VAR(KV3, p0) = minv * (c - w - h);
  VAR(KV3, pu) = minv * (w * 2.0);
  VAR(KV3, pv) = minv * (h * 2.0);
  VAR(KV3, nrm) = cross(pu, pv);
  VAR(KF, nn) = max(dot(nrm, nrm), 0.000000000001);
  VAR(KF, planeDist) = dot(p0, nrm);
  VAR(KV3, d) = nrm * (planeDist / nn) - p0;
  VAR(KF, g11) = dot(pu, pu);
  VAR(KF, g12) = dot(pu, pv);
  VAR(KF, g22) = dot(pv, pv);
  VAR(KF, det) = max(g11 * g22 - g12 * g12, 0.000000000001);
  VAR(KF, b1) = dot(d, pu);
  VAR(KF, b2) = dot(d, pv);
  VAR(KF, area) = sqrt(nn);
  return KV3((b1 * g22 - b2 * g12) / det, (b2 * g11 - b1 * g12) / det, abs(planeDist) / area / sqrt(area));
}

FN(KV3, mycoAreaCookieLookup, KV3 toLight, KV3 w, KV3 h, KV3 n, KV3 v, KV4 t1, KF specular, KV4 r0, KV4 r2, KV4 r3) {
  VAR(KM3, minv) = KM3(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
  if (specular > 0.5) {
    minv = KM3(t1.x, 0.0, t1.y, 0.0, 1.0, 0.0, t1.z, 0.0, t1.w);
  }
  VAR(KV3, t) = v - n * dot(v, n);
  if (dot(t, t) < 0.00000001) {
    t = cross(n, KV3(0.0, 1.0, 0.0));
    if (dot(t, t) < 0.00000001) {
      t = cross(n, KV3(1.0, 0.0, 0.0));
    }
  }
  VAR(KV3, e1) = normalize(t);
  VAR(KV3, e2) = cross(n, e1);
  VAR(KV3, c) = KV3(dot(e1, toLight), dot(e2, toLight), dot(n, toLight));
  VAR(KV3, lw) = KV3(dot(e1, w), dot(e2, w), dot(n, w));
  VAR(KV3, lh) = KV3(dot(e1, h), dot(e2, h), dot(n, h));
  VAR(KV3, f) = mycoAreaCookieUv(minv, c, lw, lh);
  VAR(KV2, uv) = clamp(KV2(f.x, f.y), KV2(0.0), KV2(0.99999));
  VAR(KF, lod) = clamp(log2(max(f.z * r2.w, 0.000001)), 0.0, r3.w);
  VAR(KV2, a) = mycoCookieAtlasUv(uv, r0);
  return KV3(a.x, a.y, lod);
}
`,
);
