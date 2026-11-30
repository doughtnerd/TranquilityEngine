/**
 * A loaded texture asset's authored size in pixels (ADR 0119, 0559): the import sidecar's `sourceSize` when a build
 * shrank the image, else the texture's own. The renderer's `textureSize`, the quad batches and sprites ask here, so a
 * shrunk image keeps its authored size everywhere it is measured.
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Assets } from "../../scene/Assets";
import { authoredSize } from "../../scene/importSettings";

/** The authored `[width, height]` of `texture`, loaded from the asset at `path`. */
export function authoredTextureSize(path: string, texture: BaseTexture): [number, number] {
  const base = texture.getBaseSize();
  return authoredSize(Assets.importSettings(path), base.width, base.height);
}
