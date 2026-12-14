/**
 * Babylon 9.32 miscounts who holds a frame graph's history textures (last frame's image and this frame's, swapped each
 * frame: temporal anti-aliasing, global illumination's accumulation, the volumetric fog's). A render target counts
 * itself as a holder of the texture it is made with (`FrameGraphRenderTarget`), then takes the pair's other one, and the
 * other again each frame (`FrameGraphTextureManager._updateHistoryTextures`), without moving the count. Disposed, it
 * gives back the one it has then: when that isn't the one it was counted on, that one is never freed. So every rebuild
 * of the frame graph (a quality tier switch, a resize) could leave a full-size texture per history behind, for the
 * engine's life.
 *
 * This moves the count with the texture. Imported for its effect by `frameGraph.ts`.
 *
 * Not public API (ADR 0010).
 */
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import type { FrameGraphRenderTarget } from "@babylonjs/core/FrameGraph/frameGraphRenderTarget.js";
import { FrameGraphTextureManager } from "@babylonjs/core/FrameGraph/frameGraphTextureManager.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";

/** A history's two textures, which of them is drawn into now, and the render targets drawing into it. */
interface History {
  readonly textures: (InternalTexture | null)[];
  index: number;
  readonly references: { renderTargetWrapper: RenderTargetWrapper; textureIndex: number }[];
}
interface Internals {
  readonly _historyTextures: Map<number, History>;
  createRenderTarget(...args: unknown[]): FrameGraphRenderTarget;
  _updateHistoryTextures(): void;
}
const proto = FrameGraphTextureManager.prototype as unknown as Internals & { historyGuarded?: boolean };

if (!proto.historyGuarded) {
  proto.historyGuarded = true;

  const create = proto.createRenderTarget;
  proto.createRenderTarget = function (this: Internals, ...args) {
    const before = new Map<History, number>();
    for (const h of this._historyTextures.values()) before.set(h, h.references.length);
    const made = create.apply(this, args);
    // Made counted on the read side (`getTextureFromHandle`), holding the write side.
    for (const [h, n] of before) {
      for (let i = n; i < h.references.length; i++) {
        h.textures[h.index]?.incrementReferences();
        h.textures[h.index ^ 1]?.dispose();
      }
    }
    return made;
  };

  proto._updateHistoryTextures = function (this: Internals) {
    for (const h of this._historyTextures.values()) {
      h.index ^= 1;
      const next = h.textures[h.index];
      if (!next) continue;
      for (const { renderTargetWrapper: target, textureIndex } of h.references) {
        const held = target.textures?.[textureIndex];
        if (!held || held === next) continue; // disposed, or it has it
        next.incrementReferences();
        target.setTexture(next, textureIndex); // and gives `held` back
      }
    }
  };
}
