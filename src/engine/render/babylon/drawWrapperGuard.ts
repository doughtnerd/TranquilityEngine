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
 * **One material context per render pass.** Babylon's PBR material hands every submesh its one shared context
 * (`SubMesh.setEffect(effect, defines, material._materialContext)`), so a material drawn by several passes (the main view
 * and its planar reflection views) binds each pass's per-view textures (planar atlas, ambient occlusion, decal buffer,
 * shadow masks) into the same context in turn: its bind groups were looked up and its render bundles recorded again in
 * every pass, every frame. The draw wrapper is already per pass (`SubMesh._getDrawWrapper`): it keeps its own context,
 * as Unreal and Godot keep a view's resources in the view's own binding rather than the material's.
 *
 * Not public API (ADR 0010).
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";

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

type SubMeshSetEffect = (this: SubMesh, effect: Effect | null, defines?: unknown, materialContext?: unknown, resetContext?: boolean) => void;
const subProto = SubMesh.prototype as unknown as { setEffect: SubMeshSetEffect & { perPass?: boolean } };
const subOriginal = subProto.setEffect;
if (subOriginal && !subOriginal.perPass) {
  const perPass: SubMeshSetEffect & { perPass?: boolean } = function (this: SubMesh, effect, defines, _shared, resetContext) {
    // The wrapper's own context (made by the guard above when it has none), not the material's shared one.
    subOriginal.call(this, effect, defines, undefined, resetContext);
  };
  perPass.perPass = true;
  subProto.setEffect = perPass;
}
