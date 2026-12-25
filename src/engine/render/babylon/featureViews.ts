/**
 * @internal What the render interface's hooks see of this backend's views and frame (ADR 0827 §2.2, stage (a)): a Babylon
 * camera as a `ViewInfo` (`fit`, `FeatureView.view`, a plan's views) with a `ViewId` the backend resolves back to the
 * camera here (`cameraOfView`), never in a hook's signature; and the frame as a feature's `afterPlan` reads it.
 *
 * Each camera has one `ViewInfo`, kept while the camera lives and refilled in place each time it is asked for, so a
 * frame makes none: as the interface says, a hook copies what it keeps. Its id is the camera's row (`handleRows.ts`).
 * The values follow the camera as Babylon draws it: its view-projection (column-major in the interface's sense, the
 * translation at 12 to 14), its frustum's planes (inside where `a·x + b·y + c·z + d >= 0`), its eye after its view
 * matrix is current, its near and far planes (Babylon's 0, an infinite far plane, is `Infinity`), its vertical field of
 * view (0 when orthographic) or orthographic half height (0 when perspective).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import type { FrameArena, PlanSummary } from "../feature/arena";
import type { LodGroupId, ViewId } from "../feature/ids";
import type { Vec3Tuple, ViewInfo } from "../feature/view";
import type { LodVisibility, ViewKey, ViewKind } from "../visibility/types";
import { HandleRows } from "./handleRows";
import { Refill } from "./refill";

const ORTHOGRAPHIC = 1; // Babylon's `Camera.ORTHOGRAPHIC_CAMERA`
const FOV_HORIZONTAL = 1; // Babylon's `Camera.FOVMODE_HORIZONTAL_FIXED`

/** What the frame says of a view beyond its camera: its visibility key and kind (`visibility/views.ts`). */
export interface ViewLook {
  readonly key: ViewKey;
  readonly kind: ViewKind;
}

const cameras = new HandleRows<TargetCamera>("view");

/** One camera's `ViewInfo`, refilled in place. */
class CameraViewInfo implements ViewInfo {
  readonly id: ViewId;
  key: ViewKey;
  kind: ViewKind = "camera";
  // Made of fractions so each array holds doubles from the start (no change of element kind on the first fill).
  readonly position: Vec3Tuple = [0.5, 0.5, 0.5];
  readonly viewProjection = new Float32Array(16);
  readonly planes = new Float32Array(24);
  near = 0.5;
  far = 0.5;
  fovY = 0.5;
  orthoHalfHeight = 0.5;
  drawnWidth = 1;
  drawnHeight = 1;
  /** Whether the frame said the size it draws the view at (a texture's, say): kept until it says again. */
  private sized = false;
  private readonly frustum = [new Plane(0, 0, 0, 0), new Plane(0, 0, 0, 0), new Plane(0, 0, 0, 0), new Plane(0, 0, 0, 0), new Plane(0, 0, 0, 0), new Plane(0, 0, 0, 0)];

  constructor(camera: TargetCamera) {
    this.id = cameras.handleOf(camera) as ViewId;
    this.key = camera.id;
  }

  fill(camera: TargetCamera, look: ViewLook | undefined, width: number, height: number): void {
    if (look) {
      this.key = look.key;
      this.kind = look.kind;
    }
    if (width > 0 && height > 0) {
      this.drawnWidth = width;
      this.drawnHeight = height;
      this.sized = true;
    } else if (!this.sized) {
      const engine = camera.getEngine();
      const viewport = camera.viewport;
      this.drawnWidth = Math.max(1, Math.round(viewport.width * engine.getRenderWidth()));
      this.drawnHeight = Math.max(1, Math.round(viewport.height * engine.getRenderHeight()));
    }
    camera.getViewMatrix(); // refreshes the eye (cached while the camera hasn't moved)
    camera.getProjectionMatrix(); // the transformation below multiplies the cached one: a camera not drawn yet has none
    const eye = camera.globalPosition;
    const p = this.position;
    p[0] = eye.x;
    p[1] = eye.y;
    p[2] = eye.z;
    const transform = camera.getTransformationMatrix();
    const m = transform.m, vp = this.viewProjection;
    for (let i = 0; i < 16; i++) vp[i] = m[i]!;
    const frustum = this.frustum, planes = this.planes;
    Frustum.GetPlanesToRef(transform, frustum);
    for (let i = 0; i < 6; i++) {
      const plane = frustum[i]!, o = i * 4;
      planes[o] = plane.normal.x;
      planes[o + 1] = plane.normal.y;
      planes[o + 2] = plane.normal.z;
      planes[o + 3] = plane.d;
    }
    this.near = camera.minZ;
    this.far = camera.maxZ > 0 ? camera.maxZ : Infinity;
    if (camera.mode === ORTHOGRAPHIC) {
      this.fovY = 0;
      const top = camera.orthoTop, bottom = camera.orthoBottom;
      this.orthoHalfHeight = top !== null && bottom !== null ? (top - bottom) / 2 : this.drawnHeight / 2;
    } else {
      this.orthoHalfHeight = 0;
      this.fovY = camera.fovMode === FOV_HORIZONTAL ? 2 * Math.atan(Math.tan(camera.fov / 2) * (this.drawnHeight / this.drawnWidth)) : camera.fov;
    }
  }
}

const infos = new WeakMap<TargetCamera, CameraViewInfo>();

/**
 * `camera`'s `ViewInfo`, filled from it now: the same object each time for one camera. `look` sets its key and kind
 * (else they stay what they were: at first, the camera's id and `camera`); `width` and `height` the size the frame draws
 * it at (else the size last given, or, never given one, its viewport of the canvas).
 */
export function viewInfoOf(camera: TargetCamera, look?: ViewLook, width = 0, height = 0): ViewInfo {
  let info = infos.get(camera);
  if (!info) infos.set(camera, (info = new CameraViewInfo(camera)));
  info.fill(camera, look, width, height);
  return info;
}

/** `camera`'s `ViewInfo` as last filled (the frame planned it, or a view was fitted to it), without filling it; or null. */
export function plannedViewOf(camera: TargetCamera | null): ViewInfo | null {
  return camera ? (infos.get(camera) ?? null) : null;
}

/** The camera that draws `view`, or null: none (a probe capture's), or a view this backend didn't make or whose camera is gone. */
export function cameraOfView(view: ViewInfo | null | undefined): TargetCamera | null {
  return view ? cameras.objectOf(view.id) : null;
}

let refusedArena = false;

/** An arena block this backend doesn't draw yet: each record is refused (the interface's "block full"), with one warning. */
const refused = {
  add(): boolean {
    if (!refusedArena) {
      refusedArena = true;
      console.warn("[myco] a render feature wrote frame arena records, which the Babylon backend doesn't draw yet (ADR 0827 stage (a), task A6): they are dropped");
    }
    return false;
  },
};

/**
 * @internal The frame as `afterPlan` reads it on this backend (ADR 0827 R1): no render core plans it, so the views are the
 * frame's cameras (refilled each frame, `begin`, `view`, `end`) and the counts are zero; the arena's blocks refuse records
 * until this backend draws them (task A6).
 */
export class BabylonFramePlan implements PlanSummary {
  frame = 0;
  private readonly planned = new Refill<ViewInfo>();
  views: readonly ViewInfo[] = [];
  readonly drawCalls = 0;
  readonly triangles = 0;
  readonly instances = 0;
  readonly pipelinesPending = 0;
  readonly flags = 0;
  readonly arena: FrameArena = {
    quads: refused,
    dynamicMeshes: refused,
    decals: refused,
    viewValues: { set: () => void refused.add() },
    screenLayer: refused,
  };

  /** Start this frame's plan. */
  begin(): void {
    this.frame++;
    this.planned.begin();
  }

  /** Add a planned view. */
  view(info: ViewInfo): void {
    this.planned.push(info);
  }

  /** The plan is complete. */
  end(): void {
    this.views = this.planned.end();
  }

  lodVisibility(_group: LodGroupId): LodVisibility {
    throw new Error("[myco] a LOD group's visibility by handle isn't available on the Babylon backend yet (ADR 0827 stage (a)): LOD groups have no handles until the render core's scene (stage b)");
  }
}
