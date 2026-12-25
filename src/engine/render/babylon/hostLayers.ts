/**
 * @internal The render interface's screen layers on the Babylon backend (ADR 0827 §2.2, stage (a)): a neutral
 * `ScreenLayersHook` (textures named by `TextureId`, rectangles from the top) as the hook the frame graph draws
 * (`BabylonFrame.ui` and `previewUI`: Babylon layers, viewports from the bottom).
 *
 * Each texture gets one Babylon `Layer`, made the first time a frame lists it and kept by the texture's row (an array
 * index per layer per frame); its `layerMask` is 0, so only the UI pass draws it, never Babylon's layer component (as
 * `ui.ts` makes its own). The frame's list, its records and their viewports are reused: a steady frame allocates
 * nothing. A layer draws its whole texture, opaque where the texture is; the neutral `ScreenLayer` has no texture
 * rectangle or opacity yet (Babylon's layer `scale`, `offset` and `color`).
 */
import { Layer } from "@babylonjs/core/Layers/layer.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { TextureId } from "../feature/ids";
import type { ScreenLayersHook } from "../feature/services";
import { INDEX_MASK } from "./hostHandles";
import type { ScreenLayer as BabylonScreenLayer, ScreenLayersHook as BabylonScreenLayersHook } from "./screenLayers";

/** A frame's record: the layer and, when it has one, its viewport (one object per slot, reused). */
interface Slot {
  layer: Layer;
  viewport: Viewport | null;
  readonly own: Viewport;
}

/** Neutral screen layers as the frame graph's, over one scene. */
export class HostScreenLayers {
  /** By texture row: its Babylon layer, and the texture handle it was made for. */
  private readonly layers: (Layer | undefined)[] = [];
  private readonly layerIds: number[] = [];
  private readonly slots: Slot[] = [];
  private readonly out: BabylonScreenLayer[] = [];
  private made = 0;

  constructor(
    private readonly scene: Scene,
    private readonly texture: (t: TextureId) => BaseTexture | null,
  ) {}

  /** The frame graph's hook for `draw`, or null for null. */
  hook(draw: ScreenLayersHook | null): BabylonScreenLayersHook | null {
    return draw ? () => this.frame(draw) : null;
  }

  /** This frame's layers: `draw`'s, each texture's layer, bottom first; a texture not there (stale, loading) is skipped. */
  private frame(draw: ScreenLayersHook): readonly BabylonScreenLayer[] {
    const given = draw();
    const out = this.out;
    out.length = 0;
    for (let i = 0; i < given.length; i++) {
      const g = given[i]!;
      const layer = this.layerOf(g.texture);
      if (!layer) continue;
      const slot = (this.slots[out.length] ??= { layer, viewport: null, own: new Viewport(0, 0, 1, 1) });
      slot.layer = layer;
      const v = g.viewport;
      if (v) {
        // Fractions of the canvas from the top as Babylon's, from the bottom.
        slot.own.x = v.x;
        slot.own.y = 1 - v.y - v.height;
        slot.own.width = v.width;
        slot.own.height = v.height;
        slot.viewport = slot.own;
      } else slot.viewport = null;
      out.push(slot);
    }
    return out;
  }

  /** The Babylon layer showing `t`'s texture, made once per texture row; null when `t` names none now. */
  private layerOf(t: TextureId): Layer | null {
    const texture = this.texture(t);
    if (!texture) return null;
    const row = t & INDEX_MASK;
    let layer = this.layers[row];
    if (layer && this.layerIds[row] !== t) {
      layer.texture = null;
      layer.dispose();
      layer = undefined;
    }
    if (!layer) {
      layer = new Layer(`myco.screenLayer${++this.made}`, null, this.scene, false);
      layer.layerMask = 0; // drawn by the UI pass, never by Babylon's layer component
      this.layers[row] = layer;
      this.layerIds[row] = t;
    }
    if (layer.texture !== texture) layer.texture = texture as Layer["texture"];
    return layer;
  }

  dispose(): void {
    for (const layer of this.layers) {
      if (!layer) continue;
      layer.texture = null;
      layer.dispose();
    }
    this.layers.length = 0;
    this.layerIds.length = 0;
    this.slots.length = 0;
    this.out.length = 0;
  }
}
