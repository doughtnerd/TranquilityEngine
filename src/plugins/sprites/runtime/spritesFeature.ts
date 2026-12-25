// The Sprites plugin's render feature (ADR 0140): the host's `sprites` built-in drawer (ADR 0827 §2.3), which draws the
// SpriteRenderers from the renderer's shared services (quad batches, 2D materials, the texture library). Loaded on demand
// (before the renderer starts: it's eager), so no backend is in `myco`. Names no backend.
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";

/** @internal Builds the feature from the host's `sprites` drawer. */
export const createSpritesFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("sprites", {}));
