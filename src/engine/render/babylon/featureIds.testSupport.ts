// Tests' side of the hooks' ids (ADR 0827 A2): what the renderer's feature set does with a feature's ids, for tests that
// drive a feature's hooks directly. Built on the backend's own resolvers (`drawableIds.ts`, `featureViews.ts`).
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { DrawableId } from "../feature/ids";
import type { ViewInfo } from "../feature/view";
import type { VisibilityView } from "../visibility/types";
import { meshOfDrawable, MeshSink } from "./drawableIds";
import { viewInfoOf } from "./featureViews";
import type { Sink } from "./refill";

/** A sink of a hook's ids that puts their meshes in `out`, as the feature set does for the views and shadow passes. */
export function meshesInto(out: Sink<AbstractMesh>): Sink<DrawableId> {
  return new MeshSink().into(out);
}

/** The meshes a drawn shape's drawables name (each must still name one). */
export function meshesOfIds(ids: readonly DrawableId[]): AbstractMesh[] {
  return ids.map((id) => {
    const mesh = meshOfDrawable(id);
    if (!mesh) throw new Error(`drawable ${id} names no mesh`);
    return mesh;
  });
}

/** The mesh a drawn quad's drawable names. */
export function meshOfId(id: DrawableId): AbstractMesh {
  return meshesOfIds([id])[0]!;
}

/** A view's `ViewInfo` as the renderer fills it for `camera` (null without a camera: a probe capture's). */
export function viewFor(camera: TargetCamera | null, visibility?: VisibilityView): ViewInfo | null {
  return camera ? viewInfoOf(camera, visibility) : null;
}
