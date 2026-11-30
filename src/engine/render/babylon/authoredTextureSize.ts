/**
 * A loaded texture asset's authored size in pixels (ADR 0119, 0559): the import sidecar's `sourceSize` when a build
 * shrank the image, else the texture's own. The renderer's `textureSize`, the quad batches and sprites ask here, so a
 * shrunk image keeps its authored size everywhere it is measured.
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Assets } from "../../scene/Assets";
import { authoredSize, type ImportSettings } from "../../scene/importSettings";

/**
 * The authored `[width, height]` of `texture`, loaded from the asset at `path`. `settings`: the asset's import settings
 * when the caller has already looked them up (sprites read them for slices too, every sync), else they're looked up.
 */
export function authoredTextureSize(path: string, texture: BaseTexture, settings: ImportSettings = Assets.importSettings(path)): [number, number] {
  const base = texture.getBaseSize();
  return authoredSize(settings, base.width, base.height);
}
