// The UI plugin's render feature (ADR 0140): the engine's own `ui` drawer (ADR 0827 §2.3: UICore laid out and drawn, with
// its host made from the renderer's services and the UI side of the draw contract, `uiDrawProvider`, ADR 0505, ADR 0154),
// asked of the render host by key. Loaded the first time a World has UI (ADR 0083), so Yoga and the GUI drawing stay out
// of games without it. No backend type here (ADR 0827 stage (a), task A7).
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";
import { uiDrawProvider } from "../../../engine/ui/drawProvider";

/** @internal Loads the bundled font first (text isn't measured in a fallback font), then gives the factory. */
export async function loadUIFeature(): Promise<RenderFeatureFactory> {
  await uiDrawProvider.ready();
  return defineRenderFeature((host) => host.makeBuiltin("ui", {}));
}
