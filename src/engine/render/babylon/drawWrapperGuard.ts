/**
 * Babylon 9.32 clears a submesh's material context when its material changes (`AbstractMesh._setMaterial` →
 * `_unBindEffect` → `SubMesh.setEffect(null)`), on the draw wrapper of whichever render pass is current. When that is
 * a shadow map's pass, the shadow generator later gives the same wrapper its depth effect (`DrawWrapper.setEffect`,
 * which never makes a context) and draws with it: on WebGPU every frame then threw "Invalid call to enableEffect: the
 * materialContext property is empty!" from the shadow pass, and nothing after it drew (the exported tech demo showed
 * only its clear colour).
 *
 * This gives a wrapper that gets an effect without a material context a new one, as `new DrawWrapper(engine)` does. A
 * material that binds its own context (`SubMesh.setEffect(effect, defines, context)`) replaces it straight after.
 * Imported for its effect by `enginePbr.ts`.
 *
 * Not public API (ADR 0010).
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";

type SetEffect = (this: DrawWrapper, effect: Effect | null, ...rest: unknown[]) => void;
const proto = DrawWrapper.prototype as unknown as { setEffect: SetEffect & { guarded?: boolean } };
const original = proto.setEffect;
if (original && !original.guarded) {
  const guarded: SetEffect & { guarded?: boolean } = function (this: DrawWrapper, effect, ...rest) {
    original.call(this, effect, ...rest);
    if (effect && !this.materialContext) this.materialContext = effect.getEngine().createMaterialContext();
  };
  guarded.guarded = true;
  proto.setEffect = guarded;
}
