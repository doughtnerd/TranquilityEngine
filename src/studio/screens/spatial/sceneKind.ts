// The test scene document kind (ADR 0347 `*.audioscene.json`): the engine's lenient parse and writer, the folder new scenes
// go in, and what a scene names (its references). The Studio registers it once per page (no plugin does).
import { formatJson } from "../../../engine/core/jsonText";
import { assetKinds } from "../../../editor/contributions";
import { audioTestSceneToJson, emptyAudioTestScene, parseAudioTestScene, testSceneReferences } from "../../../engine/audio/spatial/testScene";
import { AUDIO_SCENE_SUFFIX, type AudioTestScene } from "../../../engine/audio/spatial/testSceneTypes";

/** The test scene document kind (ADR 0347 `*.audioscene.json`); the Studio registers it (no plugin does). */
export const SCENE_KIND = "audioScene";
/** Where new scenes go when the project has the folder. */
export const SCENE_FOLDER = "audio/scenes";

const SCENE_ICON = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z";

/** Register the test scene kind once per page: the engine's lenient parse and writer, and what a scene names. */
export function ensureSceneKind(): void {
  if (assetKinds.get(SCENE_KIND)) return;
  assetKinds.register({
    id: SCENE_KIND,
    extensions: [AUDIO_SCENE_SUFFIX],
    label: "Test scene",
    icon: SCENE_ICON,
    folder: SCENE_FOLDER,
    format: {
      parse: (raw, path) => {
        const read = parseAudioTestScene(raw, path);
        return { value: read.scene, problems: read.problems.map((message) => ({ message })) };
      },
      format: (value: AudioTestScene) => formatJson(audioTestSceneToJson(value)),
      empty: emptyAudioTestScene,
      writeDelay: 200,
    },
    references: {
      extensions: [AUDIO_SCENE_SUFFIX],
      read: (_path, text) => {
        try {
          return [...new Set(testSceneReferences(parseAudioTestScene(JSON.parse(text)).scene).map((r) => r.path))];
        } catch {
          return [];
        }
      },
    },
  });
}
