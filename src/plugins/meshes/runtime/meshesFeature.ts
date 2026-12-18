// The Meshes plugin's render feature (ADR 0140): `BabylonMeshes` built from the renderer's shared
// services (the material library, the probe lookup, the scene view's visibility tools from the render
// policy, and its lightmap debug view, ADR 0690 §8). Loaded on demand (before the renderer starts: it's eager), so Babylon stays out of `myco`.
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { BabylonMeshes } from "../../../engine/render/babylon/meshes";

/** @internal Builds the feature from the renderer's shared services. */
export const createMeshesFeature: BabylonFeatureFactory = (host) =>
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
  });
