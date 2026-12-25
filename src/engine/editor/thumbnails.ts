/**
 * The editor's asset previews (ADR 0061, 0505, 0548): the thumbnail renderer, whose scene files are instantiated as
 * the editor instantiates documents, and the live preview renderers (Babylon.js, ADR 0075, 0081; see
 * render/previewRouting.ts).
 */
import { createThumbnailRenderer as createRenderer } from "../render/previewRouting";
import type { SceneInstantiator, ThumbnailRendererApi } from "../render/previewTypes";
import { instantiateDocument, instantiateNodes } from "./sceneNodes";

/** The web host's canvas-to-surface conversion: the editor's DOM canvases reach the renderer through it (ADR 0827 §2.5). */
export { surfaceOf } from "../render/webSurface";
export { MaterialPreview, NodePreviewRenderer, loadParticleEffectPreview, type PreviewMesh } from "../render/previewRouting";
export type { ParticleEffectPreviewApi as ParticleEffectPreview, PreviewBackground } from "../render/previewTypes";
export type { BakedImpostor, PosedPreviewSpec, ThumbnailKind, ThumbnailPreview, ThumbnailRendererApi as ThumbnailRenderer } from "../render/previewTypes";

/** Thumbnails' scene files (ADR 0505): instantiated as the editor does, problems ignored (a thumbnail shows what loads). */
const thumbnailScenes: SceneInstantiator = {
  document: (world, file, path) => instantiateDocument(world, file, path, { onProblem: () => undefined }),
  nodes: (world, file, path) => void instantiateNodes(world, file, world.root, path, { onProblem: () => undefined }),
};

/** The editor's asset thumbnail renderer (one offscreen GPU context), loaded the first time it's needed, its scenes instantiated as above. */
export function createThumbnailRenderer(size?: number): Promise<ThumbnailRendererApi> {
  return createRenderer(thumbnailScenes, size);
}
