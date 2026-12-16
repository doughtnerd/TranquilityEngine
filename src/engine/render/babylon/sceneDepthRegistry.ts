/**
 * What render code that has only the Babylon scene (particles, decals, water, the lit 2D and contact-shadow materials)
 * asks of the scene's frame graph (ADR 0693): a scene depth kept on every camera (ADR 0109), meshes kept out of it or
 * written back into it (ADR 0663), and each camera's frame textures this frame (scene depth, the depth behind
 * written-back meshes, 2D light textures, the half-size depth, the contact-shadow mask).
 *
 * The frame graph registers itself here as a `SceneFrame` (`BabylonFrame`, `frameGraph.ts`) and reads which meshes the
 * depth leaves out while it builds and draws its geometry passes (`geometryPasses.ts`).
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Lights2DTextures } from "./lights2DPass";

/**
 * @internal ADR 0109: a camera's scene depth this frame, for effects that sample it (soft particles).
 * `texture` holds linear view-space depth in world units (metres from the camera's plane, one channel,
 * half float), cleared to the camera's far plane where nothing opaque was drawn. It's written by a depth
 * pass before the camera's render pass, so it may be sampled while the camera draws its transparent
 * objects (particles), and by passes after it. Valid while the frame graph that made it lives: fetch it
 * again each frame rather than keeping it.
 */
export interface SceneDepth {
  /** For `Effect.setTexture`. */
  texture: ThinTexture;
  internal: InternalTexture;
  width: number;
  height: number;
  near: number;
  far: number;
}

/** @internal ADR 0688: a camera's contact-shadow mask this frame (RGBA8, the camera's drawing size; 1 lit … 0 shadowed per channel). */
export interface SceneMask {
  /** For `Effect.setTexture`. */
  texture: ThinTexture;
  width: number;
  height: number;
}

/**
 * @internal ADR 0719: a camera's screen-space ambient occlusion this frame (1 open … 0 occluded in red), at a fraction
 * of the camera's drawing size, `target`: lit materials read it only while drawing into a target of that size.
 */
export interface AmbientOcclusionMask {
  texture: ThinTexture;
  target: { width: number; height: number };
}

/**
 * @internal ADR 0779 §2 step 7: a camera's scene colour copy this frame, which its transmissive draws sample (refraction,
 * blurred by roughness through the mip chain): the finished opaque image (linear HDR, before the blended queues), at the
 * camera's drawing size, with every mip level. Only in frames whose camera has a transmissive draw in view; null
 * otherwise, and the draw then blends over what is behind it unrefracted.
 */
export interface SceneColor {
  /** For `Effect.setTexture`. */
  texture: ThinTexture;
  width: number;
  height: number;
  /** How many mip levels it has (the coarsest is 1×1). */
  levels: number;
}

/** How a consumer reads the scene depth (ADR 0663). */
export interface SceneDepthRequest {
  /**
   * It reads only `sceneDepthBehind` (water's contact foam). It needs no mesh written back into the scene depth, so
   * meshes are written back only while another consumer, ambient occlusion or depth of field reads it.
   */
  behindOnly?: boolean;
}

/** @internal The port a scene's frame graph serves the lookups below through (`BabylonFrame`). */
export interface SceneFrame {
  requestSceneDepth(consumer: object, options?: SceneDepthRequest): () => void;
  sceneDepth(camera: TargetCamera): SceneDepth | null;
  sceneDepthBehind(camera: TargetCamera): SceneDepth | null;
  lights2DTextures(camera: Camera): Lights2DTextures | null;
  lowResDepth(camera: TargetCamera): BaseTexture | null;
  contactShadowMask(camera: TargetCamera): SceneMask | null;
  ambientOcclusionMask(camera: TargetCamera): AmbientOcclusionMask | null;
  sceneColor(camera: TargetCamera): SceneColor | null;
}

/** Each scene's frame graph. */
const frames = new WeakMap<Scene, SceneFrame>();

/** @internal The frame graph drawing `scene` (ADR 0075 stage 3) registers itself, once, when made. */
export function registerSceneFrame(scene: Scene, frame: SceneFrame): void {
  frames.set(scene, frame);
}

/**
 * @internal ADR 0109, for render code that has only the Babylon scene (particles): keep a depth pass on
 * every camera of `scene` until the returned function is called. Ask once (when the first soft particle
 * system appears, say), not per frame: the frame graph rebuilds when the first consumer arrives and
 * after the last leaves. A no-op before the scene's renderer exists.
 */
export function requestSceneDepth(scene: Scene, consumer: object, options?: SceneDepthRequest): () => void {
  return frames.get(scene)?.requestSceneDepth(consumer, options) ?? (() => {});
}

/** Meshes the scene depth leaves out though their materials write depth (ADR 0663). */
const outOfSceneDepth = new WeakSet<AbstractMesh>();
/** Of those, the ones written back into it after the depth pass (opaque ones), per scene; a mesh leaves when disposed. */
const writeBackMeshes = new WeakMap<Scene, Set<AbstractMesh>>();

/** @internal Whether the scene depth leaves `mesh` out (`keepOutOfSceneDepth`). */
export function keptOutOfSceneDepth(mesh: AbstractMesh): boolean {
  return outOfSceneDepth.has(mesh);
}

/** @internal Whether `mesh` is written back into the scene depth after the depth pass (ADR 0663). */
export function writtenBack(mesh: AbstractMesh): boolean {
  return !!writeBackMeshes.get(mesh.getScene())?.has(mesh);
}

/** @internal Whether `scene` has an enabled mesh to write back into the scene depth (ADR 0663). */
export function hasWriteBacks(scene: Scene): boolean {
  const set = writeBackMeshes.get(scene);
  if (set) for (const m of set) if (m.isEnabled()) return true;
  return false;
}

/**
 * @internal ADR 0663: keep `mesh` out of the scene depth (`out` true) or put it back. For a surface that reads the
 * depth behind itself while it draws (water's contact foam): in the depth it would only find itself. Materials that
 * don't write depth are left out already.
 *
 * With `writeBack` (an opaque mesh) the mesh is drawn into the scene depth right after the depth pass, once its view
 * depth has been copied: the mesh reads the depth behind itself with `sceneDepthBehind`, and everything else that reads
 * the scene depth (decals, soft particles, ambient occlusion, depth of field) sees the mesh, as for any opaque mesh.
 * The cost, per camera with a depth pass and while something else reads it: one more draw of the mesh (view depth and
 * normals only) and a copy of the view depth (one half-float channel). Without `writeBack` (a transparent mesh) those
 * readers see what is behind the mesh, as they do for transparent meshes that don't write depth.
 */
export function keepOutOfSceneDepth(mesh: AbstractMesh, out: boolean, writeBack = false): void {
  if (out) outOfSceneDepth.add(mesh);
  else outOfSceneDepth.delete(mesh);
  const scene = mesh.getScene();
  let set = writeBackMeshes.get(scene);
  if (out && writeBack) {
    if (!set) writeBackMeshes.set(scene, (set = new Set()));
    if (!set.has(mesh)) {
      set.add(mesh);
      mesh.onDisposeObservable.addOnce(() => writeBackMeshes.get(scene)?.delete(mesh));
    }
  } else set?.delete(mesh);
}

/**
 * @internal ADR 0109: the depth `camera` drew this frame (see `SceneDepth`), or null when nobody asked
 * for it, the graph is rebuilding, or the camera isn't drawn. Call it each frame, while drawing (an
 * object's `onBind`, a material's bind), and bind `texture` to the shader; don't keep it across frames.
 */
export function sceneDepth(scene: Scene, camera: TargetCamera): SceneDepth | null {
  return frames.get(scene)?.sceneDepth(camera) ?? null;
}

/**
 * @internal ADR 0663: for a mesh kept out of the scene depth (`keepOutOfSceneDepth`) that reads what is behind itself:
 * the depth `camera` drew this frame before meshes were written back into it, the same as `sceneDepth` while nothing
 * is written back. Fetch it each frame, as `sceneDepth`.
 */
export function sceneDepthBehind(scene: Scene, camera: TargetCamera): SceneDepth | null {
  return frames.get(scene)?.sceneDepthBehind(camera) ?? null;
}

/**
 * @internal ADR 0399: `camera`'s 2D light textures this frame, or null when it has none (no 2D lights, the graph
 * rebuilding, the camera not drawn). Call it while drawing (a material's bind); don't keep the result across frames.
 */
export function lights2DTextures(scene: Scene, camera: Camera): Lights2DTextures | null {
  return frames.get(scene)?.lights2DTextures(camera) ?? null;
}

/**
 * @internal ADR 0673: `camera`'s half-size scene depth this frame, for half-res particle materials to test against,
 * or null when it has no half-res pass (or the graph is rebuilding). Fetch it each frame while drawing, as `sceneDepth`.
 */
export function lowResDepth(scene: Scene, camera: TargetCamera): BaseTexture | null {
  return frames.get(scene)?.lowResDepth(camera) ?? null;
}

/**
 * @internal ADR 0688: `camera`'s contact-shadow mask this frame, or null when it has no contact-shadow pass (or the
 * graph is rebuilding). Fetch it at each draw, as `sceneDepth`; don't keep it across frames.
 */
export function contactShadowMask(scene: Scene, camera: TargetCamera): SceneMask | null {
  return frames.get(scene)?.contactShadowMask(camera) ?? null;
}

/**
 * @internal ADR 0719: `camera`'s ambient occlusion this frame, or null when it has no ambient occlusion pass (or the graph
 * is rebuilding). Fetch it at each draw, as `sceneDepth`; don't keep it across frames.
 */
export function ambientOcclusionMask(scene: Scene, camera: TargetCamera): AmbientOcclusionMask | null {
  return frames.get(scene)?.ambientOcclusionMask(camera) ?? null;
}

/** @internal ADR 0779 §2 step 7: `camera`'s scene colour copy this frame (see `SceneColor`), or null. */
export function sceneColor(scene: Scene, camera: TargetCamera): SceneColor | null {
  return frames.get(scene)?.sceneColor(camera) ?? null;
}

/** @internal Whether `scene` is drawn by a frame graph (a World's renderer), so `sceneDepth` can serve it; previews and tools draw their own scenes. */
export function hasSceneFrame(scene: Scene): boolean {
  return frames.has(scene);
}
