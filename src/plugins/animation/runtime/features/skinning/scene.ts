// The Animation plugin's side of skinned drawing (ADR 0370; ADR 0827 task A8): its SkinnedMeshRenderers and Skeletons, and
// the skeleton instances' matrices (T17's `skeletonInstances.ts`, a view of the animation runtime's wasm memory), as the
// skinning sync reads them (`SkinnedScene`, `sync.ts`). `register.ts` hands it to the render feature, which imports none
// of the plugin's runtime itself.
import type { Component } from "../../../../../engine/core/Component";
import type { GameObject } from "../../../../../engine/core/GameObject";
import { Skeleton } from "../../components/Skeleton";
import { SkinnedMeshRenderer } from "../../components/SkinnedMeshRenderer";
import { skinningMatrices, skinningVersion } from "../../skeletonInstances";
import type { SkinnedRenderer, SkinnedScene, SkinningMatrixSource } from "./sync";

/** @internal The skeleton instances' matrices. */
export const SKELETON_MATRICES: SkinningMatrixSource = { matrices: skinningMatrices, version: skinningVersion };

/** @internal The World's SkinnedMeshRenderers and Skeletons, with `matrices` (the skeleton instances' by default). */
export function skinnedScene(matrices: SkinningMatrixSource = SKELETON_MATRICES): SkinnedScene {
  return {
    renderers: (world) => world._componentsOfType(SkinnedMeshRenderer),
    isRenderer: (c: Component): c is SkinnedRenderer => c instanceof SkinnedMeshRenderer,
    skeletonOf: (r): GameObject | null => r.skeleton ?? r.node.getComponentInParent(Skeleton)?.node ?? null,
    matrices,
  };
}

/** @internal What the render feature draws from. */
export const SKINNED_SCENE: SkinnedScene = skinnedScene();
