/**
 * The game UI as a render feature of the Babylon backend (ADR 0069, 0076, 0130): `UICore` lays out and
 * routes, `ui.ts` draws it with Babylon GUI, and (editor) a second passive core and drawing lay the
 * screen UI out at the camera preview inset's size. The renderer loads this whole module lazily through
 * a `FeatureSlot` (games without UI never download Yoga or Babylon GUI). The UI plugin registers it
 * (`src/plugins/ui/runtime/`, ADR 0140) and hands it the UI side of the draw contract (`host.ui`, ADR 0505):
 * the feature makes its cores through it and draws them through `ui/draw/contract.ts` alone.
 */
import type { Layer } from "@babylonjs/core/Layers/layer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { UICoreDriver, UIDrawProvider } from "../../ui/draw/contract";
import type { Camera } from "../components";
import { PICK_ORDER, type BabylonFeature, type DrawnDescription, type DrawnNode, type FeatureSyncContext } from "./feature";
import { BabylonUI } from "./ui";
import { measureRunWidth, measureText } from "./uiText";
import { CANVAS_PREFIX, worldCanvasWarm } from "./uiWorldCanvas";
import type { WarmItem } from "./warmUp";
import type { ScreenLayersHook } from "./screenLayers";
import { drawableOf } from "./drawableIds";

/** A UI core as the feature drives it, its components opaque (core `Component`s). */
type Driver = UICoreDriver<Component, Component>;

/** What the UI feature takes from the renderer (ADR 0130), and from the UI side (`ui`, ADR 0505). */
export interface BabylonUIHost<D extends Driver = Driver> {
  readonly scene: Scene;
  /** The UI side of the draw contract: makes the layout and routing cores, reports font loading. */
  readonly ui: UIDrawProvider<D>;
  /** A texture for a UI image's reference (the material library's). */
  texture(ref: string): Promise<Texture>;
  /** The main view camera (world-space canvases face it, UI picking uses it), or null. */
  viewCamera(): Camera | null;
  /** Whether buttons and fields take the pointer: false in the editor's scene view (clicks select instead). */
  interactive(): boolean;
  /**
   * The editor's camera preview inset as fractions of the canvas (x and width from the left, top and
   * height from the top), or null when there's none to draw.
   */
  previewRect(): { x: number; top: number; width: number; height: number } | null;
  /** The drawing canvas's size in CSS pixels and its device pixel ratio. */
  canvasSize(): { cssW: number; cssH: number; pixelRatio: number };
  /** ADR 0718: the main view's exposure (scene-linear to pre-tonemap), or null while unknown; world canvases divide by it. */
  exposure(): number | null;
  /** Set (or clear with null) the frame graph's screen UI layer hook (`BabylonFrame.ui`). */
  setFrameUI(draw: ScreenLayersHook | null): void;
  /** Set (or clear) the frame graph's camera preview UI layer hook (`BabylonFrame.previewUI`). */
  setFramePreviewUI(draw: ScreenLayersHook | null): void;
}

/** The frame graph's hook for a drawing's screen UI: its screen texture and its layers' quads (ADR 0666). */
function frameHook(draw: BabylonUI): ScreenLayersHook {
  return () => draw.frameLayers();
}

/** @internal The game UI. */
export class BabylonUIFeature<D extends Driver = Driver> implements BabylonFeature {
  private readonly draw: BabylonUI;
  private readonly mainCore: D;
  private preview: { core: D; draw: BabylonUI } | null = null;
  private disposed = false;

  /** Loads the bundled Inter first, so text isn't measured in a fallback font before the first layout. */
  static async create<D extends Driver>(host: BabylonUIHost<D>): Promise<BabylonUIFeature<D>> {
    await host.ui.ready();
    return new BabylonUIFeature(host);
  }

  /** Once the bundled font has loaded (`host.ui.ready()`): the UI plugin's factory (ADR 0140). */
  static fromHost<D extends Driver>(host: BabylonUIHost<D>): BabylonUIFeature<D> {
    return new BabylonUIFeature(host);
  }

  private constructor(private readonly host: BabylonUIHost<D>) {
    this.draw = new BabylonUI(host.scene, { texture: (ref) => host.texture(ref), fonts: host.ui, exposure: () => host.exposure() });
    this.mainCore = host.ui.createCore({
      interactive: host.interactive(),
      host: { viewCamera: () => host.viewCamera(), measureText, measureRunWidth },
    });
    host.setFrameUI(frameHook(this.draw));
  }

  /** The layout and routing core (the surface's `uiState()` and the editor read it). */
  core(): D {
    return this.mainCore;
  }

  /** Whether the editor's preview inset has its UI built (the frame plan's `preview.ui`). */
  hasPreviewUI(): boolean {
    return this.preview !== null;
  }

  sync(world: World, _ctx?: FeatureSyncContext): void {
    if (this.disposed) return;
    const { cssW, cssH, pixelRatio } = this.host.canvasSize();
    const core = this.mainCore;
    core.setInteractive(this.host.interactive());
    core.sync(world, cssW, cssH, world.time.unscaledDeltaTime);
    this.draw.sync(world, core, { caretOf: (c) => core.caretOf(c), selectionOf: (c) => core.selectionOf(c) }, cssW, cssH, pixelRatio);
    this.syncPreview(world, cssW, cssH, pixelRatio);
  }

  /** Editor: lay the screen UI out at the camera preview inset's size and draw it there (or drop it when there's no inset). */
  private syncPreview(world: World, cssW: number, cssH: number, pixelRatio: number): void {
    const rect = this.host.previewRect();
    if (!rect) {
      if (this.preview) {
        this.host.setFramePreviewUI(null);
        this.preview.core.dispose();
        this.preview.draw.dispose();
        this.preview = null;
      }
      return;
    }
    if (!this.preview) {
      const host = this.host;
      this.preview = {
        core: host.ui.createCore({ interactive: false, passive: true, host: { measureText, measureRunWidth } }),
        draw: new BabylonUI(host.scene, { texture: (ref) => host.texture(ref), fonts: host.ui, screenOnly: true }),
      };
      host.setFramePreviewUI(frameHook(this.preview.draw));
    }
    const { core, draw } = this.preview;
    const w = rect.width * cssW, h = rect.height * cssH;
    core.sync(world, w, h, 0);
    draw.sync(world, core, {}, w, h, pixelRatio, { x: rect.x * cssW, y: rect.top * cssH });
  }

  /** A removed component: the cores and drawings forget it (they ignore components that aren't UI). */
  release(c: Component): void {
    this.mainCore.release(c);
    this.draw.release(c);
    this.preview?.core.release(c);
    this.preview?.draw.release(c);
  }

  /** ADR 0076: a world-space UI canvas's plane to warm, the GUI's material on a plane. */
  warm(content: WarmContent): WarmItem[] {
    return worldCanvasWarm(this.host.scene, content);
  }

  /** ADR 0154: the renderer's UI core hook (the editor's UI queries). */
  uiCore(): D {
    return this.mainCore;
  }

  /**
   * ADR 0276: the main view's drawing. Each world canvas's plane, depth-tested, framed and outlined, but
   * not picked here: the UI core picks canvases and elements by its own rules (ADR 0117). It casts no shadow.
   */
  *drawn(): Iterable<DrawnNode> {
    for (const d of this.draw.drawn()) yield { component: d.canvas, shape: { kind: "meshes", drawables: [drawableOf(d.mesh)] }, order: PICK_ORDER.depthTested, pickable: false };
  }

  /** ADR 0154: a world-space canvas's plane, for the variant report. */
  describe(drawn: object): DrawnDescription | null {
    const name = (drawn as { name?: unknown }).name;
    return typeof name === "string" && name.startsWith(CANVAS_PREFIX) ? { what: `The world-space UI canvas "${name.slice(CANVAS_PREFIX.length)}"`, warm: { worldUI: true } } : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.host.setFrameUI(null);
    this.host.setFramePreviewUI(null);
    this.mainCore.dispose();
    this.draw.dispose();
    this.preview?.core.dispose();
    this.preview?.draw.dispose();
    this.preview = null;
  }
}
