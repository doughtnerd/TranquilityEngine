/**
 * @internal Material values layered over a material, renderer-neutral (ADR 0049, 0107, 0371; task D21′): the one model
 * of what a script `Material`'s values and a `MeshRenderer`'s property overrides do to a built-in material, and what a
 * renderer's slot overrides do to the surface a slot draws. The core frame's material rows (`materialRows.ts`) write
 * their result; nothing here knows of a renderer's objects.
 *
 * Read from Babylon's backend (`render/babylon/materialOverrides.ts`, the library's adapter), each rule with its line:
 * - **Built-in values** ({@link applyBuiltinValues}: a script Material's, a renderer's overrides; sRGB colours, degrees):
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
import { parseHex } from "../../../core/colorSpace";
import { Color } from "../../../core/math";
import type { MaterialSettings } from "../../../scene/material";
import type { GraphValue } from "../../../scene/shaderGraph";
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

/** A value's colour (a hex string or an `[r, g, b, a]` list), or null (`materialOverrides.ts` 26 to 29). */
export function valueColor(v: GraphValue | undefined): Color | null {
  if (Array.isArray(v)) return Color.from(v as number[]);
  return typeof v === "string" && parseHex(v) ? Color.from(v) : null;
}

/** What {@link applyBuiltinValues} found beyond the settings' own fields. */
export interface ValueEffects {
  /** The thin glass's transmission the material draws with (0: none): its own, or a `transmission` value's. */
  transmission: number;
  /** A value switched a physical layer on (clearcoat, sheen, iridescence, anisotropy). */
  layers: boolean;
}

/** A deep copy of `s`: its colours and lists are its own, so values set on it leave the file's settings alone. */
export function copySettings(s: MaterialSettings): MaterialSettings {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(s)) {
    const v = (s as unknown as Record<string, unknown>)[key];
    out[key] = v instanceof Color ? v.clone() : Array.isArray(v) ? [...v] : v !== null && typeof v === "object" ? { ...v } : v;
  }
  return out as unknown as MaterialSettings;
}

/**
 * Sets built-in `values` (a script Material's or a renderer's, as material-file data: `graphValues`) on `s` in place,
 * and the glass and layers they draw with on `effects`. `effects.transmission` is read first as the material's own
 * glass (`glassTransmission(base)`, `materialOverrides.ts` 107). Names that are not built-in properties do nothing.
 */
export function applyBuiltinValues(s: MaterialSettings, values: Readonly<Record<string, GraphValue>>, effects: ValueEffects): void {
  const hair = s.shader === "hair";
  const fields = s as unknown as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!BUILTIN_PROPERTIES.has(key)) continue;
    const v = values[key];
    if (key === "texture") {
      if (typeof v === "string") s.texture = v;
      continue;
    }
    if (key === "transmission" && typeof v === "number" && !hair) effects.transmission = v; // glass, set last over the alpha (153)
    const now = fields[key];
    if (now instanceof Color) {
      const c = valueColor(v);
      if (c === null) continue;
      if (key === "color") fields[key] = c; // with its alpha (141)
      else {
        // rgb alone (`setLinearColor3`)
        now.r = c.r;
        now.g = c.g;
        now.b = c.b;
      }
    } else if (typeof now === "number" && typeof v === "number") {
      fields[key] = v;
      if (v > 0 && LAYERS.includes(key)) effects.layers = true;
    } else if (typeof now === "string" && typeof v === "string") fields[key] = v; // `parallax`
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
