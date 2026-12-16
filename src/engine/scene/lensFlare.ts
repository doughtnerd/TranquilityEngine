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
import { Color } from "../core/color";
import { checkFormat } from "../core/formatHeader";
import { formatJson } from "../core/jsonText";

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

/** Limits the reader holds values to (a value past one is reported and clamped). */
export const LENS_FLARE_LIMITS = Object.freeze({ sidesMin: 3, sidesMax: 32, countMin: 1, countMax: 64 });

/** A new element of `type` with every field at its default (a white circle at the screen's centre, one copy). */
export function defaultLensFlareElement(type: LensFlareElementType = "circle"): LensFlareElement {
  return {
    type,
    texture: "",
    sides: 6,
    roundness: 0,
    tint: new Color(1, 1, 1, 1),
    intensity: 1,
    scale: 1,
    aspect: 1,
    rotation: 0,
    autoRotate: false,
    position: 1,
    count: 1,
    spread: 0,
    distribution: "uniform",
    seed: 0,
    positionCurve: [0, 1],
    scaleCurve: [1, 1],
    edgeFalloff: 0.1,
    modulateByLightColor: true,
  };
}

/** What a new lens flare asset holds: a small default set of ghosts and a halo, so a new asset shows something. */
export function defaultLensFlare(): LensFlareAsset {
  const glow = { ...defaultLensFlareElement("circle"), position: 0, scale: 0.25, intensity: 0.8, edgeFalloff: 1 };
  const ghosts = { ...defaultLensFlareElement("polygon"), position: 0.6, count: 4, spread: 1.4, scale: 0.05, intensity: 0.3, roundness: 0.3, edgeFalloff: 0.3, autoRotate: true };
  const halo = { ...defaultLensFlareElement("ring"), position: 1.8, scale: 0.35, intensity: 0.25, edgeFalloff: 0.5 };
  return { elements: [glow, ghosts, halo] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Read a lens flare document. Bad values are reported in `problems` and read as their defaults; a file whose header
 * isn't `LENS_FLARE_FORMAT` (`checkFormat`) is an empty flare with that error and `ok` false.
 */
export function parseLensFlare(raw: unknown, where = "lens flare"): { flare: LensFlareAsset; problems: string[]; ok: boolean } {
  const header = checkFormat(raw, LENS_FLARE_FORMAT, where);
  if (!header.ok) return { flare: { elements: [] }, problems: [header.message], ok: false };
  const problems: string[] = [];
  if (header.warning) problems.push(header.warning);
  const o = header.fields;
  const elements: LensFlareElement[] = [];
  if (o.elements !== undefined && !Array.isArray(o.elements)) problems.push(`${where}: "elements" should be a list; the flare has none.`);
  const list = Array.isArray(o.elements) ? o.elements : [];
  list.forEach((e, i) => {
    if (!isObj(e)) problems.push(`${where}: element ${i} should be an object; it's ignored.`);
    else elements.push(parseElement(e, `${where} (element ${i})`, problems));
  });
  return { flare: { elements }, problems, ok: true };
}

function parseElement(e: Record<string, unknown>, where: string, problems: string[]): LensFlareElement {
  const d = defaultLensFlareElement();
  const num = (key: string, fallback: number, min = -Infinity, max = Infinity, integer = false): number => {
    const v = e[key];
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      problems.push(`${where}: "${key}" should be a number; using ${fallback}.`);
      return fallback;
    }
    let n = integer ? Math.trunc(v) : v;
    if (n < min || n > max) {
      const held = n < min ? min : max;
      problems.push(`${where}: "${key}" ${n} is outside ${min === -Infinity ? "" : min}…${max === Infinity ? "" : max}; using ${held}.`);
      n = held;
    }
    return n;
  };
  const bool = (key: string, fallback: boolean): boolean => {
    const v = e[key];
    if (v === undefined) return fallback;
    if (typeof v !== "boolean") {
      problems.push(`${where}: "${key}" should be true or false; using ${fallback}.`);
      return fallback;
    }
    return v;
  };
  const choice = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const v = e[key];
    if (v === undefined) return fallback;
    if (allowed.includes(v as T)) return v as T;
    problems.push(`${where}: unknown ${key} ${JSON.stringify(v)}; using "${fallback}".`);
    return fallback;
  };
  const pair = (key: string, fallback: [number, number], min: number, max: number): [number, number] => {
    const v = e[key];
    if (v === undefined) return [fallback[0], fallback[1]];
    if (!Array.isArray(v) || v.length !== 2 || v.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      problems.push(`${where}: "${key}" should be two numbers [start, end]; using [${fallback[0]}, ${fallback[1]}].`);
      return [fallback[0], fallback[1]];
    }
    const held = (v as number[]).map((n) => Math.min(max, Math.max(min, n))) as [number, number];
    if (held[0] !== v[0] || held[1] !== v[1]) problems.push(`${where}: "${key}" is held to ${min}…${max === Infinity ? "" : max}; using [${held[0]}, ${held[1]}].`);
    return held;
  };
  let tint = d.tint;
  if (e.tint !== undefined) {
    try {
      if (typeof e.tint !== "string" && !(Array.isArray(e.tint) && e.tint.every((n) => typeof n === "number"))) throw new Error("not a colour");
      tint = Color.from(e.tint as string | number[]);
    } catch {
      problems.push(`${where}: "tint" should be a hex colour such as "#ffffff"; using "#ffffff".`);
    }
  }
  const texture = (): string => {
    if (e.texture === undefined) return d.texture;
    if (typeof e.texture === "string") return e.texture;
    problems.push(`${where}: "texture" should be an asset path; using none.`);
    return d.texture;
  };
  const L = LENS_FLARE_LIMITS;
  return {
    type: choice("type", LENS_FLARE_ELEMENT_TYPES, d.type),
    texture: texture(),
    sides: num("sides", d.sides, L.sidesMin, L.sidesMax, true),
    roundness: num("roundness", d.roundness, 0, 1),
    tint,
    intensity: num("intensity", d.intensity, 0),
    scale: num("scale", d.scale, 0),
    aspect: num("aspect", d.aspect, 1e-3),
    rotation: num("rotation", d.rotation),
    autoRotate: bool("autoRotate", d.autoRotate),
    position: num("position", d.position),
    count: num("count", d.count, L.countMin, L.countMax, true),
    spread: num("spread", d.spread),
    distribution: choice("distribution", LENS_FLARE_DISTRIBUTIONS, d.distribution),
    seed: num("seed", d.seed, -Infinity, Infinity, true),
    positionCurve: pair("positionCurve", d.positionCurve, 0, 1),
    scaleCurve: pair("scaleCurve", d.scaleCurve, 0, Infinity),
    edgeFalloff: num("edgeFalloff", d.edgeFalloff, 0, 1),
    modulateByLightColor: bool("modulateByLightColor", d.modulateByLightColor),
  };
}

/** The flare as its file's JSON object (format first; every field written, colours as hex). */
export function lensFlareJSON(flare: LensFlareAsset): Record<string, unknown> {
  return {
    format: LENS_FLARE_FORMAT,
    elements: flare.elements.map((e) => ({
      type: e.type,
      tint: e.tint.toHex(),
      intensity: e.intensity,
      scale: e.scale,
      aspect: e.aspect,
      rotation: e.rotation,
      autoRotate: e.autoRotate,
      position: e.position,
      count: e.count,
      spread: e.spread,
      distribution: e.distribution,
      seed: e.seed,
      positionCurve: [e.positionCurve[0], e.positionCurve[1]],
      scaleCurve: [e.scaleCurve[0], e.scaleCurve[1]],
      edgeFalloff: e.edgeFalloff,
      modulateByLightColor: e.modulateByLightColor,
      texture: e.texture,
      sides: e.sides,
      roundness: e.roundness,
    })),
  };
}

/** The flare as file text (`formatJson`). */
export function formatLensFlare(flare: LensFlareAsset): string {
  return formatJson(lensFlareJSON(flare), { inlineArrays: "numbers" });
}
