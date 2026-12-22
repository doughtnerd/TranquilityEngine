/**
 * The Babylon side of the World's cameras (ADR 0075, 0129, 0533): one Babylon `TargetCamera` per engine `Camera`,
 * its pose and projection copied each sync, and the frame plan's cameras and views read from them. The renderer
 * owns the frame; this owns the cameras the frame draws with.
 *
 * **View cameras (ADR 0717).** The cameras drawn on the canvas draw through one Babylon camera per canvas view, in
 * view order, which takes the state of whichever camera is in that view this frame. The frame graph's passes hold
 * the Babylon camera they draw with, so a camera of their own per engine camera made every switch of the main camera
 * (a cutscene's cut, a tour's next shot) rebuild the graph and its shadow generators; Unity and Unreal keep their
 * render setup across a camera change too. A camera drawing into a render texture keeps its own Babylon camera.
 *
 * **A view slot's post passes (ADR 0821).** The passes of a view's graph follow its plan, and a plan made from the
 * drawing camera's effects alone changed at a cut between cameras whose PostProcessing differs (one shot with depth of
 * field, the next without), rebuilding the graph after all. In Unreal post-process settings are per-view data and a cut
 * changes no pass. So each canvas view also carries the passes any camera that could draw it has on, of those a graph can
 * hold and switch off as data (`planned`, `PlannedPasses`: the image-only post passes, ambient occlusion, SSGI, SSR): the plan is made with those, and the drawing camera only says which of them run.
 */
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Color } from "../../core/math";
import type { QualityTier } from "../../core/graphics";
import type { World } from "../../core/World";
import { CameraViewOffset } from "../cameraViewOffset";
import { Camera, PostProcessing } from "../components";
import { canvasCameras, type FrameCamera, type PlannedView, type Rgb, type ViewRect } from "../framePlan";
import { snapToGrid } from "../pixelPerfect";
import { addPlannedPasses, clearPlannedPasses, noPlannedPasses, type PlannedPasses } from "../postEffects";
import type { PixelGrid } from "../RenderSurface";
import { viewportRect } from "../viewportRect";
import type { CameraView } from "./cameraView";
import type { BabylonRenderTextures } from "./renderTextures";
import { cameraLayerMask } from "./layerMasks";
import { renderSpace } from "../renderOrigin";

interface CameraEntry {
  camera: TargetCamera;
  /** Its rectangle on the canvas, fractions from the bottom-left (ADR 0056). */
  rect: ViewRect;
}

const tmpMatrix = new Matrix();
const tmpScale = new Vector3();
const tmpQuat = new Quaternion();
const tmpPos = new Vector3();
const offsetPos = new Vector3();
const offsetQuat = new Quaternion();

/** The whole camera texture (each camera renders into a texture its rectangle's size, frameGraph.ts). */
const FULL_VIEW: ViewRect = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });

/**
 * Add the camera's `CameraViewOffset` (ADR 0436), if it has one, to its pose: the position in the camera's own space,
 * the rotation (degrees: yaw Y, pitch X, roll Z) after the camera's. Only the drawn view moves.
 */
function applyViewOffset(world: World, e: number, rotation: Quaternion, position: Vector3): void {
  const store = world._dataStore(CameraViewOffset);
  if (!store.present[e]) return;
  const a = store.arrays;
  const deg = Math.PI / 180;
  offsetPos.set(a.px![e]!, a.py![e]!, a.pz![e]!).applyRotationQuaternionInPlace(rotation);
  position.addInPlace(offsetPos);
  Quaternion.RotationYawPitchRollToRef(a.ry![e]! * deg, a.rx![e]! * deg, a.rz![e]! * deg, offsetQuat);
  rotation.multiplyInPlace(offsetQuat);
}

/** An orthographic camera's frustum: `size` half-height, `aspect` width over height. */
function setOrthoSize(camera: TargetCamera, size: number, aspect: number): void {
  camera.orthoLeft = -size * aspect;
  camera.orthoRight = size * aspect;
  camera.orthoTop = size;
  camera.orthoBottom = -size;
}

/** The nearest a perspective camera's near plane goes, and the least gap between its planes (Unity's limits). */
const MIN_NEAR = 0.01;
const MIN_DEPTH = 0.01;

/**
 * The clip planes a camera draws with. A perspective near plane at or behind the eye has no projection: Babylon
 * swapped a non-positive one for 0.1 inside its projection maths, so the camera's `minZ` flipped between the two
 * every frame and readers of the scene depth's planes (`sceneDepth`, soft particles, decals) saw 0. A far plane at
 * or before the near one drew nothing. Both clamp as Unity's do; an orthographic near plane may sit behind the eye.
 */
function setClipPlanes(camera: TargetCamera, c: Camera): void {
  let near = Number.isFinite(c.near) ? c.near : 0.1;
  if (c.projection === "perspective") near = Math.max(MIN_NEAR, near);
  camera.minZ = near;
  camera.maxZ = Math.max(Number.isFinite(c.far) ? c.far : 1000, near + MIN_DEPTH);
}

function color4(c: Rgb): Color4 {
  return new Color4(c[0], c[1], c[2], 1);
}

/** An engine colour as the frame plan's sRGB triple (as the renderer reads a hex clear colour: 8 bits a channel). */
function rgbOf(c: Color): Rgb {
  const q = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255) / 255;
  return [q(c.r), q(c.g), q(c.b)];
}

function newBabylonCamera(name: string, scene: Scene): TargetCamera {
  const camera = new TargetCamera(name, Vector3.Zero(), scene, false);
  camera.rotationQuaternion = new Quaternion();
  camera.viewport = new Viewport(0, 0, 1, 1);
  return camera;
}

/** Everything `sync` and `view` set on a camera, from `from` to `to` (ADR 0717). */
function copyCamera(from: TargetCamera, to: TargetCamera): void {
  to.mode = from.mode;
  to.fov = from.fov;
  to.fovMode = from.fovMode;
  to.orthoLeft = from.orthoLeft;
  to.orthoRight = from.orthoRight;
  to.orthoTop = from.orthoTop;
  to.orthoBottom = from.orthoBottom;
  to.minZ = from.minZ;
  to.maxZ = from.maxZ;
  to.layerMask = from.layerMask;
  to.position.copyFrom(from.position);
  to.rotationQuaternion!.copyFrom(from.rotationQuaternion!);
}

/** What the cameras read from the renderer. */
export interface CameraRigDeps {
  readonly scene: Scene;
  readonly renderTextures: BabylonRenderTextures;
  /** The view's device-pixel grid, as the camera's maths reads it (ADR 0154). */
  pixelGrid(): PixelGrid;
  /** The layers the scene view shows (ADR 0696, its Layers menu; the render policy's `sceneLayers`). */
  sceneLayers(): number;
  /** The active quality tier (which post passes a camera's settings run, ADR 0821). */
  tier(): Readonly<QualityTier>;
}

/** @internal The World's cameras as Babylon cameras (ADR 0533). */
export class BabylonCameras {
  private readonly cameras = new Map<Camera, CameraEntry>();
  /** The Babylon camera each canvas view draws through, by view order (ADR 0717), made on first use. */
  private readonly viewSlots: TargetCamera[] = [];
  /** The camera each view slot draws this frame. */
  private readonly slotOf = new Map<Camera, TargetCamera>();
  /**
   * ADR 0821: the planned passes (`PlannedPasses`) of the canvas view slots, refilled each sync: those any camera that could draw
   * on the canvas has on. The rule, which a cut doesn't change:
   * - a camera counts when it draws on the canvas (no render texture) and its node isn't in the editor's edit mode (ADR
   *   0026: such a camera never draws there), whether or not it or its node is enabled now: a shot camera waits
   *   switched off until its cut;
   * - its PostProcessing component counts while the component's own `enabled` is on, on this tier (`addPlannedPasses`).
   * One set serves every slot: which slot a camera draws in follows which cameras are enabled, so a set per slot would
   * change at the cuts it is there to outlast. A script that turns an effect on in play still rebuilds, once.
   */
  private readonly planned: PlannedPasses = noPlannedPasses();
  /**
   * ADR 0821: the camera that drew each view slot the last frame the slot was drawn (`view`): undefined before its first
   * frame, null once that camera is gone. Another camera drawing the slot is a cut (`CameraView.cut`).
   */
  private readonly drew: (Camera | null | undefined)[] = [];

  constructor(private readonly deps: CameraRigDeps) {}

  /** Whether `c` has a Babylon camera (it has been synced and not released). */
  has(c: Camera): boolean {
    return this.cameras.has(c);
  }

  /** The Babylon camera `c` draws with: its canvas view's (ADR 0717), else its own; null before its first sync. */
  babylon(c: Camera): TargetCamera | null {
    return this.slotOf.get(c) ?? this.cameras.get(c)?.camera ?? null;
  }

  /** Copy every camera of `world` to its Babylon camera (made on first sight), then the canvas cameras to their views'. */
  syncAll(world: World): void {
    const tier = this.deps.tier();
    clearPlannedPasses(this.planned);
    for (const c of world._componentsOfType(Camera)) {
      this.sync(world, c);
      if (c.targetTexture === "" && !world.inEditMode(c.node.entity)) addPlannedPasses(this.planned, c.node.getComponent(PostProcessing), tier);
    }
    this.slotOf.clear();
    const canvas = this.viewCameras(world);
    for (let i = 0; i < canvas.length; i++) {
      const own = this.cameras.get(canvas[i])!.camera;
      const slot = (this.viewSlots[i] ??= newBabylonCamera(`camera:view${i}`, this.deps.scene));
      copyCamera(own, slot);
      this.slotOf.set(canvas[i], slot);
    }
  }

  /** A destroyed camera's Babylon camera goes. */
  release(c: Camera): void {
    this.cameras.get(c)?.camera.dispose();
    this.cameras.delete(c);
    this.slotOf.delete(c);
    for (let i = 0; i < this.drew.length; i++) if (this.drew[i] === c) this.drew[i] = null; // whoever draws the slot next cuts
  }

  /**
   * The frame plan's cameras (ADR 0129): every enabled, synced camera, in component order. Without
   * `full`, backgrounds and post settings are left out (enough to pick the canvas cameras).
   */
  frameCameras(world: World, full = true): FrameCamera[] {
    const out: FrameCamera[] = [];
    for (const c of world._componentsOfType(Camera)) {
      const entry = c.isActiveAndEnabled ? this.cameras.get(c) : undefined;
      if (!entry) continue;
      const bg = full ? c.backgroundColor : null;
      const p = full ? c.node.getComponent(PostProcessing) : null;
      out.push({
        camera: c,
        depth: c.depth,
        rect: entry.rect,
        target: c.targetTexture,
        background: bg ? rgbOf(bg) : null,
        post: p?.isActiveAndEnabled ? p : null, // the live component is its PostSettings (read, not kept, by the plan)
        editMode: world.inEditMode(c.node.entity),
      });
    }
    return out;
  }

  /** Enabled cameras that draw on the canvas, in depth order (the editor's scene camera in edit mode, ADR 0026), as the frame plan picks them. */
  viewCameras(world: World): Camera[] {
    return canvasCameras(this.frameCameras(world, false)).map((f) => f.camera);
  }

  /**
   * A planned view as a frame-graph camera view (ADR 0129), or null when its camera isn't synced or its render texture
   * isn't ready. Once for each view of a frame that is drawn: a canvas view's `cut` compares with the call before, and
   * a camera's own view takes the cut its script asked for (`Camera.markCut`).
   */
  view(v: PlannedView): CameraView | null {
    const camera = this.babylon(v.camera);
    if (!camera) return null;
    // ADR 0717: a canvas view draws through its slot's camera; ADR 0821: with the slots' post passes.
    const slot = v.output.kind === "canvas" && this.slotOf.get(v.camera) === camera;
    let cut: boolean | undefined;
    if (slot) {
      const index = this.viewSlots.indexOf(camera);
      const last = this.drew[index];
      cut = last !== undefined && last !== v.camera;
      this.drew[index] = v.camera;
    }
    // ADR 0696: the camera's culling mask; the scene view adds the editor-only meshes' bit (the grid) and hides the
    // layers its Layers menu hides.
    camera.layerMask = cameraLayerMask(v.camera.cullingMask, v.editorContent, this.deps.sceneLayers());
    const out = v.output;
    let viewport = FULL_VIEW;
    let target: CameraView["target"];
    if (out.kind === "canvas") viewport = out.rect;
    else if (out.kind === "texture") {
      const t = this.deps.renderTextures.target(out.texture);
      if (!t) return null;
      target = t;
    } else {
      viewport = out.rect;
      // The inset's aspect and size until the next sync recomputes the camera's own: a pixel-perfect camera
      // zooms by a whole number of the inset's device pixels (ADR 0108, 0154), as it would drawing a view that size.
      if (v.camera.projection === "orthographic") {
        const grid = this.deps.pixelGrid();
        setOrthoSize(camera, v.camera._effectiveOrthographicSize(Math.round(out.rect.height * grid.height * grid.pixelRatio)), out.aspect);
      }
    }
    // ADR 0821: a cut a script asked for (`Camera.markCut`), on the frame the camera draws its own view: the canvas's or
    // its render texture's. The editor's preview inset, which shows a camera that isn't drawing, leaves it for that view.
    if (out.kind !== "preview" && v.camera._takeCut()) cut = true;
    return {
      camera,
      viewport,
      clear: v.clear ? color4(v.clear) : null,
      backdrop: v.backdrop ? color4(v.backdrop) : undefined,
      effects: v.post.composer,
      planned: slot ? this.planned : undefined,
      cut,
      toneMapping: v.post.toneMapping,
      exposure: v.post.exposure,
      ui: v.ui === "screen",
      previewUI: v.ui === "preview",
      overlay: v.overlay,
      target,
    };
  }

  private sync(world: World, c: Camera): void {
    let entry = this.cameras.get(c);
    if (!entry) {
      const camera = newBabylonCamera(`camera:${c.node.name}`, this.deps.scene);
      entry = { camera, rect: { x: 0, y: 0, width: 1, height: 1 } };
      this.cameras.set(c, entry);
    }
    const { camera } = entry;
    // Each camera renders into its own texture the size of its rectangle (frameGraph.ts), so its own viewport is the whole texture.
    camera.viewport = new Viewport(0, 0, 1, 1);
    entry.rect = viewportRect(c.viewportPosition, c.viewportSize);
    // What the camera draws at, as its own maths reads it: a render texture's shape (ADR 0109), else its rectangle on the view's pixel grid (ADR 0154, 0558).
    const aspect = c.aspect;
    if (c.projection === "orthographic") {
      camera.mode = BabylonCamera.ORTHOGRAPHIC_CAMERA;
      setOrthoSize(camera, c._effectiveOrthographicSize(), aspect); // a pixel-perfect camera's whole-number zoom (ADR 0108)
    } else {
      camera.mode = BabylonCamera.PERSPECTIVE_CAMERA;
      camera.fov = (c.fieldOfView * Math.PI) / 180; // vertical, like the engine's
      camera.fovMode = BabylonCamera.FOVMODE_VERTICAL_FIXED;
    }
    setClipPlanes(camera, c);
    const e = c.node.entity;
    Matrix.FromArrayToRef(renderSpace(world).matrix(world, e) as unknown as ArrayLike<number> as number[], e * 16, tmpMatrix);
    tmpMatrix.decompose(tmpScale, tmpQuat, tmpPos);
    applyViewOffset(world, e, tmpQuat, tmpPos); // camera shake and other view-only offsets (ADR 0436), before snapping
    const snap = c._pixelSnap();
    if (snap) {
      // On the view's device-pixel grid (half a pixel off for an odd number of pixels, so pixel centres line up).
      tmpPos.x = snapToGrid(tmpPos.x, snap.unit) + snap.offsetX;
      tmpPos.y = snapToGrid(tmpPos.y, snap.unit) + snap.offsetY;
    }
    camera.position.copyFrom(tmpPos);
    camera.rotationQuaternion!.copyFrom(tmpQuat);
  }
}
