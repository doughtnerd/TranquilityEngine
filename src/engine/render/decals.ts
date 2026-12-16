/**
 * Decal volumes (ADR 0395): the renderer core's renderer-neutral way for the Decals plugin to draw 3D decals. A
 * decal is a box (a unit cube, -0.5..0.5, placed by its matrix) that projects a material along its local +Z onto
 * the opaque surfaces the scene depth shows inside it. The backend implements it (`BabylonDecals`); the plugin decides
 * which decals exist, where, and how faded they are. Types only: no backend code here (ADR 0010).
 */

/**
 * How a decal changes what is under it. ADR 0785 §6.7: `alpha` writes the DBuffer over the surface before it is lit;
 * `multiply` writes the DBuffer's tint plane, darkening the surface's albedo before light; `additive` is an emissive
 * decal, adding light after the opaque pass (§6.8).
 */
export type DecalBlend = "alpha" | "multiply" | "additive";

/**
 * Which of the surface's channels a DBuffer decal changes (ADR 0785 §6.7, HDRP's Affect BaseColor, Normal and Mask). A
 * channel it doesn't affect writes 0 with alpha 0 to that target, which leaves it unchanged (§6.2).
 */
export interface DecalAffects {
  readonly albedo: boolean;
  readonly normal: boolean;
  /** Metallic, AO and roughness. */
  readonly mask: boolean;
}

/** Every channel: what a decal affects when its look doesn't say. */
export const DECAL_AFFECTS_ALL: DecalAffects = Object.freeze({ albedo: true, normal: true, mask: true });

/** What every decal of a batch looks like. */
export interface DecalLook {
  /** A material asset or shader graph; "" for the built-in decal material. */
  readonly material: string;
  /** The built-in material's texture ("" for none); ignored with a material. */
  readonly texture: string;
  readonly blend: DecalBlend;
  /** ADR 0785 §6.7: the channels it changes. Absent: `DECAL_AFFECTS_ALL`. */
  readonly affects?: DecalAffects;
  /** ADR 0785 §6.7: the built-in material's tangent-space normal map ("" or absent: none); ignored with a material. */
  readonly normalMap?: string;
  /**
   * ADR 0785 §6.7: the built-in material's mask map in glTF order, R occlusion, G roughness, B metallic ("" or absent:
   * none); ignored with a material.
   */
  readonly maskMap?: string;
  /** ADR 0785 §6.7: how much of its normal it blends in, 0–1. Absent: 1. */
  readonly normalBlend?: number;
  /** ADR 0785 §6.7: the built-in material's roughness, 0–1 (times the mask map's G). Absent: 1, so posters stay matte. */
  readonly roughness?: number;
  /** ADR 0785 §6.7: the built-in material's metalness, 0–1 (times the mask map's B). Absent: 0. */
  readonly metallic?: number;
}

// --- The DBuffer (ADR 0785 §6.2, §6.4) ---------------------------------------------------------------------------------

/** A blend factor of the DBuffer's targets, named as WebGPU names them. */
export type DBufferBlendFactor = "zero" | "one" | "oneMinusSrcAlpha" | "dst";

/** One DBuffer target: what its channels hold, its format, its clear value and its blend (colour, then alpha). */
export interface DBufferTarget {
  readonly name: "db0" | "db1" | "db2" | "db3";
  readonly format: "rgba8unorm-srgb" | "rgba8unorm";
  /** What RGB holds. */
  readonly rgb: string;
  /** What A holds. */
  readonly a: string;
  /** Cleared to this each frame (linear values). */
  readonly clear: readonly [number, number, number, number];
  /** Source and destination factors for RGB. */
  readonly colorBlend: readonly [DBufferBlendFactor, DBufferBlendFactor];
  /** Source and destination factors for A. */
  readonly alphaBlend: readonly [DBufferBlendFactor, DBufferBlendFactor];
}

/**
 * The DBuffer's four targets, in attachment order (ADR 0785 §6.2, HDRP's layout plus a tint plane). `db0`–`db2` hold
 * premultiplied decal values and the share of the surface's own value left; stacked decals compose in draw order
 * (`ONE, ONE_MINUS_SRC_ALPHA` on colour, `ZERO, ONE_MINUS_SRC_ALPHA` on alpha). `db3` multiplies the colours of
 * multiply decals (`DST_COLOR, ZERO`). On WebGL2 without `OES_draw_buffers_indexed`, `db3` isn't allocated and multiply
 * decals put their tint's luminance into `db0`'s weight.
 */
export const DBUFFER_LAYOUT: readonly DBufferTarget[] = Object.freeze([
  { name: "db0", format: "rgba8unorm-srgb", rgb: "premultiplied decal albedo", a: "remaining weight of the surface's albedo", clear: [0, 0, 0, 1], colorBlend: ["one", "oneMinusSrcAlpha"], alphaBlend: ["zero", "oneMinusSrcAlpha"] },
  { name: "db1", format: "rgba8unorm", rgb: "premultiplied world normal (× 0.5 + 0.5)", a: "remaining weight of the surface's normal", clear: [0, 0, 0, 1], colorBlend: ["one", "oneMinusSrcAlpha"], alphaBlend: ["zero", "oneMinusSrcAlpha"] },
  { name: "db2", format: "rgba8unorm", rgb: "premultiplied metallic, AO, roughness", a: "remaining weight of the surface's mask", clear: [0, 0, 0, 1], colorBlend: ["one", "oneMinusSrcAlpha"], alphaBlend: ["zero", "oneMinusSrcAlpha"] },
  { name: "db3", format: "rgba8unorm", rgb: "product of multiply decals' colours", a: "unused", clear: [1, 1, 1, 1], colorBlend: ["dst", "zero"], alphaBlend: ["zero", "one"] },
] as const satisfies readonly DBufferTarget[]);

/**
 * The resolve pass packs the four planes into one texture of this format (ADR 0785 §6.4), which materials read with one
 * `textureLoad`/`texelFetch` and no sampler: WebGPU's default of 16 sampled textures per stage has no room for four.
 */
export const DBUFFER_PACK_FORMAT = "rgba32uint";

/**
 * The packed texel's four 32-bit words (ADR 0785 §6.4). Bytes go lowest first (the first named channel is bits 0–7).
 * - `albedo`: premultiplied albedo R, G, B (8 bits each, sRGB-encoded as `db0` stores them), then the albedo weight.
 * - `tintNormalWeight`: the multiply tint R, G, B (8 bits each, linear), then the normal weight.
 * - `normal`: the direction of the premultiplied world normal, octahedral, X in bits 0–15 and Y in 16–31 (unorm16 of
 *   `oct × 0.5 + 0.5`). Its length isn't stored: the reader takes `Nd = direction × (1 − normal weight)`.
 * - `mask`: premultiplied metallic, AO, roughness (8 bits each, linear), then the mask weight.
 * Weights are linear, 0–1 in 8 bits.
 */
export const DBUFFER_PACK_WORDS = Object.freeze({ albedo: 0, tintNormalWeight: 1, normal: 2, mask: 3 } as const);

/**
 * The packed texel with no decal (ADR 0785 §6.4): every weight 1, tint white, nothing added. Materials compiled with the
 * DBuffer read bind a 1 × 1 texture of this on frames without a visible decal.
 */
export const DBUFFER_NEUTRAL_TEXEL: readonly [number, number, number, number] = Object.freeze([0xff000000, 0xffffffff, 0, 0xff000000] as const);

/** A DBuffer texel unpacked (ADR 0785 §6.5): what a material mixes into its surface before lighting. */
export interface DBufferSample {
  /** Premultiplied decal albedo `A`, linear. */
  readonly albedo: [number, number, number];
  /** `w₀`: the share of the surface's albedo left. */
  albedoWeight: number;
  /** The multiply tint, linear (white: none). */
  readonly tint: [number, number, number];
  /** Premultiplied decal world normal `Nd`. */
  readonly normal: [number, number, number];
  /** `w₁`: the share of the surface's normal left. */
  normalWeight: number;
  /** Premultiplied decal metallic, AO, roughness `Md`. */
  readonly mask: [number, number, number];
  /** `w₂`: the share of the surface's mask left. */
  maskWeight: number;
}

/** @internal What a render feature borrows from the renderer to draw decal volumes (ADR 0395). */
export interface DecalHost {
  /** A new, empty, hidden batch of decals drawn with `look`: one draw. `name` is for debugging. */
  createBatch(name: string, look: DecalLook): DecalBatch;
}

/** @internal Decals sharing a look and an order: instances of one box. */
export interface DecalBatch {
  /**
   * Replace the instances, `count` of them. Per instance: `matrices` 16 floats (column-major box-to-world, the unit
   * cube's -0.5..0.5 to the decal's box), `colors` 4 (0..1 sRGB colour, then alpha: opacity and fades), `uvs` 4 (UV
   * scale xy, offset zw) and `angles` 2 (the cosines of the angle fade's start and end: full strength while the
   * surface faces the projector closer than the start, gone past the end). `edges`, when given, 3 (the edge fade, ADR
   * 0775: the fractions of the box's width faded in at each side, and of its height at its bottom and its top; absent:
   * none).
   */
  setInstances(count: number, matrices: Float32Array, colors: Float32Array, uvs: Float32Array, angles: Float32Array, edges?: Float32Array): void;
  /** Draw order among decals: higher on top. */
  setOrder(order: number): void;
  setVisible(visible: boolean): void;
  /** Whether its material and texture have loaded (absent ones count as loaded). */
  loaded(): boolean;
  dispose(): void;
}
