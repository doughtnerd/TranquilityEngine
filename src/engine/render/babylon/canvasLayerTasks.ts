/**
 * Frame graph tasks that draw layers the frame doesn't own straight onto the canvas, after a camera's finish pass (part
 * of the frame graph, ADR 0693): the game's screen UI (ADR 0076, 0666) and the editor's overlay (a utility layer:
 * outlines, icons, gizmos; ADR 0075 stage 8).
 */
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { UtilityLayerRenderer } from "@babylonjs/core/Rendering/utilityLayerRenderer.js";
import type { CameraView } from "./cameraView";
import type { ScreenLayersHook } from "./screenLayers";

const FULL_VIEWPORT = new Viewport(0, 0, 1, 1);
const DRAW_VIEWPORT = new Viewport(0, 0, 1, 1);

/**
 * Draws the screen UI's layers onto the canvas, without owning them: each over the whole canvas or, for a UI layer
 * (ADR 0666), in its rectangle.
 */
export class FrameGraphDrawTask extends FrameGraphTask {
  targetTexture: FrameGraphTextureHandle | undefined;
  readonly outputTexture: FrameGraphTextureHandle;

  constructor(name: string, graph: FrameGraph, private readonly draw: ScreenLayersHook) {
    super(name, graph);
    this.outputTexture = this._frameGraph.textureManager.createDanglingHandle();
  }

  getClassName(): string {
    return "FrameGraphDrawTask";
  }

  record(): void {
    if (this.targetTexture === undefined) throw new Error("draw task: targetTexture is required");
    this._frameGraph.textureManager.resolveDanglingHandle(this.outputTexture, this.targetTexture);
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(this.outputTexture);
    pass.setExecuteFunc((context) => {
      const layers = this.draw();
      if (!layers.length) return;
      // A layer draws into the engine's current viewport, which a camera drawn before (the editor's camera
      // preview inset) may have left on its rectangle: each is set here, the whole canvas unless it has its own.
      (context as unknown as { _applyRenderTarget(): void })._applyRenderTarget();
      for (const { layer, viewport } of layers) {
        this._frameGraph.engine.setViewport(viewport ?? DRAW_VIEWPORT);
        context.render(layer);
      }
      this._frameGraph.engine.setViewport(DRAW_VIEWPORT);
    });
    const disabled = this._frameGraph.addRenderPass(this.name + "_disabled", true);
    disabled.setRenderTarget(this.outputTexture);
    disabled.setExecuteFunc(() => {});
  }
}

/** Renders an existing utility layer onto the canvas, in a camera's rectangle. */
export class FrameGraphOverlayTask extends FrameGraphTask {
  targetTexture: FrameGraphTextureHandle | undefined;
  readonly outputTexture: FrameGraphTextureHandle;
  private readonly rect = new Viewport(0, 0, 1, 1);

  constructor(name: string, graph: FrameGraph, private readonly layer: UtilityLayerRenderer, public view: CameraView) {
    super(name, graph);
    this.outputTexture = this._frameGraph.textureManager.createDanglingHandle();
  }

  getClassName(): string {
    return "FrameGraphOverlayTask";
  }

  record(): void {
    if (this.targetTexture === undefined) throw new Error("overlay task: targetTexture is required");
    this._frameGraph.textureManager.resolveDanglingHandle(this.outputTexture, this.targetTexture);
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(this.outputTexture);
    pass.setExecuteFunc((context) => {
      const { camera, viewport: r } = this.view;
      this.layer.setRenderCamera(camera);
      this.layer.utilityLayerScene.activeCamera = camera;
      // Cameras draw their own textures with a full viewport (`geometryPasses.ts` makes them); here the camera's rectangle of the canvas.
      this.rect.x = r.x;
      this.rect.y = r.y;
      this.rect.width = r.width;
      this.rect.height = r.height;
      camera.viewport = this.rect;
      try {
        context.render(this.layer);
      } finally {
        camera.viewport = FULL_VIEWPORT;
      }
    });
    const disabled = this._frameGraph.addRenderPass(this.name + "_disabled", true);
    disabled.setRenderTarget(this.outputTexture);
    disabled.setExecuteFunc(() => {});
  }
}
