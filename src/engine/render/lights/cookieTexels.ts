/**
 * A cookie's texels in the atlas (ADR 0785 §2.2), renderer-neutral: from a decoded image to every mip level of its slot,
 * ready for the GPU side (`babylon/cookieAtlas.ts`) to write into the atlas texture level by level. No Babylon here.
 *
 * **What a texel holds.** The cookie's value, `rgb × a` (§2.3), in linear light, encoded sRGB, with alpha 1. Baking the
 * product in keeps the mips exact (the mean of products, not the product of means), and `mycoCookieValue` reads the same
 * value back (`rgb × 1`).
 *
 * **Level 0.** The image resampled to the rectangle's size (a box over each texel's footprint when it shrinks, bilinear
 * when it grows), rows bottom to top (`v` up, the image's top row at `v` = 1), and its `COOKIE_BORDER`-texel border filled
 * by the light type's addressing:
 * - spot: clamp to the edge;
 * - directional: wrap (it tiles, §2.3);
 * - point: the octahedral fold (across an edge the map continues mirrored, `(w + k, j) ↔ (w − 1 − k, h − 1 − j)`), and
 *   the image is a cube, drawn into the octahedral square (§2.2). The `cookie` field takes 2D textures, so the cube comes
 *   laid out in one image, told apart by its aspect ratio as Unity's cubemap importer does (Mapping: Auto): 6 : 1 and
 *   1 : 6 are six faces in a row or a column (+X, −X, +Y, −Y, +Z, −Z), 4 : 3 a horizontal cross (−X, +Z, +X, −Z across
 *   the middle, +Y above +Z, −Y below), 3 : 4 a vertical cross (−Z below −Y, turned half a turn); any other is an
 *   equirectangular panorama (longitude about +Y from +Z, latitude up). A face is read as seen from inside the cube, +Y
 *   up (the usual cube-map face orientation), bilinear within the face.
 * - area: clamp to the edge, as a spot; the rectangle emits the image as drawn, seen from in front.
 *
 * **Mips.** The atlas's own mip grid: level k's texel i covers level-0 texels `[i·2ᵏ, (i+1)·2ᵏ)`, whatever the slot's
 * alignment, and is the mean of the four level k−1 texels under it (in linear light). Only texels wholly inside the
 * cookie's slot are written, so a neighbour's texels are never touched; down to the rectangle's last mip
 * (`CookieRect.mips`, where its shorter side is `COOKIE_MIN_MIP_SIZE`). An area cookie's levels are prefiltered instead
 * (§2.2): each is a Gaussian of the one before (the separable binomial [1 3 3 1] / 8 over the 4 × 4 texels around the
 * 2 × 2 under it, clamped to the slot), so a level is the image blurred by about its texel's size, the filtered fetch
 * textured LTC needs (Heitz and Hill 2016 §6).
 *
 * References: HDRP's cookie atlas (HDRP Asset: Cookies, 2D Atlas Size, Last Valid Mip); Cigolle et al. 2014 (octahedral
 * maps, their edge fold); Heitz and Hill 2016, "Real-Time Area Lighting: a Journey from Research to Production", §6
 * (prefiltered textures for textured LTC).
 */
import { linearToSrgb, srgbToLinear } from "../../core/colorSpace";
import { COOKIE_BORDER, pointCookieDirection, type CookieRect } from "./cookies";

/** A decoded cookie image: RGBA8, sRGB colour, straight alpha, rows top to bottom (as a canvas reads it back). */
export interface CookieImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** How a cookie is projected, which sets its border's addressing (see the module). */
export type CookieProjection = "spot" | "directional" | "point" | "area";

/** One mip level's texels to write: atlas texel coordinates at that level, RGBA8 sRGB, rows bottom to top. */
export interface CookieLevel {
  readonly level: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** sRGB byte to linear, once. */
const TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) TO_LINEAR[i] = srgbToLinear(i / 255);

const toByte = (linear: number): number => Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, linear))))) * 255);

/** The image's linear premultiplied value at texel (x, y) (top-down rows), clamped to the image. */
function texel(img: CookieImage, x: number, y: number, out: number[]): void {
  const xi = x < 0 ? 0 : x >= img.width ? img.width - 1 : x;
  const yi = y < 0 ? 0 : y >= img.height ? img.height - 1 : y;
  const o = (yi * img.width + xi) * 4;
  const a = img.data[o + 3]! / 255;
  out[0] = TO_LINEAR[img.data[o]!]! * a;
  out[1] = TO_LINEAR[img.data[o + 1]!]! * a;
  out[2] = TO_LINEAR[img.data[o + 2]!]! * a;
}

/** One image texel inside `bilinear` (its own: callers pass `tap` as `out`). */
const corner = [0, 0, 0];
const tap = [0, 0, 0];

/** Bilinear read at image coordinates (px, py) in texels, rows top-down; `wrapX` wraps horizontally (a panorama's seam). */
function bilinear(img: CookieImage, px: number, py: number, wrapX: boolean, out: number[]): void {
  const fx = px - 0.5, fy = py - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  out[0] = out[1] = out[2] = 0;
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 2; i++) {
      let x = x0 + i;
      if (wrapX) x = ((x % img.width) + img.width) % img.width;
      texel(img, x, y0 + j, corner);
      const w = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
      out[0] += corner[0]! * w;
      out[1] += corner[1]! * w;
      out[2] += corner[2]! * w;
    }
  }
}

const acc = [0, 0, 0];
const dir = [0, 0, 0];

/** How a point cookie's image holds its cube (see the module): a panorama, or faces of this many columns and rows. */
export interface CubeLayout {
  readonly columns: number;
  readonly rows: number;
  /** Each face's (column, row, turned half a turn), in the order +X, −X, +Y, −Y, +Z, −Z; empty for a panorama. */
  readonly faces: readonly (readonly [number, number, boolean])[];
}

const PANORAMA: CubeLayout = { columns: 1, rows: 1, faces: [] };
const STRIP_H: CubeLayout = { columns: 6, rows: 1, faces: [0, 1, 2, 3, 4, 5].map((i) => [i, 0, false] as const) };
const STRIP_V: CubeLayout = { columns: 1, rows: 6, faces: [0, 1, 2, 3, 4, 5].map((i) => [0, i, false] as const) };
const CROSS_H: CubeLayout = { columns: 4, rows: 3, faces: [[2, 1, false], [0, 1, false], [1, 0, false], [1, 2, false], [1, 1, false], [3, 1, false]] };
const CROSS_V: CubeLayout = { columns: 3, rows: 4, faces: [[2, 1, false], [0, 1, false], [1, 0, false], [1, 2, false], [1, 1, false], [1, 3, true]] };

/** The layout an image of `width × height` holds, by its aspect ratio (a panorama has no faces). */
export function cubeLayout(width: number, height: number): CubeLayout {
  if (width === 6 * height) return STRIP_H;
  if (height === 6 * width) return STRIP_V;
  if (3 * width === 4 * height) return CROSS_H;
  if (4 * width === 3 * height) return CROSS_V;
  return PANORAMA;
}

/**
 * The size to decode an image of `width × height` at: scaled to fit `max` a side, or for a cube layout its faces to
 * `max / 2` a side (its octahedral square is twice a face), keeping the layout's exact ratio (whole faces), so a decoded
 * cube is still read as one. Writes `out[0..1]`.
 */
export function cookieDecodeSize(width: number, height: number, max: number, out: number[]): void {
  const layout = cubeLayout(width, height);
  if (layout === PANORAMA) {
    const k = Math.min(1, max / Math.max(width, height, 1));
    out[0] = Math.max(1, Math.round(width * k));
    out[1] = Math.max(1, Math.round(height * k));
    return;
  }
  const f = Math.max(1, Math.min(width / layout.columns, Math.floor(max / 2)));
  out[0] = f * layout.columns;
  out[1] = f * layout.rows;
}

/**
 * The side of a point cookie's octahedral square for an image of `width × height` (before the atlas caps it at
 * `COOKIE_MAX_SIZE`): a panorama's height (its texels a radian, about), or twice a cube's face (an octahedral square of
 * side 2f holds about a cube of face f's texels).
 */
export function pointCookieSide(width: number, height: number): number {
  const layout = cubeLayout(width, height);
  return layout === PANORAMA ? Math.min(width, height) : 2 * (width / layout.columns);
}

/**
 * The cube face of direction `d` and where on it, as a cube map reads it (the major axis picks the face; `s` across it,
 * `t` down it, both 0–1, as seen from inside with +Y up): face index (+X, −X, +Y, −Y, +Z, −Z) into `face[0]`, s, t into
 * `face[1..2]`.
 */
function cubeFace(d: readonly number[], face: number[]): void {
  const x = d[0]!, y = d[1]!, z = d[2]!;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let f: number, sc: number, tc: number, ma: number;
  if (ax >= ay && ax >= az) {
    f = x >= 0 ? 0 : 1;
    sc = x >= 0 ? -z : z;
    tc = -y;
    ma = ax;
  } else if (ay >= az) {
    f = y >= 0 ? 2 : 3;
    sc = x;
    tc = y >= 0 ? z : -z;
    ma = ay;
  } else {
    f = z >= 0 ? 4 : 5;
    sc = z >= 0 ? x : -x;
    tc = -y;
    ma = az;
  }
  face[0] = f;
  face[1] = (sc / Math.max(ma, 1e-9) + 1) / 2;
  face[2] = (tc / Math.max(ma, 1e-9) + 1) / 2;
}

const face = [0, 0, 0];

/** Bilinear read of face (s, t) (`t` down) of a cube laid out as `layout`, clamped inside the face. */
function cubeRead(img: CookieImage, layout: CubeLayout, d: readonly number[], out: number[]): void {
  cubeFace(d, face);
  const [col, row, turned] = layout.faces[face[0]!]!;
  const fw = img.width / layout.columns, fh = img.height / layout.rows;
  const s = turned ? 1 - face[1]! : face[1]!, t = turned ? 1 - face[2]! : face[2]!;
  const fx = Math.min(fw - 1, Math.max(0, s * fw - 0.5)), fy = Math.min(fh - 1, Math.max(0, t * fh - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  out[0] = out[1] = out[2] = 0;
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 2; i++) {
      texel(img, col * fw + Math.min(fw - 1, x0 + i), row * fh + Math.min(fh - 1, y0 + j), corner);
      const w = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
      out[0] += corner[0]! * w;
      out[1] += corner[1]! * w;
      out[2] += corner[2]! * w;
    }
  }
}

/**
 * The rectangle's own texels at level 0 (`width × height`, linear premultiplied RGB, rows bottom to top): the image
 * resampled, or for a point light its cube drawn as octahedral (2 × 2 samples a texel).
 */
function rectTexels(img: CookieImage, projection: CookieProjection, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height * 3);
  if (projection === "point") {
    const layout = cubeLayout(img.width, img.height);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        acc[0] = acc[1] = acc[2] = 0;
        for (let s = 0; s < 4; s++) {
          pointCookieDirection((i + 0.25 + 0.5 * (s & 1)) / width, (j + 0.25 + 0.5 * (s >> 1)) / height, dir);
          if (layout !== PANORAMA) {
            cubeRead(img, layout, dir, tap);
            acc[0] += tap[0]!;
            acc[1] += tap[1]!;
            acc[2] += tap[2]!;
            continue;
          }
          const lon = Math.atan2(dir[0]!, dir[2]!), lat = Math.asin(Math.max(-1, Math.min(1, dir[1]!)));
          const u = 0.5 + lon / (2 * Math.PI), v = 0.5 + lat / Math.PI;
          bilinear(img, u * img.width, (1 - v) * img.height, true, tap);
          acc[0] += tap[0]!;
          acc[1] += tap[1]!;
          acc[2] += tap[2]!;
        }
        const o = (j * width + i) * 3;
        out[o] = acc[0]! / 4;
        out[o + 1] = acc[1]! / 4;
        out[o + 2] = acc[2]! / 4;
      }
    }
    return out;
  }
  // The footprint of a rectangle texel in image texels; a box of n × n bilinear taps over it (1 when it grows).
  const sx = img.width / width, sy = img.height / height;
  const nx = Math.min(8, Math.max(1, Math.ceil(sx))), ny = Math.min(8, Math.max(1, Math.ceil(sy)));
  const wrap = projection === "directional";
  for (let j = 0; j < height; j++) {
    const top = (height - 1 - j) * sy; // v up: the rectangle's top row is the image's first
    for (let i = 0; i < width; i++) {
      acc[0] = acc[1] = acc[2] = 0;
      for (let b = 0; b < ny; b++) {
        for (let a = 0; a < nx; a++) {
          bilinear(img, (i + (a + 0.5) / nx) * sx, top + ((b + 0.5) / ny) * sy, wrap, tap);
          acc[0] += tap[0]!;
          acc[1] += tap[1]!;
          acc[2] += tap[2]!;
        }
      }
      const o = (j * width + i) * 3, n = nx * ny;
      out[o] = acc[0]! / n;
      out[o + 1] = acc[1]! / n;
      out[o + 2] = acc[2]! / n;
    }
  }
  return out;
}

/** Rectangle texel (i, j), possibly outside it, to the one its border repeats, by the projection's addressing; into `at`. */
function address(projection: CookieProjection, i: number, j: number, w: number, h: number, at: number[]): void {
  if (projection === "spot" || projection === "area") {
    at[0] = i < 0 ? 0 : i >= w ? w - 1 : i;
    at[1] = j < 0 ? 0 : j >= h ? h - 1 : j;
  } else if (projection === "directional") {
    at[0] = ((i % w) + w) % w;
    at[1] = ((j % h) + h) % h;
  } else {
    // The octahedral fold: across a side the map goes on mirrored, the other coordinate flipped.
    let x = i, y = j;
    if (x < 0 || x >= w) {
      x = x < 0 ? -1 - x : 2 * w - 1 - x;
      y = h - 1 - y;
    }
    if (y < 0 || y >= h) {
      y = y < 0 ? -1 - y : 2 * h - 1 - y;
      x = w - 1 - x;
    }
    at[0] = Math.min(w - 1, Math.max(0, x));
    at[1] = Math.min(h - 1, Math.max(0, y));
  }
}

const at = [0, 0];
const range = [0, 0, 0, 0];

/**
 * Level `k`'s texels of a cookie's slot (its rectangle and border) that lie wholly inside it (see the module's **Mips**):
 * `out` = x, y, width, height in atlas texels at that level. False when none do (the chain ends before `rect.mips`).
 */
export function cookieLevelRange(rect: CookieRect, k: number, out: number[]): boolean {
  const step = 2 ** k;
  const sx = rect.x - COOKIE_BORDER, sy = rect.y - COOKIE_BORDER;
  const x0 = Math.ceil(sx / step), x1 = Math.floor((sx + rect.width + 2 * COOKIE_BORDER) / step);
  const y0 = Math.ceil(sy / step), y1 = Math.floor((sy + rect.height + 2 * COOKIE_BORDER) / step);
  out[0] = x0;
  out[1] = y0;
  out[2] = x1 - x0;
  out[3] = y1 - y0;
  return x1 > x0 && y1 > y0;
}

/**
 * Every level of a cookie's slot in the atlas (see the module): level 0 first, each as the atlas texels wholly inside
 * the slot at that level. `image` is the decoded cookie, `projection` its light's type, `rect` where the allocator put it.
 */
export function cookieLevels(image: CookieImage, projection: CookieProjection, rect: CookieRect): CookieLevel[] {
  const w = rect.width, h = rect.height;
  const own = rectTexels(image, projection, w, h);
  // Level 0 over the slot: the rectangle and its border.
  const sx = rect.x - COOKIE_BORDER, sy = rect.y - COOKIE_BORDER;
  const sw = w + 2 * COOKIE_BORDER, sh = h + 2 * COOKIE_BORDER;
  let prev = new Float32Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      address(projection, x - COOKIE_BORDER, y - COOKIE_BORDER, w, h, at);
      const s = (at[1]! * w + at[0]!) * 3, d = (y * sw + x) * 3;
      prev[d] = own[s]!;
      prev[d + 1] = own[s + 1]!;
      prev[d + 2] = own[s + 2]!;
    }
  }
  let px0 = sx, py0 = sy, pw = sw, ph = sh;
  const gaussian = projection === "area";
  const levels: CookieLevel[] = [encode(0, px0, py0, pw, sh, prev)];
  for (let k = 1; k < rect.mips; k++) {
    if (!cookieLevelRange(rect, k, range)) break;
    const x0 = range[0]!, y0 = range[1]!, lw = range[2]!, lh = range[3]!;
    const next = new Float32Array(lw * lh * 3);
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        // The four level k−1 texels under it, inside the previous level's range (it is wholly inside the slot too).
        const cx = 2 * (x0 + x) - px0, cy = 2 * (y0 + y) - py0;
        const d = (y * lw + x) * 3;
        if (gaussian) {
          gaussianTexel(prev, pw, ph, cx, cy, next, d);
          continue;
        }
        for (let c = 0; c < 3; c++) {
          next[d + c] =
            (prev[(cy * pw + cx) * 3 + c]! + prev[(cy * pw + cx + 1) * 3 + c]! + prev[((cy + 1) * pw + cx) * 3 + c]! + prev[((cy + 1) * pw + cx + 1) * 3 + c]!) / 4;
        }
      }
    }
    levels.push(encode(k, x0, y0, lw, lh, next));
    prev = next;
    px0 = x0;
    py0 = y0;
    pw = lw;
    ph = lh;
  }
  return levels;
}

/** The binomial weights of an area cookie's mip step (see the module): a Gaussian of about one texel of the new level. */
const BINOMIAL = [1 / 8, 3 / 8, 3 / 8, 1 / 8] as const;

/**
 * An area cookie's level-k texel over the 2 × 2 level k−1 texels at (cx, cy) of `prev` (`pw × ph`): the separable
 * [1 3 3 1] / 8 kernel over the 4 × 4 around them, clamped to the level's texels (wholly inside the slot), into `out[d…]`.
 */
function gaussianTexel(prev: Float32Array, pw: number, ph: number, cx: number, cy: number, out: Float32Array, d: number): void {
  out[d] = out[d + 1] = out[d + 2] = 0;
  for (let b = 0; b < 4; b++) {
    const y = Math.min(ph - 1, Math.max(0, cy - 1 + b));
    for (let a = 0; a < 4; a++) {
      const x = Math.min(pw - 1, Math.max(0, cx - 1 + a));
      const w = BINOMIAL[a]! * BINOMIAL[b]!, s = (y * pw + x) * 3;
      out[d] += prev[s]! * w;
      out[d + 1] += prev[s + 1]! * w;
      out[d + 2] += prev[s + 2]! * w;
    }
  }
}

/** A level's linear texels as RGBA8 sRGB, alpha 1. */
function encode(level: number, x: number, y: number, width: number, height: number, linear: Float32Array): CookieLevel {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    data[i * 4] = toByte(linear[i * 3]!);
    data[i * 4 + 1] = toByte(linear[i * 3 + 1]!);
    data[i * 4 + 2] = toByte(linear[i * 3 + 2]!);
    data[i * 4 + 3] = 255;
  }
  return { level, x, y, width, height, data };
}
