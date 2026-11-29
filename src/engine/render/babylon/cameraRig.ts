/**
 * The Babylon side of the World's cameras (ADR 0075, 0129, 0533): one Babylon `TargetCamera` per engine `Camera`,
 * its pose and projection copied each sync, and the frame plan's cameras and views read from them. The renderer
 * owns the frame; this owns the cameras the frame draws with.
 */
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Color } from "../../core/math";
import type { World } from "../../core/World";
import { CameraViewOffset } from "../cameraViewOffset";
import { Camera, PostProcessing } from "../components";
import { canvasCameras, type FrameCamera, type PlannedView, type Rgb, type ViewRect } from "../framePlan";
import { snapToGrid } from "../pixelPerfect";
import type { PixelGrid } from "../RenderSurface";
import type { CameraView } from "./frameGraph";
import type { BabylonRenderTextures } from "./renderTextures";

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

function color4(c: Rgb): Color4 {
  return new Color4(c[0], c[1], c[2], 1);
}

/** An engine colour as the frame plan's sRGB triple (as the renderer reads a hex clear colour: 8 bits a channel). */
function rgbOf(c: Color): Rgb {
  const q = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255) / 255;
  return [q(c.r), q(c.g), q(c.b)];
}

/** What the cameras read from the renderer. */
export interface CameraRigDeps {
  readonly scene: Scene;
  readonly renderTextures: BabylonRenderTextures;
  /** The view's device-pixel grid, as the camera's maths reads it (ADR 0154). */
  pixelGrid(): PixelGrid;
}

/** @internal The World's cameras as Babylon cameras (ADR 0533). */
export class BabylonCameras {
  private readonly cameras = new Map<Camera, CameraEntry>();

  constructor(private readonly deps: CameraRigDeps) {}

  /** Whether `c` has a Babylon camera (it has been synced and not released). */
  has(c: Camera): boolean {
    return this.cameras.has(c);
  }

  /** `c`'s Babylon camera, or null before its first sync. */
  babylon(c: Camera): TargetCamera | null {
    return this.cameras.get(c)?.camera ?? null;
  }

  /** Copy every camera of `world` to its Babylon camera (made on first sight). */
  syncAll(world: World): void {
    for (const c of world._componentsOfType(Camera)) this.sync(world, c);
  }

  /** A destroyed camera's Babylon camera goes. */
  release(c: Camera): void {
    this.cameras.get(c)?.camera.dispose();
    this.cameras.delete(c);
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

  /** A planned view as a frame-graph camera view (ADR 0129), or null when its camera isn't synced or its render texture isn't ready. */
  view(v: PlannedView): CameraView | null {
    const entry = this.cameras.get(v.camera);
    if (!entry) return null;
    const camera = entry.camera;
    camera.layerMask = v.editorContent ? 0xffffffff : 0x0fffffff; // editor-only meshes (the grid) carry EDITOR_LAYER_MASK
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
    return {
      camera,
      viewport,
      clear: v.clear ? color4(v.clear) : null,
      backdrop: v.backdrop ? color4(v.backdrop) : undefined,
      effects: v.post.composer,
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
      const camera = new TargetCamera(`camera:${c.node.name}`, Vector3.Zero(), this.deps.scene, false);
      camera.rotationQuaternion = new Quaternion();
      entry = { camera, rect: { x: 0, y: 0, width: 1, height: 1 } };
      this.cameras.set(c, entry);
    }
    const { camera } = entry;
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const x = clamp(c.viewportPosition.x), y = clamp(c.viewportPosition.y);
    const w = Math.max(0.001, Math.min(clamp(c.viewportSize.x), 1 - x)), h = Math.max(0.001, Math.min(clamp(c.viewportSize.y), 1 - y));
    // Each camera renders into its own texture the size of its rectangle (frameGraph.ts), so its own viewport is the whole texture.
    camera.viewport = new Viewport(0, 0, 1, 1);
    entry.rect = { x, y, width: w, height: h };
    const target = c.targetTexture ? this.deps.renderTextures.target(c.targetTexture) : null;
    // A render texture's own shape (ADR 0109), else the camera's rectangle on the view's pixel grid, as its maths reads it (ADR 0154).
    const aspect = target ? target.width / target.height : c.aspect;
    if (c.projection === "orthographic") {
      camera.mode = BabylonCamera.ORTHOGRAPHIC_CAMERA;
      setOrthoSize(camera, c._effectiveOrthographicSize(), aspect); // a pixel-perfect camera's whole-number zoom (ADR 0108)
    } else {
      camera.mode = BabylonCamera.PERSPECTIVE_CAMERA;
      camera.fov = (c.fieldOfView * Math.PI) / 180; // vertical, like the engine's
      camera.fovMode = BabylonCamera.FOVMODE_VERTICAL_FIXED;
    }
    camera.minZ = c.near;
    camera.maxZ = c.far;
    const e = c.node.entity;
    Matrix.FromArrayToRef(world.worldMatrix(e) as unknown as ArrayLike<number> as number[], e * 16, tmpMatrix);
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
