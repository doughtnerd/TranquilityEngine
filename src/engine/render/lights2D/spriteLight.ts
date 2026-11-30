/**
 * A sprite light's rectangle (ADR 0399): the quad its sprite covers in the light node's local XY, at the sprite's size
 * at the project's pixels per unit (a Light2D has no pixels-per-unit of its own), with the sprite's pivot and slice.
 * The one rule the light pass, the light volumes (ADR 0415), `Light2D.sampleAt` and the editor's gizmo all place a
 * sprite light by, so they agree. While the sprite's texture loads (or with no sprite) there is no quad: callers that
 * need a shape anyway use `SPRITE_LIGHT_FALLBACK`.
 */
import { Assets } from "../../scene/Assets";
import { splitSpriteRef } from "../../scene/importSettings";
import { spriteFrame } from "../spriteFrame";

/** A loaded sprite light's quad. */
export interface SpriteLightQuad {
  /** The sprite's image path (the texture it draws). */
  readonly path: string;
  /** [minX, minY, maxX, maxY] in the light node's local units. */
  readonly box: readonly [number, number, number, number];
  /** [u0, v0, u1, v1]: the sprite's slice of its image. */
  readonly uv: readonly [number, number, number, number];
}

/** The unit square about the node: a sprite light's shape before its sprite has loaded. */
export const SPRITE_LIGHT_FALLBACK: readonly [number, number, number, number] = [-0.5, -0.5, 0.5, 0.5];

/** The quad of the sprite light showing `sprite` (a sprite reference), or null while its texture loads or with none. */
export function spriteLightQuad(sprite: string, textureSize: (path: string) => readonly [number, number] | null, pixelsPerUnit: number): SpriteLightQuad | null {
  const { path, slice } = splitSpriteRef(sprite);
  if (!path) return null;
  const size = textureSize(path);
  if (!size) return null;
  const f = spriteFrame(Assets.importSettings(path), slice, size[0], size[1], { component: 0, project: pixelsPerUnit });
  const [w, h] = f.size, [px, py] = f.pivot;
  return { path, box: [-px * w, -py * h, (1 - px) * w, (1 - py) * h], uv: f.uv ?? [0, 0, 1, 1] };
}
