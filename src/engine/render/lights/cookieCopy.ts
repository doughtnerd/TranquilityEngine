/**
 * Render-texture cookies (ADR 0785 §2.2, ADR 0109): the GPU copy of a render texture into its cookie's slot in the atlas,
 * renderer-neutral. A render texture changes as its camera draws, so it can't go through `cookieTexels.ts`'s upload: each
 * frame the light is used, every level of its slot is drawn from the render texture on the GPU, level by level, over the
 * level's texels wholly inside the slot (`cookieLevelRange`), so a neighbour's texels are never touched.
 *
 * **What a texel holds** is what `cookieLevels` writes for an image: the cookie's `rgb × a` in linear light (the atlas is
 * sRGB, so the draw writes linear and the hardware encodes it), with the border filled by the light type's addressing
 * (spot and area clamp, directional wraps, point folds octahedrally) and a point light's cube drawn octahedral from the
 * render texture laid out as `cubeLayout` reads an image (a panorama, a strip or a cross).
 *
 * **Levels.** Each level is drawn from the render texture itself rather than from the level above (the atlas can't be
 * read while one of its levels is drawn): an N × N box of taps over the texel's footprint (N up to 4), each read at the
 * render texture's level that covers the rest (`lod`; a render texture without mips reads level 0, so a level far below
 * the render texture's size aliases). An area cookie's levels are the same box, not `cookieLevels`' Gaussian (a deviation
 * from §2.2 noted in the ADR's As built).
 *
 * `COOKIE_COPY` is the kernel's KSL (`mycoCookieCopy`), `writeCookieCopy` packs its parameters. No Babylon here.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { cookieLevelRange, cubeLayout, pointCookieSide, type CookieProjection } from "./cookieTexels";
import type { CookieRect } from "./cookies";

/** Floats of one level's parameters (`writeCookieCopy`): eight vec4s. */
export const COOKIE_COPY_FLOATS = 32;

/** The largest box of taps a texel takes on a side. */
const MOST_TAPS = 4;

/** The render texture a cookie is copied from. */
export interface CookieCopySource {
  readonly width: number;
  readonly height: number;
  /** Its texels hold sRGB-encoded colour (an LDR render texture): decoded before averaging. */
  readonly srgb: boolean;
  /** Its first row in memory is the image's top (WebGPU's framebuffer order), as a decoded image's is. */
  readonly topRowFirst: boolean;
}

const range = [0, 0, 0, 0];

/**
 * Level `level`'s parameters for copying `source` into `rect` for a light of `projection`, into `out[offset…+32]`, and
 * the texels to draw (x, y, width, height at that level) into `area`. False when the level has no texel wholly inside
 * the slot (nothing to draw).
 */
export function writeCookieCopy(rect: CookieRect, level: number, projection: CookieProjection, source: CookieCopySource, out: Float32Array, offset: number, area: number[]): boolean {
  if (!cookieLevelRange(rect, level, area)) return false;
  const scale = 2 ** level;
  const layout = projection === "point" ? cubeLayout(source.width, source.height) : null;
  const columns = layout && layout.faces.length ? layout.columns : 0, rows = layout && layout.faces.length ? layout.rows : 0;
  // Render texture texels under one level-0 texel of the rectangle.
  let under: number;
  if (projection !== "point") under = Math.max(source.width / rect.width, source.height / rect.height);
  else if (!columns) under = source.height / Math.max(1, rect.height);
  else under = source.width / columns / Math.max(1, rect.width / 2);
  const footprint = under * scale;
  // A point light's octahedral texel takes 2 × 2 at least, as the upload's does (the map bends across a texel).
  const taps = Math.min(MOST_TAPS, Math.max(projection === "point" ? 2 : 1, Math.ceil(footprint)));
  const lod = Math.max(0, Math.log2(footprint / taps));
  const o = offset;
  out[o] = rect.x;
  out[o + 1] = rect.y;
  out[o + 2] = rect.width;
  out[o + 3] = rect.height;
  out[o + 4] = scale;
  out[o + 5] = projection === "directional" ? 1 : projection === "point" ? 2 : 0;
  out[o + 6] = source.srgb ? 1 : 0;
  out[o + 7] = source.topRowFirst ? 1 : 0;
  out[o + 8] = source.width;
  out[o + 9] = source.height;
  out[o + 10] = columns;
  out[o + 11] = rows;
  let turned = -1;
  for (let f = 0; f < 6; f++) {
    const face = layout?.faces[f];
    out[o + 12 + 2 * f] = face ? face[0] : 0;
    out[o + 13 + 2 * f] = face ? face[1] : 0;
    if (face?.[2]) turned = f;
  }
  out[o + 24] = taps;
  out[o + 25] = lod;
  out[o + 26] = turned;
  out[o + 27] = 0;
  out[o + 28] = area[0]!;
  out[o + 29] = area[1]!;
  out[o + 30] = area[2]!;
  out[o + 31] = area[3]!;
  return true;
}

/** A render texture's cookie rectangle size, before the atlas caps it (as `cookieAtlas` places an image). */
export function cookieCopySize(projection: CookieProjection, width: number, height: number, out: number[]): void {
  const side = projection === "point" ? pointCookieSide(width, height) : 0;
  out[0] = side || width;
  out[1] = side || height;
}

/**
 * The copy's KSL. `mycoCookieCopy(frag, rect, lvl, src, f01, f23, f45, extra)` is the value of the level texel at
 * fragment position `frag` (texel coordinates at that level, centres on .5), the vec4s `writeCookieCopy` packs in order.
 * It reads two textures bound to the same render texture: `cookieSource` clamped, `cookieWrap` repeating across (a
 * panorama's seam).
 */
export const COOKIE_COPY: ShaderSource = shaderSource(/* KSL */ `
TEXTURE2D(cookieSource);
TEXTURE2D(cookieWrap);

FN(KF, mycoCopyLinear, KF c) {
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

FN(KV2, mycoCopyAddress, KV2 q, KV2 size, KF projection) {
  VAR(KV2, i) = floor(q);
  VAR(KV2, f) = q - i;
  if (projection < 0.5) {
    return clamp(i, KV2(0.0), size - KV2(1.0)) + f;
  }
  if (projection < 1.5) {
    return i - floor(i / size) * size + f;
  }
  VAR(KF, x) = i.x;
  VAR(KF, y) = i.y;
  VAR(KF, fx) = f.x;
  VAR(KF, fy) = f.y;
  if (x < 0.0 || x >= size.x) {
    x = select(2.0 * size.x - 1.0 - x, -1.0 - x, x < 0.0);
    y = size.y - 1.0 - y;
    fx = 1.0 - fx;
    fy = 1.0 - fy;
  }
  if (y < 0.0 || y >= size.y) {
    y = select(2.0 * size.y - 1.0 - y, -1.0 - y, y < 0.0);
    x = size.x - 1.0 - x;
    fx = 1.0 - fx;
    fy = 1.0 - fy;
  }
  return KV2(clamp(x, 0.0, size.x - 1.0) + fx, clamp(y, 0.0, size.y - 1.0) + fy);
}

FN(KV3, mycoCopyOctDecode, KV2 uv) {
  VAR(KF, x) = uv.x * 2.0 - 1.0;
  VAR(KF, y) = uv.y * 2.0 - 1.0;
  VAR(KF, z) = 1.0 - abs(x) - abs(y);
  if (z < 0.0) {
    VAR(KF, ox) = x;
    x = (1.0 - abs(y)) * select(-1.0, 1.0, ox >= 0.0);
    y = (1.0 - abs(ox)) * select(-1.0, 1.0, y >= 0.0);
  }
  return normalize(KV3(x, y, z));
}

FN(KV3, mycoCopyCubeFace, KV3 d) {
  VAR(KV3, m) = abs(d);
  VAR(KF, face) = 0.0;
  VAR(KF, sc) = 0.0;
  VAR(KF, tc) = -d.y;
  VAR(KF, major) = m.x;
  if (m.x >= m.y && m.x >= m.z) {
    face = select(1.0, 0.0, d.x >= 0.0);
    sc = select(d.z, -d.z, d.x >= 0.0);
  } else if (m.y >= m.z) {
    face = select(3.0, 2.0, d.y >= 0.0);
    sc = d.x;
    tc = select(-d.z, d.z, d.y >= 0.0);
    major = m.y;
  } else {
    face = select(5.0, 4.0, d.z >= 0.0);
    sc = select(-d.x, d.x, d.z >= 0.0);
    major = m.z;
  }
  VAR(KF, k) = max(major, 0.000000001);
  return KV3(face, (sc / k + 1.0) * 0.5, (tc / k + 1.0) * 0.5);
}

FN(KV4, mycoCopyRead, KV2 at, KV4 lvl, KF lod, KB wrap) {
  VAR(KV2, t) = KV2(at.x, select(1.0 - at.y, at.y, lvl.w > 0.5));
  if (wrap) {
    return KTEXLOD(cookieWrap, t, lod);
  }
  return KTEXLOD(cookieSource, t, lod);
}

FN(KV3, mycoCopyTap, KV2 uv, KV4 lvl, KV4 src, KV4 f01, KV4 f23, KV4 f45, KV4 extra) {
  VAR(KV4, c) = KV4(0.0);
  if (lvl.y < 1.5) {
    c = mycoCopyRead(KV2(uv.x, 1.0 - uv.y), lvl, extra.y, false);
  } else if (src.z < 0.5) {
    VAR(KV3, d) = mycoCopyOctDecode(uv);
    VAR(KF, lon) = atan2(d.x, d.z);
    VAR(KF, lat) = asin(clamp(d.y, -1.0, 1.0));
    c = mycoCopyRead(KV2(0.5 + lon / 6.283185307179586, 0.5 - lat / 3.141592653589793), lvl, extra.y, true);
  } else {
    VAR(KV3, fst) = mycoCopyCubeFace(mycoCopyOctDecode(uv));
    VAR(KV2, cr) = KV2(f01.x, f01.y);
    if (fst.x > 4.5) {
      cr = KV2(f45.z, f45.w);
    } else if (fst.x > 3.5) {
      cr = KV2(f45.x, f45.y);
    } else if (fst.x > 2.5) {
      cr = KV2(f23.z, f23.w);
    } else if (fst.x > 1.5) {
      cr = KV2(f23.x, f23.y);
    } else if (fst.x > 0.5) {
      cr = KV2(f01.z, f01.w);
    }
    VAR(KV2, st) = KV2(fst.y, fst.z);
    if (abs(fst.x - extra.z) < 0.5) {
      st = KV2(1.0) - st;
    }
    VAR(KV2, faceSize) = KV2(src.x / src.z, src.y / src.w);
    st = clamp(st, KV2(0.5) / faceSize, KV2(1.0) - KV2(0.5) / faceSize);
    c = mycoCopyRead((cr + st) / KV2(src.z, src.w), lvl, extra.y, false);
  }
  VAR(KV3, rgb) = KV3(c.x, c.y, c.z);
  if (lvl.z > 0.5) {
    rgb = KV3(mycoCopyLinear(clamp(c.x, 0.0, 1.0)), mycoCopyLinear(clamp(c.y, 0.0, 1.0)), mycoCopyLinear(clamp(c.z, 0.0, 1.0)));
  }
  return max(rgb, KV3(0.0)) * clamp(c.w, 0.0, 1.0);
}

FN(KV3, mycoCookieCopy, KV2 frag, KV4 rect, KV4 lvl, KV4 src, KV4 f01, KV4 f23, KV4 f45, KV4 extra) {
  VAR(KV2, cell) = floor(frag);
  VAR(KV2, size) = KV2(rect.z, rect.w);
  VAR(KI, n) = KI(extra.x);
  VAR(KV3, total) = KV3(0.0);
  for (VAR(KI, b) = 0; b < n; b++) {
    for (VAR(KI, a) = 0; a < n; a++) {
      VAR(KV2, p) = (cell + (KV2(KF(a), KF(b)) + KV2(0.5)) / extra.x) * lvl.x;
      VAR(KV2, q) = mycoCopyAddress(p - KV2(rect.x, rect.y), size, lvl.y);
      total = total + mycoCopyTap(q / size, lvl, src, f01, f23, f45, extra);
    }
  }
  return min(total / (extra.x * extra.x), KV3(1.0));
}
`);
