/**
 * The Babylon adapter of the shader slots (ADR 0827 §2.4, §6.2): a `SlotContribution`, the backend-neutral form of a
 * plugin's shader code, as the entries Babylon's material plugins hand over (`getCustomCode`, `getUniforms`). A named
 * point goes through `pbrInjections` (ADR 0222), a whole-stage slot to Babylon's `CUSTOM_*` point of that name, in the
 * order the contribution lists them, so a plugin whose code moves into a contribution gives Babylon the same entries, in
 * the same order, and Babylon composes the same shader text.
 *
 * Not public API (ADR 0010).
 */
import type { SlotContribution, SlotName, SlotStage, UniformType } from "../feature/slots";
import { PBR_POINTS, pbrInjections, type PbrLanguage, type PbrPoint } from "./pbrInjection";

/** The whole-stage slots and the Babylon point each is. */
const WHOLE_STAGE: { readonly [slot: string]: { readonly stage: SlotStage; readonly point: string } } = {
  "vertex.definitions": { stage: "vertex", point: "CUSTOM_VERTEX_DEFINITIONS" },
  "vertex.position": { stage: "vertex", point: "CUSTOM_VERTEX_UPDATE_POSITION" },
  "vertex.world": { stage: "vertex", point: "CUSTOM_VERTEX_UPDATE_WORLDPOS" },
  "vertex.end": { stage: "vertex", point: "CUSTOM_VERTEX_MAIN_END" },
  "fragment.top": { stage: "fragment", point: "CUSTOM_FRAGMENT_BEGIN" },
  "fragment.definitions": { stage: "fragment", point: "CUSTOM_FRAGMENT_DEFINITIONS" },
  "fragment.begin": { stage: "fragment", point: "CUSTOM_FRAGMENT_MAIN_BEGIN" },
  "fragment.metallicRoughness": { stage: "fragment", point: "CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS" },
  "fragment.beforeLights": { stage: "fragment", point: "CUSTOM_FRAGMENT_BEFORE_LIGHTS" },
  "fragment.alpha": { stage: "fragment", point: "CUSTOM_FRAGMENT_UPDATE_ALPHA" },
  "fragment.beforeFinalColor": { stage: "fragment", point: "CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION" },
  "fragment.beforeFog": { stage: "fragment", point: "CUSTOM_FRAGMENT_BEFORE_FOG" },
  "fragment.beforeOutput": { stage: "fragment", point: "CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR" },
  "fragment.end": { stage: "fragment", point: "CUSTOM_FRAGMENT_MAIN_END" },
};

/** The slot each of Babylon's `CUSTOM_*` points is (the move script's map, `tools/render-core-stages/`). */
export const SLOT_OF_CUSTOM_POINT: { readonly [point: string]: SlotName } = Object.fromEntries(Object.entries(WHOLE_STAGE).map(([slot, w]) => [w.point, slot as SlotName]));

/**
 * The entries for Babylon's `getCustomCode` that put `contribution`'s code in the `shader` of `language`, or null when
 * it has none there. A slot's code is its `wgsl`, or for GLSL its `glsl` (its `wgsl` when `glsl` is left out); a slot
 * with null for the language adds nothing. The same slot twice at one layer throws, as would a key given twice: the
 * second would silently replace the first.
 */
export function slotInjections(contribution: SlotContribution, shader: SlotStage, language: PbrLanguage): { [key: string]: string } | null {
  const entries: { [key: string]: string } = {};
  let any = false;
  for (const code of contribution.slots) {
    const whole = WHOLE_STAGE[code.slot];
    const stage = whole ? whole.stage : PBR_POINTS[code.slot as PbrPoint];
    if (!stage) throw new Error(`contribution "${contribution.owner}" names the slot "${code.slot}", which Babylon's shaders have no point for`);
    if (stage !== shader) continue;
    const text = language === "wgsl" || code.glsl === undefined ? code.wgsl : code.glsl;
    if (text === null) continue;
    const add = whole ? { [whole.point]: plain(contribution.owner, code.slot, text) } : pbrInjections(language, shader, { [code.slot as PbrPoint]: text }, code.layer ? { layer: code.layer } : {});
    for (const key of Object.keys(add)) {
      if (key in entries) throw new Error(`contribution "${contribution.owner}" gives the slot "${code.slot}" twice at one layer`);
      entries[key] = add[key]!;
      any = true;
    }
  }
  return any ? entries : null;
}

/** A whole-stage slot takes plain text: Babylon puts it in as given. */
function plain(owner: string, slot: string, text: string | { before?: string; after?: string }): string {
  if (typeof text !== "string") throw new Error(`contribution "${owner}": the slot "${slot}" takes plain text, not text before and after`);
  return text;
}

/** Babylon's name and size, in floats, of a uniform type its material plugins declare (`MaterialPluginManager`). */
const BABYLON_UNIFORM: { readonly [T in UniformType]?: { readonly type: string; readonly size: number } } = {
  f32: { type: "float", size: 1 },
  vec2f: { type: "vec2", size: 2 },
  vec3f: { type: "vec3", size: 3 },
  vec4f: { type: "vec4", size: 4 },
  mat4x4f: { type: "mat4", size: 16 },
};

/**
 * `contribution`'s uniforms as Babylon's `getUniforms` declares them, in its order (the uniform block's layout and the
 * declarations Babylon writes follow it). A type Babylon's plugins can't declare throws.
 */
export function slotUniforms(contribution: SlotContribution): { name: string; size: number; type: string }[] {
  return (contribution.uniforms ?? []).map((u) => {
    const b = BABYLON_UNIFORM[u.type];
    if (!b) throw new Error(`contribution "${contribution.owner}": Babylon's material plugins declare no uniform of type ${u.type} ("${u.name}")`);
    return { name: u.name, size: b.size, type: b.type };
  });
}
