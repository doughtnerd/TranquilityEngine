/**
 * Lens flare assets (ADR 0785 §4.2, HDRP's Lens Flare (SRP) data): `*.lensflare.json` files (format `myco.lensflare@1`,
 * asset kind `lensflare`), a list of elements a `LensFlare` component draws along the axis from its light through the
 * screen's centre. Renderer-neutral: the format (types, defaults, parse, write). Where each element's copies land and how
 * bright they are is `render/lensFlare.ts`'s. Nothing here throws once built: a bad value is reported and replaced by its
 * default.
 *
 * **File layout:**
 * ```json
 * { "format": "myco.lensflare@1",
 *   "elements": [{ "type": "circle", "tint": "#ffffff", "intensity": 1, "scale": 1, "aspect": 1, "rotation": 0,
 *                  "autoRotate": false, "position": 1, "count": 1, "spread": 0, "distribution": "uniform", "seed": 0,
 *                  "positionCurve": [0, 1], "scaleCurve": [1, 1], "edgeFalloff": 0.1, "modulateByLightColor": true,
 *                  "texture": "", "sides": 6, "roundness": 0 }] }
 * ```
 * Colours are written as hex (sRGB), as materials write them. A field left out reads its default.
 */
import type { Color } from "../core/color";

export const LENS_FLARE_FORMAT = "myco.lensflare@1";

/** An element's shape (ADR 0785 §4.2): a texture, or a signed-distance shape drawn in the shader (no texture). */
export type LensFlareElementType = "image" | "circle" | "polygon" | "ring";
export const LENS_FLARE_ELEMENT_TYPES: readonly LensFlareElementType[] = ["image", "circle", "polygon", "ring"];

/**
 * How an element's `count` copies spread along the axis (ADR 0785 §4.2): evenly over `spread`, at random offsets (from
 * `seed`), or along `positionCurve` with sizes along `scaleCurve` (HDRP's curves, as a start and end pair).
 */
export type LensFlareDistribution = "uniform" | "random" | "curve";
export const LENS_FLARE_DISTRIBUTIONS: readonly LensFlareDistribution[] = ["uniform", "random", "curve"];

/** One element of a flare (ADR 0785 §4.2). */
export interface LensFlareElement {
  type: LensFlareElementType;
  /** `image` only: the texture (asset path; "" draws nothing). */
  texture: string;
  /** `polygon` only: how many sides, 3–32. */
  sides: number;
  /** `polygon` only: how round its corners are, 0 (sharp) to 1 (a circle). */
  roundness: number;
  /** Multiplies the element's colour (sRGB). */
  tint: Color;
  /** Multiplies its brightness, 0 or more. */
  intensity: number;
  /** Its size, as a share of the screen's height. */
  scale: number;
  /** Width over height. */
  aspect: number;
  /** Degrees. */
  rotation: number;
  /** Turns the element to face along the axis (on top of `rotation`). */
  autoRotate: boolean;
  /** Where along the axis from the light through the screen's centre: 0 at the light, 1 at the centre, 2 mirrored. */
  position: number;
  /** Copies drawn, 1–64. */
  count: number;
  /** How far along the axis the copies spread, in the same units as `position`. */
  spread: number;
  distribution: LensFlareDistribution;
  /** `random` only: the copies' seed. */
  seed: number;
  /** `curve` only: the copies' offset along `spread` from the first copy to the last, each 0–1 of `spread`. */
  positionCurve: [number, number];
  /** `curve` only: the copies' scale multiplier from the first copy to the last. */
  scaleCurve: [number, number];
  /** Procedural shapes: the soft edge, as a share of the shape's radius, 0–1. */
  edgeFalloff: number;
  /** Multiplies by the light's colour. */
  modulateByLightColor: boolean;
}

/** A lens flare asset: its elements, drawn in order. */
export interface LensFlareAsset {
  elements: LensFlareElement[];
}

/** A new element of `type` with every field at its default (a white circle at the screen's centre, one copy). */
export function defaultLensFlareElement(type: LensFlareElementType = "circle"): LensFlareElement {
  throw new Error("defaultLensFlareElement: not built (ADR 0785 T5)");
}

/** What a new lens flare asset holds: a small default set of ghosts and a halo, so a new asset shows something. */
export function defaultLensFlare(): LensFlareAsset {
  throw new Error("defaultLensFlare: not built (ADR 0785 T5)");
}

/**
 * Read a lens flare document. Bad values are reported in `problems` and read as their defaults; a file whose header
 * isn't `LENS_FLARE_FORMAT` (`checkFormat`) is an empty flare with that error and `ok` false.
 */
export function parseLensFlare(raw: unknown, where = "lens flare"): { flare: LensFlareAsset; problems: string[]; ok: boolean } {
  throw new Error("parseLensFlare: not built (ADR 0785 T5)");
}

/** The flare as its file's JSON object (format first; every field written, colours as hex). */
export function lensFlareJSON(flare: LensFlareAsset): Record<string, unknown> {
  throw new Error("lensFlareJSON: not built (ADR 0785 T5)");
}

/** The flare as file text (`formatJson`). */
export function formatLensFlare(flare: LensFlareAsset): string {
  throw new Error("formatLensFlare: not built (ADR 0785 T5)");
}
