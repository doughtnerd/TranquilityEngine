/**
 * What the Babylon frame graph (`frameGraph.ts`, ADR 0075 stage 3) is told about one camera each frame, and the
 * drawing-buffer size that follows from it. The frame's pass builders (ADR 0693) read it too.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Color4 } from "@babylonjs/core/Maths/math.color.js";
import type { PlannedPasses, PostEffects, ToneMappingName } from "../postEffects";
import type { RenderTarget } from "./renderTextures";

/** One camera's part of the frame. */
export interface CameraView {
  camera: TargetCamera;
  /** Its rectangle on the canvas, fractions from the bottom-left (ADR 0056). */
  viewport: { x: number; y: number; width: number; height: number };
  /** Clear colour (sRGB), or null to draw over the cameras before it. */
  clear: Color4 | null;
  /** Its effects on this tier, or null for none. */
  effects: PostEffects | null;
  /**
   * ADR 0821, a canvas view only: the planned passes (`PlannedPasses`) of the view's slot, the ones any camera that could draw it
   * has on (`cameraRig.ts`). The frame graph plans the view's passes with them (`planCameraPasses`' `planned`), so a cut
   * between those cameras rebuilds nothing; `effects`, the drawing camera's, says which of them run this frame. Absent:
   * the passes are the camera's own.
   */
  planned?: Readonly<PlannedPasses>;
  /**
   * ADR 0821: this frame is a camera cut. A canvas view's, when another camera draws it than the one that drew it the
   * last frame it was drawn; a canvas or render-texture view's, when a script said so (`Camera.markCut`, taken once).
   * Set by `cameraRig.ts`. Everything of the view that reads its last frames starts again this
   * frame, whatever its own detector says (`CameraCutDetector` only sees a jump: two shots may stand side by side): TAA,
   * the upscaler, SSGI, dynamic GI's gather, the many-lights pass's denoiser, automatic exposure's adaptation, and motion
   * blur, whose motion this frame is the cut's. Not set on a view's first frame: its histories are new then.
   */
  cut?: boolean;
  toneMapping: ToneMappingName;
  exposure: number;
  /** Draw the editor's overlay right after this camera (at most one). */
  overlay?: boolean;
  /** Draw the game's screen UI after this camera and its overlay (at most one; ADR 0076). */
  ui?: boolean;
  /** Editor: draw the camera preview's screen UI (`BabylonFrame.previewUI`) after this camera, the preview inset. */
  previewUI?: boolean;
  /**
   * Draw into a render texture asset instead of the canvas (ADR 0109): the whole texture, at its size.
   * `viewport` is ignored. With `hdr` the finish pass writes linear colour without tone mapping.
   */
  target?: RenderTarget;
  /**
   * Editor (ADR 0111): a colour (sRGB) shown behind the scene as it is, not tone mapped with it. The
   * camera clears to transparent and the finish pass puts this behind what it drew.
   */
  backdrop?: Color4;
  /**
   * ADR 0542 §3: the meshes this view draws (its cull task's object list, so its geometry pass and render pass draw the
   * same set), or absent for every mesh in the scene.
   */
  objects?: readonly AbstractMesh[];
  /** Editor (ADR 0674): the finish pass shows the transparent overdraw count instead of grading and tone mapping. */
  overdraw?: boolean;
  /**
   * Editor (ADR 0685): the scene view's own camera, moved by the user's hand. Its temporal anti-aliasing history resets
   * on any change of view (each navigation step), not only on a cut, so the view never smears while it moves.
   */
  resetHistoryOnMove?: boolean;
  /**
   * ADR 0780 §2.1: the internal scale this frame (internal ÷ output per axis) when the camera upscales with dynamic
   * resolution: held within the plan's `maxScale`, it moves the drawn sub-rectangle of the max-size targets without a
   * graph rebuild. Absent, or without dynamic resolution: the mode's scale. Set each frame by the renderer's controller.
   */
  upscaleScale?: number;
}

/**
 * The drawing-buffer size of a camera's rectangle (or its render texture): its output. With temporal upscaling (ADR
 * 0780) the passes before the upscaler are allocated at `internalSize` of it, and those after it at this size.
 */
export function viewSize(v: CameraView, engine: AbstractEngine): { width: number; height: number } {
  if (v.target) return { width: v.target.width, height: v.target.height };
  return { width: Math.max(1, Math.round(v.viewport.width * engine.getRenderWidth())), height: Math.max(1, Math.round(v.viewport.height * engine.getRenderHeight())) };
}
