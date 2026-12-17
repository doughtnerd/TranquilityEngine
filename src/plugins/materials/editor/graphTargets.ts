// What the editor calls each shader graph target (ADR 0047, 0052, 0415, 0676): the Shader Graph toolbar's Target list and the
// graph's Inspector summary read the same names.
import type { ShaderGraphTarget } from "../../../engine/scene/shaderGraph";

/** Each target's name, in the order the Target list shows them. */
export const GRAPH_TARGET_LABELS: Readonly<Record<ShaderGraphTarget, string>> = {
  lit: "Lit",
  physical: "Physical",
  hair: "Hair",
  skin: "Skin",
  eye: "Eye",
  subsurface: "Subsurface",
  decal: "Decal",
  unlit: "Unlit",
  "sprite-lit": "Sprite Lit",
  "sprite-unlit": "Sprite Unlit",
  "sprite-custom-lit": "Sprite Custom Lit",
  fog: "Fog",
};
