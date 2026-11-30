/**
 * A render texture asset's size as the project holds it now (ADR 0109, 0558): read through `Assets` and the lenient
 * parser, so a camera's maths (`Camera`) and the Babylon pool (`babylon/renderTextures.ts`) agree on the shape a
 * camera with a `targetTexture` draws at. Parsed once per asset value (the editor replaces the value on a change).
 */
import { Assets, normalizeAssetPath } from "../scene/Assets";
import { parseRenderTexture } from "./renderTexture";

export interface RenderTextureSize {
  readonly width: number;
  readonly height: number;
}

const parsed = new WeakMap<object, RenderTextureSize>();

/** The pixel size of the render texture asset at `path` (`asset:` optional), or null when it isn't in the project. */
export function renderTextureSize(path: string): RenderTextureSize | null {
  const key = normalizeAssetPath(path);
  if (!key) return null;
  let raw: unknown;
  try {
    raw = Assets.has(key) ? Assets.json(key) : undefined;
  } catch {
    return null;
  }
  if (raw === undefined) return null;
  if (typeof raw === "object" && raw !== null) {
    const hit = parsed.get(raw);
    if (hit) return hit;
  }
  const { width, height } = parseRenderTexture(raw).settings;
  const size = { width, height };
  if (typeof raw === "object" && raw !== null) parsed.set(raw, size);
  return size;
}
