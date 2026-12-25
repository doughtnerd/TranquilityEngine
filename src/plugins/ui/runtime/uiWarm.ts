// The UI plugin's light warm-up (ADR 0080, 0154): a world-space canvas's plane, made by the host's `uiWorldCanvas` drawer, so
// a scene load warms world UI before the UI feature (Yoga, the font, a live GUI layer) has loaded: the canvas may be in a
// prefab that hasn't spawned yet.
import { defineRenderFeature, type RenderWarmFactory } from "../../../engine/render/feature";

/** @internal What the renderer warms world UI with until the UI feature has loaded. */
export const createUIWarm: RenderWarmFactory = defineRenderFeature((host): ReturnType<RenderWarmFactory> => {
  const canvas = host.makeBuiltin("uiWorldCanvas", {});
  return { warm: (content) => canvas.warm!(content) };
});
