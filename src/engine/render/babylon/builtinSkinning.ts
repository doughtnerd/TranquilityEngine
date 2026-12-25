// The `skinning` builtin (ADR 0827 §2.3, ADR 0370 "Rendering"): skinning's drawer is a port, not a feature. The Animation
// plugin's sync (which knows `SkinnedMeshRenderer`s, skeletons and their matrices) drives the backend's skinned draws
// (`BabylonSkinnedMeshes`); here each draw's mesh is named by a drawable handle (adopted: the draw disposes its own mesh,
// and its handle is freed with it), so the plugin's casters and drawings carry handles. The draws are handed to the
// plugin's `feature` (`SkinningBuiltinOptions`) and freed after the feature's own `dispose`. Loaded by `hostBuiltins.ts`
// on first need, so games without SkinnedMeshRenderers never download it.
import type { RenderFeature } from "../feature/host";
import type { DrawableId } from "../feature/ids";
import type { SkinnedDraw, SkinnedDraws } from "../skinning/skinnedDraws";
import type { BuiltinMaker } from "./builtinFacade";
import type { BabylonDrawables } from "./hostDrawables";
import { BabylonSkinnedMeshes } from "./skinnedMeshes";

/** The backend's skinned draws with each draw's mesh named by a drawable handle. */
function drawableDraws(draws: BabylonSkinnedMeshes, drawables: BabylonDrawables): SkinnedDraws<DrawableId> {
  return {
    get executor() {
      return draws.executor;
    },
    palette: (label) => draws.palette(label),
    create(source, name): SkinnedDraw<DrawableId> {
      const d = draws.create(source, name);
      const id = drawables.adopt(d.mesh);
      if (id === null) {
        d.dispose();
        throw new Error("[myco] skinning: the drawable reserve is exhausted");
      }
      return {
        mesh: id,
        source: d.source,
        get lost() {
          return d.lost;
        },
        setPalette: (palette) => d.setPalette(palette),
        setMorphWeights: (weights) => d.setMorphWeights(weights),
        dispatch: () => d.dispatch(),
        setWorldMatrix: (matrix, offset) => d.setWorldMatrix(matrix, offset),
        setBounds: (box) => d.setBounds(box),
        setEnabled: (enabled) => d.setEnabled(enabled),
        setShadows: (cast, receive) => d.setShadows(cast, receive),
        setLayer: (layer) => d.setLayer(layer),
        setMaterials: (request) => d.setMaterials(request),
        dispose: () => {
          drawables.free(id);
          d.dispose();
        },
      };
    },
    endDispatches: () => draws.endDispatches(),
    dispose: () => draws.dispose(),
  };
}

/** `feature` with `after` run once, after its own `dispose`. */
function disposingAfter(feature: RenderFeature, after: () => void): RenderFeature {
  const dispose = feature.dispose;
  let disposed = false;
  feature.dispose = () => {
    if (disposed) return;
    disposed = true;
    dispose.call(feature);
    after();
  };
  return feature;
}

/** @internal */
export const make: BuiltinMaker<"skinning"> = ({ babylon: host, drawables }, options) => {
  const draws = new BabylonSkinnedMeshes({ scene: host.scene, materials: host.materials });
  return disposingAfter(options.feature(drawableDraws(draws, drawables)), () => draws.dispose());
};
