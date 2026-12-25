// The `ui` builtin (ADR 0827 §2.3): `BabylonUIFeature` (UICore laid out and drawn with Babylon GUI) with its host made from
// the renderer's core host, as the UI plugin built it (ADR 0154), and the UI side of the draw contract (`uiDrawProvider`,
// ADR 0505). The bundled font must be ready first (`uiDrawProvider.ready()`, which the plugin awaits before giving its
// factory). Loaded by `hostBuiltins.ts` on first need, so Yoga and Babylon GUI stay out of games without UI.
import { uiDrawProvider } from "../../ui/drawProvider";
import { facade, type BuiltinMaker } from "./builtinFacade";
import { BabylonUIFeature } from "./uiFeature";

/** @internal */
export const make: BuiltinMaker<"ui"> = ({ babylon: host }) =>
  facade(
    host,
    BabylonUIFeature.fromHost({
      scene: host.scene,
      ui: uiDrawProvider,
      texture: (ref) => host.materials.loadTexture(ref),
      viewCamera: () => host.viewCamera(),
      interactive: () => !host.policy().sceneView, // the editor's scene view: clicks select, they don't press buttons
      previewRect: () => host.previewRect(),
      exposure: () => host.exposure(),
      canvasSize: () => {
        const grid = host.pixelGrid();
        return { cssW: grid.width, cssH: grid.height, pixelRatio: grid.pixelRatio };
      },
      setFrameUI: (draw) => host.setScreenLayer(draw),
      setFramePreviewUI: (draw) => host.setPreviewLayer(draw),
    }),
  );
