// The `meshes` builtin (ADR 0827 §2.3): `BabylonMeshes` from the renderer's shared services (the material library, the
// probe lookup, the scene view's visibility tools from the render policy, and its lightmap debug view, ADR 0690 §8), as the
// Meshes plugin built it. Loaded by `hostBuiltins.ts` on first need.
import { facade, type BuiltinMaker } from "./builtinFacade";
import { BabylonMeshes } from "./meshes";

/** @internal */
export const make: BuiltinMaker<"meshes"> = ({ babylon: host }) =>
  facade(
    host,
    new BabylonMeshes({
      scene: host.scene,
      materials: host.materials,
      decals: host.decals, // streamed cells' static decal projectors (ADR 0786 T14)
      probes: host.probes,
      reflected: (count) => host.probes.reflected(count),
      sceneVisibility: () => host.policy().sceneVisibility,
      // The scene view's lightmap debug view (ADR 0690 §8): only while the World is the editor's scene view.
      lightmapDebug: () => {
        const p = host.policy();
        return p.sceneView ? p.lightmapDebug : null;
      },
    }),
  );
