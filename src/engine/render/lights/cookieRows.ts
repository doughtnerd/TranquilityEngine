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
export const COOKIE_KINDS = Object.freeze({ none: 0, spot: 1, point: 2, directional: 3 });

/** How a cookie light is placed this frame: what `writeCookieRow` packs. Vectors are world space. */
export interface CookieLightPose {
  readonly kind: "spot" | "point" | "directional";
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
 *   last mip.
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
