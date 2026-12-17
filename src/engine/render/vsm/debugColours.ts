/**
 * The colours of the virtual shadow maps' debug views (ADR 0782, wave 3 T18), as KSL so a test runs the very maths the
 * view's fragment shader compiles (`babylon/virtualShadowDebugView.ts` draws them). Renderer-neutral. Internal: not
 * public API.
 *
 * - `vsmDebugColour(mode, s)`: the overlay for a mask texel `s` (`project.ts`: r the sun, g the share of SMRT rays that
 *   ran, b the level read from 1, a the page's cache state and hash, `rules.ts`'s `vsmDebugCode`), in every mode but
 *   the pools. A hue per level (`LEVEL`) and per page hash (`PAGE`); the cache state (`CACHE`) green when kept from an
 *   earlier frame, red when drawn this frame, yellow for a composite page (movers, made every frame); the rays (`RAYS`)
 *   blue (none: hard filter, or skipped as lit) to orange (every ray). Shaded by the sun so the shadows still show;
 *   transparent where the pixel read no page.
 * - `vsmDebugPoolTexel(uv, size, pools)`: the pool texel under point `uv` (0…1 from the top left) of a rectangle `size`
 *   pixels big, with the static and composite pools (`pools`: their widths and heights) side by side at the one scale
 *   that fits both: (x, y, pool), pool 1 static, 2 composite, 0 none.
 * - `vsmDebugPoolColour(depth, pool)`: a pool texel's depth as grey, near bright and cleared (1) black; composite blue.
 *
 * References: Unreal Engine's VSM documentation (the Virtual Shadow Map visualisation modes).
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { VSM_CACHE } from "./rules";

/** The debug shader's modes, one per draw mode. */
export const VSM_DEBUG_MODE = { LEVEL: 0, PAGE: 1, CACHE: 2, POOL: 3, RAYS: 4 } as const;

export const VSM_DEBUG_COLOURS = shaderSource(/* KSL */ `
FN(KV3, vsmDebugHue, KF h) {
  VAR(KF, r) = clamp(abs(fract(h) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  VAR(KF, g) = clamp(2.0 - abs(fract(h) * 6.0 - 2.0), 0.0, 1.0);
  VAR(KF, b) = clamp(2.0 - abs(fract(h) * 6.0 - 4.0), 0.0, 1.0);
  return KV3(r, g, b);
}
FN(KV4, vsmDebugColour, KU mode, KV4 s) {
  VAR(KF, level) = floor(s.z * 255.0 + 0.5);
  VAR(KF, code) = floor(s.w * 255.0 + 0.5);
  if (level < 0.5) {
    return KV4(0.0, 0.0, 0.0, 0.0);
  }
  VAR(KF, shade) = 0.55 + 0.45 * s.x;
  if (mode == ${VSM_DEBUG_MODE.LEVEL}u) {
    VAR(KV3, c) = vsmDebugHue((level - 1.0) * 0.13) * shade;
    return KV4(c.x, c.y, c.z, 0.7);
  }
  if (mode == ${VSM_DEBUG_MODE.PAGE}u) {
    VAR(KV3, p) = vsmDebugHue(floor(code / 4.0) / 64.0) * shade;
    return KV4(p.x, p.y, p.z, 0.7);
  }
  if (mode == ${VSM_DEBUG_MODE.CACHE}u) {
    VAR(KF, state) = code - 4.0 * floor(code / 4.0);
    if (state > ${VSM_CACHE.DRAWN}.0 - 0.5) {
      return KV4(0.9 * shade, 0.15 * shade, 0.1 * shade, 0.7);
    }
    if (state > ${VSM_CACHE.COMPOSITE}.0 - 0.5) {
      return KV4(0.95 * shade, 0.8 * shade, 0.1 * shade, 0.7);
    }
    return KV4(0.2 * shade, 0.8 * shade, 0.25 * shade, 0.7);
  }
  if (mode == ${VSM_DEBUG_MODE.RAYS}u) {
    VAR(KF, t) = clamp(s.y, 0.0, 1.0);
    return KV4(mix(0.1, 1.0, t) * shade, mix(0.2, 0.5, t) * shade, mix(0.9, 0.0, t) * shade, 0.7);
  }
  return KV4(0.0, 0.0, 0.0, 0.0);
}
FN(KV3, vsmDebugPoolTexel, KV2 uv, KV2 size, KV4 pools) {
  VAR(KF, scale) = max(max((pools.x + pools.z) / max(size.x, 1.0), max(pools.y, pools.w) / max(size.y, 1.0)), 1e-6);
  VAR(KF, x) = uv.x * size.x * scale;
  VAR(KF, y) = uv.y * size.y * scale;
  if (x < pools.x && y < pools.y) {
    return KV3(x, y, 1.0);
  }
  if (x >= pools.x && x - pools.x < pools.z && y < pools.w) {
    return KV3(x - pools.x, y, 2.0);
  }
  return KV3(0.0, 0.0, 0.0);
}
FN(KV4, vsmDebugPoolColour, KF depth, KF pool) {
  VAR(KF, g) = clamp(1.0 - depth, 0.0, 1.0);
  if (pool > 1.5) {
    return KV4(0.8 * g, 0.9 * g, g, 1.0);
  }
  return KV4(g, g, g, 1.0);
}
`);
