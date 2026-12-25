// The `uiWorldCanvas` builtin (ADR 0827 §2.3, ADR 0154): a world-space UI canvas's plane to warm, made with the GUI drawing
// module alone, so the UI plugin's light warm factory (`uiWarm.ts`) asks the host for it and imports no backend. It draws
// nothing and syncs nothing: the UI feature's own drawer (`builtinUI.ts`) draws the canvases once it has loaded.
import type { WarmItem } from "../feature/host";
import type { BuiltinMaker } from "./builtinFacade";
import { worldCanvasWarm } from "./uiWorldCanvas";

/** @internal */
export const make: BuiltinMaker<"uiWorldCanvas"> = ({ babylon: host }) => ({
  sync: () => {},
  dispose: () => {},
  warm: (content) => worldCanvasWarm(host.scene, content) as unknown as WarmItem[],
});
