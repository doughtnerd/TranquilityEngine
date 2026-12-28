/**
 * @internal Material values layered over a material, renderer-neutral (ADR 0049, 0107, 0371; task D21′): the one model
 * of what a script `Material`'s values and a `MeshRenderer`'s property overrides do to a built-in material, and what a
 * renderer's slot overrides do to the surface a slot draws. The core frame's material rows (`materialRows.ts`) write
 * their result; nothing here knows of a renderer's objects.
 *
 * Read from Babylon's backend (`render/babylon/materialOverrides.ts`, the library's adapter), each rule with its line:
 * - **Built-in values** ({@link SettingsCopy}: a script Material's, a renderer's overrides; sRGB colours, degrees):
 *   only the built-in property names act (`materialResolution.ts` 300 to 308, {@link BUILTIN_PROPERTIES}); `color`
 *   sets the colour with its alpha (138 to 144: the alpha blends only where the material's rule is `auto`, which
 *   resolving the material's rule with the colour's alpha gives), `emission` the emitted colour's rgb (145), the
 *   numbers their fields (147 to 151), `transmission` the thin glass whatever the shader, but hair's, whose
 *   transmission is its glow (150 to 153, `glass.ts` 77), `anisotropyRotation` in degrees (154), the colours their
 *   fields (156 to 159), hair, skin and eye their own (166 to 230); a layer (`clearcoat`, `sheen`, `iridescence`,
 *   `anisotropy`) switches on above 0 (38 to 47); `texture` names the base colour's image ("" none: `copyTextures.ts`).
 * - **Slot values** ({@link slotValue}, {@link slotNumber}: `applySlotOverrides`, 283 to 346; linear colours, radians,
 *   glTF's units), read by the material rows onto a row already written.
 *
 * **Where the core differs, on purpose (ruling R107: Babylon is not the reference where it is wrong):** an `emission`
 * value replaces the emitted colour, and the material's `emissionIntensity` still multiplies it: a material file's
 * emission is its colour times its intensity (`builtinMaterials.ts` 175), and the built-in properties have no
 * `emissionIntensity` a script could set, so Babylon's copy, which writes the value as the whole emitted light
 * (`materialOverrides.ts` 145 to 146), drops an HDR sign's glow to 1 the first time a script tints it. Unity's
 * `_EmissionColor` is the whole HDR value; Myco's file splits colour and intensity, and a value keeps the split.
 */
import { parseHex, type Rgba } from "../../../core/colorSpace";
import { Color } from "../../../core/math";
import type { MaterialSettings } from "../../../scene/material";
import type { MaterialPropertyValue } from "../../meshRenderer";

/**
 * The built-in materials' property names (`materialResolution.ts` 300 to 308, `BUILTIN_PROPERTIES`, not exported
 * there): the only names a script Material or a renderer's override sets on a built-in material.
 */
export const BUILTIN_PROPERTIES: ReadonlySet<string> = new Set([
  "color", "emission", "metalness", "roughness", "texture",
  "clearcoat", "clearcoatRoughness", "sheen", "sheenColor", "sheenRoughness", "transmission", "thickness", "ior",
  "iridescence", "iridescenceIOR", "anisotropy", "anisotropyRotation", "specularIntensity", "specularColor",
  "primaryShift", "secondaryShift", "primaryRoughness", "secondaryRoughness", "rimTint",
  "scatteringColor", "scatteringRadius", "translucency", "lobeMix",
  "irisRadius", "irisDepth", "pupilScale", "corneaIOR", "corneaRoughness", "limbalRingWidth", "limbalRingColor",
  "heightScale", "parallax",
]);

/** The layers a value switches on above 0 (`materialOverrides.ts` 38 to 47); the core frame has no column for them. */
const LAYERS: readonly string[] = ["clearcoat", "sheen", "iridescence", "anisotropy"];

/**
 * Script colour `c` as a material file holds one into `out` (r, g, b, a, sRGB): 0 to 1 in 8 bits (`colorHex`, the form
 * in which a script's colour reaches Babylon's materials, `materialResolution.ts`' `graphValues`).
 */
export function fileColor(c: Color, out: Float64Array): void {
  out[0] = c.r;
  out[1] = c.g;
  out[2] = c.b;
  out[3] = c.a;
  // (no function a component: one that is not inlined boxes the number it answers)
  for (let i = 0; i < 4; i++) {
    const v = out[i]!;
    out[i] = Math.round((v > 0 ? (v < 1 ? v : 1) : 0) * 255) / 255;
  }
}

/** The colour {@link readColor} read last: r, g, b and a, sRGB. */
const COLOR = new Float64Array(4);
/** Hex texts read before (null: not one): an override that stays is read again whenever another one changes. */
const hexes = new Map<string, Rgba | null>();
const HEXES_MOST = 4096;

/** Reads a value's colour (a colour, a vector, a hex string or an `[r, g, b, a]` list; `materialOverrides.ts` 26 to 29) into {@link COLOR}; false: it is none. */
function readColor(v: MaterialPropertyValue): boolean {
  if (typeof v === "number") return false;
  if (typeof v === "string") {
    let c = hexes.get(v);
    if (c === undefined) {
      if (hexes.size >= HEXES_MOST) hexes.clear();
      hexes.set(v, (c = parseHex(v)));
    }
    if (c === null) return false;
    for (let i = 0; i < 4; i++) COLOR[i] = c[i]!;
  } else if (v instanceof Color) fileColor(v, COLOR);
  else if (Array.isArray(v)) {
    const list = v as readonly number[];
    for (let i = 0; i < 4; i++) COLOR[i] = list[i] ?? 1;
  } else {
    const at = v as { x: number; y: number; z?: number };
    COLOR[0] = at.x;
    COLOR[1] = at.y;
    COLOR[2] = at.z ?? 1;
    COLOR[3] = 1;
  }
  return true;
}

/** What {@link SettingsCopy.set} found beyond the settings' own fields. */
export interface ValueEffects {
  /** The thin glass's transmission the material draws with (0: none): its own, or a `transmission` value's. */
  transmission: number;
  /** A value switched a physical layer on (clearcoat, sheen, iridescence, anisotropy). */
  layers: boolean;
}

/**
 * A copy of `c` whose components are set with nothing made. V8 keeps a field's numbers unboxed while it has held nothing
 * but numbers; a colour its constructor made has held undefined (its fields are declared before they are set), and each
 * number set on it is an object.
 */
function settableColor(c: Color): Color {
  const own = Object.create(Color.prototype) as Color;
  own.r = own.g = own.b = own.a = 0.5; // (first a number that is no whole one: a field that began with those is of another shape)
  own.r = c.r;
  own.g = c.g;
  own.b = c.b;
  own.a = c.a;
  return own;
}

/**
 * A copy of a file's settings that built-in values are set on ({@link set}) and that is brought back to the file's as
 * often as those change ({@link reset}), with nothing made in either. Its colours are its own, the rest (no value reaches
 * into a list or a record of the settings) the file's.
 */
export class SettingsCopy {
  readonly settings: MaterialSettings;
  /**
   * The built-in properties the settings have, by name, as the file gives them. (Kept beside the settings: a number read
   * from a field whose name V8 does not know is boxed at every read.)
   */
  private readonly file = new Map<string, number | string | Color>();

  constructor(readonly of: MaterialSettings) {
    const copy: Record<string, unknown> = { ...of };
    for (const key of Object.keys(copy)) {
      const v = copy[key];
      if (BUILTIN_PROPERTIES.has(key) && (typeof v === "number" || typeof v === "string" || v instanceof Color)) this.file.set(key, v);
      if (v instanceof Color) copy[key] = settableColor(v);
    }
    this.settings = copy as unknown as MaterialSettings;
  }

  /** The copy, as the file has it. */
  reset(): MaterialSettings {
    this.file.forEach(this.restore);
    return this.settings;
  }

  private readonly restore = (v: number | string | Color, key: string): void => {
    const to = this.settings as unknown as Record<string, unknown>;
    if (v instanceof Color) {
      const own = to[key] as Color;
      own.r = v.r;
      own.g = v.g;
      own.b = v.b;
      own.a = v.a;
    } else to[key] = v;
  };

  /**
   * Sets value `v` of built-in property `key` (a script Material's or a renderer's), and the glass and layers it draws
   * with on `effects`, whose `transmission` is the material's own glass until a value sets it
   * (`glassTransmission(base)`, `materialOverrides.ts` 107). A name that is no built-in property does nothing.
   */
  set(key: string, v: MaterialPropertyValue, effects: ValueEffects): void {
    if (key === "transmission" && typeof v === "number" && this.settings.shader !== "hair") effects.transmission = v; // glass, set last over the alpha (153)
    const file = this.file.get(key);
    if (file === undefined) return;
    const fields = this.settings as unknown as Record<string, unknown>;
    if (file instanceof Color) {
      if (!readColor(v)) return;
      const now = fields[key] as Color;
      now.r = COLOR[0]!;
      now.g = COLOR[1]!;
      now.b = COLOR[2]!;
      if (key === "color") now.a = COLOR[3]!; // with its alpha (141); the others rgb alone (`setLinearColor3`)
    } else if (typeof file === "number" && typeof v === "number") {
      fields[key] = v;
      if (v > 0 && LAYERS.includes(key)) effects.layers = true;
    } else if (typeof file === "string" && typeof v === "string") fields[key] = v; // `texture`, `parallax`
  }
}

/** The first four numbers of the slot value {@link slotValue} read last. */
export const SLOT_PARTS = new Float64Array(4);

/**
 * How many numbers slot value `name` has (a vector, colour or list of numbers), its first four in {@link SLOT_PARTS};
 * 0 for none, a number or a string (`materialOverrides.ts` 239 to 259). Allocates nothing.
 */
export function slotValue(values: ReadonlyMap<string, MaterialPropertyValue>, name: string): number {
  const v = values.get(name);
  if (v === undefined || typeof v === "number" || typeof v === "string") return 0;
  if (v instanceof Color) {
    SLOT_PARTS[0] = v.r;
    SLOT_PARTS[1] = v.g;
    SLOT_PARTS[2] = v.b;
    SLOT_PARTS[3] = v.a;
    return 4;
  }
  if (Array.isArray(v)) {
    const list = v as readonly number[];
    for (let i = 0; i < 4 && i < list.length; i++) SLOT_PARTS[i] = list[i]!;
    return list.length;
  }
  const x = v as { x: number; y: number; z?: number };
  SLOT_PARTS[0] = x.x;
  SLOT_PARTS[1] = x.y;
  if (x.z === undefined) return 2;
  SLOT_PARTS[2] = x.z;
  return 3;
}

/** Slot value `name` when it is a number, else undefined (`materialOverrides.ts` 262 to 265). */
export function slotNumber(values: ReadonlyMap<string, MaterialPropertyValue>, name: string): number | undefined {
  const v = values.get(name);
  return typeof v === "number" ? v : undefined;
}

/** Whether a slot value switches a physical layer on (`materialOverrides.ts` 38 to 47, 325 to 327: `dispersion` too). */
export function slotLayers(values: ReadonlyMap<string, MaterialPropertyValue>): boolean {
  for (let i = 0; i < LAYERS.length; i++) {
    const v = values.get(LAYERS[i]!);
    if (typeof v === "number" && v > 0) return true;
  }
  const d = values.get("dispersion");
  return typeof d === "number" && d > 0;
}
