/**
 * The DBuffer's packed texel (ADR 0785 §6.4), renderer-neutral: the resolve pass packs the four DBuffer planes into one
 * `rgba32uint` texel (`DBUFFER_PACK_FORMAT`, words as `DBUFFER_PACK_WORDS` lays them out) and opaque materials unpack
 * it before lighting (§6.5). The KSL twins (names in `DBUFFER_KSL`) and these JavaScript mirrors are tested against
 * each other; the mirrors are the reference the tests pin.
 *
 * Normals are octahedral (`octahedral.ts`).
 */
import type { DBufferSample } from "./decals";

/** The KSL functions the resolve pass and the material plugin call (ADR 0785 §6.4–6.5). */
export const DBUFFER_KSL = Object.freeze({
  /** `KU4 mycoDBufferPack(KV4 db0, KV4 db1, KV4 db2, KV4 db3)`: the four planes (linear values) to the packed texel. */
  pack: "mycoDBufferPack",
  /** `KV4 mycoDBufferAlbedo(KU4 t)`: premultiplied albedo × tint folded as `(A, w₀)`; the material does `albedo × tint × w₀ + A`. */
  albedo: "mycoDBufferAlbedo",
  /** `KV3 mycoDBufferTint(KU4 t)`: the multiply tint. */
  tint: "mycoDBufferTint",
  /** `KV4 mycoDBufferNormal(KU4 t)`: `(Nd, w₁)`. */
  normal: "mycoDBufferNormal",
  /** `KV4 mycoDBufferMask(KU4 t)`: `(Md, w₂)`, metallic, AO, roughness. */
  mask: "mycoDBufferMask",
} as const);

/**
 * Pack one texel: `db0`–`db3` are the four planes' RGBA as the DBuffer holds them (linear 0–1; `db1`'s RGB is the
 * premultiplied normal × 0.5 + 0.5). Writes four words to `out` at `offset`.
 */
export function packDBuffer(db0: ArrayLike<number>, db1: ArrayLike<number>, db2: ArrayLike<number>, db3: ArrayLike<number>, out: Uint32Array, offset = 0): void {
  throw new Error("packDBuffer: not built (ADR 0785 T9)");
}

/** Unpack the texel at `words[offset..offset+3]` into `out` (reused: allocates nothing). */
export function unpackDBuffer(words: ArrayLike<number>, offset: number, out: DBufferSample): DBufferSample {
  throw new Error("unpackDBuffer: not built (ADR 0785 T9)");
}
