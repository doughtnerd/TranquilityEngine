/**
 * The DBuffer's packed texel (ADR 0785 §6.4), renderer-neutral: the resolve pass packs the four DBuffer planes into one
 * `rgba32uint` texel (`DBUFFER_PACK_FORMAT`, words as `DBUFFER_PACK_WORDS` lays them out) and opaque materials unpack
 * it before lighting (§6.5). The KSL twins (names in `DBUFFER_KSL`) and these JavaScript mirrors are tested against
 * each other; the mirrors are the reference the tests pin.
 *
 * Normals are octahedral (`octahedral.ts`). The albedo bytes are sRGB-encoded (the `db0` target is `rgba8unorm-srgb`, so
 * its planes read as linear values and pack back to sRGB bytes); every other byte is linear.
 *
 * **The normal.** `db1`'s RGB is the premultiplied *encoded* normal: each decal adds `(n × 0.5 + 0.5) × α` and the target
 * blends `ONE, ONE_MINUS_SRC_ALPHA`, so a cleared texel is 0 and a stack telescopes: with `w` the weight left, the
 * premultiplied normal is `Nd = 2 · rgb − (1 − w)`, of length at most `1 − w`. The pack stores `Nd`'s direction; the
 * reader gives it back the length `1 − w`. A texel with no normal (`Nd` zero) packs to 0.
 */
import { linearToSrgb, srgbToLinear } from "../core/colorSpace";
import type { DBufferSample } from "./decals";
import { octDecode, octEncode } from "./octahedral";
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** The KSL functions the resolve pass and the material plugin call (ADR 0785 §6.4–6.5). */
export const DBUFFER_KSL = Object.freeze({
  /**
   * `KU mycoDBufferPack(KV4 db0, KV4 db1, KV4 db2, KV4 db3, KU word)`: word `word` (0–3, `DBUFFER_PACK_WORDS`) of the packed
   * texel for the four planes (linear values). KSL has no uint vector, so the resolve pass calls it once per word and
   * builds its `uvec4` / `vec4<u32>` itself.
   */
  pack: "mycoDBufferPack",
  /** `KV4 mycoDBufferAlbedo(KU w0)`: `(A, w₀)` from word 0, the premultiplied albedo (linear) and its weight; the material does `albedo × tint × w₀ + A`. */
  albedo: "mycoDBufferAlbedo",
  /** `KV3 mycoDBufferTint(KU w1)`: the multiply tint, from word 1. */
  tint: "mycoDBufferTint",
  /** `KV4 mycoDBufferNormal(KU w1, KU w2)`: `(Nd, w₁)` from words 1 and 2. */
  normal: "mycoDBufferNormal",
  /** `KV4 mycoDBufferMask(KU w3)`: `(Md, w₂)` from word 3, metallic, AO, roughness. */
  mask: "mycoDBufferMask",
} as const);

/**
 * The packing's KSL (ADR 0785 §6.4–6.5). The material (or the resolve pass) loads the texel itself, with `textureLoad`
 * (WGSL) or `texelFetch` (GLSL) on an `rgba32uint` texture, and hands the words to these. Tested against the mirrors below
 * through `js()`.
 */
export const DBUFFER_SOURCE: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoDbEncode, KF c) {
  VAR(KF, v) = clamp(c, 0.0, 1.0);
  if (v <= 0.0031308) {
    return v * 12.92;
  }
  return 1.055 * pow(v, 1.0 / 2.4) - 0.055;
}

FN(KF, mycoDbDecode, KF c) {
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

FN(KU, mycoDbByte, KF v) {
  return KU(floor(clamp(v, 0.0, 1.0) * 255.0 + 0.5));
}

FN(KU, mycoDbUnorm16, KF v) {
  return KU(floor(clamp(v, 0.0, 1.0) * 65535.0 + 0.5));
}

FN(KF, mycoDbUnbyte, KU w, KU shift) {
  return KF((w >> shift) & 255u) / 255.0;
}

FN(KV2, mycoDbOctEncode, KV3 n) {
  VAR(KF, l1) = abs(n.x) + abs(n.y) + abs(n.z);
  if (!(l1 > 0.0)) {
    return KV2(0.0, 0.0);
  }
  VAR(KF, px) = n.x / l1;
  VAR(KF, py) = n.y / l1;
  if (n.z >= 0.0) {
    return KV2(px, py);
  }
  VAR(KF, sx) = 1.0;
  if (px < 0.0) {
    sx = -1.0;
  }
  VAR(KF, sy) = 1.0;
  if (py < 0.0) {
    sy = -1.0;
  }
  return KV2((1.0 - abs(py)) * sx, (1.0 - abs(px)) * sy);
}

FN(KV3, mycoDbOctDecode, KV2 o) {
  VAR(KF, x) = o.x;
  VAR(KF, y) = o.y;
  VAR(KF, z) = 1.0 - abs(o.x) - abs(o.y);
  if (z < 0.0) {
    VAR(KF, sx) = 1.0;
    if (o.x < 0.0) {
      sx = -1.0;
    }
    VAR(KF, sy) = 1.0;
    if (o.y < 0.0) {
      sy = -1.0;
    }
    x = (1.0 - abs(o.y)) * sx;
    y = (1.0 - abs(o.x)) * sy;
  }
  VAR(KF, len) = sqrt(x * x + y * y + z * z);
  return KV3(x / len, y / len, z / len);
}

FN(KU, mycoDBufferPack, KV4 db0, KV4 db1, KV4 db2, KV4 db3, KU word) {
  if (word == 0u) {
    return mycoDbByte(mycoDbEncode(db0.x)) | (mycoDbByte(mycoDbEncode(db0.y)) << 8u) | (mycoDbByte(mycoDbEncode(db0.z)) << 16u) | (mycoDbByte(db0.w) << 24u);
  }
  if (word == 1u) {
    return mycoDbByte(db3.x) | (mycoDbByte(db3.y) << 8u) | (mycoDbByte(db3.z) << 16u) | (mycoDbByte(db1.w) << 24u);
  }
  if (word == 2u) {
    VAR(KF, left) = 1.0 - db1.w;
    VAR(KV3, nd) = KV3(db1.x * 2.0 - left, db1.y * 2.0 - left, db1.z * 2.0 - left);
    if (nd.x * nd.x + nd.y * nd.y + nd.z * nd.z <= 0.000000000001) {
      return 0u;
    }
    VAR(KV2, o) = mycoDbOctEncode(nd);
    return mycoDbUnorm16(o.x * 0.5 + 0.5) | (mycoDbUnorm16(o.y * 0.5 + 0.5) << 16u);
  }
  return mycoDbByte(db2.x) | (mycoDbByte(db2.y) << 8u) | (mycoDbByte(db2.z) << 16u) | (mycoDbByte(db2.w) << 24u);
}

FN(KV4, mycoDBufferAlbedo, KU w0) {
  return KV4(mycoDbDecode(mycoDbUnbyte(w0, 0u)), mycoDbDecode(mycoDbUnbyte(w0, 8u)), mycoDbDecode(mycoDbUnbyte(w0, 16u)), mycoDbUnbyte(w0, 24u));
}

FN(KV3, mycoDBufferTint, KU w1) {
  return KV3(mycoDbUnbyte(w1, 0u), mycoDbUnbyte(w1, 8u), mycoDbUnbyte(w1, 16u));
}

FN(KV4, mycoDBufferNormal, KU w1, KU w2) {
  VAR(KF, w) = mycoDbUnbyte(w1, 24u);
  VAR(KV3, dir) = mycoDbOctDecode(KV2(KF(w2 & 65535u) / 65535.0 * 2.0 - 1.0, KF(w2 >> 16u) / 65535.0 * 2.0 - 1.0));
  VAR(KF, len) = 1.0 - w;
  return KV4(dir.x * len, dir.y * len, dir.z * len, w);
}

FN(KV4, mycoDBufferMask, KU w3) {
  return KV4(mycoDbUnbyte(w3, 0u), mycoDbUnbyte(w3, 8u), mycoDbUnbyte(w3, 16u), mycoDbUnbyte(w3, 24u));
}
`);

/** A 0–1 value as a byte, rounded and held to 0–255. */
const byte = (v: number): number => {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  return Math.floor(c * 255 + 0.5);
};
const unorm16 = (v: number): number => {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  return Math.floor(c * 65535 + 0.5);
};

const octScratch = [0, 0];


/**
 * Pack one texel: `db0`–`db3` are the four planes' RGBA as the DBuffer holds them (linear 0–1; `db1`'s RGB is the
 * premultiplied normal × 0.5 + 0.5). Writes four words to `out` at `offset`.
 */
export function packDBuffer(db0: ArrayLike<number>, db1: ArrayLike<number>, db2: ArrayLike<number>, db3: ArrayLike<number>, out: Uint32Array, offset = 0): void {
  out[offset] = (byte(linearToSrgb(db0[0]!)) | (byte(linearToSrgb(db0[1]!)) << 8) | (byte(linearToSrgb(db0[2]!)) << 16) | (byte(db0[3]!) << 24)) >>> 0;
  out[offset + 1] = (byte(db3[0]!) | (byte(db3[1]!) << 8) | (byte(db3[2]!) << 16) | (byte(db1[3]!) << 24)) >>> 0;
  const left = 1 - db1[3]!;
  const nx = db1[0]! * 2 - left;
  const ny = db1[1]! * 2 - left;
  const nz = db1[2]! * 2 - left;
  if (nx * nx + ny * ny + nz * nz <= 1e-12) out[offset + 2] = 0;
  else {
    octEncode(nx, ny, nz, octScratch);
    out[offset + 2] = (unorm16(octScratch[0]! * 0.5 + 0.5) | (unorm16(octScratch[1]! * 0.5 + 0.5) << 16)) >>> 0;
  }
  out[offset + 3] = (byte(db2[0]!) | (byte(db2[1]!) << 8) | (byte(db2[2]!) << 16) | (byte(db2[3]!) << 24)) >>> 0;
}

/** Unpack the texel at `words[offset..offset+3]` into `out` (reused: allocates nothing). */
export function unpackDBuffer(words: ArrayLike<number>, offset: number, out: DBufferSample): DBufferSample {
  const w0 = words[offset]! >>> 0;
  const w1 = words[offset + 1]! >>> 0;
  const w2 = words[offset + 2]! >>> 0;
  const w3 = words[offset + 3]! >>> 0;
  out.albedo[0] = srgbToLinear((w0 & 255) / 255);
  out.albedo[1] = srgbToLinear(((w0 >>> 8) & 255) / 255);
  out.albedo[2] = srgbToLinear(((w0 >>> 16) & 255) / 255);
  out.albedoWeight = (w0 >>> 24) / 255;
  out.tint[0] = (w1 & 255) / 255;
  out.tint[1] = ((w1 >>> 8) & 255) / 255;
  out.tint[2] = ((w1 >>> 16) & 255) / 255;
  const w = (w1 >>> 24) / 255;
  out.normalWeight = w;
  octDecode(((w2 & 65535) / 65535) * 2 - 1, ((w2 >>> 16) / 65535) * 2 - 1, out.normal);
  const length = 1 - w;
  out.normal[0] *= length;
  out.normal[1] *= length;
  out.normal[2] *= length;
  out.mask[0] = (w3 & 255) / 255;
  out.mask[1] = ((w3 >>> 8) & 255) / 255;
  out.mask[2] = ((w3 >>> 16) & 255) / 255;
  out.maskWeight = (w3 >>> 24) / 255;
  return out;
}
