/**
 * The UI side of the draw contract (ADR 0505): what the UI plugin hands a drawing backend so the backend makes cores
 * and follows font loading without importing the UI core. The renderer's UI feature takes it through its host.
 */
import type { UIDrawProvider } from "./draw/contract";
import { fontEpoch, loadBundledFont, onFontLoaded } from "./fonts";
import { UICore } from "./UICore";

export const uiDrawProvider: UIDrawProvider<UICore> = {
  createCore: (setup) => new UICore(setup),
  ready: loadBundledFont,
  fontEpoch,
  onFontLoaded,
};
