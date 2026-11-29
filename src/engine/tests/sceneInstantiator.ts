// Thumbnail tests' scene files (ADR 0505): instantiated through the editor runtime, as the editor's thumbnail renderer
// instantiates them (problems ignored).
import { instantiateDocument, instantiateNodes } from "../editor";
import type { SceneInstantiator } from "../render/previewTypes";

export const editorScenes: SceneInstantiator = {
  document: (world, file, path) => instantiateDocument(world, file, path, { onProblem: () => undefined }),
  nodes: (world, file, path) => void instantiateNodes(world, file, world.root, path, { onProblem: () => undefined }),
};
