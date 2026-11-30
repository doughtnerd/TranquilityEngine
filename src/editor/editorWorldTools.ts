// What the editor adds to a new Editor World (ADR 0026, 0138, 0562): the scene camera and the viewport's tools
// (selection, gizmos, the play gizmos, the scene view, its theme, UI outlines and handles, plugins' scene-view tools),
// which live under the World root outside the edited scene so they keep running, and the debug and end-to-end test
// hooks on `window`. The session calls it once per World and the returned function removes it all.
import { GameObject, type Engine } from "../engine";
import { viewport } from "../engine/editor";
import { installSceneView } from "./cameraPreview";
import { pathKey } from "./document";
import { installGizmo } from "./gizmo";
import { OrbitCamera } from "./OrbitCamera";
import { installPlayGizmos } from "./playGizmos";
import { openScene, playing, sceneCamera, viewMode } from "./state";
import { installUIHandles } from "./uiHandles";
import { installUIElementOutline } from "./uiOutline";
import { installViewportSelection } from "./viewportSelection";
import { installViewportTheme } from "./viewportTheme";
import { installViewportTools } from "./viewportTools";

/** Debug and end-to-end test hook: where a document node (by path key) is on the viewport canvas, or null. */
function nodeRect(key: string): { left: number; top: number; right: number; bottom: number } | null {
  const scene = openScene.peek(), root = scene?.sync.sceneNode;
  if (!scene || !root) return null;
  const rects = viewport(scene.sync.world).screenBounds(root)
    .filter((b) => {
      const path = scene.sync.pathOf(b.node);
      return path !== null && pathKey(path) === key;
    })
    .map((b) => b.rect);
  if (rects.length === 0) return null;
  return {
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  };
}

/** Add the scene camera, the viewport's tools and the debug hooks to `engine`'s World; returns what removes them. */
export function installEditorWorldTools(engine: Engine): () => void {
  const orbit = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
  orbit.mode = viewMode.value;
  sceneCamera.value = orbit;
  const disposers = [installViewportSelection(engine, orbit), installGizmo(engine), installPlayGizmos(playing), installSceneView(engine), installViewportTheme(engine), installUIElementOutline(engine), installUIHandles(engine), installViewportTools(engine)]; // plugins' scene-view tools (ADR 0138)
  // Debug and end-to-end test hooks.
  Object.assign(window, { engine, orbit, overlayHandles: () => viewport(engine.world).overlayHandles(), nodeRect });
  return () => {
    for (const d of disposers) d();
    sceneCamera.value = null;
  };
}
