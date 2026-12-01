/**
 * Scene format 5 → 6 (ADR 0657): a WaterSurface's `wakeMode` (ADR 0459) becomes `interaction`. `"off"` stays `"off"`;
 * `"trail"` and `"field"` (both wakes kept, as the field near the camera and trails beyond it) become `"auto"`, the
 * graphics tier's water quality. Every `engine.WaterSurface` field `wakeMode`, on a node, in a prefab instance's
 * override, an added component or an added node (the walk is `sceneFileWalk.ts`, ADR 0279), moves; a component that
 * already has `interaction` keeps it.
 *
 * Pure and synchronous, so it runs wherever scene files are read (editor, game, server, rewrite CLI).
 */
import type { SceneFile } from "./SceneLoader";
import { mapSceneFile, renameField } from "./sceneFileWalk";

const WATER_SURFACE = "engine.WaterSurface";

/** The migration itself (registered by `SceneLoader` from version 5). */
export function migrateWaterWakeMode(file: SceneFile): SceneFile {
  return mapSceneFile(file, {
    field: (component, field, value) => {
      if (component !== WATER_SURFACE || field !== "wakeMode") return value;
      return renameField("interaction", value === "off" ? "off" : "auto");
    },
  });
}
